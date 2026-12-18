import { measureProvider, metric, providerContext } from './telemetry.js';
import OpenAI from 'openai';

const PROVIDERS = ['groq', 'cloudflare', 'openrouter'];
const clients = new Map();

function getProviderConfig(provider, task) {
  if (provider === 'groq') {
    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) return null;

    return {
      apiKey,
      baseURL: 'https://api.groq.com/openai/v1',
      model: task === 'vision'
        ? process.env.GROQ_VISION_MODEL || process.env.GROQ_MODEL || 'qwen/qwen3.8-27b'
        : process.env.GROQ_MODEL || 'qwen/qwen3.8-27b',
    };
  }

  if (provider === 'cloudflare') {
    const account = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
    const apiKey = process.env.CLOUDFLARE_API_TOKEN?.trim();
    if (!apiKey || !account || !/^[a-f0-9]{32}$/i.test(account)) return null;
    return {
      apiKey,
      baseURL: `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1`,
      model: process.env.CLOUDFLARE_CHAT_MODEL?.trim() || '@cf/google/gemma-4-26b-a4b-it',
    };
  }

  if (provider === 'openrouter') {
    const apiKey = process.env.OPENROUTER_API_KEY;
    const model = task === 'vision'
      ? process.env.OPENROUTER_VISION_MODEL || 'openrouter/free'
      : process.env.OPENROUTER_CHAT_MODEL || 'openrouter/free';

    if (!apiKey) return null;

    return {
      apiKey,
      baseURL: 'https://openrouter.ai/api/v1',
      model,
      headers: {
        ...(process.env.OPENROUTER_HTTP_REFERER
          ? { 'HTTP-Referer': process.env.OPENROUTER_HTTP_REFERER }
          : {}),
        'X-Title': 'INFLIX',
      },
    };
  }

  return null;
}

function getClient(provider, config) {
  if (!clients.has(provider)) {
    clients.set(provider, new OpenAI({
      apiKey: config.apiKey,
      baseURL: config.baseURL,
      timeout: 53_000,
      maxRetries: 0,
      ...(config.headers ? { defaultHeaders: config.headers } : {}),
    }));
  }

  return clients.get(provider);
}

export function isRetryableProviderError(error) {
  const status = Number(error?.status);
  const code = String(error?.code || '');
  const name = String(error?.name || '');

  if ([400, 404, 413, 422].includes(status)) return false;

  if (
    status === 402 ||
    status === 401 ||
    status === 403 ||
    status === 408 ||
    status === 409 ||
    status === 429 ||
    status >= 500
  ) {
    return true;
  }

  return [
    'APIConnectionError',
    'APIConnectionTimeoutError',
    'ECONNRESET',
    'ETIMEDOUT',
    'EAI_AGAIN',
    'ENOTFOUND',
  ].includes(code) || [
    'APIConnectionError',
    'APIConnectionTimeoutError',
  ].includes(name);
}

// Local development uses the in-process cache. Vercel also shares short-lived
// provider/model cooldowns across instances, without storing any conversation data.
const cooldowns = new Map();

async function bestEffort(operation) {
  let timer;
  try {
    return await Promise.race([
      operation(),
      new Promise(resolve => { timer = setTimeout(resolve, 150); }),
    ]);
  } catch {
    metric('health_store_unavailable', {});
  } finally {
    clearTimeout(timer);
  }
}

// Atomic per-model admission on Vercel. Only reserve the provider actually
// attempted. Counters expire even if the worker is terminated during inference.
const RESERVE = `
  local blocked = redis.call('pttl', KEYS[1])
  if blocked > 0 then return blocked end
  local used = tonumber(redis.call('get', KEYS[2]) or '0')
  local cost = tonumber(ARGV[1])
  if used + cost > tonumber(ARGV[2]) then return math.max(1, redis.call('pttl', KEYS[2])) end
  if redis.call('incrby', KEYS[2], cost) == cost then redis.call('pexpire', KEYS[2], 60000) end
  return 0
`;

