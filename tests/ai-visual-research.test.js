import test from 'node:test';
import assert from 'node:assert/strict';
import { buildVisualSearchQuery } from '../backend/src/ai/research.js';

test('anime research targets characters, creators and studios', () => {
  const query = buildVisualSearchQuery({
    title: 'Naruto',
    category: 'anime',
    identities: ['Kakashi Hatake'],
  });

  assert.match(query, /Naruto/);
  assert.match(query, /Kakashi Hatake/);
  assert.match(query, /creator author studio/);
});

test('movie research targets directors, cast and release information', () => {
  const query = buildVisualSearchQuery({
    title: 'Inception',
    category: 'movie',
  });

  assert.match(query, /director cast release year/);
});

test('product research targets exact models and specifications', () => {
  const query = buildVisualSearchQuery({
    title: 'Galaxy S26',
    category: 'product',
  });

  assert.match(query, /model specifications manufacturer/);
});

test('landmark research targets location history and architecture', () => {
  const query = buildVisualSearchQuery({
    title: 'Taj Mahal',
    category: 'landmark',
  });

  assert.match(query, /location history architecture/);
});

test('empty and invalid titles do not produce search queries', () => {
  assert.equal(buildVisualSearchQuery({ title: '' }), '');
  assert.equal(buildVisualSearchQuery({ title: null }), '');
});

test('research query safely handles missing optional fields', () => {
  const query = buildVisualSearchQuery({
    title: 'Example',
    category: 'anime',
    identities: null,
  });

  assert.match(query, /Example/);
  assert.match(query, /studio/);
});

test('movie research requests meaningful production metadata', () => {
  const query = buildVisualSearchQuery({
    title: 'Inception',
    category: 'film',
  });

  for (const field of [
    'director', 'cast', 'release year',
    'genre', 'runtime', 'budget',
  ]) {
    assert.ok(query.includes(field));
  }
});

test('product research includes features and reviews', () => {
  const query = buildVisualSearchQuery({
    title: 'Sony WH-1000XM5',
    category: 'product',
  });

  assert.match(query, /specifications/);
  assert.match(query, /features/);
  assert.match(query, /reviews/);
});

test('game research includes release and platform information', () => {
  const query = buildVisualSearchQuery({
    title: 'Red Dead Redemption 2',
    category: 'game',
  });

  assert.match(query, /developer/);
  assert.match(query, /release date/);
  assert.match(query, /platforms/);
});
