import { selectChatHistory } from "../backend/src/ai/memory.js";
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

test('oversized recent turns remain within the estimated context budget', async () => {
  const { selectChatHistory } = await import('../backend/src/ai/memory.js');

  const history = [
    { role: 'user', content: 'Explain this movie.' },
    { role: 'assistant', content: 'Detailed explanation. '.repeat(600) },
  ];

  const original = JSON.stringify(history);
  const selected = selectChatHistory(history, 'What makes it unique?');

  const cost = selected.reduce((sum, message) =>
    sum + Math.ceil(Buffer.byteLength(message.content) / 4) + 5, 0);

  assert.ok(cost <= 2000);
  assert.equal(selected.length, 2);
  assert.equal(selected.at(-1).role, 'assistant');
  assert.equal(JSON.stringify(history), original);
});

test('relevant older preferences and recent context survive selection', async () => {
  const { selectChatHistory } = await import('../backend/src/ai/memory.js');

  const history = [
    { role: 'user', content: 'My favorite director is Denis Villeneuve.' },
    { role: 'assistant', content: 'Great choice.' },
    ...Array.from({ length: 30 }, (_, index) => [
      { role: 'user', content: `Unrelated topic ${index}` },
      { role: 'assistant', content: 'An unrelated answer. '.repeat(60) },
    ]).flat(),
  ];

  const selected = selectChatHistory(history, 'Who is my favorite director?');

  assert.ok(selected.some(message =>
    message.content.includes('Denis Villeneuve')));

  assert.deepEqual(selected.at(-1), normalizeHistory(history).at(-1));
});

test('multilingual history respects the estimated byte budget', async () => {
  const { selectChatHistory } = await import('../backend/src/ai/memory.js');

  const history = [
    { role: 'user', content: 'Explain the scene.' },
    { role: 'assistant', content: '映画について🎬'.repeat(1500) },
  ];

  const selected = selectChatHistory(history, 'Explain further');

  const cost = selected.reduce((sum, message) =>
    sum + Math.ceil(Buffer.byteLength(message.content) / 4) + 5, 0);

  assert.ok(cost <= 2000);
  assert.ok(selected.every(message => !message.content.includes('\uFFFD')));
});

test('explicit recall activates the expanded context budget', async () => {
  const { selectChatHistory } = await import('../backend/src/ai/memory.js');

  const history = [
    { role: 'user', content: 'Explain the movie.' },
    { role: 'assistant', content: 'x'.repeat(10000) },
  ];

  const estimate = messages => messages.reduce(
    (sum, message) =>
      sum + Math.ceil(Buffer.byteLength(message.content, 'utf8') / 4) + 5,
    0,
  );

  const ordinary = selectChatHistory(history, 'Tell me more');

  assert.ok(estimate(ordinary) <= 2000);

  for (const question of [
    'Continue',
    'Remember our discussion',
    'Compare the answers',
    'Explain the earlier response',
    'Summarize our conversation',
  ]) {
    const selected = selectChatHistory(history, question);

    assert.ok(estimate(selected) > 2000, question);
    assert.ok(estimate(selected) <= 3000, question);
    assert.deepEqual(selected, history, question);
  }
});

test('recall keywords require actual word boundaries', async () => {
  const { selectChatHistory } = await import('../backend/src/ai/memory.js');

  const history = [
    { role: 'user', content: 'Explain the movie.' },
    { role: 'assistant', content: 'x'.repeat(10000) },
  ];

  const selected = selectChatHistory(
    history,
    'Explain the summaryless format',
  );

  const cost = selected.reduce(
    (sum, message) =>
      sum + Math.ceil(Buffer.byteLength(message.content, 'utf8') / 4) + 5,
    0,
  );

  assert.ok(cost <= 2000);
});

test('older preferences survive implicit recommendation requests', async () => {
  const { selectChatHistory } = await import('../backend/src/ai/memory.js');

  const history = [
    {
      role: 'user',
      content: 'I prefer psychological thrillers.',
    },
    {
      role: 'assistant',
      content: 'I will keep that in mind.',
    },
    ...Array.from({ length: 30 }, (_, index) => [
      {
        role: 'user',
        content: `Unrelated topic ${index}`,
      },
      {
        role: 'assistant',
        content: 'An unrelated answer. '.repeat(60),
      },
    ]).flat(),
  ];

  const original = JSON.stringify(history);

  const selected = selectChatHistory(
    history,
    'What should we watch tonight?',
  );

  assert.ok(
    selected.some(message =>
      message.content === 'I prefer psychological thrillers.'
    ),
    'Older viewing preference was lost',
  );

  assert.deepEqual(
    selected.at(-1),
    normalizeHistory(history).at(-1),
  );

  const cost = selected.reduce(
    (sum, message) =>
      sum + Math.ceil(Buffer.byteLength(message.content, 'utf8') / 4) + 5,
    0,
  );

  assert.ok(cost <= 2000);
  assert.equal(JSON.stringify(history), original);
});

