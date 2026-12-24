import { once } from 'node:events';
import {
  providerContext,
  throwIfCancelled,
} from './telemetry.js';

export function createStreamTransport(res) {
  let started = false;
  let ended = false;

  function start() {
    if (started) return;

    throwIfCancelled();

    res.setHeader(
      'Content-Type',
      'text/event-stream; charset=utf-8',
    );
    res.setHeader(
      'Cache-Control',
      'no-cache, no-store, no-transform',
    );
    res.setHeader('X-Accel-Buffering', 'no');

    started = true;
    res.flushHeaders?.();
  }

  async function send(event, data) {
    throwIfCancelled();

    if (ended || res.destroyed || res.writableEnded) {
      throw Object.assign(
        new Error('Stream closed'),
        { status: 499, code: 'request_cancelled' },
      );
    }

    start();

    const frame =
      `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

    if (!res.write(frame)) {
      await once(res, 'drain', {
        signal: providerContext().signal,
      });
    }
  }

  function end() {
    if (ended) return;
    ended = true;

    if (!res.destroyed && !res.writableEnded) {
      res.end();
    }
  }

  return {
    start,
    send,
    end,
    get started() {
      return started;
    },
  };
}
