import { metric, throwIfCancelled } from './telemetry.js';

export async function collectCompletionStream(
  stream,
  { signal, onDelta, onFirstToken } = {},
) {
  let content = '';
  let model;
  let usage;
  let finishReason;
  let firstTokenAt = null;
  const startedAt = Date.now();

  for await (const chunk of stream) {
    throwIfCancelled();
    signal?.throwIfAborted();

    if (chunk.error) {
      throw Object.assign(
        new Error('Provider stream failed'),
        { status: 502 },
      );
    }

    if (chunk.model) model = chunk.model;
    // Support standard and Groq-specific streaming usage metadata.
    const reportedUsage = chunk.usage ?? chunk.x_groq?.usage;

    if (reportedUsage && typeof reportedUsage === 'object') {
      usage = reportedUsage;
    }

    const choice = chunk.choices?.[0];

    if (!choice) continue;

    if (
      choice.delta?.refusal ||
      choice.finish_reason === 'content_filter'
    ) {
      throw Object.assign(
        new Error('Response declined'),
        { status: 400, declined: true },
      );
    }

    if (choice.finish_reason) {
      finishReason = choice.finish_reason;
    }

    // Only stream visible answer content.
    // Never expose reasoning or internal provider fields.
    const delta = choice.delta?.content;

    if (typeof delta !== 'string' || !delta) continue;

    if (firstTokenAt === null && delta.trim()) {
      firstTokenAt = Date.now();
      onFirstToken?.();

      metric('first_token', {
        durationMs: firstTokenAt - startedAt,
      });
    }

    content += delta;

    if (onDelta) await onDelta(delta);
  }

  throwIfCancelled();
  signal?.throwIfAborted();

  if (!content.trim()) {
    throw Object.assign(
      new Error('Empty provider stream'),
      { status: 502 },
    );
  }

  if (finishReason === 'length') {
    throw Object.assign(
      new Error('Provider reached its completion token limit'),
      { status: 502, code: 'completion_truncated' },
    );
  }

  if (finishReason !== 'stop') {
    throw Object.assign(
      new Error('Incomplete provider stream'),
      { status: 502, code: 'incomplete_stream' },
    );
  }

  return {
    model,
    usage,
    choices: [{
      index: 0,
      finish_reason: finishReason,
      message: {
        role: 'assistant',
        content,
      },
    }],
  };
}
