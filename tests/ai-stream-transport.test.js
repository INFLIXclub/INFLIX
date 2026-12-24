import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import {
  createStreamTransport,
} from '../backend/src/ai/streamTransport.js';

function response() {
  const res = new EventEmitter();
  res.headers = {};
  res.frames = [];

  res.setHeader = (name, value) => {
    res.headers[name] = value;
  };

  res.flushHeaders = () => {
    res.flushed = true;
  };

  res.write = frame => {
    res.frames.push(frame);
    return true;
  };

  res.end = () => {
    res.writableEnded = true;
  };

  return res;
}

test('SSE transport sends incremental events and final response', async () => {
  const res = response();
  const stream = createStreamTransport(res);

  assert.equal(stream.started, false);

  await stream.send('delta', { content: 'Hey' });
  await stream.send('delta', { content: ' there.' });
  await stream.send('done', { answer: 'Hey there.' });

  stream.end();

  assert.equal(res.flushed, true);
  assert.equal(stream.started, true);
  assert.equal(res.writableEnded, true);
  assert.equal(res.frames.length, 3);

  assert.equal(
    res.headers['Content-Type'],
    'text/event-stream; charset=utf-8',
  );

  assert.equal(
    res.frames[0],
    'event: delta\ndata: {"content":"Hey"}\n\n',
  );
});

test('SSE transport safely encodes multiline content', async () => {
  const res = response();
  const stream = createStreamTransport(res);

  const content = 'First line\nSecond line';

  await stream.send('delta', { content });

  const payload = res.frames[0]
    .split('\n')
    .find(line => line.startsWith('data: '));

  assert.equal(
    JSON.parse(payload.slice(6)).content,
    content,
  );
});

test('SSE transport rejects writes to disconnected clients', async () => {
  const res = response();
  const stream = createStreamTransport(res);

  res.destroyed = true;

  await assert.rejects(
    stream.send('delta', { content: 'test' }),
    { status: 499 },
  );

  assert.equal(res.frames.length, 0);
});
