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
export function selectChatHistory(history, question, {
  lightweight = false,
  focusedResearch = false,
} = {}) {
  const messages = normalizeHistory(history);
  const turns = [];

  for (const message of messages) {
    if (message.role === 'user' || !turns.length) turns.push([]);
    turns.at(-1).push(message);
  }

  if (!turns.length) return [];

  const recall = /\b(earlier|previous|remember|recap|compare|continue|summary|summarize|again|before)\b/i.test(question);
  const budget = recall ? 3000 : lightweight ? 300 : 2000;

  const messageCost = message =>
    Math.ceil(Buffer.byteLength(message.content, 'utf8') / 4) + 5;

  const turnCost = turn =>
    turn.reduce((sum, message) => sum + messageCost(message), 0);

  const terms = contextTerms(question);

  // Only narrow context for explicit, self-contained research requests.
  // Ambiguous references and recall requests retain normal continuity.
  // Recognize an explicit subject before a possessive reference.
  const namedSubject = question.match(
    /\b(?:tell me about|give me information about|give me details about)\s+([^,;?!]+),\s*(?:its|his|her|their)\b/i
  );

  const explicitSubject = Boolean(
    namedSubject &&
    contextTerms(namedSubject[1]).size > 0 &&
    !/\b(?:this|that|these|those|it|its|he|him|his|she|her|they|them|their|same|another|previous|earlier)\b/i.test(namedSubject[1])
  );

  const standaloneResearch =
    focusedResearch &&
    !recall &&
    /\b(?:cast|director|budget|runtime|release date|box office|cinematographer|composer)\b/i.test(question) &&
    (
      explicitSubject ||
      !/\b(?:this|that|these|those|it|its|he|him|his|she|her|they|them|their|same|another|also)\b/i.test(question)
    );

  const genericResearchTerms = new Set([
    'tell', 'give', 'show', 'find', 'movie', 'movies',
    'film', 'films', 'cast', 'director', 'budget',
    'production', 'runtime', 'release', 'date',
    'box', 'office', 'cinematographer', 'composer',
    'details', 'information', 'including', 'include',
    'name', 'names', 'cost', 'much', 'list',
  ]);

  const subjectTerms = [...terms].filter(
    term => !genericResearchTerms.has(term)
  );

  const narrowContext =
    standaloneResearch && subjectTerms.length > 0;

  if (!narrowContext && turnCost(messages) <= budget) {
    return messages;
  }

  const viewingPreferencePattern =
    /\b(?:movies?|films?|series|shows?|anime|documentaries|thrillers?|horror|comedy|romance|drama|sci-fi|fantasy|action|mystery|crime|animation|no spoilers)\b/i;

  const viewingRecommendation =
    (/\b(?:recommend|suggest|recommendations|suggestions)\b/i.test(question) &&
      viewingPreferencePattern.test(question)) ||
    /\b(?:what|which|something|anything)\b.{0,60}\bwatch\b/i.test(question);
  const preferencePattern = /\b(my name|my favorite|my favourite|i (?:prefer|love|like|hate|watched)|remember|no spoilers)\b/i;

  const ranked = turns.map((turn, index) => {
    const words = contextTerms(turn.map(message => message.content).join(' '));
    const userText = turn.filter(message => message.role === 'user')
      .map(message => message.content).join(' ');
    const userWords = contextTerms(userText);

    let score = 0;

    for (const term of terms) {
      if (words.has(term)) score += 2;
      if (userWords.has(term)) score += 2;
    }

    if (preferencePattern.test(userText)) {
      score += 1;

      if (viewingRecommendation && viewingPreferencePattern.test(userText)) {
        score += 2;
      }
    }

    return { index, turn, cost: turnCost(turn), score };
  });

  // For a new, explicitly named research subject, exclude unrelated
  // turns while retaining relevant facts and established preferences.
  if (narrowContext) {
    const relevantTurns = ranked.filter(item => {
      const words = contextTerms(
        item.turn.map(message => message.content).join(' ')
      );

      const userText = item.turn
        .filter(message => message.role === 'user')
        .map(message => message.content)
        .join(' ');

      return subjectTerms.some(term => words.has(term)) ||
        preferencePattern.test(userText);
    });

    const focused = [];

    let remaining = Math.min(budget, 1200);

    for (const item of relevantTurns.slice().reverse()) {
      if (item.cost > remaining) continue;

      focused.unshift(...item.turn);
      remaining -= item.cost;
    }

    return focused;
  }

  const selected = new Map();
  let remaining = budget;

  function take(item) {
    if (selected.has(item.index) || item.cost > remaining) return false;
    selected.set(item.index, item.turn);
    remaining -= item.cost;
    return true;
  }

  function shorten(message, allowance) {
    const maxBytes = Math.max(0, (allowance - 5) * 4);
    if (maxBytes < 4) return null;
    if (messageCost(message) <= allowance) return message;

    const marker = ' [...] ';
    const available = maxBytes - Buffer.byteLength(marker);
    if (available < 4) return null;

    const characters = Array.from(message.content);
    let left = '';
    let right = '';
    let leftBytes = 0;
    let rightBytes = 0;
    const headLimit = Math.floor(available * 0.65);
    const tailLimit = available - headLimit;

    for (const character of characters) {
      const size = Buffer.byteLength(character);
      if (leftBytes + size > headLimit) break;
      left += character;
      leftBytes += size;
    }

    for (let i = characters.length - 1; i >= 0; i--) {
      const character = characters[i];
      const size = Buffer.byteLength(character);
      if (rightBytes + size > tailLimit) break;
      right = character + right;
      rightBytes += size;
    }

    return { ...message, content: left + marker + right };
  }

  const newest = ranked.slice().reverse();
  const latest = newest[0];

  // Preserve the newest complete turn when it fits.
  if (!take(latest)) {
    // An oversized turn must not bypass the context budget.
    const allowance = Math.floor(budget / latest.turn.length);
    const shortened = latest.turn
      .map(message => shorten(message, allowance))
      .filter(Boolean);

    const cost = turnCost(shortened);

    if (shortened.length && cost <= remaining) {
      selected.set(latest.index, shortened);
      remaining -= cost;
    }
  }

  // Keep relevant older facts before filling with recent history.
  const relevant = ranked
    .filter(item => item.score >= 2)
    .sort((a, b) => b.score - a.score || b.index - a.index);

  // Reserve roughly half of the remaining capacity for relevant recall.
  const recallLimit = Math.ceil(remaining * 0.5);
  let recallUsed = 0;

  for (const item of relevant) {
    if (selected.has(item.index)) continue;
    if (recallUsed + item.cost > recallLimit) continue;
    if (take(item)) recallUsed += item.cost;
  }

  // Preserve conversational continuity.
  for (const item of newest) {
    if (selected.has(item.index)) continue;
    if (!take(item)) break;
  }

  // Fill unused capacity with relevant older turns.
  for (const item of relevant) take(item);

  return [...selected.entries()]
    .sort(([a], [b]) => a - b)
    .flatMap(([, turn]) => turn);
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
