const MAX_CONTEXT_MESSAGES = 100;
const MAX_CONTEXT_CHARACTERS = 80_000;
const MAX_MESSAGE_LENGTH = 12_000;

// Persistence is handled by the session store. This function only bounds the
// context sent to the model so a long-running room cannot exceed its context
// window. Older messages remain stored and visible in the conversation.
export function normalizeHistory(value) {
  if (!Array.isArray(value)) return [];

  const normalized = value
    .filter((message) =>
      message &&
      ['user', 'assistant'].includes(message.role) &&
      typeof message.content === 'string' &&
      message.content.trim().length > 0
    )
    .map((message) => ({
      role: message.role,
      content: message.content.trim().slice(0, MAX_MESSAGE_LENGTH),
    }));

  const selected = [];
  let characters = 0;
  for (let index = normalized.length - 1; index >= 0; index--) {
    const message = normalized[index];
    if (selected.length >= MAX_CONTEXT_MESSAGES) break;
    if (selected.length && characters + message.content.length > MAX_CONTEXT_CHARACTERS) break;
    selected.unshift(message);
    characters += message.content.length;
  }
  return selected;
}

// Only operate on the already visibility-filtered session. Never write this
// selection back to storage. Preserve complete turns, including long last replies.
export function selectChatHistory(history, question) {
  const messages = normalizeHistory(history);
  const turns = [];
  for (const message of messages) {
    if (message.role === 'user' || !turns.length) turns.push([]);
    turns.at(-1).push(message);
  }
  // Leave extra room for explicit recall and detailed follow-ups.
  const budget = /\b(earlier|previous|remember|recap|compare|continue|summary|summarize|again|before)\b/i.test(question)
    ? 3000 : 2000;
  const terms = contextTerms(question);
  const ranked = turns.map((turn, index) => {
    const text = turn.map(item => item.content).join(' ');
    const cost = Math.ceil(Buffer.byteLength(text) / 4) + 5 * turn.length;
    const words = contextTerms(text);
    let score = 0;
    for (const term of terms) if (words.has(term)) score++;
    if (/\b(my name|i (?:prefer|love|like|hate|watched)|remember|no spoilers)\b/i.test(turn[0].content)) score++;
    return { index, cost, score };
  });
  if (ranked.reduce((sum, turn) => sum + turn.cost, 0) <= budget) return messages;

  const selected = new Set();
  let remaining = budget;
  function take({ index, cost }) {
    if (selected.has(index) || (selected.size && cost > remaining)) return;
    remaining -= cost;
    selected.add(index);
  }
  const newest = ranked.slice().reverse();
  for (const turn of newest) {
    if (selected.size && remaining - turn.cost < budget * 0.3) break;
    take(turn);
  }
  for (const turn of newest.filter(item => item.score).sort((a, b) => b.score - a.score)) take(turn);
  for (const turn of newest) take(turn);
  return turns.filter((_, index) => selected.has(index)).flat();
}

function imageDataUrl(image) {
  if (!image || !Buffer.isBuffer(image.buffer) || !image.buffer.length) return null;
  const mimeType = ['image/jpeg', 'image/png', 'image/webp'].includes(image.mimeType)
    ? image.mimeType
    : 'image/jpeg';
  return `data:${mimeType};base64,${image.buffer.toString('base64')}`;
}

export function buildConversationMessages(history, question, images = []) {
  const messages = normalizeHistory(history).map((message) => ({
    role: message.role,
    content: message.content,
  }));

  const content = [{ type: 'text', text: question }];
  const usableImages = (Array.isArray(images) ? images : []).slice(-3);
  usableImages.forEach((image, index) => {
    const url = imageDataUrl(image);
    if (!url) return;
    content.push({
      type: 'text',
      text: usableImages.length > 1
        ? `Image ${index + 1} (${image.isCurrent ? 'newly uploaded' : 'earlier conversation context'}):`
        : 'Image attached to this message:',
    });
    content.push({ type: 'image_url', image_url: { url } });
  });

  messages.push({
    role: 'user',
    content: content.length === 1 ? question : content,
  });

  return messages;
}