test('unrelated requests do not prioritize older viewing preferences', async () => {
  const { selectChatHistory } = await import('../backend/src/ai/memory.js');

  const history = [
    {
      role: 'user',
      content: 'I prefer psychological thrillers.',
    },
    {
      role: 'assistant',
      content: 'Understood.',
    },
    ...Array.from({ length: 30 }, (_, index) => [
      {
        role: 'user',
        content: `Unrelated topic ${index}`,
      },
      {
        role: 'assistant',
        content: 'An unrelated answer. '.repeat(60),
      },
    ]).flat(),
  ];

  for (const question of [
    'Explain Python functions.',
    'Recommend a laptop.',
    'Suggest a database.',
    'How does authentication work?',
  ]) {
    const selected = selectChatHistory(history, question);

    assert.ok(
      !selected.some(message =>
        message.content === 'I prefer psychological thrillers.'
      ),
      `Unrelated preference retrieved for: ${question}`,
    );

    assert.deepEqual(
      selected.at(-1),
      normalizeHistory(history).at(-1),
    );
  }
});

test('lightweight context stays within a 300-token estimated history budget', async () => {
  const { selectChatHistory } = await import('../backend/src/ai/memory.js');

  const history = Array.from({ length: 20 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    content: `Message ${index}. ` + 'Conversation details. '.repeat(20),
  }));

  const original = JSON.stringify(history);

  const selected = selectChatHistory(history, 'Hey', {
    lightweight: true,
  });

  const cost = selected.reduce(
    (sum, message) =>
      sum + Math.ceil(Buffer.byteLength(message.content, 'utf8') / 4) + 5,
    0,
  );

  assert.ok(selected.length > 0);
  assert.ok(cost <= 300, `Estimated history cost: ${cost}`);
  assert.equal(selected.at(-1).role, 'assistant');
  assert.equal(JSON.stringify(history), original);
});

test('default context selection remains unchanged', async () => {
  const { selectChatHistory } = await import('../backend/src/ai/memory.js');

  const history = [
    { role: 'user', content: 'I enjoy psychological thrillers.' },
    { role: 'assistant', content: 'I will keep that in mind.' },
    { role: 'user', content: 'Recommend a movie.' },
    { role: 'assistant', content: 'Try Shutter Island.' },
  ];

  assert.deepEqual(
    selectChatHistory(history, 'Why that one?'),
    selectChatHistory(history, 'Why that one?', {
      lightweight: false,
    }),
  );
});

test('standalone movie research avoids unrelated lengthy assistant context', () => {
  const history = [
    {
      role: 'user',
      content: 'Explain the psychology behind Fight Club',
    },
    {
      role: 'assistant',
      content: 'Fight Club explores consumerism and identity. '.repeat(100),
    },
  ];

  const selected = selectChatHistory(
    history,
    'Tell me about Interstellar, its cast, director and budget',
    { focusedResearch: true },
  );

  assert.ok(
    !selected.some(message =>
      message.content.includes('Fight Club explores consumerism')
    ),
  );
});

test('focused research retains context about the same movie', () => {
  const history = [
    { role: 'user', content: 'Tell me about Interstellar' },
    {
      role: 'assistant',
      content: 'Interstellar was directed by Christopher Nolan.',
    },
  ];

  const selected = selectChatHistory(
    history,
    'What was the production budget of Interstellar?',
    { focusedResearch: true },
  );

  assert.ok(
    selected.some(message =>
      message.content.includes('Christopher Nolan')
    ),
  );
});

test('focused research preserves ambiguous follow-up context', () => {
  const history = [
    { role: 'user', content: 'Tell me about Interstellar' },
    {
      role: 'assistant',
      content: 'Interstellar was directed by Christopher Nolan.',
    },
  ];

  const selected = selectChatHistory(
    history,
    'What was its budget?',
    { focusedResearch: true },
  );

  assert.ok(
    selected.some(message =>
      message.content.includes('Interstellar')
    ),
  );
});

test('focused research preserves explicit recall requests', () => {
  const history = [
    { role: 'user', content: 'My favorite movie is Interstellar' },
    { role: 'assistant', content: 'Interstellar is a great choice.' },
  ];

  const selected = selectChatHistory(
    history,
    'Remember my favorite movie?',
    { focusedResearch: true },
  );

  assert.ok(
    selected.some(message =>
      message.content.includes('My favorite movie')
    ),
  );
});
