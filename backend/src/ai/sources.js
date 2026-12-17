export function normalizeAiSources(sources) {
  if (!Array.isArray(sources)) return [];

  return sources.slice(0, 6).flatMap((source) => {
    if (!source || typeof source !== 'object') return [];

    try {
      const url = new URL(source.url);

      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password
      ) {
        return [];
      }

      const title =
        typeof source.title === 'string'
          ? source.title.trim().slice(0, 240)
          : '';

      if (!title) return [];

      const domain =
        typeof source.domain === 'string' && source.domain.trim()
          ? source.domain.trim().slice(0, 120)
          : url.hostname.replace(/^www\./, '');

      return [{ title, url: url.href, domain }];
    } catch {
      return [];
    }
  });
}
