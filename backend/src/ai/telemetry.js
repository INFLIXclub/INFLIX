import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

const turns = new AsyncLocalStorage();
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

export function failureKind(error) {
  if (error?.status === 429 || error?.code === 'rate_limit_exceeded') {
    const message = String(error.message || '');
    for (const [unit, pattern] of [
      ['tpm', /tokens per minute|\btpm\b/i], ['tpd', /tokens per day|\btpd\b/i],
      ['rpm', /requests per minute|\brpm\b/i], ['rpd', /requests per day|\brpd\b/i],
    ]) if (pattern.test(message)) return unit;
    return 'rate_limit';
  }
  if (error?.name === 'APIUserAbortError' || error?.name === 'APIConnectionTimeoutError' || error?.code === 'ETIMEDOUT') return 'timeout';
  return ({ 401: 'unauthorized', 402: 'credits', 403: 'forbidden',
    408: 'timeout', 504: 'timeout', 409: 'conflict',
    413: 'size', 400: 'invalid', 422: 'parameters' })[error?.status] || 'other';
}

// Only emit operational fields. Never serialize request bodies, SDK errors or headers.
export function metric(event, fields) {
  const turn = turns.getStore();
  if (turn) console.info(JSON.stringify({ service: 'izo', event, requestId: turn.id, mode: turn.mode, ...fields }));
}

export function providerContext() {
  const turn = turns.getStore();
  return {
    redis: turn?.redis,
    deadline: turn?.deadline,
    signal: turn?.signal,
  };
}

export function throwIfCancelled() {
  const signal = turns.getStore()?.signal;

  if (signal?.aborted) {
    throw Object.assign(new Error('IZO request cancelled'), {
      status: 499,
      code: 'request_cancelled',
    });
  }
}

export function traceTurn(req, res, handler) {
  const id = randomUUID();
  const mode = req.body?.mode === 'shared' ? 'shared' : 'private';
  res.setHeader('X-IZO-Request-Id', id);
  // Leave time for persistence and the HTTP response before the UI deadline.
  const deadline = Date.now() + (req.file ? 110_000 : 53_000);
  const controller = new AbortController();

  const cancel = () => {
    if (!controller.signal.aborted) {
      controller.abort();
    }
  };

  const onClose = () => {
    if (!res.writableFinished) cancel();
  };

  req.once?.('aborted', cancel);
  res.once?.('close', onClose);

  if (req.aborted || res.destroyed) cancel();

  return turns.run({
    id, mode, attempts: 0, deadline,
    redis: req.aiProviderRedis,
    signal: controller.signal,
  }, async () => {
    const start = Date.now();
    try {
      return await handler(req, res);
    } finally {
      req.removeListener?.('aborted', cancel);
      res.removeListener?.('close', onClose);

      metric('turn', {
        durationMs: Date.now() - start,
        status: res.statusCode,
        attempts: turns.getStore().attempts,
        cancelled: controller.signal.aborted,
      });
    }
  });
}

export async function measureResearch(operation) {
  const start = Date.now();
  try {
    return await operation();
  } finally {
    metric('research', { durationMs: Date.now() - start });
  }
}

export async function measureProvider(provider, request, task, fallback, operation) {
  const turn = turns.getStore();
  if (!turn) return operation();
  const attempt = ++turn.attempts;
  let textChars = 0;
  let images = 0;
  for (const { content } of request.messages || []) {
    if (typeof content === 'string') textChars += content.length;
    else if (Array.isArray(content)) for (const part of content) {
      if (part.type === 'image_url') images++;
      if (part.type === 'text') textChars += part.text.length;
    }
  }
  const start = Date.now();
  const fields = { provider, model: request.model, task, attempt, fallback, images, textChars,
    estimatedTextTokens: Math.ceil(textChars / 4),
    completionBudget: count(request.max_completion_tokens ?? request.max_tokens),
    reasoningEffort: ['none', 'low', 'medium', 'high'].includes(request.reasoning_effort)
      ? request.reasoning_effort : null };
  metric('attempt', fields);
  try {
    const call = operation();
    const { data: result, response } = typeof call.withResponse === 'function'
      ? await call.withResponse() : { data: await call };
    const usage = result.usage;
    metric('completion', { ...fields, durationMs: Date.now() - start,
      status: count(response?.status),
      resolvedModel: typeof result.model === 'string' && /^[@a-z0-9_.:/-]{1,128}$/i.test(result.model)
        ? result.model : null,
      outcome: result.choices?.[0]?.message?.content?.trim?.() ? 'received' : 'empty',
      inputTokens: count(usage?.prompt_tokens), outputTokens: count(usage?.completion_tokens),
      reasoningTokens: count(usage?.completion_tokens_details?.reasoning_tokens) });
    return result;
  } catch (error) {
    metric('completion', { ...fields, durationMs: Date.now() - start, outcome: 'failed',
      status: count(error.status), reason: failureKind(error) });
    throw error;
  }
}
