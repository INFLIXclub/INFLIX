import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chatInstructions,
  buildTemporalContext,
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

  assert.doesNotMatch(clean, /\[Source\s+\d+\]/i);
  assert.doesNotMatch(clean, /https?:\/\//i);
  assert.match(clean, /Claim/);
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

test('casual conversation avoids unnecessary reasoning', async () => {
  const { selectInferenceProfile } = await import('../backend/src/ai/chat.js');

  for (const question of ['Hi', 'Yo IZO!', 'How are you?', 'Thanks']) {
    const profile = selectInferenceProfile(question);
    assert.equal(profile.reasoning_effort, 'none');
    assert.equal(profile.max_completion_tokens, 512);
  }
});

test('ordinary recommendations use efficient inference', async () => {
  const { selectInferenceProfile } = await import('../backend/src/ai/chat.js');

  const profile = selectInferenceProfile('Recommend three thriller movies.');

  assert.equal(profile.reasoning_effort, 'none');
  assert.equal(profile.max_completion_tokens, 2048);
});

test('detailed analysis receives additional inference capacity', async () => {
  const { selectInferenceProfile } = await import('../backend/src/ai/chat.js');

  const profile = selectInferenceProfile('Explain the themes of Interstellar.');

  assert.equal(profile.reasoning_effort, 'low');
  assert.equal(profile.max_completion_tokens, 3072);
});

test('complex reasoning retains a larger completion budget', async () => {
  const { selectInferenceProfile } = await import('../backend/src/ai/chat.js');

  const profile = selectInferenceProfile('Debug this algorithm step by step.');

  assert.equal(profile.reasoning_effort, 'medium');
  assert.equal(profile.max_completion_tokens, 4096);
});

test('image follow-ups preserve existing inference settings', async () => {
  const { selectInferenceProfile } = await import('../backend/src/ai/chat.js');

  const profile = selectInferenceProfile('Who is this?', { hasImages: true });

  assert.equal(profile.reasoning_effort, 'medium');
  assert.equal(profile.max_completion_tokens, 2500);
});

test('research questions receive additional completion capacity', async () => {
  const { selectInferenceProfile } = await import('../backend/src/ai/chat.js');

  const profile = selectInferenceProfile('Latest movie releases?', {
    hasResearch: true,
  });

  assert.equal(profile.reasoning_effort, 'low');
  assert.equal(profile.max_completion_tokens, 2048);
});

test('streaming identity guard delivers validated sentences', async () => {
  const { createIdentityStreamGuard } =
    await import('../backend/src/ai/chat.js');

  const received = [];
  const guard = createIdentityStreamGuard(
    delta => received.push(delta),
  );

  await guard.push('Hey');
  assert.equal(received.length, 0);

  await guard.push(' there! ');
  assert.equal(received.join(''), 'Hey there! ');

  await guard.push('Good to see you');
  await guard.finish();

  assert.equal(
    received.join(''),
    'Hey there! Good to see you',
  );
});

test('streaming identity guard blocks split provider introductions', async () => {
  const { createIdentityStreamGuard } =
    await import('../backend/src/ai/chat.js');

  const received = [];
  const guard = createIdentityStreamGuard(
    delta => received.push(delta),
  );

  await guard.push('I am ');
  await guard.push('Chat');
  await guard.push('GPT.');
  await guard.finish();

  assert.deepEqual(received, []);
});


test('natural recommendation requests receive sufficient completion capacity', async () => {
  const { selectInferenceProfile } = await import('../backend/src/ai/chat.js');

  for (const question of [
    'Give me some suggestions',
    'Suggest some psychological thrillers',
    'What should we watch tonight?',
    'Give me similar movies',
    'What should I watch next?',
  ]) {
    const profile = selectInferenceProfile(question);

    assert.equal(profile.max_completion_tokens, 2048);
    assert.equal(profile.reasoning_effort, 'none');
  }
});

test('ordinary factual questions retain efficient completion budgets', async () => {
  const { selectInferenceProfile } = await import('../backend/src/ai/chat.js');

  for (const question of [
    'Who directed Inception?',
    'What is the runtime of Interstellar?',
    'Who played Batman?',
  ]) {
    const profile = selectInferenceProfile(question);

    assert.equal(profile.max_completion_tokens, 1024);
    assert.equal(profile.reasoning_effort, 'none');
  }
});

test('detailed recommendations prioritize analytical capacity', async () => {
  const { selectInferenceProfile } = await import('../backend/src/ai/chat.js');

  const profile = selectInferenceProfile(
    'Recommend three movies and explain their themes.'
  );

  assert.equal(profile.max_completion_tokens, 3072);
  assert.equal(profile.reasoning_effort, 'low');
});


test('temporal context contains the supplied runtime date and year', () => {
  const context = buildTemporalContext(
    new Date('2026-12-24T10:30:00Z')
  );

  assert.match(context, /Current calendar date \(UTC\): 2026-12-24/);
  assert.match(context, /Current year: 2026/);
});

test('temporal context automatically handles calendar year rollover', () => {
  const before = buildTemporalContext(
    new Date('2026-12-31T23:59:59Z')
  );

  const after = buildTemporalContext(
    new Date('2027-01-01T00:00:00Z')
  );

  assert.match(before, /Current year: 2026/);
  assert.match(after, /Current year: 2027/);
  assert.match(after, /2027-01-01/);
});

test('temporal awareness does not imply access to current facts', () => {
  const context = buildTemporalContext();

  assert.match(context, /does not mean you have current factual knowledge/i);
  assert.match(context, /Use supplied research to verify/i);
  assert.match(context, /cannot be verified/i);
  assert.match(context, /Do not assume the user is in the UTC timezone/i);
});

test('ordinary chat instructions include the runtime date', () => {
  const before = new Date().toISOString().slice(0, 10);
  const prompt = chatInstructions('Hello', [], false);
  const after = new Date().toISOString().slice(0, 10);

  assert.ok(
    prompt.includes(`Current calendar date (UTC): ${before}`) ||
    prompt.includes(`Current calendar date (UTC): ${after}`)
  );

  assert.match(prompt, /TEMPORAL AWARENESS/);
  assert.match(prompt, /IDENTITY AND PERSONALITY/);
});

test('reconstructed entertainment intent reaches inference without replacing the user message', async t => {
  const { default: OpenAI } = await import('openai');
  const { chatWithInflix } = await import('../backend/src/ai/chat.js');

  process.env.GROQ_API_KEY = 'test';
  process.env.OPENROUTER_API_KEY = 'test';

  const question = 'What about Korean?';
  const researchQuestion =
    'Recommend korean horror movies — requested time period: 2025';

  let captured;

  t.mock.method(
    OpenAI.Chat.Completions.prototype,
    'create',
    async payload => {
      captured = payload;

      return {
        choices: [{
          finish_reason: 'stop',
          message: {
            content: 'Here are some Korean horror movie recommendations.',
          },
        }],
      };
    },
  );

  const answer = await chatWithInflix({
    question,
    researchQuestion,
    history: [
      {
        role: 'user',
        content: 'Recommend horror movies from 2025',
      },
      {
        role: 'assistant',
        content: 'Here are some horror movies.',
      },
    ],
  });

  assert.ok(captured);

  const systemContext = captured.messages
    .filter(message => message.role === 'system')
    .map(message => message.content)
    .join('\n');

  assert.match(systemContext, /RESOLVED CONVERSATIONAL INTENT/);
  assert.ok(systemContext.includes(researchQuestion));
  assert.match(systemContext, /Your name is IZO/);

  assert.equal(captured.messages.at(-1).role, 'user');
  assert.equal(captured.messages.at(-1).content, question);

  assert.match(answer, /Korean horror/);
});

test('ordinary conversations receive no reconstructed intent overhead', async t => {
  const { default: OpenAI } = await import('openai');
  const { chatWithInflix } = await import('../backend/src/ai/chat.js');

  process.env.GROQ_API_KEY = 'test';
  process.env.OPENROUTER_API_KEY = 'test';

  let captured;

  t.mock.method(
    OpenAI.Chat.Completions.prototype,
    'create',
    async payload => {
      captured = payload;

      return {
        choices: [{
          finish_reason: 'stop',
          message: { content: 'Hey, how is it going?' },
        }],
      };
    },
  );

  await chatWithInflix({
    question: 'Hi',
    researchQuestion: 'Hi',
  });

  assert.ok(captured);

  const systemContext = captured.messages
    .filter(message => message.role === 'system')
    .map(message => message.content)
    .join('\n');

  assert.doesNotMatch(
    systemContext,
    /RESOLVED CONVERSATIONAL INTENT/,
  );

  assert.equal(captured.messages.at(-1).content, 'Hi');
});

test('unsupported citations are removed when research was not required', async () => {
  const { sanitizeResearchAnswer } = await import('../backend/src/ai/chat.js');

  assert.equal(
    sanitizeResearchAnswer(
      'A movie recommendation. [Source 1]',
      [],
      { status: 'not_required' },
    ).trim(),
    'A movie recommendation.',
  );
});

test('ordinary answers preserve legitimate user-requested URLs', async () => {
  const { sanitizeResearchAnswer } = await import('../backend/src/ai/chat.js');

  const answer = 'Visit https://example.com for more information.';

  assert.equal(
    sanitizeResearchAnswer(answer, [], { status: 'not_required' }),
    answer,
  );
});

test('unambiguous casual messages qualify for lightweight context', async () => {
  const { shouldUseLightweightContext } =
    await import('../backend/src/ai/chat.js');

  for (const question of [
    'Hey',
    'Yo',
    'Sup',
    'Yo sup',
    'Hello!',
    'Thanks',
    'Thank you',
    'Good morning',
  ]) {
    assert.equal(
      shouldUseLightweightContext(question),
      true,
      question,
    );
  }
});

test('contextual and substantive messages retain full intelligence', async () => {
  const { shouldUseLightweightContext } =
    await import('../backend/src/ai/chat.js');

  for (const question of [
    'Why?',
    'Continue',
    'Tell me more',
    'What about him?',
    'In 2026',
    'Guess yourself',
    'Who made you?',
    'Recommend a movie',
    'Explain the ending',
    'Remember our discussion',
    'Thanks, but explain why',
  ]) {
    assert.equal(
      shouldUseLightweightContext(question),
      false,
      question,
    );
  }
});

test('research and image requests never use lightweight context', async () => {
  const { shouldUseLightweightContext } =
    await import('../backend/src/ai/chat.js');

  for (const options of [
    { hasImages: true },
    { hasResearch: true },
    { hasReconstructedIntent: true },
  ]) {
    assert.equal(
      shouldUseLightweightContext('Hey', options),
      false,
    );
  }
});

test('natural creator questions retain founder context during follow-ups', () => {
  for (const question of [
    'Who made you?',
    'Who built you?',
    'Who developed you?',
    'Who designed you?',
    'Who created you?',
  ]) {
    const history = [
      { role: 'user', content: question },
      { role: 'assistant', content: 'Subash Boina.' },
    ];

    const prompt = chatInstructions('Who is he?', history, false);

    assert.match(
      prompt,
      /FOUNDER KNOWLEDGE — SUBASH BOINA/,
      question,
    );
    assert.match(prompt, /PRODUCT KNOWLEDGE — INFLIX/);
  }
});

test('identity instructions encourage original expressive introductions', () => {
  const prompt = chatInstructions('Who are you?', [], false);

  assert.match(prompt, /cinematic rhythm and understated wit/i);
  assert.match(prompt, /Generate fresh wording/i);
  assert.match(prompt, /Never use a memorized introduction/i);
});

test('founder instructions encourage dynamic responses without fixed paragraphs', () => {
  const prompt = chatInstructions('Who made you?', [], false);

  assert.match(prompt, /Western-inspired confidence/i);
  assert.match(prompt, /Choose the response length, structure/i);
  assert.match(prompt, /Never force a fixed number of sentences or paragraphs/i);
  assert.match(prompt, /Do not reduce a broad creator question to a name-only statement/i);
});

test('creator intent recognizes natural introduction questions', async () => {
  const { isCreatorIntroduction } =
    await import('../backend/src/ai/chat.js');

  for (const question of [
    'Who created you?',
    'Who built you?',
    'Who made you?',
    'Who developed you?',
    'Who designed you?',
    "Who's your creator?",
    'Who made you bro?',
  ]) {
    assert.equal(isCreatorIntroduction(question), true, question);
  }
});

test('creator intent does not intercept unrelated factual questions', async () => {
  const { isCreatorIntroduction } =
    await import('../backend/src/ai/chat.js');

  for (const question of [
    'Who created Interstellar?',
    'Who built the spaceship?',
    'Who directed Fight Club?',
    'Just tell me your creator name',
    'Who is he?',
    'What is your name?',
  ]) {
    assert.equal(isCreatorIntroduction(question), false, question);
  }
});

test('creator quality validation rejects bare and incorrect attribution', async () => {
  const { isMeaningfulCreatorAnswer } =
    await import('../backend/src/ai/chat.js');

  for (const answer of [
    'Subash Boina.',
    'Subash Boina built me.',
    'Subash Boina created me.',
    'Subash Boina created me for INFLIX.',
    'Someone else created me for INFLIX entertainment.',
  ]) {
    assert.equal(isMeaningfulCreatorAnswer(answer), false, answer);
  }
});

test('creator validation accepts different grounded response styles', async () => {
  const { isMeaningfulCreatorAnswer } =
    await import('../backend/src/ai/chat.js');

  for (const answer of [
    '**Subash Boina** built me into INFLIX to make shared entertainment more interactive.',
    'The person behind me is Subash Boina. I am part of his vision for INFLIX.',
    'INFLIX is where I live, and Subash Boina is the person who brought me here to help people explore movies together.',
  ]) {
    assert.equal(isMeaningfulCreatorAnswer(answer), true, answer);
  }
});

test('creator introductions use expressive inference without increasing token limits', async () => {
  const { selectInferenceProfile } =
    await import('../backend/src/ai/chat.js');

  const profile = selectInferenceProfile('Who built you?');

  assert.equal(profile.temperature, 0.9);
  assert.equal(profile.top_p, 0.95);
  assert.equal(profile.max_completion_tokens, 1024);
  assert.equal(profile.reasoning_effort, 'none');
});

test('creator instructions are focused on the current intent', () => {
  const creator = chatInstructions('Who built you?', [], false);
  const ordinary = chatInstructions('Recommend a movie', [], false);

  assert.match(creator, /CURRENT RESPONSE INTENT — CREATOR INTRODUCTION/);
  assert.doesNotMatch(ordinary, /CURRENT RESPONSE INTENT — CREATOR INTRODUCTION/);
});

test('research instructions preserve actor-character relationships', () => {
  const prompt = buildEntertainmentResearchContext([{
    title: 'Interstellar cast',
    url: 'https://example.com/interstellar',
    snippet: 'Matt Damon plays Dr. Mann. Wes Bentley plays Doyle.',
  }]);

  assert.match(prompt, /actor-to-character relationships/i);
  assert.match(prompt, /Never infer pairings from separate lists/i);
  assert.match(prompt, /Matt Damon plays Dr. Mann/);
  assert.match(prompt, /Wes Bentley plays Doyle/);
});

test('research instructions distinguish production financial metadata', () => {
  const prompt = buildEntertainmentResearchContext([{
    title: 'Film production information',
    url: 'https://example.com/film',
    snippet: 'Production budget and worldwide box office.',
  }]);

  assert.match(prompt, /production budget from box office revenue/i);
  assert.match(prompt, /domestic gross from worldwide gross/i);
  assert.match(prompt, /currency and unit/i);
});

test('research instructions preserve release-year constraints', () => {
  const prompt = buildEntertainmentResearchContext([{
    title: 'Upcoming film releases',
    url: 'https://example.com/releases',
    snippet: 'Announced and released films.',
  }]);

  assert.match(prompt, /verify the release year of each recommended title/i);
  assert.match(prompt, /announced titles for released titles/i);
  assert.match(prompt, /genre, language, mood/i);
});

test('research instructions require claim-specific evidence', () => {
  const prompt = buildEntertainmentResearchContext([{
    title: 'Entertainment information',
    url: 'https://example.com/entertainment',
    snippet: 'Entertainment research evidence.',
  }]);

  assert.match(prompt, /does not establish a relationship/i);
  assert.match(prompt, /Source reputation alone does not establish factual support/i);
  assert.match(prompt, /Omit unsupported details/i);
});

test('link research explains that clickable destinations are supplied', () => {
  const prompt = buildEntertainmentResearchContext(
    [{
      title: 'Fight Club Trailer',
      url: 'https://www.youtube.com/watch?v=abcdefghijk',
      snippet: 'Fight Club movie trailer.',
    }],
    {
      intent: 'link',
      status: 'success',
    },
  );

  assert.match(prompt, /clickable source pills/i);
  assert.match(prompt, /explicitly requested a clickable resource/i);
  assert.match(prompt, /Do not claim a video is official or playable/i);
});

test('YouTube fallback is not presented as verified evidence', () => {
  const prompt = buildEntertainmentResearchContext(
    [],
    {
      intent: 'link',
      status: 'no_evidence',
      fallbackLink: {
        title: 'Search YouTube: Fight Club trailer',
        url: 'https://www.youtube.com/results?search_query=Fight+Club',
      },
    },
  );

  assert.match(prompt, /clickable YouTube search link/i);
  assert.match(prompt, /direct video could not be confirmed/i);
  assert.match(prompt, /Never describe the fallback as a verified video/i);
  assert.doesNotMatch(prompt, /youtube\.com\/results/i);
});

test('YouTube fallback instructions also apply after research timeout', () => {
  const prompt = buildEntertainmentResearchContext(
    [],
    {
      intent: 'link',
      status: 'timeout',
      fallbackLink: {
        title: 'Search YouTube',
        url: 'https://www.youtube.com/results?search_query=Inception',
      },
    },
  );

  assert.match(prompt, /timed out/i);
  assert.match(prompt, /clickable YouTube search link/i);
});

test('ordinary research failures do not promise fallback links', () => {
  const prompt = buildEntertainmentResearchContext(
    [],
    {
      intent: 'metadata',
      status: 'no_evidence',
    },
  );

  assert.doesNotMatch(prompt, /clickable YouTube search link/i);
});
