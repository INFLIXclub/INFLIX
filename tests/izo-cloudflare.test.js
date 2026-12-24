import test from 'node:test';
import assert from 'node:assert/strict';
import Redis from 'ioredis-mock';
import OpenAI from 'openai';
import { createAiCompletion } from '../backend/src/ai/providers.js';
import { chatInstructions } from '../backend/src/ai/chat.js';
import { selectChatHistory } from '../backend/src/ai/memory.js';
import { traceTurn } from '../backend/src/ai/telemetry.js';
import { aiHandler } from '../backend/src/ai/routes.js';
import { createAiSessionStore } from '../backend/src/ai/sessions.js';

Object.assign(process.env, {
  GROQ_API_KEY: 'mock', OPENROUTER_API_KEY: 'mock',
  CLOUDFLARE_API_TOKEN: 'mock', CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
  CLOUDFLARE_CHAT_MODEL: '@cf/google/gemma-4-26b-a4b-it',
});
delete process.env.TAVILY_API_KEY;
const messages = [{ role: 'user', content: 'Explain astronomy' }];
const answer = { choices: [{ message: { content: 'OK' } }] };
const failure = status => Object.assign(new Error('mock'), { status });
function simulate(callback, request = {}) {
  return createAiCompletion({
    messages, ...request,
    clientFactory(provider, config) {
      return { chat: { completions: { create: (body, options) => callback(provider, body, options, config) } } };
    },
  });
}

test('Groq first, then Cloudflare text with research and finally OpenRouter', async () => {
  const seen = [];
  const research = [{ role: 'system', content: 'IZO' }, { role: 'system', content: 'evidence' }, ...messages];
  await simulate((provider, body, options, config) => {
    seen.push(provider);
    assert.ok(options.timeout > 0 && options.timeout <= 32000);
    assert.ok(options.signal instanceof AbortSignal);
    if (provider === 'groq') {
      assert.equal(body.reasoning_format, 'hidden');
      throw failure(429);
    }
    if (provider === 'cloudflare') {
      assert.equal(config.baseURL, 'https://api.cloudflare.com/client/v4/accounts/' + 'a'.repeat(32) + '/ai/v1');
      assert.equal(body.model, '@cf/google/gemma-4-26b-a4b-it');
      assert.equal(body.messages[0].content, 'IZO\n\nevidence');
      assert.ok(!('reasoning_format' in body || 'reasoning_effort' in body));
      throw failure(422);
    }
    assert.deepEqual(body.messages, research);
    assert.equal(body.reasoning.enabled, false);
    return answer;
  }, { messages: research, reasoning_format: 'hidden', reasoning_effort: 'medium' });
  assert.deepEqual(seen, ['groq', 'cloudflare', 'openrouter']);
});

test('Cloudflare handles failed or empty Groq results, and missing configuration is skipped', async () => {
  const seen = [];
  const run = () => simulate(provider => {
    seen.push(provider);
    return provider === 'groq' ? { choices: [] } : answer;
  });
  await run();
  delete process.env.CLOUDFLARE_API_TOKEN;
  try { await run(); } finally { process.env.CLOUDFLARE_API_TOKEN = 'mock'; }
  assert.deepEqual(seen, ['groq', 'cloudflare', 'groq', 'openrouter']);
});

test('image follow-ups, vision and schema requests stay on their original routes', async () => {
  for (const request of [
    { task: 'vision', response_format: { type: 'json_schema' } },
    { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'mock' } }] }] },
    { response_format: { type: 'json_object' } },
  ]) {
    const seen = [];
    await simulate(provider => {
      seen.push(provider);
      if (provider === 'groq') throw failure(503);
      return answer;
    }, request);
    assert.deepEqual(seen, ['groq', 'openrouter']);
  }
});

