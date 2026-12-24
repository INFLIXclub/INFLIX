import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis-mock';
import { aiHandler, aiSessionHandler } from '../backend/src/ai/routes.js';
import { createAiSessionStore } from '../backend/src/ai/sessions.js';
import { measureProvider, traceTurn } from '../backend/src/ai/telemetry.js';

function response() {
  return {
    statusCode: 200,
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return body; },
  };
}

test('retries are serialized, scoped to the sender and mode, and never matched by text', async t => {
  const logs = [];
  t.mock.method(console, 'info', line => logs.push(JSON.parse(line)));
  const redis = new Redis();
  const aiSessions = createAiSessionStore(redis);
  const roomCode = 'ABC234';
  const alice = randomUUID();
  const bob = randomUUID();
  const requestId = randomUUID();
  async function send(mode, id, key = requestId) {
    const res = response();
    await aiHandler({
      aiRoomCode: roomCode, aiParticipant: { id, name: 'PrivateName' }, aiSessions,
      aiWithSessionLock: callback => aiSessions.withSessionLock({ roomCode, mode }, callback),
      aiChatWithInflix: async () => 'Hello from IZO.',
      body: { mode, requestId: key, question: 'hello' },
    }, res);
    assert.equal(res.statusCode, 200);
    return res.body.session.messages;
  }
  for (const mode of ['private', 'shared']) {
    const results = await Promise.all([send(mode, alice), send(mode, alice)]);
    assert.deepEqual(results[0], results[1]);
    assert.equal(results[0].length, 2);
    assert.equal(results[0][0].requestId, requestId);
    assert.equal(results[0][1].requestId, requestId);
    assert.equal((await send(mode, alice, randomUUID())).length, 4);
    const other = await send(mode, bob);
    assert.equal(other.at(-2).authorParticipantId, bob);
    if (mode === 'private') assert.equal(other.length, 2);
  }
  assert.equal(logs.filter(row => row.event === 'replay').length, 2);
  for (const value of [alice, bob, requestId, roomCode, 'PrivateName', 'hello']) {
    assert.ok(!JSON.stringify(logs).includes(value));
  }
});

test('telemetry records fallback usage and quota category without provider payloads', async t => {
  const logs = [];
  t.mock.method(console, 'info', line => logs.push(JSON.parse(line)));
  const payload = { model: 'mock', messages: [{ content: [
    { type: 'text', text: 'sensitive' }, { type: 'image_url', image_url: { url: 'sensitive' } },
  ] }] };
  await traceTurn({ body: { mode: 'private' } }, response(), async () => {
    await assert.rejects(measureProvider('groq', payload, 'chat', false, async () => {
      throw Object.assign(new Error('sensitive tokens per minute'), { status: 429 });
    }));
    await measureProvider('openrouter', payload, 'chat', true, async () => ({
      choices: [{ message: { content: 'sensitive' } }],
      usage: { prompt_tokens: 12, completion_tokens: 5, completion_tokens_details: { reasoning_tokens: 2 } },
    }));
  });
  const [failure, success] = logs.filter(row => row.event === 'completion');
  assert.equal(failure.reason, 'tpm');
  assert.equal(success.fallback, true);
  assert.deepEqual([success.images, success.inputTokens, success.outputTokens, success.reasoningTokens], [1, 12, 5, 2]);
  assert.equal(logs.at(-1).attempts, 2);
  assert.equal(new Set(logs.map(row => row.requestId)).size, 1);
  assert.ok(!JSON.stringify(logs).includes('sensitive'));
});