// Select visual context only when the current question relates to it.
const IMAGE_CONTEXT_STOP_WORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'do', 'does', 'did',
  'what', 'when', 'where', 'why', 'how', 'who', 'which', 'can', 'could',
  'would', 'should', 'please', 'tell', 'me', 'about', 'with', 'from',
  'this', 'that', 'these', 'those', 'and', 'or', 'to', 'of', 'in',
  'on', 'for', 'it', 'its', 'he', 'him', 'his', 'she', 'her', 'they',
  'them', 'their', 'was', 'were', 'is', 'are'
]);

function contextTerms(value) {
  return new Set(
    String(value || '')
      .toLowerCase()
      .match(/[a-z0-9]{3,}/g)
      ?.filter((word) => !IMAGE_CONTEXT_STOP_WORDS.has(word)) || [],
  );
}

export function isRelevantImageContext(question, imageContext, { directFollowUp = false } = {}) {
  const questionText = String(question || '').trim().toLowerCase();
  const contextText = String(imageContext || '');

  if (!questionText || !contextText.trim()) return false;

  if (
    directFollowUp &&
    /\b(this|that|it|he|him|his|she|her|they|them|character|scene|picture|image|photo|screenshot|guess|movie|film)\b/i.test(questionText)
  ) {
    return true;
  }

  if (
    /\b(earlier|previous|uploaded|attached|that|this)\b.{0,35}\b(image|picture|photo|screenshot|character|scene)\b/i.test(questionText) ||
    /\b(image|picture|photo|screenshot)\b.{0,35}\b(earlier|previous|uploaded|attached)\b/i.test(questionText) ||
    /\b(back to|return to|referring to)\b.{0,50}\b(image|picture|photo|screenshot|anime|character|scene)\b/i.test(questionText)
  ) {
    return true;
  }

  const questionTerms = contextTerms(questionText);
  const imageTerms = contextTerms(contextText);

  if (!questionTerms.size || !imageTerms.size) return false;

  let overlap = 0;
  for (const term of questionTerms) {
    if (imageTerms.has(term)) overlap++;
  }

  const threshold = questionTerms.size <= 2 ? 1 : 2;
  return overlap >= threshold && overlap / questionTerms.size >= 0.2;
}

// Return only image-bearing user-message sequences relevant to this question.
export function selectRelevantImageSequences(question, messages) {
  if (!Array.isArray(messages) || !messages.length) return [];

  const imageMessages = messages.filter((message) =>
    message?.role === 'user' &&
    Array.isArray(message.attachmentIds) &&
    message.attachmentIds.length > 0
  );

  if (!imageMessages.length) return [];

  const latestMessage = messages.at(-1);
  const latestImageMessage = imageMessages.at(-1);
  const latestImageIndex = messages.indexOf(latestImageMessage);
  const latestImageIsCurrentTopic =
    latestMessage?.role === 'assistant' &&
    messages.slice(latestImageIndex + 1).every((message) => message.role === 'assistant');

  return imageMessages
    .filter((message) => {
      const assistantMessage = messages.find((candidate) =>
        candidate.role === 'assistant' &&
        (candidate.sequence ?? 0) > (message.sequence ?? 0)
      );

      const visualContext = [
        message.content,
        assistantMessage?.content,
        assistantMessage?.analysis?.description,
        ...(assistantMessage?.analysis?.objects || []),
        ...(assistantMessage?.analysis?.identities || []),
        ...(assistantMessage?.analysis?.facts || []),
        ...(assistantMessage?.analysis?.visibleText || []),
      ].filter(Boolean).join('\n');

      const isLatestImage = message === latestImageMessage;
      return isRelevantImageContext(question, visualContext, {
        directFollowUp: isLatestImage && latestImageIsCurrentTopic,
      });
    })
    .map((message) => message.sequence);
}
