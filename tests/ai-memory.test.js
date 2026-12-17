import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConversationMessages, normalizeHistory } from '../backend/src/ai/memory.js';

test('model context keeps a useful recent window without changing persisted history', () => {
  const history = Array.from({ length: 125 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    content: `Message ${index}`,
  }));
  const normalized = normalizeHistory(history);
  assert.equal(normalized.length, 100);
  assert.equal(normalized[0].content, 'Message 25');
  assert.equal(normalized.at(-1).content, 'Message 124');
});

test('multimodal conversation builder includes current and earlier image buffers', () => {
  const messages = buildConversationMessages(
    [{ role: 'user', content: 'Earlier question' }, { role: 'assistant', content: 'Earlier answer' }],
    'Compare this with the earlier image.',
    [
      { buffer: Buffer.from('old-image'), mimeType: 'image/png' },
      { buffer: Buffer.from('new-image'), mimeType: 'image/jpeg', isCurrent: true },
    ],
  );

  assert.equal(messages.length, 3);
  const finalMessage = messages.at(-1);
  assert.equal(finalMessage.role, 'user');
  assert.equal(finalMessage.content[0].text, 'Compare this with the earlier image.');
  assert.equal(finalMessage.content.filter((item) => item.type === 'image_url').length, 2);
  assert.match(finalMessage.content[2].image_url.url, /^data:image\/png;base64,/);
  assert.match(finalMessage.content[4].image_url.url, /^data:image\/jpeg;base64,/);
});

test('multimodal builder limits model input to the provider three-image maximum', () => {
  const messages = buildConversationMessages([], 'Describe these.', [
    { buffer: Buffer.from('one'), mimeType: 'image/jpeg' },
    { buffer: Buffer.from('two'), mimeType: 'image/jpeg' },
    { buffer: Buffer.from('three'), mimeType: 'image/jpeg' },
    { buffer: Buffer.from('four'), mimeType: 'image/jpeg' },
  ]);
  assert.equal(messages.at(-1).content.filter((item) => item.type === 'image_url').length, 3);
});

test('image context relevance distinguishes follow-ups from unrelated topics', async () => {
  const { isRelevantImageContext } = await import('../backend/src/ai/memory.js');
  const context = 'Anime character Naruto from the Naruto series, created by Masashi Kishimoto.';

  assert.equal(isRelevantImageContext('Who created that character?', context), true);
  assert.equal(isRelevantImageContext('Tell me about Naruto.', context), true);
  assert.equal(isRelevantImageContext('Explain Python functions.', context), false);
  assert.equal(isRelevantImageContext('What is the weather today?', context), false);
  assert.equal(isRelevantImageContext('Back to the anime character, who is he?', context), true);
});

test('image sequence selector preserves relevant image follow-ups and topic returns', async () => {
  const { selectRelevantImageSequences } = await import('../backend/src/ai/memory.js');

  const messages = [
    {
      role: 'user', sequence: 1, content: 'Who is this?',
      attachmentIds: ['anime-image'],
    },
    {
      role: 'assistant', sequence: 2, content: 'This is Naruto, an anime character.',
      analysis: { description: 'Naruto from the Naruto anime series.' },
    },
    { role: 'user', sequence: 3, content: 'Explain Python functions.', attachmentIds: [] },
    { role: 'assistant', sequence: 4, content: 'A function is reusable code.' },
  ];

  assert.deepEqual(selectRelevantImageSequences('Who created Naruto?', messages), [1]);
  assert.deepEqual(selectRelevantImageSequences('Back to the anime image, who is he?', messages), [1]);
  assert.deepEqual(selectRelevantImageSequences('Explain Python loops.', messages), []);
});