test('unchanged polls avoid Redis history reads and writes and respect visibility', async t => {
  const redis = new Redis({ port: 6391 });
  const aiSessions = createAiSessionStore(redis);
  const roomCode = 'ABC234';
  const alice = randomUUID();
  const bob = randomUUID();
  async function poll(id, mode, revision) {
    const res = response();
    await aiSessionHandler({ aiSessions, aiRoomCode: roomCode, aiParticipant: { id },
      query: { mode }, headers: { 'x-izo-revision': revision } }, res);
    assert.equal(res.statusCode, 200);
    return res.body;
  }
  const before = await poll(alice, 'shared');
  const list = t.mock.method(redis, 'lrange');
  const writes = t.mock.method(redis, 'set');
  assert.deepEqual(await poll(alice, 'shared', before.revision), { unchanged: true });
  assert.equal(list.mock.callCount(), 0);
  assert.equal(writes.mock.callCount(), 0);
  await aiSessions.appendTurn({ mode: 'shared', roomCode,
    userMessage: { authorParticipantId: alice, role: 'user', content: 'previous' },
    assistantMessage: { authorParticipantId: alice, role: 'assistant', content: 'reply' } });
  const after = await poll(alice, 'shared', before.revision);
  assert.equal(after.session.messages.length, 2);
  assert.deepEqual((await poll(bob, 'shared', after.revision)).session.messages, []);
  const personal = await poll(alice, 'private');
  assert.deepEqual((await poll(bob, 'private', personal.revision)).session.messages, []);
});

test('an invalid assistant response never saves a partial in-memory turn', async () => {
  const { createMemoryAiSessionStore } = await import('../backend/src/ai/memorySessions.js');
  const store = createMemoryAiSessionStore();
  const participantId = randomUUID();
  const scope = { roomCode: 'ABC234', mode: 'private', participantId };
  const { version } = await store.getOrCreateSession(scope);
  await assert.rejects(store.appendTurn({
    ...scope,
    userMessage: { role: 'user', content: 'hello', requestId: randomUUID(), authorParticipantId: participantId },
    assistantMessage: { role: 'assistant', content: 'x'.repeat(12001), authorParticipantId: participantId },
  }), /Invalid AI message content/);
  const session = await store.getSession(scope);
  assert.equal(session.version, version);
  assert.deepEqual(session.messages, []);
});

test('valid JPEG survives malformed primary output and a timed-out fallback stays retryable', async t => {
  const {default: sharp} = await import('sharp');
  const {default: OpenAI} = await import('openai');
  const {privateAttachments} = await import('../backend/src/ai/privateAttachments.js');
  const {createMemoryAiSessionStore} = await import('../backend/src/ai/memorySessions.js');
  const aiSessions = createMemoryAiSessionStore();
  const id = randomUUID();
  const buffer = await sharp({create:{width:160,height:160,channels:3,background:'red'}}).jpeg().toBuffer();
  process.env.GROQ_API_KEY = process.env.OPENROUTER_API_KEY = 'test';
  t.mock.method(console, 'info', () => {});
  t.mock.method(privateAttachments, 'upload', async input => {
    assert.deepEqual(input.buffer,buffer);
    return {id:randomUUID()};
  });
  const cleanup = t.mock.method(privateAttachments, 'remove', async () => {});
  let timeout = true;
  let calls = 0;
  t.mock.method(OpenAI.Chat.Completions.prototype, 'create', async payload => {
    calls++;
    const image = payload.messages.at(-1).content.find(x => x.type === 'image_url');
    assert.match(image.image_url.url,/^data:image\/jpeg;base64,/);
    if (payload.response_format) return {choices:[{message:{content:'broken JSON'}}]};
    if (timeout) throw Object.assign(new Error('timeout'),{status:408});
    return {choices:[{message:{content:JSON.stringify({description:'A red square',objects:['red square'],visibleText:[]})}}]};
  });
  for (const mode of ['private','shared']) {
    const req = {aiSessions,aiRoomCode:'ABC234',aiParticipant:{id,name:'Test'},
      file:{buffer,mimetype:'image/jpeg'},body:{mode,question:'who is this',requestId:randomUUID()}};
    const send = async () => {const res=response();await aiHandler(req,res);return res;};
    timeout=true;
    const failure=await send();
    assert.equal(failure.statusCode,504);
    assert.match(failure.body.error,/timed out/);
    timeout=false;
    const success=await send();
    assert.equal(success.statusCode,200);
    assert.match(success.body.answer,/red square/);
    assert.equal(success.body.analysis.confidence,'uncertain');
    assert.deepEqual((await send()).body.session.messages,success.body.session.messages);
  }
  assert.equal(cleanup.mock.callCount(),2);
  assert.equal(calls,8);
});

function streamingResponse() {
  return {
    ...response(),
    frames: [],
    flushHeaders() {},
    write(frame) {
      this.frames.push(frame);
      return true;
    },
    end() {
      this.writableEnded = true;
    },
  };
}

