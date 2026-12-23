export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type ManualInstall =
  | 'ios'
  | 'mac-safari'
  | 'android-chrome'
  | 'desktop-chrome'
  | null;

export type InstallSnapshot = {
  installed: boolean;
  available: boolean;
  manual: ManualInstall;
};

const STORAGE_KEY = 'inflix-install-done';

let promptEvent: BeforeInstallPromptEvent | null = null;
let initialized = false;
let fallback: ManualInstall = null;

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

const detectManualInstall = (): ManualInstall => {
  const ua = navigator.userAgent;

  const ios =
    /iphone|ipad|ipod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  if (ios && /safari/i.test(ua) && !/crios|fxios|edgios/i.test(ua)) {
    return 'ios';
  }

  const android = /android/i.test(ua);
  const chrome = /chrome|chromium/i.test(ua) && !/edg|opr|samsungbrowser/i.test(ua);

  if (android && chrome) return 'android-chrome';

  const safari = /safari/i.test(ua) && !/chrome|crios|edg|android/i.test(ua);

  if (safari && /macintosh/i.test(ua)) return 'mac-safari';

  if (!android && /(chrome|chromium|edg)/i.test(ua)) {
    return 'desktop-chrome';
  }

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
  fallback = installed ? null : detectManualInstall();

  snapshot = {
    installed,
    available: false,
    manual: fallback,
  };

  if (installed) markInstalled();

  window.addEventListener('beforeinstallprompt', ((event: Event) => {
    event.preventDefault();
    promptEvent = event as BeforeInstallPromptEvent;

    if (!snapshot.installed) {
      publish({
        installed: false,
        available: true,
        manual: null,
      });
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

  try {
    await event.prompt();
    const choice = await event.userChoice;

    if (!snapshot.installed) {
      publish({
        installed: false,
        available: false,
        manual: fallback,
      });
    }

    return choice.outcome === 'accepted';
  } catch (error) {
    if (!snapshot.installed) {
      publish({
        installed: false,
        available: false,
        manual: fallback,
      });
    }

    throw error;
  }
}
