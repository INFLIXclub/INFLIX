import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import {
  searchEntertainmentResearch,
  researchEntertainmentOutcome,
  selectEntertainmentResearchProfile,
} from '../backend/src/ai/research.js';

import {
  traceTurn,
} from '../backend/src/ai/telemetry.js';

function setup(t) {
  const previous = process.env.TAVILY_API_KEY;

  process.env.TAVILY_API_KEY = 'mock-test-key';

  t.after(() => {
    if (previous === undefined) {
      delete process.env.TAVILY_API_KEY;
    } else {
      process.env.TAVILY_API_KEY = previous;
    }
  });

  t.mock.method(console, 'info', () => {});
}

function turn(operation) {
  const req = new EventEmitter();
  req.body = { mode: 'private' };

  const res = new EventEmitter();
  res.setHeader = () => {};
  res.statusCode = 200;

  return traceTurn(req, res, () => operation(req));
}

function waitForAbort(signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }

    signal.addEventListener(
      'abort',
      () => reject(signal.reason),
      { once: true },
    );
  });
}

test('research sends the selected profile to Tavily', async t => {
  setup(t);

  const question = 'Who directed Inception?';
  const profile = selectEntertainmentResearchProfile(question);

  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async (url, options) => {
      assert.equal(url, 'https://api.tavily.com/search');
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'error');

      assert.equal(
        options.headers.Authorization,
        'Bearer mock-test-key',
      );

      assert.ok(options.signal instanceof AbortSignal);

      const body = JSON.parse(options.body);

      assert.equal(body.search_depth, profile.searchDepth);
      assert.equal(body.max_results, profile.maxResults);
      assert.equal(body.include_answer, false);
      assert.equal(body.include_raw_content, false);
      assert.equal(body.safe_search, true);
      assert.equal(body.auto_parameters, false);

      return new Response(JSON.stringify({
        results: [{
          title: 'Inception',
          url: 'https://example.com/inception',
          content: 'Directed by Christopher Nolan.',
          score: 0.95,
        }],
      }));
    },
  );

  const results = await searchEntertainmentResearch(question);

  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(results.length, 1);
  assert.equal(results[0].domain, 'example.com');
  assert.equal(
    results[0].snippet,
    'Directed by Christopher Nolan.',
  );
});

test('ordinary conversation never invokes research transport', async t => {
  setup(t);

  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async () => {
      throw new Error('Unexpected research request');
    },
  );

  assert.deepEqual(
    await searchEntertainmentResearch('Recommend a good movie'),
    [],
  );

  assert.equal(fetchMock.mock.callCount(), 0);
});

test('provider failure returns empty evidence safely', async t => {
  setup(t);

  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('Unavailable', {
      status: 503,
    }),
  );

  assert.deepEqual(
    await searchEntertainmentResearch('Who directed Inception?'),
    [],
  );

  assert.equal(fetchMock.mock.callCount(), 1);
});

test('malformed provider response returns empty evidence', async t => {
  setup(t);

  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('invalid JSON'),
  );

  assert.deepEqual(
    await searchEntertainmentResearch('Who directed Inception?'),
    [],
  );
});

test('request cancellation aborts active research', async t => {
  setup(t);

  await turn(async req => {
    let observedSignal;

    t.mock.method(
      globalThis,
      'fetch',
      async (_url, options) => {
        observedSignal = options.signal;

        queueMicrotask(() => req.emit('aborted'));

        return waitForAbort(options.signal);
      },
    );

    await assert.rejects(
      searchEntertainmentResearch('Who directed Inception?'),
      { code: 'request_cancelled' },
    );

    assert.equal(observedSignal.aborted, true);
  });
});

test('already cancelled turns never start research', async t => {
  setup(t);

  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async () => {
      throw new Error('Unexpected research request');
    },
  );

  await turn(async req => {
    req.emit('aborted');

    await assert.rejects(
      searchEntertainmentResearch('Who directed Inception?'),
      { code: 'request_cancelled' },
    );
  });

  assert.equal(fetchMock.mock.callCount(), 0);
});

test('research timeout aborts transport and permits fallback', async t => {
  setup(t);

  const timeoutController = new AbortController();

  const timeoutMock = t.mock.method(
    AbortSignal,
    'timeout',
    () => timeoutController.signal,
  );

  let observedSignal;

  t.mock.method(
    globalThis,
    'fetch',
    async (_url, options) => {
      observedSignal = options.signal;

      queueMicrotask(() => timeoutController.abort(
        new DOMException('Timed out', 'TimeoutError'),
      ));

      return waitForAbort(options.signal);
    },
  );

  assert.deepEqual(
    await searchEntertainmentResearch('Who directed Inception?'),
    [],
  );

  assert.equal(observedSignal.aborted, true);
  assert.equal(timeoutMock.mock.callCount(), 1);
  assert.equal(
    timeoutMock.mock.calls[0].arguments[0],
    3000,
  );
});

