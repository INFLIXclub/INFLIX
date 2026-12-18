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
