export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type InstallSnapshot = {
  installed: boolean;
  available: boolean;
  manual: 'ios' | 'mac-safari' | null;
};

const STORAGE_KEY = 'inflix-install-done';

let promptEvent: BeforeInstallPromptEvent | null = null;
let initialized = false;

const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

const wasInstalled = () => {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
};

const detectManualInstall = (): InstallSnapshot['manual'] => {
  const ua = navigator.userAgent;
  const safari = /safari/i.test(ua) && !/chrome|crios|edg|android/i.test(ua);

  if (!safari) return null;

  const ios =
    /iphone|ipad|ipod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  if (ios) return 'ios';
  if (/macintosh/i.test(ua)) return 'mac-safari';

  return null;
};

let snapshot: InstallSnapshot = {
  installed: false,
  available: false,
  manual: null,
};

const listeners = new Set<() => void>();

const publish = (next: InstallSnapshot) => {
  snapshot = next;
  listeners.forEach((listener) => listener());
};

const markInstalled = () => {
  try {
    localStorage.setItem(STORAGE_KEY, '1');
  } catch {
    // Installation detection still works for this session.
  }

  promptEvent = null;
  publish({ installed: true, available: false, manual: null });
};

export function initInstallController() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  const installed = wasInstalled() || isStandalone();

  snapshot = {
    installed,
    available: false,
    manual: installed ? null : detectManualInstall(),
  };

  if (installed) markInstalled();

  window.addEventListener('beforeinstallprompt', ((event: Event) => {
    event.preventDefault();
    promptEvent = event as BeforeInstallPromptEvent;

    if (!snapshot.installed) {
      publish({ installed: false, available: true, manual: null });
    }
  }) as EventListener);

  window.addEventListener('appinstalled', markInstalled);

  const displayMode = window.matchMedia('(display-mode: standalone)');
  displayMode.addEventListener?.('change', (event) => {
    if (event.matches) markInstalled();
  });

  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY && event.newValue === '1') {
      publish({ installed: true, available: false, manual: null });
    }
  });
}

export const getInstallSnapshot = () => snapshot;

export const subscribeInstall = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export async function installApp() {
  if (!promptEvent) return false;

  const event = promptEvent;
  promptEvent = null;
  publish({ ...snapshot, available: false });

  await event.prompt();
  const choice = await event.userChoice;

  // Acceptance is not proof of installation. The appinstalled event
  // or standalone-mode detection is responsible for marking it installed.
  return choice.outcome === 'accepted';
}
