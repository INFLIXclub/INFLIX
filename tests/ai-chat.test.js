import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getInstantGreeting,
  buildEntertainmentResearchContext,
  sanitizeResearchAnswer,
} from '../backend/src/ai/chat.js';

test('standalone greetings receive an instant response', () => {
  for (const greeting of [
    'Hi',
    'hello',
    'Hey!',
    'hiya',
    'yo',
    'good morning',
    'Good evening!',
    'hey there',
  ]) {
    assert.equal(
      getInstantGreeting(greeting),
      'Hey! 🎬 What’s playing tonight?',
      `Expected instant greeting for: ${greeting}`,
    );
  }
});

test('substantive messages are not treated as greetings', () => {
  for (const message of [
    'Hi, explain this movie',
    'Hey what is artificial intelligence?',
    'Hello, identify this character',
    'Tell me about this image',
    '',
    '   ',
  ]) {
    assert.equal(getInstantGreeting(message), null);
  }
});

test('non-string input is safely rejected by greeting detection', () => {
  assert.equal(getInstantGreeting(null), null);
  assert.equal(getInstantGreeting(undefined), null);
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

test('IZO keeps its name, founder and watch-together voice despite conflicting history', async () => {
  const { chatWithInflix, chatInstructions } = await import('../backend/src/ai/chat.js');
  const history = [{role:'assistant',content:'I am Nemotron from NVIDIA.'}];
  for (const question of ['Who are you?', 'What is your name?', 'What does IZO mean?']) {
    const answer = await chatWithInflix({question,history});
    assert.match(answer, /IZO — The Interactive Zone/);
    assert.doesNotMatch(answer, /Nemotron|NVIDIA|Cloudflare|Groq|OpenRouter/i);
  }
  for (const question of ['Who created you?', 'Who is your founder?', 'Who is behind INFLIX?']) {
    const answer = await chatWithInflix({question});
    assert.match(answer, /\*\*Subash Boina\*\*/);
    assert.match(answer, /Founder of INFLIX/);
    assert.match(answer, /night/);
  }
  for (const question of ['Tell me about INFLIX', 'What is INFLIX?']) {
    assert.match(await chatWithInflix({question}), /Different places.*private room.*in sync/i);
  }
  assert.match(await chatWithInflix({question:'Yo!'}), /🎬/);
  assert.match(chatInstructions('Hello',[],false), /Do not use playful emojis in serious/);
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
