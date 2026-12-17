import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldVerifyVisualAnalysis } from '../backend/src/ai/vision.js';

test('strong research relevance enables verification', () => {
  assert.equal(shouldVerifyVisualAnalysis([{ score: 0.75 }]), true);
});

test('relevance at the threshold enables verification', () => {
  assert.equal(shouldVerifyVisualAnalysis([{ score: 0.5 }]), true);
});

test('weak research relevance skips verification', () => {
  assert.equal(shouldVerifyVisualAnalysis([{ score: 0.49 }]), false);
});

test('one strong result is enough among weak results', () => {
  assert.equal(shouldVerifyVisualAnalysis([
    { score: 0.2 },
    { score: 0.65 },
    { score: 0.3 },
  ]), true);
});

test('missing or invalid scores do not enable verification', () => {
  assert.equal(shouldVerifyVisualAnalysis([{ title: 'Reference' }]), false);
  assert.equal(shouldVerifyVisualAnalysis([{ score: null }]), false);
  assert.equal(shouldVerifyVisualAnalysis([{ score: NaN }]), false);
  assert.equal(shouldVerifyVisualAnalysis([{ score: Infinity }]), false);
});

test('empty or invalid reference collections skip verification', () => {
  assert.equal(shouldVerifyVisualAnalysis([]), false);
  assert.equal(shouldVerifyVisualAnalysis(null), false);
  assert.equal(shouldVerifyVisualAnalysis(undefined), false);
});
