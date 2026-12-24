import {
  measureResearch,
  metric,
  failureKind,
  providerContext,
  throwIfCancelled,
} from './telemetry.js';
import { tavily } from '@tavily/core';

import {
  detectEntertainmentLinkIntent,
  buildEntertainmentLinkQuery,
  rankEntertainmentLinks,
  buildYouTubeSearchFallback,
} from './linkDiscovery.js';

import {
  rankEntertainmentEvidence,
} from './researchEvidence.js';

let client;

function getClient() {
  if (!process.env.TAVILY_API_KEY) return null;
  if (!client) client = tavily();
  return client;
}

export function buildVisualSearchQuery({ title, category, source, identities = [] }) {
  const clean = (value) => typeof value === 'string' ? value.trim() : '';
  const cleanTitle = clean(title);
  if (!cleanTitle) return '';

  const cleanCategory = clean(category).toLowerCase();
  const cleanSource = clean(source);
  const cleanIdentities = Array.isArray(identities)
    ? identities.filter((item) => typeof item === 'string' && item.trim()).slice(0, 2)
    : [];

  const identity = cleanIdentities.join(' ');
  const subject = [cleanTitle, identity, cleanSource].filter(Boolean).join(' ');

  if (/anime|manga/.test(cleanCategory)) {
    return `${subject} anime manga character creator author studio release year genre official profile`;
  }

  if (/movie|film|television|tv|series/.test(cleanCategory)) {
    return `${subject} film television director cast release year genre runtime production budget`;
  }

  if (/game/.test(cleanCategory)) {
    return `${subject} video game character developer official information release date platforms genre`;
  }

  if (/product|brand/.test(cleanCategory)) {
    return `${subject} product model specifications manufacturer official features reviews`;
  }

  if (/landmark|place|building/.test(cleanCategory)) {
    return `${subject} location history architecture official information`;
  }

  if (/character|franchise/.test(cleanCategory)) {
    return `${subject} fictional character franchise creator official`;
  }

  return `${subject} reliable background information`;
}

export async function searchVisualReferences({ title, category, source, identities = [] }) {
  const tavilyClient = getClient();
  const query = buildVisualSearchQuery({ title, category, source, identities });
  if (!tavilyClient || !query) return [];

  try {
    const response = await measureResearch(() => tavilyClient.search(query, {
      searchDepth: 'advanced',
      timeout: 8,
      maxResults: 5,
      includeAnswer: false,
      includeRawContent: false,
      safeSearch: true,
    }));

    const results = Array.isArray(response.results) ? response.results : [];
    const seen = new Set();
    return results
      .filter((result) => {
        if (!result.url || !result.title) return false;
        try {
          const url = new URL(result.url);
          if (!['http:', 'https:'].includes(url.protocol) || seen.has(url.href)) return false;
          if (typeof result.score === 'number' && result.score < 0.25) return false;
          seen.add(url.href);
          return true;
        } catch {
          return false;
        }
      })
      .slice(0, 5)
      .map((result) => ({
        title: String(result.title).slice(0, 240),
        url: result.url,
        domain: new URL(result.url).hostname.replace(/^www\./, ''),
        snippet: typeof result.content === 'string' ? result.content.slice(0, 900) : '',
        score: typeof result.score === 'number' ? result.score : null,
      }));
  } catch (error) {
    metric('research_failure', { reason: failureKind(error) });
    return [];
  }
}

// INFLIX AI: live entertainment research

const TEMPORAL_FOLLOW_UP = /^(?:(?:what about|how about|only|from|in|during|for|and)\s+)*((?:19|20|21)\d{2}|this year|last year|next year)[\s?.!]*$/i;

const RESEARCH_MEDIA = new Set([
  'movie', 'movies', 'film', 'films',
  'anime', 'manga', 'series', 'show', 'shows',
  'documentary', 'documentaries',
  'sitcom', 'sitcoms',
]);