test('shared quota cooldown expires and a failed Redis lookup does not block service', async t => {
  t.mock.method(console, 'info', () => {});
  const redis = new Redis();
  const seen = [];
  const run = store => traceTurn({ aiProviderRedis: store }, { setHeader() {} }, () =>
    simulate(provider => {
      seen.push(provider);
      if (seen.length === 1) throw Object.assign(failure(429), { headers: { 'retry-after': '12' } });
      return answer;
    }));
  await run(redis);
  await run(redis);
  const keys = await redis.keys('inflix:ai:v1:cooldown:groq:*');
  assert.equal(keys.length, 1);
  const ttl = await redis.pttl(keys[0]);
  assert.ok(ttl > 0 && ttl <= 12000);
  await redis.del(keys[0]);
  await run(redis);
  await run({ mget() { throw Error('unavailable'); } });
  assert.deepEqual(seen, ['groq', 'cloudflare', 'cloudflare', 'groq', 'groq']);
});

test('older preferences, newest turn and IZO identity survive prompt selection', () => {
  const history = Array.from({ length: 50 }, (_, index) => [
    { role: 'user', content: index ? 'Topic ' + index : 'Remember my favorite gemstone is opal' },
    { role: 'assistant', content: 'Response ' + index + ' abc'.repeat(240) },
  ]).flat();
  const selected = selectChatHistory(history, 'My favorite gemstone?');
  assert.deepEqual(selected.slice(0, 2), history.slice(0, 2));
  assert.deepEqual(selected.at(-1), history.at(-1));
  assert.ok(selected.length < history.length / 2);
  assert.equal(history.length, 100);
  const ordinary = chatInstructions('Recommend a film', history, false);
  assert.match(ordinary, /Your name is IZO/);
  assert.match(ordinary, /Subash Boina/);
  assert.match(ordinary, /cinematic Western/);
  assert.match(chatInstructions('Tell me about INFLIX', [], false), /PRODUCT KNOWLEDGE/);
  assert.ok(ordinary.length < 8000);
});

test('50 consecutive turns per mode through the handler with Groq unavailable', async t => {
  const redis = new Redis();
  const aiSessions = createAiSessionStore(redis);
  const id = crypto.randomUUID();
  const roomCode = 'ABC234';
  const counts = { groq: 0, cloudflare: 0 };
  let peak = 0;
  t.mock.method(console, 'info', () => {});
  t.mock.method(OpenAI.Chat.Completions.prototype, 'create', async function (payload) {
    if (this._client.baseURL.includes('groq')) {
      counts.groq++;
      throw failure(429);
    }
    assert.ok(this._client.baseURL.includes('api.cloudflare.com'));
    counts.cloudflare++;
    peak = Math.max(peak, payload.messages.reduce((n, message) => n + message.content.length, 0));
    return { choices: [{ message: { content: 'Example answer. '.repeat(60) } }] };
  });
  for (const mode of ['private', 'shared']) {
    for (let i = 1; i <= 50; i++) {
      const req = { aiSessions, aiProviderRedis: redis, aiRoomCode: roomCode, aiParticipant: { id, name: 'Test' },
        aiWithSessionLock: callback => aiSessions.withSessionLock({ roomCode, mode }, callback),
        body: { mode, requestId: crypto.randomUUID(), question: 'Explain addition ' + i } };
      const res = { setHeader() {}, status(code) { this.statusCode = code; return this; }, json(data) { this.data = data; } };
      await aiHandler(req, res);
      assert.equal(res.statusCode ?? 200, 200);
      assert.equal(res.data.session.messages.length, i * 2);
    }
  }
  assert.deepEqual(counts, { groq: 1, cloudflare: 100 });
  assert.ok(peak < 21000);
  t.diagnostic('Peak input characters: ' + peak);
});

test('text size rejection and timeout can recover, but a refusal stops routing', async () => {
  const seen = [];
  await simulate(provider => {
    seen.push(provider);
    if (provider === 'groq') throw failure(413);
    if (provider === 'cloudflare') throw Object.assign(Error('timeout'), { name: 'APIConnectionTimeoutError' });
    return answer;
  });
  assert.deepEqual(seen, ['groq', 'cloudflare', 'openrouter']);
  await assert.rejects(simulate(provider => {
    assert.equal(provider, 'groq');
    return { choices: [{ finish_reason: 'content_filter' }] };
  }), /declined/);
});

