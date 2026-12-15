
import { tavily } from '@tavily/core';

let client;

function getClient() {
  if (!process.env.TAVILY_API_KEY) {
    return null;
  }

  if (!client) {
    client = tavily();
  }

  return client;
}

export async function searchVisualReferences({
  title,
  category,
  source,
  identities = [],
}) {
  const tavilyClient = getClient();

  if (!tavilyClient) {
    console.warn('Tavily API key is not configured.');
    return [];
  }

  const subject = [
    title,
    category,
    source,
    ...identities,
  ]
    .filter(Boolean)
    .join(' ');

  if (!title?.trim()) {
    return [];
  }

  try {
    const response = await tavilyClient.search(
      `${subject} official information`,
      {
        searchDepth: 'basic',
        maxResults: 5,
        includeAnswer: false,
        safeSearch: true,
      }
    );

    const results = Array.isArray(response.results)
      ? response.results
      : [];

    const seen = new Set();

    return results
      .filter((result) => {
        if (!result.url || !result.title) return false;

        try {
          const url = new URL(result.url);

          if (!['http:', 'https:'].includes(url.protocol)) {
            return false;
          }

          if (seen.has(url.href)) return false;

          seen.add(url.href);
          return true;
        } catch {
          return false;
        }
      })
      .slice(0, 5)
      .map((result) => ({
        title: result.title,
        url: result.url,
        domain: new URL(result.url).hostname.replace(/^www\./, ''),
      }));
  } catch (error) {
    console.error('Tavily search failed:', error.message);
    return [];
  }
}
