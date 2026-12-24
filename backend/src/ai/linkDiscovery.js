export function detectEntertainmentLinkIntent(question) {
  if (
    typeof question !== 'string' ||
    !question.trim() ||
    question.length > 700
  ) {
    return null;
  }

  const value = question.trim();

  const request =
    /\b(?:give me|gimme|send me|show me|find me|get me|share|provide|link|links|where can i|where can we|i want to watch)\b/i.test(value);

  const trailer = /\b(?:trailers?|teasers?)\b/i.test(value);

  const youtube = /\b(?:youtube|youtu\.be)\b/i.test(value);

  const videoResource =
    /\b(?:video essays?|analysis videos?|review videos?|interviews?|behind the scenes|soundtracks?|music videos?|movie clips?|film clips?)\b/i.test(value);

  const platform = /\b(?:imdb|tmdb|rotten tomatoes|letterboxd|myanimelist)\b/i.test(value);

  const officialWebsite =
    /\bofficial (?:website|site|page)\b/i.test(value);

  const directTrailerRequest =
    /^(?:please\s+)?(?:watch|find|show|send|give|get|gimme)\b/i.test(value);

  if (!request && !(trailer && directTrailerRequest)) {
    return null;
  }

  if (trailer) {
    return {
      type: 'trailer',
      platform: youtube ? 'youtube' : null,
    };
  }

  if (youtube || videoResource) {
    return {
      type: 'video',
      platform: youtube ? 'youtube' : null,
    };
  }

  if (platform) {
    return {
      type: 'reference',
      platform: null,
    };
  }

  if (officialWebsite) {
    return {
      type: 'website',
      platform: null,
    };
  }

  return null;
}

export function buildEntertainmentLinkQuery(question) {
  const intent = detectEntertainmentLinkIntent(question);

  if (!intent) return '';

  let query = question.trim()
    .replace(/\s+/g, ' ')
    .replace(
      /^(?:please\s+)?(?:give me|gimme|send me|show me|find me|get me|provide me with|share)\s+/i,
      '',
    )
    .replace(/\b(?:links?|urls?)\b/gi, '')
    .replace(/[?!.,]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (intent.type === 'trailer') {
    if (!/\bofficial\b/i.test(query)) {
      query += ' official';
    }

    if (!/\byoutube\b/i.test(query)) {
      query += ' YouTube';
    }
  }

  return query.trim().slice(0, 700);
}

export function isYouTubeVideoUrl(value) {
  if (typeof value !== 'string') return false;

  try {
    const url = new URL(value);

    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port
    ) {
      return false;
    }

    const host = url.hostname.toLowerCase();
    const validId = /^[A-Za-z0-9_-]{11}$/;

    if (host === 'youtu.be') {
      return validId.test(url.pathname.slice(1));
    }

    if (![
      'youtube.com',
      'www.youtube.com',
      'm.youtube.com',
    ].includes(host)) {
      return false;
    }

    if (url.pathname === '/watch') {
      return validId.test(url.searchParams.get('v') || '');
    }

    const match = url.pathname.match(
      /^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{11})\/?$/
    );

    return Boolean(match);
  } catch {
    return false;
  }
}

export function rankEntertainmentLinks(question, results) {
  const intent = detectEntertainmentLinkIntent(question);

  if (!intent || !Array.isArray(results)) return [];

  const requireYouTube =
    intent.platform === 'youtube' ||
    intent.type === 'trailer';

  return results
    .filter(result => {
      if (
        !result ||
        typeof result.url !== 'string' ||
        typeof result.title !== 'string' ||
        !result.title.trim()
      ) {
        return false;
      }

      if (requireYouTube) {
        return isYouTubeVideoUrl(result.url);
      }

      return true;
    })
    .map((result, index) => {
      let rank = -index;

      if (isYouTubeVideoUrl(result.url)) {
        rank += 20;
      }

      if (
        intent.type === 'trailer' &&
        /\b(?:trailer|teaser)\b/i.test(result.title)
      ) {
        rank += 15;
      }

      if (/\bofficial\b/i.test(result.title)) {
        rank += 5;
      }

      return { result, rank };
    })
    .sort((a, b) => b.rank - a.rank)
    .map(item => item.result);
}

export function buildYouTubeSearchFallback(question) {
  const intent = detectEntertainmentLinkIntent(question);

  if (!intent) return null;

  if (
    intent.type !== 'trailer' &&
    intent.platform !== 'youtube'
  ) {
    return null;
  }

  // Do not create misleading links for unresolved references.
  if (
    /\b(?:its|this movie|this film|this anime|this series|this show|that movie|that film|that anime|that series|that show|that one|this one)\b/i
      .test(question)
  ) {
    return null;
  }

  const query = buildEntertainmentLinkQuery(question)
    .replace(/\b(?:youtube|youtu\.be)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  const subject = query
    .replace(/\b(?:the|a|an|on|for|of|to|official|movie|film|trailer|trailers|teaser|teasers|video|videos|link|links|watch|search)\b/gi, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .trim();

  if (subject.length < 2) return null;

  const url = new URL('https://www.youtube.com/results');

  url.searchParams.set('search_query', query);

  return {
    title: `Search YouTube: ${query}`.slice(0, 240),
    url: url.href,
    domain: 'youtube.com',
    snippet:
      'Application-generated YouTube search destination. Not a retrieved video or verified factual source.',
    score: null,
  };
}