test('exhausted providers return a retryable limit without a fresh request storm', async t => {
  t.mock.method(console, 'info', () => {});
  const aiProviderRedis = new Redis({ port: 6390 });
  const attempted = [];
  const run = () => traceTurn({ aiProviderRedis }, { setHeader() {} }, () =>
    simulate(provider => {
      attempted.push(provider);
      throw failure(429);
    }));
  await assert.rejects(run(), { status: 429 });
  await assert.rejects(run(), { status: 429 });
  assert.deepEqual(attempted, ['groq', 'cloudflare', 'openrouter']);
});

test('concurrent requests reserve free-tier capacity before provider calls', async t => {
  t.mock.method(console, 'info', () => {});
  const aiProviderRedis = new Redis({ port: 6392 });
  const calls = { groq: 0, cloudflare: 0, openrouter: 0 };
  const run = () => traceTurn({ aiProviderRedis }, { setHeader() {} }, () =>
    simulate(provider => {
      calls[provider]++;
      return answer;
    }));
  await Promise.all(Array.from({ length: 24 }, run));
  assert.deepEqual(calls, { groq: 10, cloudflare: 14, openrouter: 0 });
  const keys = await aiProviderRedis.keys('inflix:ai:v1:minute:*');
  assert.equal(keys.length, 2);
  for (const key of keys) assert.ok(await aiProviderRedis.pttl(key) > 0);
});

test('image fallback retains a confirmed quota hit without mislabeling a plain timeout', async () => {
  await assert.rejects(simulate(provider => {
    throw failure(provider === 'groq' ? 429 : 408);
  }, { task: 'vision' }), { status: 408, hitQuota: true });
  await assert.rejects(simulate(() => { throw failure(408); }, { task: 'vision' }),
    error => error.status === 408 && !error.hitQuota);
});

test('capacity estimates include the requested completion budget', async () => {
  const { estimateRequestTokens } = await import('../backend/src/ai/providers.js');

  const small = estimateRequestTokens({
    messages,
    max_completion_tokens: 512,
  });

  const large = estimateRequestTokens({
    messages,
    max_completion_tokens: 4096,
  });

  assert.equal(small.output, 512);
  assert.equal(large.output, 4096);
  assert.ok(large.total > small.total);
});

test('oversized capacity estimates are not silently capped', async () => {
  const { estimateRequestTokens } = await import('../backend/src/ai/providers.js');

  const estimate = estimateRequestTokens({
    messages: [{ role: 'user', content: 'a'.repeat(40000) }],
    max_completion_tokens: 4096,
  });

  assert.ok(estimate.total > 8000);
});

test('oversized Groq requests proceed to a compatible fallback', async t => {
  t.mock.method(console, 'info', () => {});

  const redis = new Redis({ port: 6393 });
  const attempted = [];

  await traceTurn({ aiProviderRedis: redis }, { setHeader() {} }, () =>
    simulate(provider => {
      attempted.push(provider);
      return answer;
    }, {
      messages: [{ role: 'user', content: 'a'.repeat(40000) }],
      max_completion_tokens: 4096,
    }));

  assert.deepEqual(attempted, ['cloudflare']);
});

test('atomic capacity admission tracks request counts with expiration', async t => {
  t.mock.method(console, 'info', () => {});

  const redis = new Redis({ port: 6394 });

  const run = () => traceTurn(
    { aiProviderRedis: redis },
    { setHeader() {} },
    () => simulate(() => answer),
  );

  await Promise.all(Array.from({ length: 5 }, run));

  const keys = await redis.keys('inflix:ai:v1:requests:groq:*');

  assert.equal(keys.length, 1);
  assert.equal(Number(await redis.get(keys[0])), 5);
  assert.ok(await redis.pttl(keys[0]) > 0);
});

