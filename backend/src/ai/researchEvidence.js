const TRUSTED_ENTERTAINMENT_DOMAINS = new Set([
  'imdb.com',
  'themoviedb.org',
  'rottentomatoes.com',
  'metacritic.com',
  'boxofficemojo.com',
  'the-numbers.com',
  'variety.com',
  'deadline.com',
  'hollywoodreporter.com',
  'indiewire.com',
  'afi.com',
  'bfi.org.uk',
  'tcm.com',
  'rogerebert.com',
  'animenewsnetwork.com',
  'myanimelist.net',
  'anilist.co',
  'crunchyroll.com',
  'ign.com',
  'gamespot.com',
  'playstation.com',
  'xbox.com',
  'nintendo.com',
  'netflix.com',
  'warnerbros.com',
  'universalpictures.com',
  'paramount.com',
  'sonypictures.com',
  'disney.com',
]);

const COMMUNITY_DOMAINS = new Set([
  'quora.com',
  'reddit.com',
  'youtube.com',
  'youtu.be',
  'facebook.com',
  'instagram.com',
  'tiktok.com',
]);

const QUERY_STOP_WORDS = new Set(`
  a an the is are was were be been being
  who what which when where why how
  i me my we our you your he she it its
  this that these those they their
  of in on at by for from to with about
  and or but as into
  tell give gimme recommend suggest
  show find list some please
  can could would should
  latest current today tonight
  including details information
  movie movies film films
  anime manga series show shows
  game games entertainment
  released release releases
  crazy good great best popular
  new top
`.trim().split(/\s+/));

function matchesDomain(hostname, domains) {
  for (const domain of domains) {
    if (
      hostname === domain ||
      hostname.endsWith(`.${domain}`)
    ) {
      return true;
    }
  }

  return false;
}

function tokenize(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) || [];
}

function subjectTerms(question) {
  return [...new Set(
    tokenize(question).filter(term =>
      term.length > 2 &&
      !QUERY_STOP_WORDS.has(term) &&
      !/^\d{4}$/.test(term)
    )
  )];
}

function overlap(terms, text) {
  const words = new Set(tokenize(text));

  return terms.filter(term => words.has(term)).length;
}

export function evaluateEntertainmentEvidence(
  question,
  result,
  intent = 'current',
) {
  if (
    !result ||
    typeof result.title !== 'string' ||
    !result.title.trim() ||
    typeof result.content !== 'string' ||
    !result.content.trim() ||
    typeof result.url !== 'string'
  ) {
    return null;
  }

  let url;

  try {
    url = new URL(result.url);
  } catch {
    return null;
  }

  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    return null;
  }

  const providerScore =
    typeof result.score === 'number' &&
    Number.isFinite(result.score)
      ? Math.max(0, Math.min(1, result.score))
      : 0;

  if (providerScore < 0.25) return null;

  const title = result.title.trim();
  const content = result.content.trim();
  const domain = url.hostname.replace(/^www\./, '');

  const trusted = matchesDomain(
    domain,
    TRUSTED_ENTERTAINMENT_DOMAINS,
  );

  const community = matchesDomain(
    domain,
    COMMUNITY_DOMAINS,
  );

  const terms = subjectTerms(question);
  const titleMatches = overlap(terms, title);
  const evidenceMatches = overlap(
    terms,
    `${title} ${content}`,
  );

  const entertainmentRelevant =
    /\b(?:movies?|films?|cinema|anime|manga|series|television|games?|cast|director|actors?|studio|box office|episodes?|season|streaming)\b/i
      .test(`${title} ${content}`);

  const unrelatedSourceDiscussion =
    /\b(?:news sources?|media bias|source reliability|reliable sources?|trustworthy sources?|unbiased news)\b/i
      .test(title);

  if (
    unrelatedSourceDiscussion &&
    !/\b(?:news sources?|media bias|source reliability|reliable sources?|trustworthy sources?|unbiased news)\b/i
      .test(question)
  ) {
    return null;
  }

  if (
    terms.length > 0 &&
    evidenceMatches === 0 &&
    !entertainmentRelevant
  ) {
    return null;
  }

  if (
    terms.length === 0 &&
    !entertainmentRelevant &&
    !trusted
  ) {
    return null;
  }

  const years = String(question)
    .match(/\b(?:19|20|21)\d{2}\b/g) || [];

  const evidenceYears = new Set(
    `${title} ${content}`
      .match(/\b(?:19|20|21)\d{2}\b/g) || []
  );

  const yearMatch = years.some(
    year => evidenceYears.has(year)
  );

  let rank = providerScore * 50;

  if (trusted) rank += 18;
  if (community) rank -= 15;

  if (entertainmentRelevant) rank += 8;

  if (terms.length) {
    rank += (titleMatches / terms.length) * 20;
    rank += (evidenceMatches / terms.length) * 15;
  }

  if (years.length) {
    rank += yearMatch ? 10 : -10;
  }

  if (community && intent === 'metadata') {
    rank -= 10;
  }

  return {
    result,
    url: url.href,
    domain,
    rank,
  };
}

export function rankEntertainmentEvidence(
  question,
  results,
  intent,
  limit = 5,
) {
  if (!Array.isArray(results)) return [];

  const ranked = results
    .map(result =>
      evaluateEntertainmentEvidence(
        question,
        result,
        intent,
      )
    )
    .filter(Boolean)
    .sort((a, b) => b.rank - a.rank);

  const seen = new Set();

  return ranked
    .filter(item => {
      const canonical = new URL(item.url);
      canonical.hash = '';

      for (const key of [...canonical.searchParams.keys()]) {
        if (
          key.startsWith('utm_') ||
          ['fbclid', 'gclid'].includes(key)
        ) {
          canonical.searchParams.delete(key);
        }
      }

      const key = canonical.href;

      if (seen.has(key)) return false;

      seen.add(key);
      return true;
    })
    .slice(0, limit)
    .map(item => item.result);
}
