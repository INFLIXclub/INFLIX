import { measureResearch, metric, failureKind } from './telemetry.js';
import { tavily } from '@tavily/core';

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
    return `${subject} anime manga character creator author studio official profile`;
  }

  if (/movie|film|television|tv|series/.test(cleanCategory)) {
    return `${subject} film television director cast release year official`;
  }

  if (/game/.test(cleanCategory)) {
    return `${subject} video game character developer official information`;
  }

  if (/product|brand/.test(cleanCategory)) {
    return `${subject} product model specifications manufacturer official`;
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

export function shouldResearchEntertainment(question) {
  if (typeof question !== 'string') return false;

  const value = question.trim();
  if (!value || value.length > 4000) return false;

  const entertainmentContext = /\b(movie|movies|film|films|cinema|actor|actress|director|cast|crew|anime|manga|author|mangaka|studio|animation|series|season|episode|tv|television|show|shows|thriller|horror|korean|bollywood|hollywood|imdb|rotten\s+tomatoes|metacritic|letterboxd|box\s+office|netflix|prime\s+video|disney\+?|streaming)\b/i.test(value);

  const changingInformation = /\b(latest|current|currently|today|tonight|recent|newest|upcoming|this\s+year|last\s+year|202[5-9]|203\d|ratings?|rankings?|ranked|highest[\s-]+rated|lowest[\s-]+rated|gross|collection|release\s+date|released\s+in|new\s+releases|streaming\s+availability|where\s+to\s+watch|trending|popular\s+right\s+now)\b/i.test(value);

  const specificMetadataQuestion = /\b(who\s+directed|who\s+wrote|who\s+produced|who\s+composed|who\s+is\s+in\s+the\s+cast|which\s+studio\s+animated|how\s+many\s+episodes|runtime\s+of|running\s+time\s+of|watch\s+order\s+for|chronological\s+order\s+for)\b/i.test(value);

  const deepResearchIntent = /\b(hidden details?|easter eggs?|fan theories?|fan theory|theories? (?:confirmed|canon|true)|(?:is|are) (?:this|that|the) (?:character )?theor(?:y|ies) (?:actually )?(?:confirmed|canon|true|official)|confirmed canon|is it canon|symbolism|symbolic meaning|foreshadowing|lore|timeline|chronological timeline|story connections?|character connections?|connections? between (?:these|the) (?:movies|films|shows|series)|director(?:'s)? inspirations?|what inspired|behind the scenes|production history|filming locations?|references? (?:to|in)|meaning behind)\b/i.test(value);

  return (entertainmentContext && changingInformation) ||
    specificMetadataQuestion ||
    deepResearchIntent;
}
export function buildEntertainmentSearchQuery(question) {
  if (typeof question !== 'string') return '';

  const clean = question.trim().replace(/\s+/g, ' ').slice(0, 700);
  if (!clean || !shouldResearchEntertainment(clean)) return '';

  const metadataIntent = /\b(who\s+(directed|wrote|produced|composed)|who\s+is\s+in\s+the\s+cast|which\s+studio\s+animated|director|cast|actors?|runtime|release|studio|creator|author|mangaka|voice actors?|seasons?|episodes?|watch order|adapted from)\b/i.test(clean);
  const rankingIntent = /\b(ratings?|rankings?|ranked|highest-rated|box office|gross|collection)\b/i.test(clean);

  const deepAnalysisIntent = /\b(hidden details?|easter eggs?|fan theories?|fan theory|theories? (?:confirmed|canon|true)|(?:is|are) (?:this|that|the) (?:character )?theor(?:y|ies) (?:actually )?(?:confirmed|canon|true|official)|confirmed canon|is it canon|symbolism|symbolic meaning|foreshadowing|lore|timeline|chronological timeline|story connections?|character connections?|connections? between (?:these|the) (?:movies|films|shows|series)|director(?:'s)? inspirations?|what inspired|behind the scenes|production history|filming locations?|references? (?:to|in)|meaning behind)\b/i.test(clean);

  const sourceGuidance = deepAnalysisIntent
    ? 'official creator and director interviews, original source material, official canon references, production notes, reputable film and anime analysis, and credible entertainment journalism; distinguish confirmed facts from fan theories'
    : metadataIntent
      ? 'official film anime studio distributor production company and reputable film databases'
      : rankingIntent
        ? 'current ratings, rating platform, official chart and reputable entertainment databases'
        : 'reliable entertainment publications and official sources';

  return `${clean} ${sourceGuidance} verified factual information`;
}

export async function searchEntertainmentResearch(question) {
  const tavilyClient = getClient();
  const query = buildEntertainmentSearchQuery(question);

  if (!tavilyClient || !query) return [];

  try {
    const response = await measureResearch(() => tavilyClient.search(query, {
      searchDepth: 'advanced',
      timeout: 8,
      maxResults: 6,
      includeAnswer: false,
      includeRawContent: false,
      safeSearch: true,
    }));

    const results = Array.isArray(response?.results) ? response.results : [];
    const seen = new Set();

    return results
      .filter((result) => {
        if (!result || typeof result.url !== 'string' || typeof result.title !== 'string') {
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
      .slice(0, 6)
      .map((result) => {
        const url = new URL(result.url);

        return {
          title: result.title.trim().slice(0, 240),
          url: url.href,
          domain: url.hostname.replace(/^www\./, ''),
          snippet: typeof result.content === 'string'
            ? result.content.trim().slice(0, 1200)
            : '',
          score: typeof result.score === 'number' ? result.score : null,
        };
      });
  } catch (error) {
    metric('research_failure', { reason: failureKind(error) });
    return [];
  }
}