const RESEARCH_DESCRIPTORS = new Set([
  'psychological', 'thriller', 'thrillers',
  'horror', 'action', 'comedy', 'romantic',
  'romance', 'drama', 'crime', 'mystery',
  'science', 'fiction', 'sci-fi', 'fantasy',
  'adventure', 'animated', 'historical',
  'supernatural', 'survival', 'suspense',
  'korean', 'japanese', 'indian', 'chinese',
  'english', 'french', 'spanish', 'thai',
  'american', 'british', 'international',
  'telugu', 'tamil', 'hindi', 'malayalam',
  'bollywood', 'hollywood', 'k-drama',
  'good', 'great', 'best', 'popular',
  'underrated', 'dark', 'lighthearted',
  'crazy', 'wild', 'weird', 'intense',
  'mind-blowing', 'mind-bending', 'twisted',
  'disturbing', 'unusual', 'unique',
  'fun', 'funny', 'scary', 'emotional',
  'exciting', 'chill', 'relaxing',
  'gripping', 'bizarre', 'surreal',
]);

function extractResearchTopic(content) {
  if (typeof content !== 'string' ||
      content.length > 160) return '';

  let topic = content.trim().toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '');

  const request = /^(?:please\s+)?(?:recommend|suggest|give me|gimme|show me|list|find me|what are|what should)\s+/;

  if (!request.test(topic)) return '';

  topic = topic
    .replace(request, '')
    .replace(/^(?:me\s+)?(?:some\s+|a\s+|the\s+)?/, '')
    .replace(/\s+(?:released\s+)?(?:in|from|during|for)\s+(?:19|20|21)\d{2}$/, '')
    .replace(/\s+(?:(?:from|for|in|during)\s+)?(?:this|last|next)\s+year$/, '')
    .replace(/\s+(?:(?:to watch|for)\s+)?(?:today|tonight)$/, '')
    .replace(/\s+to watch$/, '')
    .replace(/\s+(?:suggestions?|recommendations?|picks?|options?)$/, '')
    .trim();

  const words = topic.split(' ');

  if (!words.length || words.length > 10) return '';

  if (!words.some(word => RESEARCH_MEDIA.has(word))) {
    return '';
  }

  // Reject the entire expansion if any term is unknown.
  if (!words.every(word =>
    RESEARCH_MEDIA.has(word) ||
    RESEARCH_DESCRIPTORS.has(word)
  )) return '';

  return words.join(' ');
}

const RESEARCH_GENRES = new Set([
  'psychological', 'thriller', 'thrillers',
  'horror', 'action', 'comedy', 'romantic',
  'romance', 'drama', 'crime', 'mystery',
  'science', 'fiction', 'sci-fi', 'fantasy',
  'adventure', 'animated', 'historical',
  'supernatural', 'survival', 'suspense',
]);

const RESEARCH_LANGUAGES = new Set([
  'korean', 'japanese', 'indian', 'chinese',
  'english', 'french', 'spanish', 'thai',
  'american', 'british', 'international',
  'telugu', 'tamil', 'hindi', 'malayalam',
  'bollywood', 'hollywood', 'k-drama',
]);

function resolveResearchYear(period, now) {
  if (!period) return null;

  const value = period.toLowerCase();
  const currentYear = now.getUTCFullYear();

  const year = value === 'this year'
    ? currentYear
    : value === 'last year'
      ? currentYear - 1
      : value === 'next year'
        ? currentYear + 1
        : Number(value);

  return Number.isInteger(year) ? year : null;
}

function extractRequestedResearchYear(content, now) {
  const value = content.trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ');

  const explicit = value.match(
    /\b(?:in|from|during|for)\s+((?:19|20|21)\d{2})$/i,
  );

  if (explicit) {
    return resolveResearchYear(explicit[1], now);
  }

  const relative = value.match(
    /\b(this year|last year|next year)$/i,
  );

  return relative
    ? resolveResearchYear(relative[1], now)
    : null;
}

function parseResearchRefinement(content, now) {
  const value = content.trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '');

  const temporal = value.match(TEMPORAL_FOLLOW_UP);

  if (temporal) {
    const year = resolveResearchYear(temporal[1], now);

    return year === null
      ? null
      : { type: 'year', year };
  }

  const match = value.match(
    /^(?:what about|how about|only|instead|just)\s+(.+)$/,
  );

  if (!match) return null;

  const words = match[1].split(' ');

  if (!words.length || words.length > 4) return null;

  if (!words.every(word =>
    RESEARCH_GENRES.has(word) ||
    RESEARCH_LANGUAGES.has(word)
  )) return null;

  return {
    type: 'descriptors',
    genres: words.filter(word => RESEARCH_GENRES.has(word)),
    languages: words.filter(word => RESEARCH_LANGUAGES.has(word)),
  };
}

