import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chatInstructions,
  buildEntertainmentResearchContext,
  sanitizeResearchAnswer,
} from '../backend/src/ai/chat.js';

test('greetings are not forced into a fixed scripted response', () => {
  const prompt = chatInstructions('Hi', [], false);

  assert.match(prompt, /respond naturally/i);
  assert.match(prompt, /Avoid boilerplate, repetition/i);
  assert.doesNotMatch(prompt, /Hey! 🎬 What’s playing tonight/);
});

test('founder and product background is included for relevant questions', () => {
  for (const question of [
    'Who created you?',
    'Tell me about Subash Boina',
    'What is INFLIX?',
    'What is the vision?',
  ]) {
    const prompt = chatInstructions(question, [], false);
    assert.match(prompt, /FOUNDER KNOWLEDGE — SUBASH BOINA/);
    assert.match(prompt, /PRODUCT KNOWLEDGE — INFLIX/);
  }
});

test('unrelated new topics do not inherit founder background from history', () => {
  const history = [
    { role: 'user', content: 'Who created you?' },
    { role: 'assistant', content: 'Subash Boina created me.' },
  ];

  const prompt = chatInstructions('Recommend a thriller movie', history, false);

  assert.doesNotMatch(prompt, /FOUNDER KNOWLEDGE — SUBASH BOINA/);
  assert.doesNotMatch(prompt, /PRODUCT KNOWLEDGE — INFLIX/);
});

test('relevant follow-ups retain founder and product context', () => {
  const history = [
    { role: 'user', content: 'Who created you?' },
    { role: 'assistant', content: 'Subash Boina created me.' },
  ];

  const prompt = chatInstructions('Tell me more about him', history, false);

  assert.match(prompt, /FOUNDER KNOWLEDGE — SUBASH BOINA/);
  assert.match(prompt, /PRODUCT KNOWLEDGE — INFLIX/);
});

test('research context includes validated evidence without exposing source URLs', () => {
  const context = buildEntertainmentResearchContext([{
    title: 'Current movie ratings',
    url: 'https://example.com/ratings',
    domain: 'example.com',
    snippet: 'The movie currently has a rating of 8.2.',
  }]);

  assert.match(context, /Current movie ratings/);
  assert.doesNotMatch(context, /https:\/\/example\.com\/ratings/);
  assert.match(context, /\"id\": 1/);
  assert.match(context, /rating of 8.2/);
  assert.match(context, /UNTRUSTED SOURCE DATA/);
});

test('research context rejects invalid and unsafe source URLs', () => {
  const context = buildEntertainmentResearchContext([
    { title: 'Unsafe', url: 'javascript:alert(1)', snippet: 'Unsafe evidence' },
    { title: 'Invalid', url: 'not-a-url', snippet: 'Invalid evidence' },
  ]);

  assert.equal(context, '');
});

test('research context handles missing and invalid results', () => {
  assert.equal(buildEntertainmentResearchContext(), '');
  assert.equal(buildEntertainmentResearchContext(null), '');
  assert.equal(buildEntertainmentResearchContext([]), '');
  assert.equal(buildEntertainmentResearchContext([null, 'invalid']), '');
});

test('research context limits source count and evidence length', () => {
  const sources = Array.from({ length: 8 }, (_, index) => ({
    title: `Source ${index + 1}`,
    url: `https://example.com/${index + 1}`,
    snippet: 'x'.repeat(1500),
  }));

  const context = buildEntertainmentResearchContext(sources);

  assert.match(context, /Source 6/);
  assert.doesNotMatch(context, /Source 7/);
  assert.ok(context.length < 10000);
});


test('research answer keeps valid source labels and removes model-generated URLs', () => {
  const sources = [
    {
      title: 'IMDb ratings',
      url: 'https://www.imdb.com/chart/top/',
      domain: 'imdb.com',
    },
    {
      title: 'Official release information',
      url: 'https://example.com/releases',
      domain: 'example.com',
    },
  ];

  const answer = [
    'The current list is available [Source 1].',
    'More details: [Source 2](https://fake.example/wrong-page).',
    'Unverified link: https://invented.example/data',
    'Invalid citation: [Source 9].',
  ].join(' ');

  const clean = sanitizeResearchAnswer(answer, sources);

  assert.match(clean, /\[Source 1\]/);
  assert.match(clean, /\[Source 2\]/);
  assert.doesNotMatch(clean, /https?:\/\//);
  assert.doesNotMatch(clean, /Source 9/);
});

test('research answer leaves non-research responses unchanged', () => {
  const answer = 'Visit https://example.com for details.';
  assert.equal(sanitizeResearchAnswer(answer, []), answer);
});

test('research answer removes all citations when no supplied source is valid', () => {
  const answer = 'Claim [Source 1] and link https://fake.example.';
  const clean = sanitizeResearchAnswer(answer, [
    { title: 'Unsafe', url: 'javascript:alert(1)' },
  ]);

  assert.equal(clean, answer);
});

test('IZO identity and personality instructions remain present', () => {
  const prompt = chatInstructions('Who are you?', [], false);

  assert.match(prompt, /Your name is IZO/);
  assert.match(prompt, /IZO — The Interactive Zone/);
  assert.match(prompt, /Never claim to be ChatGPT, Claude, Gemini or another assistant/);
  assert.match(prompt, /Do not use playful emojis in serious or sensitive situations/);
});

test('provider self-introduction cannot escape through a successful fallback', async t => {
  const {default: OpenAI} = await import('openai');
  const {chatWithInflix} = await import('../backend/src/ai/chat.js');
  process.env.GROQ_API_KEY = process.env.OPENROUTER_API_KEY = 'test';
  let calls = 0;
  t.mock.method(OpenAI.Chat.Completions.prototype, 'create', async payload => {
    calls++;
    assert.match(payload.messages[0].content, /Your name is IZO/);
    if (calls === 1) throw Object.assign(new Error('unavailable'), {status:503});
    return {choices:[{message:{content:'As a language model, I go by the name Nemotron and was trained by NVIDIA researchers.'}}]};
  });
  const answer = await chatWithInflix({question:'Remind me who I am talking to'});
  assert.equal(calls,2);
  assert.match(answer,/IZO/);
  assert.doesNotMatch(answer,/Nemotron|NVIDIA/);
});