async function reserve(redis, candidate, request, plainText) {
  const { key, config, provider } = candidate;
  if (!redis?.eval) return 0;
  // Use the verified free model limits only. A different model may have its own plan.
  let cost = 1;
  let limit;
  if (provider === 'groq' && config.model === 'qwen/qwen3.8-27b') {
    // Estimated text input plus a typical reply. Do not count base64 as text.
    const bytes = request.messages.reduce((sum, { content }) => {
      if (typeof content === 'string') return sum + Buffer.byteLength(content);
      if (!Array.isArray(content)) return sum;
      return sum + content.reduce((n, part) => n +
        (part.type === 'text' ? Buffer.byteLength(part.text || '') : 0), 0);
    }, 0);
    cost = Math.min(8000, Math.max(800, Math.ceil(bytes / 4) + (plainText ? 350 : 1000)));
    limit = 8000;
  } else if (provider === 'cloudflare' && config.model === '@cf/google/gemma-4-26b-a4b-it') {
    limit = 300;
  } else if (provider === 'openrouter' && config.model === 'openrouter/free') {
    limit = 20;
  } else return 0;
  return await bestEffort(() => redis.eval(RESERVE, 2, key, key.replace(':cooldown:', ':minute:'), cost, limit)) || 0;
}

function cooldownMs(error) {
  if (error.status === 429) {
    const header = error.headers?.get?.('retry-after') ?? error.headers?.['retry-after'];
    const delay = Number.isFinite(Number(header)) ? Number(header) * 1000 : Date.parse(header) - Date.now();
    if (delay > 0) return Math.min(Math.ceil(delay), 86_400_000);
    return /per day|daily|\b[tr]pd\b/i.test(error.message || '') ? 900_000 : 60_000;
  }
  if ([401, 402, 403].includes(error.status)) return 60_000;
  return 0;
}

function adaptRequest(provider, request, task) {
  const payload = { ...request };
  if (provider !== 'groq') {
    delete payload.reasoning_effort;
    delete payload.reasoning_format;
  }
  if (provider === 'openrouter') {
    payload.reasoning = { enabled: false };
    // Free vision routing can stall when restricted to schema-capable models.
    // Only the short evidence extractor has a locally validated JSON alternative.
    if (task === 'vision' && payload.response_format?.json_schema?.name === 'izo_visible_evidence') {
      delete payload.response_format;
      payload.messages = request.messages.map(message => message.role !== 'system' ? message : {
        ...message,
        content: message.content + ' Return one JSON object only, no markdown. Use this structure: {"description":"visible scene","objects":[],"visibleText":[],"source":"possible film title","title":"possible character","category":"film","confidence":"medium","limitations":[],"metadata":[{"label":"Character","value":"fictional role"},{"label":"Scene clue","value":"specific evidence"}]}. Use empty strings for unknowns. Never repeat placeholders.',
      });
    } else if (task === 'vision' && payload.response_format?.type === 'json_schema') {
      payload.provider = { ...payload.provider, require_parameters: true };
    }
  }
  if (provider === 'cloudflare') {
    // Keep research's untrusted-data label when combining leading system messages.
    const systems = [];
    for (const message of request.messages) {
      if (message.role !== 'system') break;
      systems.push(message);
    }
    if (systems.length > 1) {
      payload.messages = [
        { role: 'system', content: systems.map(message => message.content).join('\n\n') },
        ...request.messages.slice(systems.length),
      ];
    }
  }
  return payload;
}