test('provider timeouts adapt to inference complexity', async () => {
  const { selectProviderTimeouts } = await import('../backend/src/ai/providers.js');

  const casual = selectProviderTimeouts({
    max_completion_tokens: 512,
  }, true);

  const complex = selectProviderTimeouts({
    max_completion_tokens: 4096,
  }, true);

  assert.equal(casual.groq, 5000);
  assert.equal(casual.total, 24000);
  assert.equal(complex.groq, 18000);
  assert.equal(complex.total, 53000);
  assert.ok(complex.cloudflare > casual.cloudflare);
});

test('multimodal requests preserve existing timeout behavior', async () => {
  const { selectProviderTimeouts } = await import('../backend/src/ai/providers.js');

  assert.equal(selectProviderTimeouts({
    max_completion_tokens: 2500,
  }, false), null);
});

test('casual requests use bounded provider fallback timeouts', async () => {
  const attempted = [];

  await simulate((provider, body, options) => {
    attempted.push(provider);

    const limits = {
      groq: 5000,
      cloudflare: 8000,
      openrouter: 10000,
    };

    assert.ok(options.timeout > 0);
    assert.ok(options.timeout <= limits[provider]);

    if (provider !== 'openrouter') throw failure(408);

    return answer;
  }, {
    max_completion_tokens: 512,
  });

  assert.deepEqual(attempted, [
    'groq', 'cloudflare', 'openrouter',
  ]);
});

test('provider HTTP timeout statuses are classified correctly', async () => {
  const { failureKind } = await import('../backend/src/ai/telemetry.js');

  assert.equal(failureKind({ status: 408 }), 'timeout');
  assert.equal(failureKind({ status: 504 }), 'timeout');
});

test('client cancellation aborts inference without provider fallback', async t => {
  t.mock.method(console, 'info', () => {});

  const { EventEmitter } = await import('node:events');

  const req = new EventEmitter();
  const res = new EventEmitter();
  res.setHeader = () => {};

  const attempted = [];

  await assert.rejects(
    traceTurn(req, res, () =>
      simulate(async (provider, body, options) => {
        attempted.push(provider);

        const pending = new Promise((resolve, reject) => {
          options.signal.addEventListener('abort', () => {
            reject(new Error('Aborted'));
          }, { once: true });
        });

        res.emit('close');

        assert.equal(options.signal.aborted, true);
        return pending;
      })
    ),
    { status: 499, code: 'request_cancelled' },
  );

  assert.deepEqual(attempted, ['groq']);
  assert.equal(res.listenerCount('close'), 0);
  assert.equal(req.listenerCount('aborted'), 0);
});

test('already disconnected clients never start provider inference', async t => {
  t.mock.method(console, 'info', () => {});

  let calls = 0;

  await assert.rejects(
    traceTurn(
      { aborted: true },
      { setHeader() {} },
      () => simulate(() => {
        calls++;
        return answer;
      }),
    ),
    { status: 499 },
  );

  assert.equal(calls, 0);
});

