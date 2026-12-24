export type AiResponse = {
  answer?: string;
  analysis?: unknown;
  error?: string;
  session?: {
    id?: string;
    mode?: string;
    roomCode?: string;
    version?: number;
    messages?: Array<Record<string, unknown>>;
  };
};

export async function readAiResponse(
  response: Response,
  onDelta: (content: string) => void,
): Promise<AiResponse> {
  const contentType = response.headers.get('Content-Type') || '';

  // Preserve compatibility with existing JSON endpoints,
  // image analysis and ordinary HTTP errors.
  if (!response.ok || !contentType.includes('text/event-stream')) {
    return response.json().catch(() => ({}));
  }

  if (!response.body) {
    throw new Error('IZO returned an empty response stream.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();

  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();

      buffer += decoder.decode(value, { stream: !done });

      let boundary: RegExpExecArray | null;

      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, boundary.index);

        buffer = buffer.slice(
          boundary.index + boundary[0].length,
        );

        let event = 'message';
        const dataLines: string[] = [];

        for (const line of frame.split(/\r?\n/)) {
          if (line.startsWith('event:')) {
            event = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).replace(/^ /, ''));
          }
        }

        if (!dataLines.length) continue;

        const data = JSON.parse(dataLines.join('\n'));

        if (event === 'delta') {
          if (typeof data.content === 'string') {
            onDelta(data.content);
          }
        } else if (event === 'done') {
          return data;
        } else if (event === 'error') {
          throw new Error(
            data.error || 'IZO could not finish the response. Please retry.',
          );
        }
      }

      if (buffer.length > 16 * 1024 * 1024) {
        throw new Error('IZO returned an oversized stream event.');
      }

      if (done) {
        throw new Error(
          'The response was interrupted. Check the conversation or retry.',
        );
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