function applyResearchRefinement(state, refinement) {
  if (refinement.type === 'year') {
    state.year = refinement.year;
    return;
  }

  let words = state.topic.split(' ');

  if (refinement.genres.length) {
    words = words.filter(word => !RESEARCH_GENRES.has(word));
  }

  if (refinement.languages.length) {
    words = words.filter(word => !RESEARCH_LANGUAGES.has(word));
  }

  const media = words.filter(word => RESEARCH_MEDIA.has(word));
  const descriptors = words.filter(word => !RESEARCH_MEDIA.has(word));

  state.topic = [...new Set([
    ...refinement.languages,
    ...descriptors,
    ...refinement.genres,
    ...media,
  ])].join(' ');
}


function parseMetadataFollowUp(content) {
  if (typeof content !== 'string' || content.length > 160) {
    return null;
  }

  const value = content.trim()
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ');

  const field = value.match(
    /^(?:(?:what|how much|who) (?:is|was|are|were) |(?:what|how) about |(?:and|also) )?(?:(?:its|the|this movie's|this film's|this show's|this anime's) )?(box office(?: revenue| gross)?|worldwide gross|production budget|budget|cast|director|runtime|running time|release date|composer|cinematographer|screenwriter)$/
  );

  if (field) {
    const aliases = {
      budget: 'production budget',
      'box office': 'worldwide box office',
      'box office revenue': 'worldwide box office',
      'box office gross': 'worldwide box office',
      'worldwide gross': 'worldwide box office',
      'running time': 'runtime',
    };

    return aliases[field[1]] || field[1];
  }

  if (/^how many episodes(?: (?:does|did) (?:it|this anime|this series|the show) have)?$/.test(value)) {
    return 'episode count';
  }

  if (/^how many seasons(?: (?:does|did) (?:it|this series|the show) have)?$/.test(value)) {
    return 'season count';
  }

  if (/^who directed (?:it|this|that|the movie|the film)$/.test(value)) {
    return 'director';
  }

  if (/^who (?:played|plays) (?:the lead|the main character)$/.test(value)) {
    return 'lead cast';
  }

  if (/^how long (?:is|was) (?:it|the movie|the film)$/.test(value)) {
    return 'runtime';
  }

  return null;
}

