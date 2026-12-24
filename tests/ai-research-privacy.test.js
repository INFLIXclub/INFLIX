import test from 'node:test';
import assert from 'node:assert/strict';

import {
  researchHistoryFromSession,
} from '../backend/src/ai/routes.js';

function user(content, participantId = 'alice', extra = {}) {
  return {
    role: 'user',
    content,
    authorParticipantId: participantId,
    ...extra,
  };
}

function assistant(content, extra = {}) {
  return {
    role: 'assistant',
    content,
    ...extra,
  };
}

test('research history retains the requesting participants text', () => {
  const history = researchHistoryFromSession({
    messages: [
      user('Recommend psychological thriller movies'),
      assistant('Some recommendations'),
      user('in 2025'),
      assistant('Updated recommendations'),
    ],
  }, 'alice');

  assert.deepEqual(history, [
    {
      role: 'user',
      content: 'Recommend psychological thriller movies',
    },
    {
      role: 'user',
      content: 'in 2025',
    },
  ]);
});

test('research history excludes another participants messages', () => {
  const history = researchHistoryFromSession({
    messages: [
      user('Recommend Korean movies', 'bob'),
      assistant('Some recommendations'),
    ],
  }, 'alice');

  assert.deepEqual(history, []);
});

test('research history stops at an intervening participant', () => {
  const history = researchHistoryFromSession({
    messages: [
      user('Recommend Korean movies'),
      assistant('Some recommendations'),
      user('Recommend anime', 'bob'),
      assistant('Anime recommendations'),
      user('in 2025'),
    ],
  }, 'alice');

  assert.deepEqual(history, [
    {
      role: 'user',
      content: 'in 2025',
    },
  ]);
});

test('research history does not cross an image upload', () => {
  const history = researchHistoryFromSession({
    messages: [
      user('Recommend Korean movies'),
      assistant('Some recommendations'),
      user('What is this?', 'alice', {
        attachmentIds: ['mock-image'],
      }),
      assistant('Image description', {
        analysis: {
          description: 'Sensitive visual information',
        },
      }),
    ],
  }, 'alice');

  assert.deepEqual(history, []);
});

test('research history never appends assistant image analysis', () => {
  const history = researchHistoryFromSession({
    messages: [
      user('Recommend Korean movies'),
      assistant('Some recommendations', {
        analysis: {
          description: 'Sensitive visual information',
          visibleText: ['Private information'],
        },
      }),
    ],
  }, 'alice');

  assert.deepEqual(history, [
    {
      role: 'user',
      content: 'Recommend Korean movies',
    },
  ]);
});

test('research history rejects messages without participant identity', () => {
  const history = researchHistoryFromSession({
    messages: [
      {
        role: 'user',
        content: 'Recommend Korean movies',
      },
    ],
  }, 'alice');

  assert.deepEqual(history, []);
});

test('research history safely handles missing session data', () => {
  assert.deepEqual(
    researchHistoryFromSession(null, 'alice'),
    [],
  );

  assert.deepEqual(
    researchHistoryFromSession({ messages: [] }, null),
    [],
  );
});