export async function createAiCompletion({ task = 'chat', clientFactory, validateChoice, ...request }) {
  if (!['chat', 'vision'].includes(task)) throw new Error(`Unsupported AI task: ${task}`);

  // Chat follow-ups may contain earlier images even when no new file was uploaded.
  const plainText = task === 'chat' && !request.response_format && !request.stream &&
    request.messages?.every(message => typeof message.content === 'string');
  const { redis, deadline = Date.now() + (task === 'vision' ? 110_000 : 53_000) } = providerContext();
  const candidates = [];
  for (const provider of PROVIDERS) {
    if (provider === 'cloudflare' && !plainText) continue;
    const config = getProviderConfig(provider, task);
    if (!config) continue;
    const key = `inflix:ai:v1:cooldown:${provider}:${config.model}`;
    candidates.push({ provider, config, key });
  }
  if (!candidates.length) throw new Error('No AI provider is configured for this task.');

  const shared = redis && await bestEffort(() => redis.mget(...candidates.map(item => item.key)));
  let retryAt = Infinity;
  const available = candidates.filter(({ key, provider }, index) => {
    if (Number(shared?.[index]) > Date.now() || (!clientFactory && cooldowns.get(key) > Date.now())) {
      const until = Number(shared?.[index]) || cooldowns.get(key);
      retryAt = Math.min(retryAt, until > Date.now() ? until : Date.now() + 30_000);
      metric('cooldown_skip', { provider });
      return false;
    }
    return true;
  });
  let hitQuota = false;
  let lastError;
  for (const [index, candidate] of available.entries()) {
    const { provider, config, key } = candidate;
    const wait = await reserve(redis, candidate, request, plainText);
    if (wait > 0) {
      retryAt = Math.min(retryAt, Date.now() + wait);
      metric('budget_skip', { provider, waitMs: wait });
      continue;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw Object.assign(new Error('IZO deadline exceeded'), { status: 504 });
    const timeout = Math.max(1, Math.min(task === 'vision' ? 55_000 : 32_000,
      Math.floor(remaining / (available.length - index))));
    const signal = AbortSignal.timeout(timeout);
    try {
      const client = clientFactory ? clientFactory(provider, config) : getClient(provider, config);
      const payload = { ...adaptRequest(provider, request, task), model: config.model };
      const result = await measureProvider(provider, payload, task, !!lastError || provider !== candidates[0].provider,
        () => client.chat.completions.create(payload, { timeout, signal }));
      const choice = result.choices?.[0];
      if (choice?.message?.refusal || choice?.finish_reason === 'content_filter') {
        throw Object.assign(new Error('Response declined'), { status: 400, declined: true });
      }
      if (!choice?.message?.content?.trim?.()) {
        throw Object.assign(new Error('Empty provider response'), { status: 502 });
      }
      // Validate structured output while another compatible provider can still answer.
      if (validateChoice && !validateChoice(choice)) {
        throw Object.assign(new Error('Incomplete structured response'), {status: 502, code: 'invalid_structure'});
      }
      return result;
    } catch (error) {
      lastError = signal.aborted ? Object.assign(new Error('Provider timeout'), { status: 408 }) : error;
      const incompatible = provider === 'cloudflare' && [400, 404, 413, 422].includes(error.status);
      // A valid prompt may exceed one model's context or per-request TPM ceiling.
      const oversized = plainText && (error.status === 413 ||
        ['context_length_exceeded', 'request_too_large'].includes(error.code));
      if (error.declined || (!incompatible && !oversized && !isRetryableProviderError(lastError))) throw lastError;

      if (lastError.status === 429) hitQuota = true;
      const delay = cooldownMs(lastError);
      if (delay) {
        const until = Date.now() + delay;
        retryAt = Math.min(retryAt, until);
        if (!clientFactory) cooldowns.set(key, until);
        if (redis) await bestEffort(() => redis.set(key, String(until), 'PX', delay));
        metric('cooldown', { provider, delayMs: delay });
      }
    }
  }
  if (!lastError || lastError.status === 429) {
    const retryAfter = Math.max(1, Math.ceil((retryAt - Date.now()) / 1000));
    throw Object.assign(new Error('Provider capacity temporarily unavailable'), { status: 429, retryAfter });
  }
  if (hitQuota) lastError.hitQuota = true;
  throw lastError;
}
