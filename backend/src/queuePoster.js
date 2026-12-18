// Only read metadata from fixed player origins. Never fetch a user-supplied URL.
function source(link) {
  const url = new URL(link);
  const host = url.hostname.replace(/^(www|m|web|player)\./, '');
  if (host === 'xvideos.com') {
    const id = url.pathname.match(/^\/(?:video\.|embedframe\/)([a-z0-9]+)(?:\/|$)/i)?.[1];
    if (id) return [`https://www.xvideos.com/embedframe/${id}`, /setThumbUrl(?:169)?\(['"](https:[^'"]+)/, 'xvideos-cdn.com'];
  }
  if (['redtube.com', 'redtube.net', 'embed.redtube.net'].includes(host)) {
    const id = host === 'embed.redtube.net' ? url.searchParams.get('id') : url.pathname.match(/^\/(\d+)\/?$/)?.[1];
    if (id && /^\d+$/.test(id))
      return [`https://embed.redtube.net/?id=${id}`, /"image_url"\s*:\s*"(https:[^"]+)/, 'rdtcdn.com'];
  }
  if (host === 'sunporno.com') {
    const id = url.pathname.match(/^\/(?:v|embed)\/(\d+)(?:\/|$)/)?.[1];
    if (id) return [`https://www.sunporno.com/embed/${id}?skin=skin-done`, /property=["']og:image["']\s+content=["'](https:[^"']+)/i, 'sunporno.com'];
  }
}

async function load([endpoint, pattern, domain], fetchPage) {
  const response = await fetchPage(endpoint, { redirect: 'error', signal: AbortSignal.timeout(6500) });
  if (!response.ok || !response.body) return null;
  const decoder = new TextDecoder();
  let html = '';
  for await (const chunk of response.body) {
    html += decoder.decode(chunk, { stream: true });
    if (html.length > 512 * 1024) return null;
    const match = html.match(pattern);
    if (!match) continue;
    const image = new URL(match[1].replaceAll('\\/', '/').replaceAll('&amp;', '&'));
    if (image.protocol === 'https:' && image.hostname.endsWith('.' + domain) &&
        !image.username && !image.password && !image.port && image.href.length <= 4096)
      return image.href;
    return null;
  }
  return null;
}

const cache = new Map();
export async function queuePoster(room, id, fetchPage = fetch) {
  const item = room.playlist.find(media => media.id === id);
  if (!item?.adult) return { poster: null };
  const target = source(item.url);
  if (!target) return { poster: null };
  const key = target[0];
  let entry = cache.get(key);
  if (!entry || entry.expires <= Date.now()) {
    if (cache.size >= 128) cache.delete(cache.keys().next().value);
    entry = { expires: Date.now() + 300000, result: load(target, fetchPage).catch(() => null) };
    cache.set(key, entry);
  }
  const poster = await entry.result;
  if (!poster) entry.expires = Math.min(entry.expires, Date.now() + 10000);
  return { poster };
}
