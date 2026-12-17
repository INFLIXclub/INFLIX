import test from 'node:test';
import assert from 'node:assert/strict';

process.env.APP_ORIGIN = 'https://inflix.test';

const { createAiAuth } = await import('../backend/src/ai/routes.js');

function makeRequest(headers = {}) {
  return {
    headers: {
      origin: 'https://inflix.test',
      host: 'inflix.test',
      ...headers,
    },
  };
}

function makeResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

async function runAuth(middleware, req) {
  const res = makeResponse();
  let nextCalled = false;
  let nextError = null;

  middleware(req, res, (error) => {
    nextCalled = true;
    nextError = error || null;
  });

  await new Promise((resolve) => setImmediate(resolve));

  return { req, res, nextCalled, nextError };
}

const validHeaders = {
  'x-inflix-room-code': 'ROOM123',
  'x-inflix-participant-id': 'guest-123',
  'x-inflix-participant-token': 'secret-token',
};

test('accepts a guest with verified room membership', async () => {
  const middleware = createAiAuth(async (room, id, token) =>
    room === 'ROOM123' && id === 'guest-123' && token === 'secret-token'
      ? { id, name: 'Test Guest' }
      : null
  );

  const result = await runAuth(middleware, makeRequest(validHeaders));

  assert.equal(result.nextCalled, true);
  assert.equal(result.nextError, null);
  assert.equal(result.req.aiUser.id, 'guest:guest-123');
  assert.deepEqual(result.req.aiParticipant, {
    id: 'guest-123',
    name: 'Test Guest',
  });
  assert.equal(result.req.aiRoomCode, 'ROOM123');
  assert.equal(result.res.statusCode, 200);
});

test('rejects a guest with an invalid participant token', async () => {
  const middleware = createAiAuth(async () => null);

  const result = await runAuth(middleware, makeRequest(validHeaders));

  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 401);
  assert.match(result.res.body.error, /room access has expired/i);
});

test('rejects a request without room credentials', async () => {
  const middleware = createAiAuth(async () => ({
    id: 'guest-123',
    name: 'Test Guest',
  }));

  const result = await runAuth(middleware, makeRequest());

  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 401);
});


test('rejects a signed-in account when room membership is invalid', async () => {
  let verificationCalled = false;
  const middleware = createAiAuth(async () => {
    verificationCalled = true;
    return null;
  });

  const result = await runAuth(
    middleware,
    makeRequest({
      ...validHeaders,
      cookie: 'inflix_session=abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ123456',
    }),
  );

  assert.equal(verificationCalled, true);
  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 401);
  assert.match(result.res.body.error, /room access has expired/i);
});

test('rejects requests from an unapproved origin', async () => {
  const middleware = createAiAuth(async () => true);

  const result = await runAuth(
    middleware,
    makeRequest({
      origin: 'https://attacker.example',
      ...validHeaders,
    })
  );

  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 403);
});

test('rejects a room member who tries to reuse another participant identity token', async () => {
  const middleware = createAiAuth(async (_room, id) => ({ id, name: 'Test Guest' }));
  const req = makeRequest(validHeaders);
  req.aiSessions = {
    verifyParticipantIdentity: async () => false,
  };
  const result = await runAuth(middleware, req);
  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 401);
  assert.match(result.res.body.error, /identity could not be verified/i);
});

test('binds legacy room members to their verified token on first AI access', async () => {
  let registered = false;
  const middleware = createAiAuth(async (_room, id) => ({ id, name: 'Test Guest' }));
  const req = makeRequest(validHeaders);
  req.aiSessions = {
    verifyParticipantIdentity: async () => registered ? true : null,
    registerParticipant: async ({ participantId, participantToken, existingParticipant }) => {
      assert.equal(participantId, 'guest-123');
      assert.equal(participantToken, 'secret-token');
      assert.equal(existingParticipant, false);
      registered = true;
    },
  };
  const result = await runAuth(middleware, req);
  assert.equal(result.nextCalled, true);
  assert.equal(result.nextError, null);
});
