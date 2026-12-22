// A video or song played straight from a device: nothing is uploaded. The room shares only the
// file's name and size (as a `local:` link); the device it's on streams it to everyone else as
// they watch (see fileShare.ts), and anyone with the same file can play their own copy instead.
export const localUrl = (file: File) => `local:${encodeURIComponent(file.name)}#${file.size}`;

export function localFile(url: string): { name: string; size: number } | null {
  const match = /^local:([^#]+)#(\d+)$/.exec(url);
  if (!match) return null;
  try {
    return { name: decodeURIComponent(match[1]), size: Number(match[2]) };
  } catch {
    return null;
  }
}

// The copy chosen on this device for each `local:` link, and the same as something a <video>
// can play.
const chosen = new Map<string, { file: File; src: string }>();
const listeners = new Set<() => void>();

// Protect local files while their queue additions are awaiting acknowledgment.
const pending = new Map<string, Set<symbol>>();

export function beginLocalAddition(url: string) {
  const token = Symbol();
  const tokens = pending.get(url) ?? new Set<symbol>();

  tokens.add(token);
  pending.set(url, tokens);

  return () => {
    const current = pending.get(url);
    if (!current?.delete(token)) return;

    if (!current.size) pending.delete(url);
  };
}

export function isLocalAdditionPending(url: string) {
  return pending.has(url);
}

export function chooseLocal(url: string, file: File) {
  const previous = chosen.get(url);
  if (previous) URL.revokeObjectURL(previous.src);
  chosen.set(url, { file, src: URL.createObjectURL(file) });
  listeners.forEach((listener) => listener());
}
export const chosenLocal = (url: string) => chosen.get(url)?.src;
export const chosenFile = (url: string) => chosen.get(url)?.file;

// Release a local copy once no player, queue entry or peer needs it.
export function releaseLocal(url: string) {
  const entry = chosen.get(url);
  if (!entry) return;

  chosen.delete(url);
  URL.revokeObjectURL(entry.src);
  listeners.forEach((listener) => listener());
}

// Keep only the local copies still required by the room.
// The caller must include pending additions and active consumers.
export function retainLocalFiles(urls: Iterable<string>) {
  const retained = new Set(urls);
  let changed = false;

  for (const [url, entry] of chosen) {
    if (retained.has(url)) continue;

    chosen.delete(url);
    URL.revokeObjectURL(entry.src);
    changed = true;
  }

  if (changed) listeners.forEach((listener) => listener());
}

// Release every registered local copy after permanent room departure.
export function clearLocalFiles() {
  pending.clear();
  retainLocalFiles([]);
}
export function onLocalChange(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