function parseStreamFrames(res) {
  return res.frames.map(frame => {
    const [event, data] = frame.split('\n');

    return {
      event: event.slice(7),
      data: JSON.parse(data.slice(6)),
    };
  });
}

test('streamed turns persist once and replay without regeneration', async t => {
  t.mock.method(console, 'info', () => {});

  const redis = new Redis({ port: 6398 });
  const aiSessions = createAiSessionStore(redis);
  const roomCode = 'ABC234';
  const participantId = randomUUID();

  for (const mode of ['private', 'shared']) {
    const requestId = randomUUID();
    let generations = 0;

    const req = {
      aiSessions,
      aiRoomCode: roomCode,
      aiParticipant: {
        id: participantId,
        name: 'Tester',
      },
      headers: { accept: 'text/event-stream' },
      body: {
        mode,
        requestId,
        question: 'Hello',
      },
      aiChatWithInflix: async ({ onDelta }) => {
        generations++;

        await onDelta('Hey');
        await onDelta(' there.');

        return 'Hey there.';
      },
    };

    const first = streamingResponse();
    await aiHandler(req, first);

    const events = parseStreamFrames(first);

    assert.deepEqual(
      events.map(item => item.event),
      ['delta', 'delta', 'done'],
    );

    assert.equal(events.at(-1).data.answer, 'Hey there.');
    assert.equal(events.at(-1).data.session.messages.length, 2);
    assert.equal(first.writableEnded, true);

    const replay = streamingResponse();
    await aiHandler(req, replay);

    const replayEvents = parseStreamFrames(replay);

    assert.deepEqual(
      replayEvents.map(item => item.event),
      ['done'],
    );

    assert.equal(generations, 1);
    assert.equal(replayEvents[0].data.session.messages.length, 2);
  }
});

test('interrupted streams never persist incomplete turns', async t => {
  t.mock.method(console, 'info', () => {});

  const redis = new Redis({ port: 6399 });
  const aiSessions = createAiSessionStore(redis);
  const roomCode = 'ABC234';
  const participantId = randomUUID();

  const res = streamingResponse();

  await aiHandler({
    aiSessions,
    aiRoomCode: roomCode,
    aiParticipant: {
      id: participantId,
      name: 'Tester',
    },
    headers: { accept: 'text/event-stream' },
    body: {
      mode: 'private',
      requestId: randomUUID(),
      question: 'Hello',
    },
    aiChatWithInflix: async ({ onDelta }) => {
      await onDelta('Partial response');

      throw Object.assign(
        new Error('Provider interrupted'),
        { status: 502 },
      );
    },
  }, res);

  assert.deepEqual(
    parseStreamFrames(res).map(item => item.event),
    ['delta', 'error'],
  );

  const saved = await aiSessions.getSession({
    roomCode,
    mode: 'private',
    participantId,
  });

  assert.equal(saved?.messages?.length || 0, 0);
  assert.equal(res.writableEnded, true);
});


