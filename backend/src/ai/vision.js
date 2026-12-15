
import OpenAI from 'openai';
import { INFLIX_VISION_SYSTEM_PROMPT } from './prompts.js';
import { buildConversationMessages } from './memory.js';
import { searchVisualReferences } from './research.js';

let client;

function getClient() {
  if (!process.env.GROQ_API_KEY) {
    throw new Error('GROQ_API_KEY is not configured.');
  }

  if (!client) {
    client = new OpenAI({
      apiKey: process.env.GROQ_API_KEY,
      baseURL: 'https://api.groq.com/openai/v1',
    });
  }

  return client;
}

const analysisSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'title',
    'category',
    'source',
    'identities',
    'facts',
    'confidence',
    'answer',
    'sources',
  ],
  properties: {
    title: { type: 'string' },
    category: { type: 'string' },
    source: { type: 'string' },
    identities: {
      type: 'array',
      items: { type: 'string' },
    },
    facts: {
      type: 'array',
      items: { type: 'string' },
    },
    confidence: {
      type: 'string',
      enum: ['high', 'medium', 'low', 'uncertain'],
    },
    answer: { type: 'string' },
    sources: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'url', 'domain'],
        properties: {
          title: { type: 'string' },
          url: { type: 'string' },
          domain: { type: 'string' },
        },
      },
    },
  },
};

export async function analyzeImage({
  imageBuffer,
  mimeType,
  question,
  history = [],
  newImage = false,
}) {
  if (!Buffer.isBuffer(imageBuffer) || !imageBuffer.length) {
    throw new Error('A valid image is required.');
  }

  const image = `data:${mimeType};base64,${imageBuffer.toString('base64')}`;

  const conversation = buildConversationMessages(
    history,
    question?.trim() || 'Identify this image.',
    image
  );

  const response = await getClient().chat.completions.create({
    model: process.env.GROQ_MODEL || 'qwen/qwen3.8-27b',

    messages: [
      {
        role: 'system',
        content: INFLIX_VISION_SYSTEM_PROMPT,
      },
      ...conversation,
    ],

    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'inflix_visual_analysis',
        strict: true,
        schema: analysisSchema,
      },
    },

    max_completion_tokens: 700,
    reasoning_effort: 'none',
  });

  const content = response.choices[0]?.message?.content;

  if (!content) {
    throw new Error('Groq returned an empty visual analysis.');
  }

  let analysis;

  try {
    analysis = JSON.parse(content);
  } catch {
    throw new Error('Groq returned invalid structured visual analysis.');
  }

  // Research only on the first image in a conversation.
  if (newImage) {
    analysis.sources = await searchVisualReferences({
      title: analysis.title,
      category: analysis.category,
      source: analysis.source,
      identities: analysis.identities,
    });
  }

  return analysis;
}
