import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeSuggestedQuestions,
  splitSuggestedQuestions,
  createSuggestionStreamGuard,
  SUGGESTION_MARKER,
} from '../backend/src/ai/suggestions.js';

const suggestion = {
  label: 'Explore the symbolism',
  question: 'What symbolism is used in Fight Club?',
  type: 'normal',
};

test('extracts suggestions without modifying the answer', () => {
  const result = splitSuggestedQuestions(
    'Fight Club explores identity.\n' +
    SUGGESTION_MARKER +
    JSON.stringify([suggestion])
  );

  assert.equal(result.answer, 'Fight Club explores identity.');
  assert.deepEqual(result.suggestedQuestions, [suggestion]);
});

test('ordinary answers do not require suggestions', () => {
  assert.deepEqual(splitSuggestedQuestions('Hey there!'), {
    answer: 'Hey there!',
    suggestedQuestions: [],
  });
});

test('malformed metadata preserves the visible answer', () => {
  const result = splitSuggestedQuestions(
    'A useful answer.\n' + SUGGESTION_MARKER + '[invalid'
  );

  assert.equal(result.answer, 'A useful answer.');
  assert.deepEqual(result.suggestedQuestions, []);
});

test('suggestions are validated and deduplicated', () => {
  const result = normalizeSuggestedQuestions([
    null,
    {},
    suggestion,
    suggestion,
    { ...suggestion, type: 'invalid' },
    { ...suggestion, label: '' },
    { ...suggestion, question: 'a'.repeat(301) },
  ]);

  assert.deepEqual(result, [suggestion]);
});

test('suggestions are limited to three', () => {
  const result = normalizeSuggestedQuestions(
    Array.from({ length: 8 }, (_, index) => ({
      label: `Question ${index}`,
      question: `Explore topic ${index}?`,
      type: 'normal',
    }))
  );

  assert.equal(result.length, 3);
});

test('stream guard hides metadata across chunk boundaries', async () => {
  const received = [];

  const guard = createSuggestionStreamGuard(delta => {
    received.push(delta);
    return true;
  });

  await guard.push('Fight Club explores identity.');
  await guard.push('\n<IZO_');
  await guard.push('FOLLOW');
  await guard.push('UPS>');
  await guard.push(JSON.stringify([suggestion]));
  await guard.finish();

  assert.equal(
    received.join('').trim(),
    'Fight Club explores identity.'
  );
});

test('stream guard handles every marker split position', async () => {
  for (let index = 1; index < SUGGESTION_MARKER.length; index++) {
    const received = [];

    const guard = createSuggestionStreamGuard(delta => {
      received.push(delta);
      return true;
    });

    await guard.push('Answer.');
    await guard.push(SUGGESTION_MARKER.slice(0, index));
    await guard.push(SUGGESTION_MARKER.slice(index));
    await guard.push(JSON.stringify([suggestion]));
    await guard.finish();

    assert.equal(received.join(''), 'Answer.');
  }
});

test('stream guard resets correctly before provider fallback', async () => {
  const received = [];

  const guard = createSuggestionStreamGuard(delta => {
    received.push(delta);
    return true;
  });

  await guard.push('<IZO_');
  guard.reset();

  await guard.push('Backup answer.');
  await guard.finish();

  assert.equal(received.join(''), 'Backup answer.');
});

test('unfinished metadata markers are not displayed', async () => {
  const received = [];

  const guard = createSuggestionStreamGuard(delta => {
    received.push(delta);
    return true;
  });

  await guard.push('Answer.<IZO_FOLLOW');
  await guard.finish();

  assert.equal(received.join(''), 'Answer.');
});

test('accepts fenced JSON suggestion metadata', () => {
  const result = splitSuggestedQuestions(
    'Movie discussion.\n<IZO_FOLLOWUPS>\n' +
    '```json\n' +
    '[{"label":"Hidden themes","question":"What are the hidden themes in Memento?","type":"normal"}]\n' +
    '```'
  );

  assert.equal(result.answer, 'Movie discussion.');
  assert.equal(result.suggestedQuestions.length, 1);
});

test('normalizes suggestions with an omitted type', () => {
  const result = splitSuggestedQuestions(
    'Movie discussion.\n<IZO_FOLLOWUPS>' +
    '[{"label":"Similar films","question":"Which films are similar to Memento?"}]'
  );

  assert.equal(result.suggestedQuestions.length, 1);
  assert.equal(result.suggestedQuestions[0].type, 'normal');
});

test('accepts wrapped suggestion arrays', () => {
  const result = splitSuggestedQuestions(
    'Movie discussion.\n<IZO_FOLLOWUPS>' +
    '{"questions":[{"label":"Story structure","question":"How does Memento use nonlinear storytelling?"}]}'
  );

  assert.equal(result.suggestedQuestions.length, 1);
});

test('continues rejecting explicit spoiler suggestions', () => {
  const result = splitSuggestedQuestions(
    'Movie discussion.\n<IZO_FOLLOWUPS>' +
    '[{"label":"Ending","question":"Explain the ending of Memento.","type":"spoiler"}]'
  );

  assert.equal(result.suggestedQuestions.length, 0);
});
