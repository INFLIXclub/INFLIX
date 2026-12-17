import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldResearchEntertainment,
  buildEntertainmentSearchQuery,
} from '../backend/src/ai/research.js';

test('detects requests for current entertainment rankings', () => {
  assert.equal(shouldResearchEntertainment('Latest IMDb thriller rankings'), true);
  assert.equal(shouldResearchEntertainment('Highest-rated Korean movies today'), true);
});

test('detects current-year release questions', () => {
  assert.equal(shouldResearchEntertainment('Which movies released in 2026?'), true);
});

test('does not research ordinary timeless movie questions', () => {
  assert.equal(shouldResearchEntertainment('Tell me about Inception'), false);
  assert.equal(shouldResearchEntertainment('Explain the ending of Interstellar'), false);
});

test('rejects empty, invalid and oversized questions', () => {
  assert.equal(shouldResearchEntertainment(''), false);
  assert.equal(shouldResearchEntertainment(null), false);
  assert.equal(shouldResearchEntertainment('x'.repeat(4001)), false);
});

test('builds a bounded search query only when research is needed', () => {
  const query = buildEntertainmentSearchQuery('Latest IMDb thriller rankings');

  assert.match(query, /IMDb/);
  assert.match(query, /current ratings/);
  assert.equal(buildEntertainmentSearchQuery('Hello'), '');
  assert.equal(buildEntertainmentSearchQuery(null), '');
});

test('normalizes whitespace in search queries', () => {
  const query = buildEntertainmentSearchQuery('Latest   IMDb   rankings');

  assert.ok(query);
  assert.doesNotMatch(query, /Latest\s{2,}IMDb/);
});

test('does not research unrelated current information', () => {
  assert.equal(shouldResearchEntertainment('What is the weather today?'), false);
  assert.equal(shouldResearchEntertainment('What is current in physics?'), false);
  assert.equal(shouldResearchEntertainment('Latest technology news'), false);
  assert.equal(shouldResearchEntertainment('What is popular right now?'), false);
});

test('still detects current entertainment questions', () => {
  assert.equal(shouldResearchEntertainment('What are the latest Korean thriller movies?'), true);
  assert.equal(shouldResearchEntertainment('What is trending on Netflix today?'), true);
  assert.equal(shouldResearchEntertainment('Where can I watch this movie currently?'), true);
});

test('researches factual movie metadata questions', () => {
  assert.equal(shouldResearchEntertainment('Who directed Inception?'), true);
  assert.equal(shouldResearchEntertainment('Who is in the cast of Parasite?'), true);
  assert.equal(shouldResearchEntertainment('What is the runtime of Interstellar?'), true);
});

test('researches factual anime metadata questions', () => {
  assert.equal(shouldResearchEntertainment('Which studio animated Frieren?'), true);
  assert.equal(shouldResearchEntertainment('How many episodes does this anime have?'), true);
  assert.equal(shouldResearchEntertainment('What is the correct watch order for this anime?'), true);
});

test('does not research ordinary entertainment opinions or plot discussions', () => {
  assert.equal(shouldResearchEntertainment('Was Inception a good movie?'), false);
  assert.equal(shouldResearchEntertainment('Explain the ending of Interstellar'), false);
  assert.equal(shouldResearchEntertainment('Recommend a psychological thriller'), false);
});

test('search query gives metadata questions relevant source guidance', () => {
  const query = buildEntertainmentSearchQuery('Who directed Inception?');

  assert.match(query, /official film anime studio distributor/i);
  assert.match(query, /verified factual information/i);
});
