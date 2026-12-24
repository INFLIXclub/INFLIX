import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import OpenAI from 'openai';
import { analyzeImage } from '../backend/src/ai/vision.js';

async function createImage() {
  return sharp({
    create: {
      width: 160,
      height: 160,
      channels: 3,
      background: 'red',
    },
  }).png().toBuffer();
}

function mockProvider(t, report, requests) {

  process.env.GROQ_API_KEY = 'test';

  t.mock.method(
    OpenAI.Chat.Completions.prototype,
    'create',
    async request => {
      requests.push(request);

      return {
        choices: [{
          finish_reason: 'stop',
          message: {
            content: JSON.stringify(report),
          },
        }],
      };
    },
  );
}

function report(overrides = {}) {
  return {
    title: 'Image analysis',
    category: 'object',
    source: '',
    description: 'A red square.',
    objects: ['red square'],
    visibleText: [],
    identities: [],
    facts: [],
    limitations: [],
    confidence: 'high',
    answer: 'The image contains a red square.',
    sources: [],
    metadata: [],
    suggestedQuestions: [],
    ...overrides,
  };
}

test('informal identity questions use brief visual inference', async t => {
  const requests = [];
  mockProvider(t, report(), requests);
  const imageBuffer = await createImage();

  for (const question of [
    'whos he',
    'whos this',
    'whos that',
    "who's he?",
    'who is he?',
    'who is this character?',
  ]) {
    await analyzeImage({
      imageBuffer,
      mimeType: 'image/png',
      question,
      newImage: true,
    });

    const request = requests.at(-1);

    assert.equal(
      request.response_format.json_schema.name,
      'izo_visible_evidence',
      `Incorrect vision profile for: ${question}`,
    );

    assert.equal(request.max_completion_tokens, 1500);
    assert.equal(request.reasoning_effort, 'low');
  }
});

test('detailed visual questions retain full analysis', async t => {
  const requests = [];
  mockProvider(t, report(), requests);

  await analyzeImage({
    imageBuffer: await createImage(),
    mimeType: 'image/png',
    question: 'Describe this image in detail',
    newImage: true,
  });

  assert.equal(
    requests[0].response_format.json_schema.name,
    'inflix_visual_analysis',
  );

  assert.equal(requests[0].max_completion_tokens, 3000);
});

test('valid full analysis accepts an empty optional description', async t => {
  const requests = [];

  mockProvider(t, report({
    description: '',
    answer: 'The image contains a red square.',
  }), requests);

  const result = await analyzeImage({
    imageBuffer: await createImage(),
    mimeType: 'image/png',
    question: 'What color is this image?',
    newImage: true,
  });

  assert.equal(result.answer, 'The image contains a red square.');
  assert.equal(requests.length, 1);
});

test('full analysis rejects a missing meaningful answer', async t => {
  const requests = [];

  mockProvider(t, report({
    answer: '',
  }), requests);

  await assert.rejects(
    analyzeImage({
      imageBuffer: await createImage(),
      mimeType: 'image/png',
      question: 'Describe this image in detail',
      newImage: true,
    }),
    error => error.code === 'invalid_structure',
  );
});
