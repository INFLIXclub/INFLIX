import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAiCompletion,
  isRetryableProviderError,
} from '../backend/src/ai/providers.js';

// This suite models the original two-provider installation.
delete process.env.CLOUDFLARE_API_TOKEN;

test('quota exhaustion is eligible for provider fallback', () => {
  assert.equal(isRetryableProviderError({
    status: 429,
    code: 'rate_limit_exceeded',
  }), true);
});

test('temporary provider failures are eligible for fallback', () => {
  assert.equal(isRetryableProviderError({ status: 503 }), true);
  assert.equal(isRetryableProviderError({ status: 408 }), true);
  assert.equal(isRetryableProviderError({ code: 'ETIMEDOUT' }), true);
});

test('invalid requests do not trigger provider fallback', () => {
  assert.equal(isRetryableProviderError({ status: 400 }), false);
  assert.equal(isRetryableProviderError({ status: 413 }), false);
  assert.equal(isRetryableProviderError({ status: 422 }), false);
});

test('unsupported tasks are rejected', async () => {
  await assert.rejects(
    createAiCompletion({ task: 'audio' }),
    /Unsupported AI task/,
  );
});

test('missing provider configuration produces a clear error', async () => {
  const previous = {
    groq: process.env.GROQ_API_KEY,
    openrouter: process.env.OPENROUTER_API_KEY,
  };

  delete process.env.GROQ_API_KEY;
  delete process.env.OPENROUTER_API_KEY;

  try {
    await assert.rejects(
      createAiCompletion({ task: 'chat', messages: [] }),
      /No AI provider is configured/,
    );
  } finally {
    if (previous.groq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previous.groq;

    if (previous.openrouter === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previous.openrouter;
  }
});

test('Groq quota failure automatically falls back to OpenRouter', async () => {
  const previous = {
    groq: process.env.GROQ_API_KEY,
    openrouter: process.env.OPENROUTER_API_KEY,
    model: process.env.OPENROUTER_CHAT_MODEL,
  };

  process.env.GROQ_API_KEY = 'test-groq-key';
  process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
  process.env.OPENROUTER_CHAT_MODEL = 'openrouter/free';

  const attempted = [];

  try {
    const result = await createAiCompletion({
      task: 'chat',
      messages: [{ role: 'user', content: 'Hello' }],
      reasoning_effort: 'medium',
      reasoning_format: 'hidden',
      clientFactory(provider) {
        return {
          chat: {
            completions: {
              async create(request) {
                attempted.push({ provider, request });

                if (provider === 'groq') {
                  throw Object.assign(new Error('Quota exhausted'), {
                    status: 429,
                    code: 'rate_limit_exceeded',
                  });
                }

                return { choices: [{ message: { content: 'Fallback works' } }] };
              },
            },
          },
        };
      },
    });

    assert.deepEqual(attempted.map(item => item.provider), ['groq', 'openrouter']);
    assert.equal(attempted[1].request.model, 'openrouter/free');
    assert.equal('reasoning_effort' in attempted[1].request, false);
    assert.equal('reasoning_format' in attempted[1].request, false);
    assert.deepEqual(attempted[1].request.reasoning, { enabled: false });
    assert.equal(result.choices[0].message.content, 'Fallback works');
  } finally {
    if (previous.groq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previous.groq;

    if (previous.openrouter === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previous.openrouter;

    if (previous.model === undefined) delete process.env.OPENROUTER_CHAT_MODEL;
    else process.env.OPENROUTER_CHAT_MODEL = previous.model;
  }
});

test('vision fallback preserves strict JSON schema requirements', async () => {
  const previous = {
    groq: process.env.GROQ_API_KEY,
    openrouter: process.env.OPENROUTER_API_KEY,
    model: process.env.OPENROUTER_VISION_MODEL,
  };

  process.env.GROQ_API_KEY = 'test-groq-key';
  process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
  process.env.OPENROUTER_VISION_MODEL = 'openrouter/free';

  const attempted = [];
  const schema = {
    type: 'json_schema',
    json_schema: { name: 'test_report', strict: true, schema: { type: 'object' } },
  };

  try {
    await createAiCompletion({
      task: 'vision',
      messages: [{ role: 'user', content: 'Analyze this image' }],
      response_format: schema,
      reasoning_effort: 'medium',
      reasoning_format: 'hidden',
      clientFactory(provider) {
        return {
          chat: {
            completions: {
              async create(request) {
                attempted.push({ provider, request });

                if (provider === 'groq') {
                  throw Object.assign(new Error('Quota exhausted'), {
                    status: 429,
                    code: 'rate_limit_exceeded',
                  });
                }

                return { choices: [{ message: { content: '{}' } }] };
              },
            },
          },
        };
      },
    });

    assert.deepEqual(attempted.map(item => item.provider), ['groq', 'openrouter']);
    assert.deepEqual(attempted[1].request.response_format, schema);
    assert.equal(attempted[1].request.provider.require_parameters, true);
    assert.equal('reasoning_effort' in attempted[1].request, false);
    assert.equal('reasoning_format' in attempted[1].request, false);
    assert.deepEqual(attempted[1].request.reasoning, { enabled: false });
  } finally {
    if (previous.groq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = previous.groq;

    if (previous.openrouter === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previous.openrouter;

    if (previous.model === undefined) delete process.env.OPENROUTER_VISION_MODEL;
    else process.env.OPENROUTER_VISION_MODEL = previous.model;
  }
});
