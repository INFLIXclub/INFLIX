
const MAX_MESSAGES = 20;
const MAX_MESSAGE_LENGTH = 4000;

export function normalizeHistory(value) {
  if (!Array.isArray(value)) return [];

  return value
    .filter((message) =>
      message &&
      ['user', 'assistant'].includes(message.role) &&
      typeof message.content === 'string' &&
      message.content.trim().length > 0
    )
    .slice(-MAX_MESSAGES)
    .map((message) => ({
      role: message.role,
      content: message.content.trim().slice(0, MAX_MESSAGE_LENGTH),
    }));
}

export function buildConversationMessages(history, question, image) {
  const messages = normalizeHistory(history).map((message) => ({
    role: message.role,
    content: message.content,
  }));

  messages.push({
    role: 'user',
    content: image
      ? [
          { type: 'text', text: question },
          { type: 'image_url', image_url: { url: image } },
        ]
      : question,
  });

  return messages;
}
