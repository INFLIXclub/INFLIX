import OpenAI from 'openai';

const PROVIDERS = ['groq', 'openrouter'];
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
      timeout: 90_000,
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

export async function createAiCompletion({ task = 'chat', clientFactory, ...request }) {
  if (!['chat', 'vision'].includes(task)) {
    throw new Error(`Unsupported AI task: ${task}`);
  }

  let lastError;

  for (const provider of PROVIDERS) {
    const config = getProviderConfig(provider, task);
    if (!config) continue;

    try {
      const providerRequest = { ...request };

      if (provider === 'openrouter') {
        delete providerRequest.reasoning_effort;
        delete providerRequest.reasoning_format;
        providerRequest.reasoning = { enabled: false };

        if (task === 'vision' && providerRequest.response_format?.type === 'json_schema') {
          providerRequest.provider = {
            ...providerRequest.provider,
            require_parameters: true,
          };
        }
      }

      const client = clientFactory ? clientFactory(provider, config) : getClient(provider, config);
      return await client.chat.completions.create({
        ...providerRequest,
        model: config.model,
      });
    } catch (error) {
      lastError = error;

      if (!isRetryableProviderError(error)) {
        throw error;
      }

      console.error(
        `INFLIX AI ${task} provider ${provider} failed; checking fallback.`,
        { status: error.status, code: error.code },
      );
    }
  }

  if (lastError) throw lastError;

  throw new Error('No AI provider is configured for this task.');
}
