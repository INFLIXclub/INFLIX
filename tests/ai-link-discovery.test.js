import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectEntertainmentLinkIntent,
  buildEntertainmentLinkQuery,
} from '../backend/src/ai/linkDiscovery.js';

import {
  classifyEntertainmentResearch,
  selectEntertainmentResearchProfile,
  buildEntertainmentSearchQuery,
} from '../backend/src/ai/research.js';

test('recognizes explicit movie trailer link requests', () => {
  for (const question of [
    'Give me Fight Club movie trailer link',
    'Gimme the Interstellar trailer',
    'Find me the official Inception trailer',
    'Send me the Fight Club trailer on YouTube',
  ]) {
    assert.equal(
      detectEntertainmentLinkIntent(question)?.type,
      'trailer',
    );

    assert.equal(
      classifyEntertainmentResearch(question),
      'link',
    );
  }
});

test('recognizes YouTube video discovery requests', () => {
  const question =
    'Give me Fight Club analysis videos on YouTube';

  assert.deepEqual(
    detectEntertainmentLinkIntent(question),
    {
      type: 'video',
      platform: 'youtube',
    },
  );
});

test('recognizes entertainment reference link requests', () => {
  assert.equal(
    detectEntertainmentLinkIntent(
      'Give me the IMDb link for Interstellar',
    )?.type,
    'reference',
  );
});

test('recognizes official website requests', () => {
  assert.equal(
    detectEntertainmentLinkIntent(
      'Give me the official website for INFLIX',
    )?.type,
    'website',
  );
});

test('trailer searches preserve the requested movie', () => {
  const query = buildEntertainmentLinkQuery(
    'Give me Fight Club movie trailer link',
  );

  assert.match(query, /Fight Club/i);
  assert.match(query, /trailer/i);
  assert.match(query, /official/i);
  assert.match(query, /YouTube/i);
});

test('link discovery integrates with the search query builder', () => {
  const question =
    'Give me Fight Club movie trailer link';

  assert.equal(
    buildEntertainmentSearchQuery(question),
    buildEntertainmentLinkQuery(question),
  );
});

test('link discovery has a bounded research profile', () => {
  const profile = selectEntertainmentResearchProfile(
    'Give me Fight Club movie trailer link',
  );

  assert.equal(profile.searchDepth, 'basic');
  assert.equal(profile.timeout, 5);
  assert.equal(profile.maxResults, 5);
});

test('ordinary conversations do not trigger link discovery', () => {
  for (const question of [
    'Hello bro',
    'Who made you?',
    'Recommend a good movie',
    'Explain the ending of Fight Club',
    'What is YouTube?',
    'How are movie trailers made?',
    'I liked the Interstellar trailer',
  ]) {
    assert.equal(
      detectEntertainmentLinkIntent(question),
      null,
    );
  }
});

test('invalid link requests are rejected', () => {
  for (const question of [
    null,
    undefined,
    '',
    'x'.repeat(701),
  ]) {
    assert.equal(
      detectEntertainmentLinkIntent(question),
      null,
    );
  }
});

test('accepts supported YouTube video URL formats', async () => {
  const { isYouTubeVideoUrl } = await import(
    '../backend/src/ai/linkDiscovery.js'
  );

  for (const url of [
    'https://www.youtube.com/watch?v=abcdefghijk',
    'https://youtu.be/abcdefghijk',
    'https://www.youtube.com/shorts/abcdefghijk',
    'https://www.youtube.com/live/abcdefghijk',
    'https://www.youtube.com/embed/abcdefghijk',
  ]) {
    assert.equal(isYouTubeVideoUrl(url), true, url);
  }
});

test('rejects invalid and misleading YouTube destinations', async () => {
  const { isYouTubeVideoUrl } = await import(
    '../backend/src/ai/linkDiscovery.js'
  );

  for (const url of [
    'https://youtube.com',
    'https://youtube.com/results?search_query=Fight+Club',
    'https://youtube.com/watch?v=invalid',
    'https://fakeyoutube.com/watch?v=abcdefghijk',
    'https://youtube.com.example.com/watch?v=abcdefghijk',
    'https://youtube.com@evil.example/watch?v=abcdefghijk',
    'http://youtube.com/watch?v=abcdefghijk',
    'javascript:alert(1)',
    '',
    null,
  ]) {
    assert.equal(isYouTubeVideoUrl(url), false, String(url));
  }
});

test('trailer requests prioritize direct video destinations', async () => {
  const { rankEntertainmentLinks } = await import(
    '../backend/src/ai/linkDiscovery.js'
  );

  const article = {
    title: 'Fight Club trailer discussion',
    url: 'https://example.com/article',
  };

  const video = {
    title: 'Fight Club Official Trailer',
    url: 'https://www.youtube.com/watch?v=abcdefghijk',
  };

  assert.deepEqual(
    rankEntertainmentLinks(
      'Give me Fight Club trailer link',
      [article, video],
    ),
    [video],
  );
});

test('explicit YouTube requests exclude non-video destinations', async () => {
  const { rankEntertainmentLinks } = await import(
    '../backend/src/ai/linkDiscovery.js'
  );

  assert.deepEqual(
    rankEntertainmentLinks(
      'Give me Fight Club analysis videos on YouTube',
      [{
        title: 'Fight Club analysis',
        url: 'https://example.com/analysis',
      }],
    ),
    [],
  );
});

