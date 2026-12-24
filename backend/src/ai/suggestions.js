export const SUGGESTION_MARKER = '<IZO_FOLLOWUPS>';

export const SUGGESTION_INSTRUCTIONS = `
RESPONSE FOLLOW-UP PROTOCOL:

Write your natural answer first.

For substantive entertainment recommendations,
film discussions, analysis, comparisons, explanations
and entertainment discovery, append two or three
contextual follow-up questions after your answer.

The final line must begin with the exact marker
<IZO_FOLLOWUPS> followed by a valid JSON array.

Required output format:
<IZO_FOLLOWUPS>[{"label":"Short topic","question":"Complete contextual question?","type":"normal"}]

The example demonstrates formatting only.
Never reuse its placeholder content.

Rules:
- Generate original questions relevant to the actual conversation.
- Explore new angles instead of repeating the answer.
- Include the relevant subject in each full question.
- Keep labels short, natural and inviting.
- Respect the user's language and preferences.
- Do not reveal plot twists or spoilers.
- Do not use Markdown fences around the JSON.
- Do not write anything after the JSON array.
- Omit metadata for greetings, acknowledgments,
  simple confirmations, identity introductions
  and completed tasks with no useful follow-up.
- Keep the visible answer complete and natural.
- Never mention the metadata protocol to the user.
`.trim();

export function normalizeSuggestedQuestions(value) {
  if (!Array.isArray(value)) return [];

  const result = [];
  const seen = new Set();

  for (const item of value.slice(0, 12)) {
    if (!item || typeof item !== 'object') continue;

    if (
      typeof item.label !== 'string' ||
      typeof item.question !== 'string' ||
      (item.type !== undefined && item.type !== 'normal')
    ) continue;

    const label = item.label.trim();
    const question = item.question.trim();

    if (
      !label ||
      !question ||
      label.length > 64 ||
      question.length > 300 ||
      /[\r\n<>]/.test(label) ||
      /[\r\n<>]/.test(question)
    ) continue;

    const key = question.toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/[?.!]+$/, '');

    if (seen.has(key)) continue;

    seen.add(key);
    result.push({ label, question, type: 'normal' });

    if (result.length === 3) break;
  }

  return result;
}

export function splitSuggestedQuestions(value) {
  const text = typeof value === 'string' ? value : '';
  const position = text.indexOf(SUGGESTION_MARKER);

  if (position === -1) {
    return {
      answer: text.trim(),
      suggestedQuestions: [],
    };
  }

  const answer = text.slice(0, position).trim();
  const metadata = text.slice(
    position + SUGGESTION_MARKER.length
  ).trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  let suggestedQuestions = [];

  try {
    const decoded = JSON.parse(metadata);

    suggestedQuestions = normalizeSuggestedQuestions(
      Array.isArray(decoded)
        ? decoded
        : decoded?.suggestedQuestions ?? decoded?.questions
    );
  } catch {
    // Optional malformed metadata must not invalidate
    // an otherwise useful answer.
  }

  return { answer, suggestedQuestions };
}

// Prevent metadata from entering the visible stream,
// even when the marker spans multiple provider chunks.
export function createSuggestionStreamGuard(onDelta) {
  let pending = '';
  let hidden = false;

  return {
    reset() {
      pending = '';
      hidden = false;
    },

    async push(delta) {
      if (hidden) return false;

      pending += delta;

      const position = pending.indexOf(SUGGESTION_MARKER);

      if (position !== -1) {
        const visible = pending.slice(0, position);
        pending = '';
        hidden = true;

        return visible ? await onDelta(visible) : false;
      }

      let retained = 0;

      for (
        let length = Math.min(
          pending.length,
          SUGGESTION_MARKER.length - 1
        );
        length > 0;
        length--
      ) {
        if (
          pending.endsWith(
            SUGGESTION_MARKER.slice(0, length)
          )
        ) {
          retained = length;
          break;
        }
      }

      const visible = pending.slice(
        0, pending.length - retained
      );

      pending = pending.slice(
        pending.length - retained
      );

      return visible ? await onDelta(visible) : false;
    },

    async finish() {
      // An unfinished metadata marker is never displayed.
      pending = '';
    },
  };
}
