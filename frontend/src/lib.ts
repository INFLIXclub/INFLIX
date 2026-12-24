
import { io } from 'socket.io-client';
import type { Identity, Media } from './types';

const socketPath = import.meta.env.VITE_SOCKET_PATH || '/socket.io';
const socketOrigin = import.meta.env.VITE_SOCKET_ORIGIN || undefined;

export const socket = io(socketOrigin, {
  path: socketPath,
  transports:
    socketPath === '/api/socket' ||
    import.meta.env.VITE_TEST_WEBSOCKET_ONLY === true
      ? ['websocket']
      : undefined,
  autoConnect: false,
  reconnection: true,
  reconnectionDelay: 500,
  reconnectionDelayMax: 4000,
});

export const callState = {
  inCall: false,
  mic: false,
  camera: false,
};

export async function request<T = Record<string, never>>(
  event: string,
  data: unknown = {},
): Promise<T> {
  if (!socket.connected) {
    throw new Error('Connecting to your room. Please try again in a moment.');
  }

  const response = await socket
    .timeout(10000)
    .emitWithAck(event, data)
    .catch(() => {
      throw new Error('The connection took too long. Please try again.');
    });

  if (!response.ok) throw new Error(response.error);
  return response as T;
}

export function generateUUID(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);

  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = [...bytes].map(b => b.toString(16).padStart(2, '0'));

  return [
    hex.slice(0, 4).join(''),
    hex.slice(4, 6).join(''),
    hex.slice(6, 8).join(''),
    hex.slice(8, 10).join(''),
    hex.slice(10, 16).join(''),
  ].join('-');
}

export function getIdentity(): Identity {
  try {
    const saved = JSON.parse(
      sessionStorage.getItem('inflix-identity') || 'null'
    );

    const validUUID =
      typeof saved?.id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(saved.id);

    const validToken =
      typeof saved?.token === 'string' &&
      saved.token.length >= 32 &&
      saved.token.length <= 128;

    if (validUUID && validToken) {
      return saved;
    }
  } catch {
    // Start a fresh session
  }

  return {
    id: generateUUID(),
    token: generateUUID() + generateUUID(),
    name: '',
  };
}

export function rememberIdentity(identity: Identity) {
  sessionStorage.setItem('inflix-identity', JSON.stringify(identity));
}

export const samples: Omit<Media, 'id'>[] = [
  {
    title: 'Sintel',
    url: 'https://storage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4',
    kind: 'video',
  },
  {
    title: 'Big Buck Bunny',
    url: 'https://storage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4',
    kind: 'video',
  },
  {
    title: 'Tears of Steel',
    url: 'https://storage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4',
    kind: 'video',
  },
];

export const time = (seconds: number) => {
  const s = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;

  return s >= 3600
    ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
    : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const initials = (name: string) =>
  name
    .split(' ')
    .map(s => s[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

export const colorFor = (name: string) =>
  ['peach', 'sage', 'lavender', 'blue'][
    [...name].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 4
  ];