test('research respects the remaining turn deadline', async t => {
  setup(t);

  let now = Date.now();

  t.mock.method(Date, 'now', () => now);

  await turn(async () => {
    // Consume 52 seconds of the 53-second turn budget.
    now += 52_000;

    const timeoutMock = t.mock.method(
      AbortSignal,
      'timeout',
      () => new AbortController().signal,
    );

    t.mock.method(
      globalThis,
      'fetch',
      async () => new Response(JSON.stringify({
        results: [],
      })),
    );

    await searchEntertainmentResearch('Who directed Inception?');

    assert.equal(timeoutMock.mock.callCount(), 1);

    assert.equal(
      timeoutMock.mock.calls[0].arguments[0],
      1000,
    );
  });
});

test('expired turn deadlines prevent outbound research', async t => {
  setup(t);

  let now = Date.now();

  t.mock.method(Date, 'now', () => now);

  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async () => {
      throw new Error('Unexpected research request');
    },
  );

  await turn(async () => {
    now += 54_000;

    assert.deepEqual(
      await searchEntertainmentResearch('Who directed Inception?'),
      [],
    );
  });

  assert.equal(fetchMock.mock.callCount(), 0);
});

test('cancellation remains effective during response body reading', async t => {
  setup(t);

  await turn(async req => {
    let observedSignal;

    t.mock.method(
      globalThis,
      'fetch',
      async (_url, options) => {
        observedSignal = options.signal;

        return {
          ok: true,
          async json() {
            queueMicrotask(() => req.emit('aborted'));

            return waitForAbort(options.signal);
          },
        };
      },
    );

    await assert.rejects(
      searchEntertainmentResearch('Who directed Inception?'),
      { code: 'request_cancelled' },
    );

    assert.equal(observedSignal.aborted, true);
  });
});

test('ordinary conversations report research not required', async t => {
  setup(t);

  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async () => {
      throw new Error('Unexpected research request');
    },
  );

  assert.deepEqual(
    await researchEntertainmentOutcome('Recommend a good movie'),
    {
      intent: 'none',
      status: 'not_required',
      results: [],
    },
  );

  assert.equal(fetchMock.mock.callCount(), 0);
});

test('missing provider configuration reports unavailable', async t => {
  setup(t);

  delete process.env.TAVILY_API_KEY;

  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async () => {
      throw new Error('Unexpected research request');
    },
  );

  assert.deepEqual(
    await researchEntertainmentOutcome('Latest movie releases'),
    {
      intent: 'current',
      status: 'unavailable',
      results: [],
    },
  );

  assert.equal(fetchMock.mock.callCount(), 0);
});

test('usable evidence produces a successful research outcome', async t => {
  setup(t);

  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(JSON.stringify({
      results: [{
        title: 'Inception',
        url: 'https://example.com/inception',
        content: 'Directed by Christopher Nolan.',
        score: 0.95,
      }],
    })),
  );

  const outcome = await researchEntertainmentOutcome(
    'Who directed Inception?',
  );

  assert.equal(outcome.intent, 'metadata');
  assert.equal(outcome.status, 'success');
  assert.equal(outcome.results.length, 1);
});

test('empty or unusable evidence reports no evidence', async t => {
  setup(t);

  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(JSON.stringify({
      results: [
        {
          title: ' ',
          url: 'https://example.com/empty-title',
          content: 'Some information',
          score: 0.95,
        },
        {
          title: 'Empty evidence',
          url: 'https://example.com/empty-content',
          content: ' ',
          score: 0.95,
        },
        {
          title: 'Low confidence',
          url: 'https://example.com/low-score',
          content: 'Some information',
          score: 0.1,
        },
      ],
    })),
  );

  assert.deepEqual(
    await researchEntertainmentOutcome('Latest movie releases'),
    {
      intent: 'current',
      status: 'no_evidence',
      results: [],
    },
  );
});

test('provider errors produce a failed research outcome', async t => {
  setup(t);

  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('Unavailable', {
      status: 503,
    }),
  );

  assert.deepEqual(
    await researchEntertainmentOutcome('Latest movie releases'),
    {
      intent: 'current',
      status: 'failed',
      results: [],
    },
  );
});

test('invalid response structure reports failure rather than no evidence', async t => {
  setup(t);

  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(JSON.stringify({
      unexpected: true,
    })),
  );

  const outcome = await researchEntertainmentOutcome(
    'Latest movie releases',
  );

  assert.equal(outcome.status, 'failed');
  assert.deepEqual(outcome.results, []);
});

test('research timeout produces an explicit timeout outcome', async t => {
  setup(t);

  const controller = new AbortController();

  t.mock.method(
    AbortSignal,
    'timeout',
    () => controller.signal,
  );

  t.mock.method(
    globalThis,
    'fetch',
    async (_url, options) => {
      queueMicrotask(() => controller.abort(
        new DOMException('Timed out', 'TimeoutError'),
      ));

      return waitForAbort(options.signal);
    },
  );

  assert.deepEqual(
    await researchEntertainmentOutcome('Latest movie releases'),
    {
      intent: 'current',
      status: 'timeout',
      results: [],
    },
  );
});

test('cancelled research never becomes a fallback outcome', async t => {
  setup(t);

  await turn(async req => {
    t.mock.method(
      globalThis,
      'fetch',
      async (_url, options) => {
        queueMicrotask(() => req.emit('aborted'));

        return waitForAbort(options.signal);
      },
    );

    await assert.rejects(
      researchEntertainmentOutcome('Latest movie releases'),
      { code: 'request_cancelled' },
    );
  });
});