function extractMetadataSubject(content) {
  if (typeof content !== 'string' || content.length > 160) {
    return null;
  }

  const value = content.trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ');

  const patterns = [
    /^(?:tell me about|give me information about|give me details about)\s+(.+?)(?:,\s*(?:including|its)\b.*)?$/i,
    /^(?:who directed|who wrote|who produced|who composed)\s+(.+)$/i,
    /^(?:what (?:is|was) the (?:runtime|production budget|budget|box office|release date|cast|director) of)\s+(.+)$/i,
    /^(?:who is in the cast of)\s+(.+)$/i,
  ];

  let subject = null;

  for (const pattern of patterns) {
    const match = value.match(pattern);

    if (match) {
      subject = match[1].trim();
      break;
    }
  }

  if (!subject) return null;

  const explicitMedia = /^(?:the\s+)?(?:movie|film|anime|series|tv show)\s+/i.test(subject);

  subject = subject
    .replace(/^(?:the\s+)?(?:movie|film|anime|series|tv show)\s+/i, '')
    .replace(/^["“]|["”]$/g, '')
    .trim();

  if (
    !subject ||
    subject.length > 100 ||
    subject.split(' ').length > 12 ||
    !/^[\p{L}\p{N}][\p{L}\p{N}\s:'’.,&()!-]*$/u.test(subject)
  ) {
    return null;
  }

  if (
    /^(?:it|this|that|him|her|them|you|your|my|our|me|us|the)\b/i.test(subject) ||
    /\b(?:password|secret|email|address|phone|account|private|personal|salary|medical)\b/i.test(subject)
  ) {
    return null;
  }

  // A broad "tell me about" request is ambiguous unless
  // the user explicitly identified an entertainment work.
  if (
    !explicitMedia &&
    !/^who directed\b|^who is in the cast of\b/i.test(value) &&
    !/\b(?:runtime|production budget|box office|cast|director)\s+of\b/i.test(value) &&
    !/\b(?:including|its)\s+(?:director|cast|runtime|production budget)\b/i.test(value)
  ) {
    return null;
  }

  return subject;
}

function resolveMetadataFollowUp(question, history) {
  const field = parseMetadataFollowUp(question);

  if (!field || !Array.isArray(history)) return null;

  const previous = history.slice(-8)
    .filter(item => item?.role === 'user')
    .reverse();

  for (const item of previous) {
    if (
      typeof item.content !== 'string' ||
      !item.content.trim() ||
      item.content.length > 160
    ) {
      return null;
    }

    if (parseMetadataFollowUp(item.content)) continue;

    const subject = extractMetadataSubject(item.content);

    // Never search across an unsupported topic boundary.
    if (!subject) return null;

    return `Movie or entertainment title: ${subject} — ${field}`;
  }

  return null;
}


function resolveContextualLinkRequest(question, history) {
  const intent = detectEntertainmentLinkIntent(question);

  if (!intent || !Array.isArray(history)) return null;

  const value = question.trim();

  const reference =
    /\b(?:its|this movie|this film|this anime|this series|this show|that movie|that film|that anime|that series|that show)\b/i;

  if (!reference.test(value)) return null;

  const previous = history.slice(-8)
    .filter(item => item?.role === 'user')
    .reverse();

  for (const item of previous) {
    if (
      typeof item.content !== 'string' ||
      !item.content.trim() ||
      item.content.length > 160
    ) {
      return null;
    }

    if (parseMetadataFollowUp(item.content)) continue;

    const subject = extractMetadataSubject(item.content);

    if (!subject) return null;

    return value.replace(reference, () => subject);
  }

  return null;
}

export function resolveEntertainmentResearchQuestion(
  question,
  history = [],
  now = new Date(),
) {
  if (typeof question !== 'string') return '';

  const clean = question.trim();
  if (!clean || clean.length > 4000) return '';

  const contextualLink = resolveContextualLinkRequest(clean, history);

  if (contextualLink) return contextualLink;

  const metadataQuestion = resolveMetadataFollowUp(clean, history);

  if (metadataQuestion) return metadataQuestion;

  const current = parseResearchRefinement(clean, now);

  if (!current || !Array.isArray(history)) return clean;

  const previousRequests = history.slice(-8).filter(
    item => item?.role === 'user',
  );

  const refinements = [current];

  for (const item of previousRequests.reverse()) {
    if (typeof item.content !== 'string' ||
        !item.content.trim() ||
        item.content.length > 160) return clean;

    const previous = item.content.trim().replace(/\s+/g, ' ');

    const refinement = parseResearchRefinement(previous, now);

    if (refinement) {
      refinements.push(refinement);
      continue;
    }

    const topic = extractResearchTopic(previous);

    // Never cross an unsupported or unrelated historical request.
    if (!topic) return clean;

    const state = {
      topic,
      year: extractRequestedResearchYear(previous, now),
    };

    // Replay recognized refinements in chronological order.
    for (const change of refinements.reverse()) {
      applyResearchRefinement(state, change);
    }

    if (state.topic.split(' ').length > 10) return clean;

    return state.year === null
      ? `Recommend ${state.topic}`
      : `Recommend ${state.topic} — requested time period: ${state.year}`;
  }

  return clean;
}

export function classifyEntertainmentResearch(question) {
  if (typeof question !== 'string') return 'none';

  const value = question.trim();
  if (!value || value.length > 4000) return 'none';

  const entertainmentContext = /\b(movie|movies|film|films|cinema|actor|actress|director|cast|crew|anime|manga|author|mangaka|studio|animation|series|season|episode|tv|television|show|shows|thriller|horror|korean|bollywood|hollywood|imdb|rotten\s+tomatoes|metacritic|letterboxd|box\s+office|netflix|prime\s+video|disney\+?|streaming)\b/i.test(value);

  // Disambiguate technical terminology from entertainment metadata.
  const technicalContext =
    /\b(?:python|javascript|typescript|java|programming|algorithms?|variables?|compiler|database|software|data types?|type casting|time complexity)\b/i.test(value);

  const explicitMediaContext =
    /\b(?:movies?|films?|cinema|anime|manga|television|episodes?|actors?|actresses?|bollywood|hollywood)\b/i.test(value);

  const businessContext =
    /\b(?:company director|managing director|executive director|board of directors|corporate director|business director|director of operations)\b/i.test(value);

  if ((technicalContext || businessContext) && !explicitMediaContext) {
    return 'none';
  }

  const changingInformation = /\b(latest|current|currently|today|tonight|recent|newest|upcoming|this\s+year|last\s+year|ratings?|rankings?|ranked|highest[\s-]+rated|lowest[\s-]+rated|gross|collection|release\s+date|released\s+in|new\s+releases|streaming\s+availability|where\s+to\s+watch|trending|popular\s+right\s+now)\b/i.test(value);

  const specificMetadataQuestion = /\b(who\s+directed|who\s+wrote|who\s+produced|who\s+composed|who\s+is\s+in\s+the\s+cast|which\s+studio\s+animated|how\s+many\s+episodes|runtime\s+of|running\s+time\s+of|watch\s+order\s+for|chronological\s+order\s+for)\b/i.test(value);

  const deepResearchIntent = /\b(hidden details?|easter eggs?|fan theories?|fan theory|theories? (?:confirmed|canon|true)|(?:is|are) (?:this|that|the) (?:character )?theor(?:y|ies) (?:actually )?(?:confirmed|canon|true|official)|confirmed canon|is it canon|symbolism|symbolic meaning|foreshadowing|lore|timeline|chronological timeline|story connections?|character connections?|connections? between (?:these|the) (?:movies|films|shows|series)|director(?:'s)? inspirations?|what inspired|behind the scenes|production history|filming locations?|references? (?:to|in)|meaning behind)\b/i.test(value);

  const currentYear = new Date().getUTCFullYear();

  const recentYear = [...value.matchAll(/\b(?:19|20|21)\d{2}\b/g)]
    .some(match => Number(match[0]) >= currentYear - 2);

  const yearSpecificRelease = /\b(?:released?|releases|movies?|films?|anime|series|shows?)\b/i.test(value) &&
    /\b(?:in|from|during|for|requested time period:)\s*(?:19|20|21)\d{2}\b/i.test(value);

  const availabilityIntent = /\b(?:where (?:can|could|do|should) (?:i|we) (?:watch|stream)|where (?:is|are) .{1,100} streaming|(?:available|streaming|watchable) on (?:netflix|prime video|disney|hulu|hbo|apple tv|crunchyroll|hotstar))\b/i.test(value);

  const releaseStatusIntent = /\b(?:when (?:is|are|will|does) .{1,100} (?:coming out|release|released|premiere|air)|release window|renewed|cancelled|canceled|delayed|release postponed|next season|next episode|new season|sequel confirmed)\b/i.test(value);

  const additionalMetadataIntent = /\b(?:who (?:plays|portrays|voices|stars in)|how long is (?:the|this) (?:movie|film|episode)|how many seasons|who is the director of|who is the writer of|who is the composer of)\b/i.test(value);

  const recommendationIntent = /\b(recommend(?:ation)?s?|suggest(?:ion)?s?|what (?:movie|film|show|anime) should|what should (?:i|we) watch|movies? to watch|films? to watch|watch next|gimme|give me)\b/i.test(value);

  const viewingTime = /\b(today|tonight)\b/i.test(value);

  const explicitFreshness = /\b(latest|current|currently|recent|newest|upcoming|new|released?|releases|ratings?|rankings?|ranked|highest[\s-]+rated|lowest[\s-]+rated|gross|collection|trending|popular right now|this year|last year|next year|streaming availability|where to watch|where (?:can|could) (?:i|we) watch)\b/i.test(value);

  if (detectEntertainmentLinkIntent(value)) {
    return 'link';
  }

  if (deepResearchIntent) return 'deep';

  if (availabilityIntent ||
      (entertainmentContext && releaseStatusIntent)) {
    return 'current';
  }

  const productionMetadata =
    /\b(?:director|cast|runtime|running time|production budget|budget|cinematographer|screenwriter|composer)\b/i;

  const metadataFields = value.match(
    /\b(?:director|cast|runtime|running time|production budget|budget|cinematographer|screenwriter|composer)\b/gi
  ) || [];

  const explicitProductionRequest =
    (entertainmentContext && productionMetadata.test(value)) ||
    /\bproduction budget of\b/i.test(value) ||
    (
      new Set(metadataFields.map(field => field.toLowerCase())).size >= 2 &&
      /\b(?:tell me|give me|including|what is|what are|details of)\b/i.test(value) &&
      /\b(?:cast|director|cinematographer|screenwriter)\b/i.test(value)
    );

  const reconstructedMetadata =
    /^Movie or entertainment title: .{1,100} — (?:worldwide box office|production budget|cast|director|runtime|release date|composer|cinematographer|screenwriter|episode count|season count|lead cast)$/i.test(value);

  if (
    reconstructedMetadata ||
    additionalMetadataIntent ||
    explicitProductionRequest
  ) return 'metadata';

  // A planned viewing time is not a request for newly released titles.
  if (recommendationIntent &&
      viewingTime &&
      !explicitFreshness &&
      !recentYear &&
      !yearSpecificRelease &&
      !specificMetadataQuestion) {
    return 'none';
  }

  if (entertainmentContext &&
      (changingInformation || recentYear || yearSpecificRelease)) {
    return 'current';
  }

  if (specificMetadataQuestion) return 'metadata';

  return 'none';
}

export function shouldResearchEntertainment(question) {
  return classifyEntertainmentResearch(question) !== 'none';
}
export function buildEntertainmentSearchQuery(question) {
  if (typeof question !== 'string') return '';

  const clean = question.trim().replace(/\s+/g, ' ');

  if (!clean || !shouldResearchEntertainment(clean)) {
    return '';
  }

  const linkQuery = buildEntertainmentLinkQuery(clean);

  if (linkQuery) return linkQuery;

  const query = clean
    // Normalize reconstructed metadata context.
    .replace(/^Movie or entertainment title:\s*(.+?)\s*—\s*/i, '$1 ')

    // Normalize reconstructed temporal context.
    .replace(
      /\s*[—–-]\s*requested time period:\s*((?:19|20|21)\d{2})\b/gi,
      ' $1',
    )

    // Remove conversational request prefixes without
    // changing the requested subject or constraints.
    .replace(
      /^(?:please\s+)?(?:gimme|give me|recommend|suggest|show me|find me|list)\s+/i,
      '',
    )
    .replace(/^(?:some|a few|a list of)\s+/i, '')

    // Normalize spacing and trailing punctuation.
    .replace(/[?!.,]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  return (query || clean).slice(0, 700);
}

const RESEARCH_PROFILES = Object.freeze({
  link: Object.freeze({
    searchDepth: 'basic',
    timeout: 5,
    maxResults: 5,
    snippetLimit: 800,
  }),
  metadata: Object.freeze({
    searchDepth: 'basic',
    timeout: 3,
    maxResults: 3,
    snippetLimit: 600,
  }),
  current: Object.freeze({
    searchDepth: 'basic',
    timeout: 5,
    maxResults: 5,
    snippetLimit: 800,
  }),
  deep: Object.freeze({
    searchDepth: 'advanced',
    timeout: 8,
    maxResults: 6,
    snippetLimit: 1200,
  }),
});

export function selectEntertainmentResearchProfile(question) {
  const intent = classifyEntertainmentResearch(question);
  return RESEARCH_PROFILES[intent] || null;
}

async function fetchEntertainmentEvidence(query, profile) {
  throwIfCancelled();

  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) return null;

  const { signal: requestSignal, deadline } = providerContext();

  const remaining = typeof deadline === 'number'
    ? deadline - Date.now()
    : profile.timeout * 1000;

  if (remaining <= 0) {
    throw Object.assign(new Error('Research deadline exceeded'), {
      status: 408,
      code: 'ETIMEDOUT',
    });
  }

  const timeoutMs = Math.max(
    1,
    Math.min(profile.timeout * 1000, remaining),
  );

  const timeoutSignal = AbortSignal.timeout(timeoutMs);

  const signal = requestSignal
    ? AbortSignal.any([requestSignal, timeoutSignal])
    : timeoutSignal;

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
    'X-Client-Source': 'tavily-js',
  };

  if (process.env.TAVILY_PROJECT) {
    headers['X-Project-ID'] = process.env.TAVILY_PROJECT;
  }

  if (process.env.TAVILY_ORG_ID) {
    headers['X-Tavily-Orgid'] = process.env.TAVILY_ORG_ID;
  }

  try {
    const response = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers,
      signal,
      redirect: 'error',
      body: JSON.stringify({
        query,
        search_depth: profile.searchDepth,
        max_results: profile.maxResults,
        include_answer: false,
        include_raw_content: false,
        safe_search: true,
        auto_parameters: false,
      }),
    });

    if (!response.ok) {
      await response.body?.cancel();

      throw Object.assign(new Error('Research provider request failed'), {
        status: response.status,
      });
    }

    const result = await response.json();

    throwIfCancelled();
    signal.throwIfAborted();

    return result;
  } catch (error) {
    throwIfCancelled();

    if (timeoutSignal.aborted) {
      throw Object.assign(new Error('Research request timed out'), {
        status: 408,
        code: 'ETIMEDOUT',
      });
    }

    throw error;
  }
}

