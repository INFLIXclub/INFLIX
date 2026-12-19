import { randomUUID } from 'node:crypto';
import { z } from 'zod/v3';
import emojis from './reactions.json' with { type: 'json' };

// Some keyboards omit the emoji presentation selector, especially on hearts.
const key = (emoji) => emoji.replaceAll('\uFE0F', '');
const supported = new Map(emojis.map((emoji) => [key(emoji), emoji]));
const selection = z.string().max(8).transform((value) => supported.get(key(value))).pipe(z.enum(emojis));

export function roomReaction(data, personId, name) {
  return { id: randomUUID(), personId, name, emoji: selection.parse(data?.emoji) };
}