for (const mode of ['private', 'shared']) {
  test(`truncated ${mode} turns retry safely without duplicate messages`, async t => {
    t.mock.method(console, 'info', () => {});

    const redis = new Redis({
      port: mode === 'private' ? 6401 : 6402,
    });

    const aiSessions = createAiSessionStore(redis);
    const roomCode = 'ABC234';
    const participantId = randomUUID();
    const requestId = randomUUID();

    let generations = 0;

    const req = {
      aiSessions,
      aiRoomCode: roomCode,
      aiParticipant: {
        id: participantId,
        name: 'Tester',
      },
      headers: { accept: 'text/event-stream' },
      body: {
        mode,
        requestId,
        question: 'Recommend three movies',
      },
      aiChatWithInflix: async ({ onDelta, history }) => {
        generations++;

        assert.equal(history.length, 0);

        if (generations === 1) {
          await onDelta('Unfinished recommendation');

          throw Object.assign(
            new Error('Provider reached its completion token limit'),
            {
              status: 502,
              code: 'completion_truncated',
              partialStream: true,
            },
          );
        }

        await onDelta('Complete recommendation.');

        return 'Complete recommendation.';
      },
    };

    const failed = streamingResponse();
    await aiHandler(req, failed);

    const failedEvents = parseStreamFrames(failed);

    assert.deepEqual(
      failedEvents.map(item => item.event),
      ['delta', 'error'],
    );

    assert.equal(failedEvents.at(-1).data.retryable, true);
    assert.equal(failed.writableEnded, true);

    const sessionKey = {
      roomCode,
      mode,
      participantId,
    };

    const beforeRetry = await aiSessions.getSession(sessionKey);

    assert.equal(beforeRetry?.messages?.length || 0, 0);

    const retry = streamingResponse();
    await aiHandler(req, retry);

    const retryEvents = parseStreamFrames(retry);

    assert.deepEqual(
      retryEvents.map(item => item.event),
      ['delta', 'done'],
    );

    assert.equal(
      retryEvents.at(-1).data.answer,
      'Complete recommendation.',
    );

    const saved = await aiSessions.getSession(sessionKey);

    assert.equal(saved.messages.length, 2);

    assert.deepEqual(
      saved.messages.map(message => message.content),
      ['Recommend three movies', 'Complete recommendation.'],
    );

    const replay = streamingResponse();
    await aiHandler(req, replay);

    assert.deepEqual(
      parseStreamFrames(replay).map(item => item.event),
      ['done'],
    );

    assert.equal(generations, 2);

    const final = await aiSessions.getSession(sessionKey);

    assert.equal(final.messages.length, 2);
  });
}

for (const mode of ['private', 'shared']) {
  test(`contextual research preserves original messages in ${mode} mode`, async t => {
    t.mock.method(console, 'info', () => {});

    const redis = new Redis({
      port: mode === 'private' ? 6411 : 6412,
    });

    const aiSessions = createAiSessionStore(redis);
    const roomCode = 'ABC234';
    const alice = randomUUID();
    const bob = randomUUID();

    const searches = [];
    const generations = [];

    const evidence = [{
      title: 'Mock entertainment release evidence',
      url: 'https://example.com/releases',
      domain: 'example.com',
      snippet: 'Mock evidence for testing contextual research.',
    }];

    async function send(participantId, question) {
      const res = response();

      await aiHandler({
        aiSessions,
        aiRoomCode: roomCode,
        aiParticipant: {
          id: participantId,
          name: 'Tester',
        },
        body: {
          mode,
          requestId: randomUUID(),
          question,
        },
        aiSearchEntertainment: async query => {
          searches.push(query);
          return evidence;
        },
        aiChatWithInflix: async input => {
          generations.push(input);
          return 'Mock IZO response.';
        },
      }, res);

      assert.equal(res.statusCode, 200);
      return res.body;
    }

    // Ordinary recommendations must not trigger research.
    await send(alice, 'Recommend psychological thriller movies');

    assert.equal(searches.length, 0);
    assert.deepEqual(generations.at(-1).researchResults, []);

    // A temporal follow-up should inherit entertainment context.
    await send(alice, 'in 2025');

    assert.equal(searches.length, 1);
    assert.match(searches[0], /psychological thriller movies/i);
    assert.match(searches[0], /2025/);

    const generation = generations.at(-1);

    assert.equal(generation.question, 'in 2025');
    assert.deepEqual(generation.researchResults, evidence);

    assert.ok(generation.history.some(message =>
      message.role === 'user' &&
      message.content === 'Recommend psychological thriller movies'
    ));

    const saved = await aiSessions.getSession({
      roomCode,
      mode,
      participantId: alice,
    });

    assert.equal(saved.messages.length, 4);
    assert.equal(saved.messages.at(-2).content, 'in 2025');
    assert.equal(saved.messages.at(-1).content, 'Mock IZO response.');

    // A different private participant or a newly joined shared
    // participant must not inherit Alice's earlier context.
    await send(bob, 'in 2025');

    assert.equal(searches.length, 1);
    assert.equal(generations.at(-1).history.length, 0);
    assert.deepEqual(generations.at(-1).researchResults, []);

    // Unrelated conversation must not trigger contextual research.
    await send(alice, 'Explain inflation');
    await send(alice, 'in 2025');

    assert.equal(searches.length, 1);
    assert.deepEqual(generations.at(-1).researchResults, []);
  });
}