test('trailer candidates rank ahead of unrelated video types', async () => {
  const { rankEntertainmentLinks } = await import(
    '../backend/src/ai/linkDiscovery.js'
  );

  const analysis = {
    title: 'Fight Club Explained',
    url: 'https://youtu.be/abcdefghijk',
  };

  const trailer = {
    title: 'Fight Club Official Trailer',
    url: 'https://youtu.be/lmnopqrstuv',
  };

  assert.equal(
    rankEntertainmentLinks(
      'Give me Fight Club trailer link',
      [analysis, trailer],
    )[0],
    trailer,
  );
});

test('contextual trailer requests inherit the entertainment title', async () => {
  const { resolveEntertainmentResearchQuestion } = await import(
    '../backend/src/ai/research.js'
  );

  const resolved = resolveEntertainmentResearchQuestion(
    'Give me its trailer',
    [{
      role: 'user',
      content: 'Tell me about the movie Fight Club',
    }],
  );

  assert.equal(resolved, 'Give me Fight Club trailer');

  assert.match(
    buildEntertainmentSearchQuery(resolved),
    /Fight Club trailer official YouTube/i,
  );
});

test('contextual IMDb requests inherit the entertainment title', async () => {
  const { resolveEntertainmentResearchQuestion } = await import(
    '../backend/src/ai/research.js'
  );

  const resolved = resolveEntertainmentResearchQuestion(
    'Give me its IMDb link',
    [{
      role: 'user',
      content: 'Who directed Interstellar?',
    }],
  );

  assert.equal(resolved, 'Give me Interstellar IMDb link');
});

test('contextual links do not cross unrelated topics', async () => {
  const { resolveEntertainmentResearchQuestion } = await import(
    '../backend/src/ai/research.js'
  );

  const question = 'Give me its trailer';

  assert.equal(
    resolveEntertainmentResearchQuestion(question, [
      {
        role: 'user',
        content: 'Who directed Fight Club?',
      },
      {
        role: 'user',
        content: 'Help me with my business',
      },
    ]),
    question,
  );
});

test('contextual links do not inherit private subjects', async () => {
  const { resolveEntertainmentResearchQuestion } = await import(
    '../backend/src/ai/research.js'
  );

  const question = 'Give me its YouTube link';

  assert.equal(
    resolveEntertainmentResearchQuestion(question, [{
      role: 'user',
      content: 'Tell me about my private account',
    }]),
    question,
  );
});

test('creates a correctly encoded YouTube trailer search fallback', async () => {
  const { buildYouTubeSearchFallback } = await import(
    '../backend/src/ai/linkDiscovery.js'
  );

  const fallback = buildYouTubeSearchFallback(
    'Give me Fight Club movie trailer link',
  );

  assert.ok(fallback);

  const url = new URL(fallback.url);

  assert.equal(url.hostname, 'www.youtube.com');
  assert.equal(url.pathname, '/results');
  assert.match(url.searchParams.get('search_query'), /Fight Club/i);
  assert.match(url.searchParams.get('search_query'), /trailer/i);
  assert.match(fallback.title, /^Search YouTube:/);
  assert.match(fallback.snippet, /Not a retrieved video/);
});

test('fallback safely encodes special characters', async () => {
  const { buildYouTubeSearchFallback } = await import(
    '../backend/src/ai/linkDiscovery.js'
  );

  const fallback = buildYouTubeSearchFallback(
    'Give me the Fast & Furious trailer',
  );

  const url = new URL(fallback.url);

  assert.match(
    url.searchParams.get('search_query'),
    /Fast & Furious/i,
  );

  assert.equal([...url.searchParams.keys()].length, 1);
});

test('fallback supports explicit YouTube video discovery', async () => {
  const { buildYouTubeSearchFallback } = await import(
    '../backend/src/ai/linkDiscovery.js'
  );

  const fallback = buildYouTubeSearchFallback(
    'Give me Fight Club analysis videos on YouTube',
  );

  assert.ok(fallback);
  assert.match(fallback.title, /Fight Club/i);
});

test('fallback rejects unresolved contextual references', async () => {
  const { buildYouTubeSearchFallback } = await import(
    '../backend/src/ai/linkDiscovery.js'
  );

  for (const question of [
    'Give me its trailer',
    'Give me this movie trailer',
    'Send me that film trailer',
  ]) {
    assert.equal(buildYouTubeSearchFallback(question), null);
  }
});

test('fallback does not redirect IMDb requests to YouTube', async () => {
  const { buildYouTubeSearchFallback } = await import(
    '../backend/src/ai/linkDiscovery.js'
  );

  assert.equal(
    buildYouTubeSearchFallback(
      'Give me the IMDb link for Fight Club',
    ),
    null,
  );
});

test('fallback is not generated for ordinary conversation', async () => {
  const { buildYouTubeSearchFallback } = await import(
    '../backend/src/ai/linkDiscovery.js'
  );

  assert.equal(buildYouTubeSearchFallback('Hello bro'), null);
  assert.equal(
    buildYouTubeSearchFallback('Explain Fight Club'),
    null,
  );
});