async function* mockCompletionStream(parts) {
  for (const content of parts) {
    yield {
      choices: [{ delta: { content } }],
    };
  }

  yield {
    choices: [{ delta: {}, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: 100,
      completion_tokens: 20,
    },
  };
}

test('provider streams deliver real incremental content', async () => {
  const received = [];

  const result = await simulate((provider, body) => {
    assert.equal(provider, 'groq');
    assert.equal(body.stream, true);

    return mockCompletionStream(['Hey', ', ', 'what’s up?']);
  }, {
    onDelta: delta => received.push(delta),
  });

  assert.deepEqual(received, ['Hey', ', ', 'what’s up?']);
  assert.equal(
    result.choices[0].message.content,
    'Hey, what’s up?',
  );
  assert.equal(result.usage.completion_tokens, 20);
});

test('streaming fallback retains Cloudflare and OpenRouter', async () => {
  const attempted = [];
  const received = [];

  await simulate((provider, body) => {
    attempted.push(provider);
    assert.equal(body.stream, true);

    if (provider !== 'openrouter') throw failure(503);

    return mockCompletionStream(['Backup', ' ready.']);
  }, {
    onDelta: delta => received.push(delta),
  });

  assert.deepEqual(attempted, [
    'groq', 'cloudflare', 'openrouter',
  ]);

  assert.equal(received.join(''), 'Backup ready.');
});

test('interrupted visible streams never mix provider answers', async () => {
  const attempted = [];
  const received = [];

  await assert.rejects(
    simulate(provider => {
      attempted.push(provider);

      return (async function* () {
        yield {
          choices: [{ delta: { content: 'Partial answer' } }],
        };

        throw failure(503);
      })();
    }, {
      onDelta: delta => received.push(delta),
    }),
    { partialStream: true },
  );

  assert.deepEqual(attempted, ['groq']);
  assert.deepEqual(received, ['Partial answer']);
});

test('streaming never emits hidden reasoning fields', async () => {
  const received = [];

  await simulate(() => (async function* () {
    yield {
      choices: [{
        delta: {
          reasoning: 'private reasoning',
          reasoning_content: 'private reasoning',
        },
      }],
    };

    yield* mockCompletionStream(['Visible answer']);
  })(), {
    onDelta: delta => received.push(delta),
  });

  assert.deepEqual(received, ['Visible answer']);
});

test('incomplete streams are rejected', async () => {
  await assert.rejects(
    simulate(() => (async function* () {
      yield {
        choices: [{ delta: { content: 'Incomplete' } }],
      };
    })(), {
      onDelta() {},
    }),
    { code: 'incomplete_stream', partialStream: true },
  );
});

test('first-token callback fires once and ignores hidden reasoning', async () => {
  const { collectCompletionStream } =
    await import('../backend/src/ai/streaming.js');

  let firstTokens = 0;
  const received = [];

  await collectCompletionStream((async function* () {
    yield {
      choices: [{
        delta: { reasoning_content: 'hidden' },
      }],
    };

    assert.equal(firstTokens, 0);

    yield { choices: [{ delta: { content: 'Hello' } }] };

    assert.equal(firstTokens, 1);

    yield { choices: [{ delta: { content: ' there.' } }] };
    yield { choices: [{ delta: {}, finish_reason: 'stop' }] };
  })(), {
    onFirstToken: () => firstTokens++,
    onDelta: delta => received.push(delta),
  });

  assert.equal(firstTokens, 1);
  assert.equal(received.join(''), 'Hello there.');
});


test('token-truncated visible streams are rejected without provider mixing', async () => {
  const attempted = [];
  const received = [];

  await assert.rejects(
    simulate(provider => {
      attempted.push(provider);

      return (async function* () {
        yield {
          choices: [{ delta: { content: 'Unfinished recommendation' } }],
        };
        yield {
          choices: [{ delta: {}, finish_reason: 'length' }],
        };
      })();
    }, {
      onDelta: delta => received.push(delta),
    }),
    { code: 'completion_truncated', partialStream: true },
  );

  assert.deepEqual(attempted, ['groq']);
  assert.deepEqual(received, ['Unfinished recommendation']);
});

test('token exhaustion before visible content allows streaming fallback', async () => {
  const attempted = [];
  const received = [];

  await simulate(provider => {
    attempted.push(provider);

    if (provider === 'groq') {
      return (async function* () {
        yield {
          choices: [{ delta: { reasoning_content: 'hidden' } }],
        };
        yield {
          choices: [{ delta: {}, finish_reason: 'length' }],
        };
      })();
    }

    return mockCompletionStream(['Complete fallback answer.']);
  }, {
    onDelta: delta => received.push(delta),
  });

  assert.deepEqual(attempted, ['groq', 'cloudflare']);
  assert.equal(received.join(''), 'Complete fallback answer.');
});

test('non-streaming truncated answers trigger provider fallback', async () => {
  const attempted = [];

  const result = await simulate(provider => {
    attempted.push(provider);

    if (provider === 'groq') {
      return {
        choices: [{
          finish_reason: 'length',
          message: { content: 'Incomplete answer' },
        }],
      };
    }

    return {
      choices: [{
        finish_reason: 'stop',
        message: { content: 'Complete answer.' },
      }],
    };
  });

  assert.deepEqual(attempted, ['groq', 'cloudflare']);
  assert.equal(result.choices[0].message.content, 'Complete answer.');
});

test('all truncated providers fail instead of returning partial answers', async () => {
  const attempted = [];

  await assert.rejects(
    simulate(provider => {
      attempted.push(provider);

      return {
        choices: [{
          finish_reason: 'length',
          message: { content: 'Unfinished answer' },
        }],
      };
    }),
    { code: 'completion_truncated' },
  );

  assert.deepEqual(attempted, ['groq', 'cloudflare', 'openrouter']);
});

test('truncated structured vision responses cannot pass validation', async () => {
  const attempted = [];

  const result = await simulate(provider => {
    attempted.push(provider);

    return {
      choices: [{
        finish_reason: provider === 'groq' ? 'length' : 'stop',
        message: { content: '{"valid":true}' },
      }],
    };
  }, {
    task: 'vision',
    response_format: { type: 'json_object' },
    validateChoice: choice =>
      JSON.parse(choice.message.content).valid === true,
  });

  assert.deepEqual(attempted, ['groq', 'openrouter']);
  assert.equal(result.choices[0].finish_reason, 'stop');
});

test('buffered identity text permits fallback before frontend delivery', async () => {
  const { createIdentityStreamGuard } =
    await import('../backend/src/ai/chat.js');

  const attempted = [];
  const received = [];

  const guard = createIdentityStreamGuard(
    delta => received.push(delta),
  );

  const result = await simulate(provider => {
    attempted.push(provider);

    if (provider === 'groq') {
      return (async function* () {
        yield {
          choices: [{
            delta: { content: 'Abandoned unfinished answer' },
          }],
        };

        throw failure(503);
      })();
    }

    return mockCompletionStream(['Complete fallback answer.']);
  }, {
    onDelta: delta => guard.push(delta),
    onStreamAttempt: () => guard.reset(),
  });

  await guard.finish();

  assert.deepEqual(attempted, ['groq', 'cloudflare']);
  assert.equal(received.join(''), 'Complete fallback answer.');
  assert.equal(
    result.choices[0].message.content,
    'Complete fallback answer.',
  );
});

test('identity-validated visible content prevents provider mixing', async () => {
  const { createIdentityStreamGuard } =
    await import('../backend/src/ai/chat.js');

  const attempted = [];
  const received = [];

  const guard = createIdentityStreamGuard(
    delta => received.push(delta),
  );

  await assert.rejects(
    simulate(provider => {
      attempted.push(provider);

      return (async function* () {
        yield {
          choices: [{
            delta: { content: 'A visible sentence. ' },
          }],
        };

        throw failure(503);
      })();
    }, {
      onDelta: delta => guard.push(delta),
      onStreamAttempt: () => guard.reset(),
    }),
    { partialStream: true },
  );

  assert.deepEqual(attempted, ['groq']);
  assert.equal(received.join(''), 'A visible sentence. ');
});

test('buffered truncated responses permit clean provider fallback', async () => {
  const { createIdentityStreamGuard } =
    await import('../backend/src/ai/chat.js');

  const attempted = [];
  const received = [];

  const guard = createIdentityStreamGuard(
    delta => received.push(delta),
  );

  await simulate(provider => {
    attempted.push(provider);

    if (provider === 'groq') {
      return (async function* () {
        yield {
          choices: [{
            delta: { content: 'An unfinished recommendation' },
          }],
        };

        yield {
          choices: [{
            delta: {},
            finish_reason: 'length',
          }],
        };
      })();
    }

    return mockCompletionStream(['A complete recommendation.']);
  }, {
    onDelta: delta => guard.push(delta),
    onStreamAttempt: () => guard.reset(),
  });

  await guard.finish();

  assert.deepEqual(attempted, ['groq', 'cloudflare']);
  assert.equal(received.join(''), 'A complete recommendation.');
});

test('failed provider identity contamination is cleared before fallback', async () => {
  const { createIdentityStreamGuard } =
    await import('../backend/src/ai/chat.js');

  const attempted = [];
  const received = [];

  const guard = createIdentityStreamGuard(
    delta => received.push(delta),
  );

  await simulate(provider => {
    attempted.push(provider);

    if (provider === 'groq') {
      return (async function* () {
        yield {
          choices: [{
            delta: { content: 'I am ChatGPT.' },
          }],
        };

        throw failure(503);
      })();
    }

    return mockCompletionStream(['IZO is here.']);
  }, {
    onDelta: delta => guard.push(delta),
    onStreamAttempt: () => guard.reset(),
  });

  await guard.finish();

  assert.deepEqual(attempted, ['groq', 'cloudflare']);
  assert.equal(received.join(''), 'IZO is here.');
  assert.doesNotMatch(received.join(''), /ChatGPT/);
});

test('timed-out Cloudflare is temporarily skipped across requests', async t => {
  t.mock.method(console, 'info', () => {});

  const redis = new Redis();
  await redis.flushall();
  const seen = [];

  const run = () => traceTurn(
    { aiProviderRedis: redis },
    { setHeader() {} },
    () => simulate(provider => {
      seen.push(provider);

      if (provider === 'groq') {
        throw Object.assign(failure(429), {
          headers: { 'retry-after': '60' },
        });
      }

      if (provider === 'cloudflare') {
        throw failure(408);
      }

      return answer;
    }),
  );

  await run();
  await run();

  assert.deepEqual(seen, [
    'groq', 'cloudflare', 'openrouter',
    'openrouter',
  ]);

  const keys = await redis.keys(
    'inflix:ai:v1:cooldown:cloudflare:*',
  );

  assert.equal(keys.length, 1);

  const ttl = await redis.pttl(keys[0]);
  assert.ok(ttl > 0 && ttl <= 30000);

  await redis.del(keys[0]);

  await run();

  assert.deepEqual(seen.slice(-2), [
    'cloudflare', 'openrouter',
  ]);
});

test('Cloudflare gateway timeouts activate a temporary cooldown', async t => {
  t.mock.method(console, 'info', () => {});

  const redis = new Redis();
  await redis.flushall();

  await traceTurn(
    { aiProviderRedis: redis },
    { setHeader() {} },
    () => simulate(provider => {
      if (provider === 'groq') throw failure(429);
      if (provider === 'cloudflare') throw failure(504);
      return answer;
    }),
  );

  const keys = await redis.keys(
    'inflix:ai:v1:cooldown:cloudflare:*',
  );

  assert.equal(keys.length, 1);

  const ttl = await redis.pttl(keys[0]);
  assert.ok(ttl > 0 && ttl <= 30000);
});

test('stream collector preserves usage-only terminal chunks', async () => {
  const { collectCompletionStream } = await import(
    '../backend/src/ai/streaming.js'
  );

  async function* stream() {
    yield {
      choices: [{ delta: { content: 'Hello.' } }],
    };

    yield {
      choices: [{ delta: {}, finish_reason: 'stop' }],
    };

    yield {
      choices: [],
      usage: {
        prompt_tokens: 400,
        completion_tokens: 30,
        total_tokens: 430,
      },
    };
  }

  const result = await collectCompletionStream(stream());

  assert.equal(result.choices[0].message.content, 'Hello.');
  assert.equal(result.usage.prompt_tokens, 400);
  assert.equal(result.usage.completion_tokens, 30);
  assert.equal(result.usage.total_tokens, 430);
});

test('stream collector supports Groq x_groq usage metadata', async () => {
  const { collectCompletionStream } = await import(
    '../backend/src/ai/streaming.js'
  );

  async function* stream() {
    yield {
      choices: [{ delta: { content: 'Hello.' } }],
    };

    yield {
      choices: [{ delta: {}, finish_reason: 'stop' }],
      x_groq: {
        usage: {
          prompt_tokens: 400,
          completion_tokens: 30,
          total_tokens: 430,
        },
      },
    };
  }

  const result = await collectCompletionStream(stream());

  assert.equal(result.choices[0].message.content, 'Hello.');
  assert.equal(result.usage?.prompt_tokens, 400);
  assert.equal(result.usage?.completion_tokens, 30);
  assert.equal(result.usage?.total_tokens, 430);
});