export async function researchEntertainmentOutcome(question) {
  throwIfCancelled();

  const intent = classifyEntertainmentResearch(question);
  const profile = selectEntertainmentResearchProfile(question);

  const outcome = (status, results = []) => {
    const fallbackLink =
      intent === 'link' &&
      !results.length &&
      status !== 'not_required'
        ? buildYouTubeSearchFallback(question)
        : null;

    return {
      intent,
      status,
      results,
      ...(fallbackLink ? { fallbackLink } : {}),
    };
  };

  if (!profile) return outcome('not_required');

  const query = buildEntertainmentSearchQuery(question);
  if (!query) return outcome('failed');

  if (!process.env.TAVILY_API_KEY) {
    return outcome('unavailable');
  }

  try {
    const response = await measureResearch(
      () => fetchEntertainmentEvidence(query, profile),
    );

    throwIfCancelled();

    if (!Array.isArray(response?.results)) {
      metric('research_failure', { reason: 'invalid_response' });
      return outcome('failed');
    }

    const candidates = intent === 'link'
      ? rankEntertainmentLinks(question, response.results)
      : response.results;

    const rankedEvidence = rankEntertainmentEvidence(
      question,
      candidates,
      intent,
      profile.maxResults,
    );

    const results = intent === 'link'
      ? rankEntertainmentLinks(question, rankedEvidence)
      : rankedEvidence;

    metric('research_evidence_selection', {
      intent,
      receivedCount: response.results.length,
      selectedCount: results.length,
    });
    const seen = new Set();

    const evidence = results
      .filter((result) => {
        if (!result ||
            typeof result.url !== 'string' ||
            typeof result.title !== 'string' ||
            !result.title.trim() ||
            typeof result.content !== 'string' ||
            !result.content.trim()) {
          return false;
        }

        try {
          const url = new URL(result.url);

          if (!['http:', 'https:'].includes(url.protocol)) return false;
          if (url.username || url.password || seen.has(url.href)) return false;
          if (typeof result.score === 'number' && result.score < 0.25) return false;

          seen.add(url.href);
          return true;
        } catch {
          return false;
        }
      })
      .slice(0, profile.maxResults)
      .map((result) => {
        const url = new URL(result.url);

        return {
          title: result.title.trim().slice(0, 240),
          url: url.href,
          domain: url.hostname.replace(/^www\./, ''),
          snippet: typeof result.content === 'string'
            ? result.content.trim().slice(0, profile.snippetLimit)
            : '',
          score: typeof result.score === 'number' ? result.score : null,
        };
      });
    return outcome(
      evidence.length ? 'success' : 'no_evidence',
      evidence,
    );
  } catch (error) {
    throwIfCancelled();

    const reason = failureKind(error);

    metric('research_failure', { reason });

    return outcome(
      reason === 'timeout' ? 'timeout' : 'failed',
    );
  }
}

// Preserve the existing evidence-array interface for current consumers.
export async function searchEntertainmentResearch(question) {
  const outcome = await researchEntertainmentOutcome(question);
  return outcome.results;
}
