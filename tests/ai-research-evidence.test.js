import test from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluateEntertainmentEvidence,
  rankEntertainmentEvidence,
} from '../backend/src/ai/researchEvidence.js';

function source(title, url, content, score = 0.9) {
  return { title, url, content, score };
}

test('rejects unrelated news reliability articles', () => {
  const result = source(
    'Most Reliable News Sources in 2026',
    'https://example.com/news',
    'A comparison of trustworthy news publications.',
  );

  assert.equal(
    evaluateEntertainmentEvidence(
      'Crazy movies from 2026',
      result,
    ),
    null,
  );
});

test('prefers relevant entertainment reporting over generic community results', () => {
  const community = source(
    'Upcoming movies in 2026',
    'https://quora.com/movies',
    'Discussion about movies releasing in 2026.',
    0.95,
  );

  const publication = source(
    'Upcoming movies in 2026',
    'https://variety.com/movies',
    'Film releases scheduled for 2026.',
    0.85,
  );

  const ranked = rankEntertainmentEvidence(
    'Movies from 2026',
    [community, publication],
    'current',
  );

  assert.equal(ranked[0], publication);
});

test('preserves relevant evidence from independent websites', () => {
  const result = source(
    'Inception',
    'https://example.com/inception',
    'Directed by Christopher Nolan.',
  );

  assert.ok(
    evaluateEntertainmentEvidence(
      'Who directed Inception?',
      result,
      'metadata',
    ),
  );
});

test('rejects low confidence and invalid source URLs', () => {
  const invalid = [
    source('Movies', 'javascript:alert(1)', 'Movies'),
    source('Movies', 'https://user:pass@example.com', 'Movies'),
    source('Movies', 'https://example.com', 'Movies', 0.1),
  ];

  assert.deepEqual(
    rankEntertainmentEvidence('Movies from 2026', invalid),
    [],
  );
});

test('deduplicates tracking URL variants', () => {
  const results = [
    source(
      'Inception',
      'https://example.com/inception',
      'Inception film directed by Christopher Nolan.',
    ),
    source(
      'Inception',
      'https://example.com/inception?utm_source=test',
      'Inception film directed by Christopher Nolan.',
    ),
  ];

  assert.equal(
    rankEntertainmentEvidence(
      'Who directed Inception?',
      results,
      'metadata',
    ).length,
    1,
  );
});

test('domain credibility cannot be spoofed by suffix lookalikes', () => {
  const legitimate = source(
    'Inception cast',
    'https://imdb.com/title/test',
    'Inception film cast information.',
  );

  const lookalike = source(
    'Inception cast',
    'https://fakeimdb.com/title/test',
    'Inception film cast information.',
  );

  assert.ok(
    evaluateEntertainmentEvidence(
      'Inception cast',
      legitimate,
      'metadata',
    ).rank >
    evaluateEntertainmentEvidence(
      'Inception cast',
      lookalike,
      'metadata',
    ).rank
  );
});

test('requested year improves evidence ranking', () => {
  const older = source(
    'Movie releases in 2024',
    'https://example.com/2024',
    'Movies released in 2024.',
  );

  const relevant = source(
    'Movie releases in 2026',
    'https://example.com/2026',
    'Movies released in 2026.',
  );

  const ranked = rankEntertainmentEvidence(
    'Movies from 2026',
    [older, relevant],
    'current',
  );

  assert.equal(ranked[0], relevant);
});
