import { memo, useEffect, useRef, useState, type CSSProperties, type TransitionEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { createPortal } from 'react-dom';
import { ArrowUpRight, Globe, Plus, Send, Sparkles, Square, X } from 'lucide-react';
import './InflixAI.css';
import { readAiResponse, type AiResponse } from './aiStream';
import type { Identity } from './types';
import { generateUUID, socket } from './lib';

type InflixAIProps = {
  open: boolean;
  covered?: boolean;
  onClose: () => void;
  initialImage?: File | null;
  origin?: { x: number; y: number } | null;
  roomCode: string;
  identity: Identity;
};

type Message = {
  requestId?: string;
  retryFile?: File;
  failure?: string;
  retryAt?: number;
  id?: string;
  role: 'user' | 'assistant';
  mode?: 'private' | 'shared';
  text: string;
  attachmentId?: string;
  imageUrl?: string;
  analysis?: VisualAnalysis;
  sources?: VisualSource[];
  suggestedQuestions?: SuggestedQuestion[];
  authorName?: string;
  authorParticipantId?: string;
  createdAt?: number;
};
type VisualSource = { title: string; url: string; domain: string };

function SourcePill({ source }: { source: VisualSource }) {
  const [iconFailed, setIconFailed] = useState(false);
  const url = new URL(source.url);
  const favicon = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(url.hostname)}&sz=32`;

  return (
    <a
      className="izo-source-pill"
      href={source.url}
      target="_blank"
      rel="noopener noreferrer"
      title={source.title}
    >
      <span className="izo-source-pill-icon" aria-hidden="true">
        {iconFailed ? (
          <Globe size={14} strokeWidth={1.6} />
        ) : (
          <img
            src={favicon}
            alt=""
            width={14}
            height={14}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setIconFailed(true)}
          />
        )}
      </span>
      <span className="izo-source-pill-title">{source.title}</span>
      <ArrowUpRight
        className="izo-source-pill-arrow"
        size={13}
        strokeWidth={1.6}
        aria-hidden="true"
      />
    </a>
  );
}

function normalizeResearchSources(value: unknown): VisualSource[] {
  if (!Array.isArray(value)) return [];

  return value.slice(0, 6).flatMap((item): VisualSource[] => {
    if (!item || typeof item !== 'object') return [];

    const source = item as Record<string, unknown>;
    if (typeof source.title !== 'string' || typeof source.url !== 'string') return [];

    try {
      const url = new URL(source.url);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return [];

      const title = source.title.trim().slice(0, 240);
      if (!title) return [];

      return [{
        title,
        url: url.href,
        domain: typeof source.domain === 'string' && source.domain.trim()
          ? source.domain.trim().slice(0, 120)
          : url.hostname.replace(/^www\./, ''),
      }];
    } catch {
      return [];
    }
  });
}
function normalizeChatSuggestions(
  value: unknown,
): SuggestedQuestion[] {
  if (!Array.isArray(value)) return [];

  const result: SuggestedQuestion[] = [];
  const seen = new Set<string>();

  for (const item of value.slice(0, 12)) {
    if (!item || typeof item !== 'object') continue;

    const entry = item as Record<string, unknown>;

    if (
      typeof entry.label !== 'string' ||
      typeof entry.question !== 'string' ||
      entry.type !== 'normal'
    ) continue;

    const label = entry.label.trim();
    const question = entry.question.trim();

    if (
      !label ||
      !question ||
      label.length > 64 ||
      question.length > 300 ||
      /[\r\n<>]/.test(label) ||
      /[\r\n<>]/.test(question)
    ) continue;

    const key = question.toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/[?.!]+$/, '');

    if (seen.has(key)) continue;

    seen.add(key);

    result.push({
      label,
      question,
      type: 'normal',
    });

    if (result.length === 3) break;
  }

  return result;
}

type VisualMetadata = { label: string; value: string };
type SuggestedQuestion = {
  label: string;
  question: string;
  type: 'normal' | 'spoiler';
};
type VisualAnalysis = {
  title: string;
  category: string;
  source: string;
  description: string;
  objects: string[];
  visibleText: string[];
  identities: string[];
  facts: string[];
  limitations: string[];
  confidence: 'high' | 'medium' | 'low' | 'uncertain';
  answer: string;
  sources: VisualSource[];
  metadata?: VisualMetadata[];
  suggestedQuestions?: SuggestedQuestion[];
};


const FormattedMessage = memo(function FormattedMessage({
  text,
  sources = [],
  allowLinks = true,
}: {
  text: string;
  sources?: VisualSource[];
  allowLinks?: boolean;
}) {
  // Convert verified source labels into internal citation references.
  // The actual destination always comes from the validated sources array.
  const markdown = text.replace(/\[Source\s+(\d+)\]/gi, (match, number) => {
    const index = Number(number);
    return index >= 1 && index <= sources.length
      ? `[Source ${index}](inflix-source:${index})`
      : match;
  });

  return (
    <div className="inflix-ai-formatted-message">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => {
          if (/^inflix-source:\d+$/i.test(url)) return url;
          try {
            const parsed = new URL(url);
            return ['http:', 'https:', 'mailto:'].includes(parsed.protocol)
              ? url
              : '';
          } catch {
            return '';
          }
        }}
        components={{
          a: ({ href, children, ...props }) => {
            const citation = href?.match(/^inflix-source:(\d+)$/i);

            if (citation) {
              const source = sources[Number(citation[1]) - 1];
              if (!source) return <>{children}</>;

              return (
                <a
                  className="inflix-ai-citation-pill"
                  href={source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`${source.title} — ${source.domain}`}
                >
                  {children}
                  <span aria-hidden="true">↗</span>
                </a>
              );
            }

            if (!allowLinks || !href) return <>{children}</>;

            return (
              <a
                {...props}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
              >
                {children}
              </a>
            );
          },
          h1: ({ children }) => <h3>{children}</h3>,
          h2: ({ children }) => <h3>{children}</h3>,
          h3: ({ children }) => <h4>{children}</h4>,
          table: ({ children }) => (
            <div className="inflix-ai-markdown-table-wrap">
              <table>{children}</table>
            </div>
          ),
          pre: ({ children }) => (
            <pre className="inflix-ai-markdown-code-block">{children}</pre>
          ),
        }}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  );
});
function isVisualAnalysis(value: unknown): value is VisualAnalysis {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof item.title === 'string' &&
    typeof item.answer === 'string' &&
    typeof item.description === 'string' &&
    Array.isArray(item.objects) &&
    Array.isArray(item.visibleText) &&
    Array.isArray(item.identities) &&
    Array.isArray(item.facts) &&
    Array.isArray(item.limitations) &&
    Array.isArray(item.sources) &&
    (item.metadata === undefined || (
      Array.isArray(item.metadata) &&
      item.metadata.every((entry) =>
        entry && typeof entry === 'object' &&
        typeof (entry as Record<string, unknown>).label === 'string' &&
        typeof (entry as Record<string, unknown>).value === 'string'
      )
    )) &&
    (item.suggestedQuestions === undefined || (
      Array.isArray(item.suggestedQuestions) &&
      item.suggestedQuestions.every((entry) => {
        if (!entry || typeof entry !== 'object') return false;
        const question = entry as Record<string, unknown>;
        return typeof question.label === 'string' &&
          typeof question.question === 'string' &&
          (question.type === 'normal' || question.type === 'spoiler');
      })
    ));
}

function RetryButton({ retryAt = 0, disabled, retry }: {
  retryAt?: number; disabled: boolean; retry: () => void;
}) {
  const [waiting, setWaiting] = useState(() => retryAt > Date.now());
  useEffect(() => {
    const delay = retryAt - Date.now();
    setWaiting(delay > 0);
    if (delay <= 0) return;
    const timer = window.setTimeout(() => setWaiting(false), delay);
    return () => window.clearTimeout(timer);
  }, [retryAt]);
  return <button type="button" disabled={disabled || waiting} onClick={retry}>
    {waiting ? 'Waiting for capacity' : 'Retry'}
  </button>;
}

const privateQuestions = [
  'What’s a hidden gem?',
  'What do you want to do?',
  'Shall we have some fun?',
  'Can you quiz me?',
  'What fits my mood?',
  'What’s on your mind?',
  'What should I watch next?',
  'What’s a quick watch?',
  'Which villain am I?',
  'What’s 2026’s best movie?',
  'What’s worth a rewatch?',
];

const roomQuestions = [
  'Who picks tonight?',
  'What should we watch?',
  'Can you host movie trivia?',
  'Comedy or horror?',
  'Can we play charades?',
  'What’s a good double bill?',
  'Can you settle our debate?',
  'What’s our team name?',
  'Can we play emoji trivia?',
  'Which duo are we?',
  'Can we invent an ending?',
];

const mobilePrivateQuestions = [
  ['A cozy comedy?', 'Any hidden gems?'],
  ['Quiz me?', 'Best of ’26?', 'Quick watch?'],
  ['What’s my next watch?', 'What’s worth revisiting?'],
  ['Which villain am I?', 'Best plot twist?'],
];

const mobileRoomQuestions = [
  ['Who picks tonight?', 'Comedy or horror?'],
  ['Movie quiz?', 'Which duo?', 'Charades?'],
  ['Can we play a game?', 'Can we settle a debate?'],
  ['Our team name?', 'New ending?'],
];

export default function InflixAI(props: InflixAIProps) {
  // Never reuse a previous participant's outbox or cached attachments.
  return <IzoConversation key={JSON.stringify([props.roomCode, props.identity.id])} {...props} />;
}

function IzoConversation({
  open,
  covered,
  onClose,
  initialImage = null,
  origin = null,
  roomCode,
  identity,
}: InflixAIProps) {
  const [mounted, setMounted] = useState(false);
  const [phase, setPhase] = useState<'closed' | 'open' | 'closing'>('closed');
  const [isMobile, setIsMobile] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches,
  );
  const [image, setImage] = useState<File | null>(initialImage);
  const privateDraft = useState('');
  const roomDraft = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  const [streamPreview, setStreamPreview] = useState('');
  const streamBuffer = useRef('');
  const streamPosition = useRef(0);
  const [revealingMessageId, setRevealingMessageId] = useState<string | null>(null);
  const revealTarget = useRef<string | null>(null);
  const manuallyStopped = useRef<AbortController | null>(null);
  const [sharedMode, setSharedMode] = useState(false);
  const [prompt, setPrompt] = sharedMode ? roomDraft : privateDraft;
  const questions = isMobile
    ? (sharedMode ? mobileRoomQuestions : mobilePrivateQuestions)
    : [sharedMode ? roomQuestions : privateQuestions];
  const [sharedLoading, setSharedLoading] = useState(false);
  const [modeToast, setModeToast] = useState('');
  const modeToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const privateMessages = useRef<Message[]>([]);
  const sharedVersion = useRef(-1);
  const privateVersion = useRef(-1);
  const scheduleRecovery = useRef<(() => void) | null>(null);
  const active = useRef<{ controller: AbortController; requestId: string } | null>(null);
  const pendingSharedMessages = useRef<Message[]>([]);
  const pendingPrivateMessages = useRef<Message[]>([]);
  const shouldAutoScroll = useRef(true);
  const [mobileBounds, setMobileBounds] = useState({ top: 0, right: 12, bottom: 76, left: 12 });

  const fileInput = useRef<HTMLInputElement>(null);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const surfaceRef = useRef<HTMLElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const objectUrl = useRef<string | null>(null);
  const sentImageUrls = useRef<string[]>([]);
  const attachmentUrls = useRef<Map<string, string>>(new Map());
  const localAttachmentPreviews = useRef<Map<string, string>>(new Map());
  const attachmentRequests = useRef<Map<string, Promise<string | null>>>(new Map());
  const attachmentControllers = useRef<Map<string, AbortController>>(new Map());
  const lastContextFile = useRef<File | null>(initialImage);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeFallbackMs = 580;

  const loadAttachmentUrl = (attachmentId: string, mode: 'private' | 'shared') => {
    const cacheKey = `${mode}:${attachmentId}`;
    const cached = attachmentUrls.current.get(cacheKey);
    if (cached) return Promise.resolve(cached);
    const pending = attachmentRequests.current.get(cacheKey);
    if (pending) return pending;

    const controller = new AbortController();
    attachmentControllers.current.set(cacheKey, controller);

    const request = fetch(`/api/ai/attachment?mode=${mode}&id=${encodeURIComponent(attachmentId)}`, {
      credentials: 'same-origin',
      signal: controller.signal,
      headers: {
        'X-INFLIX-Room-Code': roomCode,
        'X-INFLIX-Participant-Id': identity.id,
        'X-INFLIX-Participant-Token': identity.token,
      },
    }).then(async (response) => {
      if (!response.ok) return null;
      const blob = await response.blob();

      if (
        controller.signal.aborted ||
        attachmentControllers.current.get(cacheKey) !== controller
      ) return null;

      const url = URL.createObjectURL(blob);
      attachmentUrls.current.set(cacheKey, url);
      localAttachmentPreviews.current.delete(cacheKey);
      return url;
    }).catch(() => null).finally(() => {
      if (attachmentControllers.current.get(cacheKey) === controller) {
        attachmentControllers.current.delete(cacheKey);
        attachmentRequests.current.delete(cacheKey);
      }
    });
    attachmentRequests.current.set(cacheKey, request);
    return request;
  };

  const hydrateMessageImages = async (items: Message[], mode: 'private' | 'shared') => {
    const resolved = await Promise.all(items
      .filter((message) => message.attachmentId)
      .map(async (message) => ({
        id: message.id,
        attachmentId: message.attachmentId,
        url: await loadAttachmentUrl(message.attachmentId!, mode),
      })));
    const urls = new Map(resolved.filter((item) => item.url).map((item) => [item.attachmentId, item.url!]));
    if (!urls.size) return;
    setMessages((current) => current.map((message) =>
      message.mode === mode && message.attachmentId && urls.has(message.attachmentId)
        ? { ...message, imageUrl: urls.get(message.attachmentId) }
        : message,
    ));
    if (mode === 'private') {
      privateMessages.current = privateMessages.current.map((message) =>
        message.attachmentId && urls.has(message.attachmentId)
          ? { ...message, imageUrl: urls.get(message.attachmentId) }
          : message,
      );
    }
  };

  useEffect(() => {
    if (phase !== 'open' || !shouldAutoScroll.current) return;

    const frame = requestAnimationFrame(() => {
      const container = messagesContainerRef.current;
      if (container) container.scrollTo({ top: messages.length ? container.scrollHeight : 0, behavior: 'auto' });
    });

    return () => cancelAnimationFrame(frame);
  }, [messages, loading, phase, streamPreview]);

  const mode = sharedMode ? 'shared' : 'private';
  const outbox = sharedMode ? pendingSharedMessages : pendingPrivateMessages;
  const sessionIds = useRef<Record<string, string>>({});
  const applySession = (session: { id?: string; mode?: string; roomCode?: string; version?: number; messages?: Array<Record<string, unknown>> }) => {
    if (session.mode && session.mode !== mode) return;
    if (session.roomCode && session.roomCode !== roomCode) return;
    if (sharedMode && typeof session.version === 'number' && session.version < sharedVersion.current) return;
    if (!sharedMode && typeof session.version === 'number' && session.version < privateVersion.current) return;
    if (sharedMode && typeof session.version === 'number') sharedVersion.current = session.version;
    if (!sharedMode && typeof session.version === 'number') privateVersion.current = session.version;
    if (!Array.isArray(session.messages)) return;
    if (session.id) sessionIds.current[mode] = session.id;
    const next: Message[] = session.messages.flatMap((item) => {
      if ((item.role !== 'user' && item.role !== 'assistant') || typeof item.content !== 'string') return [];
      const rawAttachment = Array.isArray(item.attachmentIds) && typeof item.attachmentIds[0] === 'string'
        ? item.attachmentIds[0]
        : undefined;
      const attachmentId = rawAttachment;
      const attachmentKey = attachmentId ? `${mode}:${attachmentId}` : undefined;

      const localMessage = item.role === 'user' &&
        item.authorParticipantId === identity.id &&
        typeof item.requestId === 'string'
        ? outbox.current.find(pending => pending.requestId === item.requestId)
        : undefined;

      if (attachmentKey && localMessage?.imageUrl &&
          !attachmentUrls.current.has(attachmentKey)) {
        localAttachmentPreviews.current.set(
          attachmentKey,
          localMessage.imageUrl,
        );
      }

      const cachedUrl = attachmentKey
        ? attachmentUrls.current.get(attachmentKey) ||
          localAttachmentPreviews.current.get(attachmentKey)
        : undefined;
      const analysis = isVisualAnalysis(item.analysis) ? item.analysis : undefined;
      const sources = item.role === 'assistant' ? normalizeResearchSources(item.sources) : [];
      const suggestedQuestions = item.role === 'assistant'
        ? normalizeChatSuggestions(item.suggestedQuestions)
        : [];
      return [{
        requestId: typeof item.requestId === 'string' ? item.requestId : undefined,
        id: typeof item.id === 'string' ? item.id : undefined,
        role: item.role,
        mode,
        text: item.content,
        ...(attachmentId ? { attachmentId } : {}),
        ...(cachedUrl ? { imageUrl: cachedUrl } : {}),
        ...(analysis ? { analysis } : {}),
        ...(sources.length ? { sources } : {}),
        ...(suggestedQuestions.length ? { suggestedQuestions } : {}),
        ...(typeof item.authorName === 'string' ? { authorName: item.authorName } : {}),
        ...(typeof item.authorParticipantId === 'string' ? { authorParticipantId: item.authorParticipantId } : {}),
        ...(typeof item.createdAt === 'number' ? { createdAt: item.createdAt } : {}),
      }];
    });

    // An echoed question alone is not a completed turn. Both stores append pairs.
    const delivered = new Set(next.filter((item, i) => {
      const reply = next[i + 1];
      return item.requestId && item.role === 'user' && item.authorParticipantId === identity.id &&
        reply?.role === 'assistant' && reply.text.trim() &&
        (!reply.requestId || reply.requestId === item.requestId) &&
        (!reply.authorParticipantId || reply.authorParticipantId === identity.id);
    }).map(item => item.requestId));
    outbox.current = outbox.current.filter(item => !delivered.has(item.requestId));
    // A session refresh can acknowledge the turn before the original POST settles.
    if (active.current && delivered.has(active.current.requestId)) {
      // Continue revealing the authoritative saved answer,
      // independently of network completion.
      const requestId = active.current.requestId;

      const userIndex = next.findIndex(item =>
        item.role === 'user' &&
        item.requestId === requestId &&
        item.authorParticipantId === identity.id
      );

      const reply = next[userIndex + 1];

      active.current = null;

      if (userIndex >= 0 && reply?.role === 'assistant' && reply.id) {
        const previous = streamBuffer.current.slice(
          0, streamPosition.current
        );

        if (!reply.text.startsWith(previous)) {
          streamPosition.current = 0;
          setStreamPreview('');
        }

        streamBuffer.current = reply.text;

        if (streamPosition.current < reply.text.length) {
          revealTarget.current = reply.id;
          setRevealingMessageId(reply.id);
        } else {
          revealTarget.current = null;
          setRevealingMessageId(null);
          streamBuffer.current = '';
          streamPosition.current = 0;
          setStreamPreview('');
        }
      } else {
        revealTarget.current = null;
        setRevealingMessageId(null);
        streamBuffer.current = '';
        streamPosition.current = 0;
        setStreamPreview('');
      }

      setLoading(false);
    }
    // Preserve authoritative server order and local retry controls.
    const remaining = [...outbox.current];

    const merged = next.map(item => {
      if (item.role !== 'user' || !item.requestId ||
          item.authorParticipantId !== identity.id) return item;

      const index = remaining.findIndex(
        pending => pending.requestId === item.requestId,
      );

      if (index === -1) return item;

      // Replace an incomplete server echo at its existing position.
      return remaining.splice(index, 1)[0];
    });

    for (const pending of remaining) {
      const index = merged.findIndex(item =>
        item.role === 'user' &&
        typeof item.createdAt === 'number' &&
        typeof pending.createdAt === 'number' &&
        item.createdAt > pending.createdAt
      );

      // Insert only before user messages, never inside a saved turn.
      if (index === -1) {
        merged.push(pending);
      } else {
        merged.splice(index, 0, pending);
      }
    }
    if (!sharedMode) privateMessages.current = merged;
    setMessages(current => current.length === merged.length && current.every((item, index) => {
      const incoming = merged[index];

      return item === incoming || (
        Boolean(item.id) &&
        item.id === incoming.id &&
        item.requestId === incoming.requestId &&
        item.role === incoming.role &&
        item.mode === incoming.mode &&
        item.text === incoming.text &&
        item.imageUrl === incoming.imageUrl &&
        item.attachmentId === incoming.attachmentId &&
        item.authorName === incoming.authorName &&
        item.authorParticipantId === incoming.authorParticipantId &&
        item.createdAt === incoming.createdAt &&
        item.failure === incoming.failure &&
        item.retryAt === incoming.retryAt &&
        item.retryFile === incoming.retryFile &&
        JSON.stringify(item.analysis) === JSON.stringify(incoming.analysis) &&
        JSON.stringify(item.sources) === JSON.stringify(incoming.sources)
      );
    }) ? current : merged);
    void hydrateMessageImages(merged, mode);
  };

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let refreshing = false;
    let poll: number | undefined;
    let revision = '';
    let idle = 0;
    let errors = 0;
    let recoveryUntil = 0;
    const visible = () => !document.hidden && navigator.onLine !== false;
    const schedule = () => {
      window.clearTimeout(poll);
      if (cancelled || !visible() || refreshing) return;
      // Vercel functions have no socket broadcaster. Keep a bounded Shared
      // refresh even when the room socket is connected.
      const recovering = active.current || Date.now() < recoveryUntil;
      const interval = errors ? Math.min(60_000, 3000 * 2 ** errors)
        : recovering ? 2500
        : sharedMode ? Math.min(15_000, 3000 + idle * 2000) : 60_000;
      poll = window.setTimeout(() => void refreshSession(), interval);
    };
    scheduleRecovery.current = () => {
      recoveryUntil = Date.now() + 12_000;
      schedule();
    };
    const controller = new AbortController();
    const receiveSession = (session: { roomCode?: string; version?: number; messages?: Array<Record<string, unknown>> }) => applySession(session);
    if (sharedMode) {
      socket.on('ai:session', receiveSession);
      setSharedLoading(true);
    }

    const refreshSession = async (initial = false) => {
      if (refreshing || cancelled || !visible()) {
        if (initial && sharedMode) setSharedLoading(false);
        return;
      }
      window.clearTimeout(poll);
      refreshing = true;
      const refresh = new AbortController();
      const stop = () => refresh.abort();
      controller.signal.addEventListener('abort', stop);
      const timer = window.setTimeout(stop, 10_000);
      try {
        const response = await fetch(`/api/ai/session?mode=${mode}`, {
          signal: refresh.signal,
          credentials: 'same-origin',
          headers: {
            ...(revision ? { 'X-IZO-Revision': revision } : {}),
            'X-INFLIX-Room-Code': roomCode,
            'X-INFLIX-Participant-Id': identity.id,
            'X-INFLIX-Participant-Token': identity.token,
          },
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `Could not load the ${mode} conversation.`);
        if (cancelled) return;
        errors = 0;
        if (data.unchanged) {
          idle++;
        } else {
          idle = 0;
          revision = data.revision || '';
          applySession(data.session);
        }
        if (!active.current && !outbox.current.length) recoveryUntil = 0;
      } catch (error) {
        errors++;
        if (!cancelled && initial) {
          setModeToast(refresh.signal.aborted ? 'Session refresh timed out. Reconnecting…'
            : error instanceof Error ? error.message : 'Could not load the conversation.');
          if (modeToastTimer.current) clearTimeout(modeToastTimer.current);
          modeToastTimer.current = setTimeout(() => setModeToast(''), 4000);
        }
      } finally {
        window.clearTimeout(timer);
        controller.signal.removeEventListener('abort', stop);
        refreshing = false;
        schedule();
        if (!cancelled && initial && sharedMode) setSharedLoading(false);
      }
    };

    const resume = () => {
      window.clearTimeout(poll);
      if (visible()) void refreshSession();
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener('offline', resume);
    socket.on('connect', resume);
    void refreshSession(true);

    return () => {
      cancelled = true;
      scheduleRecovery.current = null;
      controller.abort();
      window.clearTimeout(poll);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', resume);
      socket.off('connect', resume);
      if (sharedMode) socket.off('ai:session', receiveSession);
    };
  }, [open, sharedMode, roomCode, identity.id, identity.token]);

  useEffect(() => {
    const input = promptInput.current;
    if (!input) return;
    input.style.height = '0px';
    const nextHeight = Math.min(input.scrollHeight, 120);
    input.style.height = `${nextHeight}px`;
    input.style.overflowY = input.scrollHeight > 120 ? 'auto' : 'hidden';
  }, [prompt]);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 640px)');
    const update = () => setIsMobile(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);

  useEffect(() => {
    if (!mounted || !isMobile || phase === 'closing') return;

const updateBounds = () => {
  const stage = document.querySelector<HTMLElement>('.watch-app .watch-stage');
  const drawer = document.querySelector<HTMLElement>('.watch-app .room-drawer.open');
  const stageRect = stage?.getBoundingClientRect();

  if (!stageRect) return;

  const drawerRect = drawer?.getBoundingClientRect();
  const contentBottom = drawerRect
    ? Math.max(stageRect.bottom, drawerRect.bottom)
    : stageRect.bottom;

  const viewport = window.visualViewport;
  const visibleBottom = viewport
    ? viewport.offsetTop + viewport.height
    : window.innerHeight;
  const roomRoot = document.querySelector<HTMLElement>('.watch-app');
  const stableBottom = roomRoot?.getBoundingClientRect().bottom ?? window.innerHeight;

  const next = {
    top: Math.max(0, Math.floor(stageRect.top) - 1),
    right: Math.max(0, Math.floor(window.innerWidth - stageRect.right)),
    bottom: Math.max(0, Math.round(stableBottom - contentBottom)),
    left: Math.max(0, Math.floor(stageRect.left)),
  };

  // Keep the AI panel above the keyboard, measured against the stable room frame.
  next.bottom = Math.max(
    next.bottom,
    Math.round(stableBottom - visibleBottom),
  );

  setMobileBounds((current) =>
    current.top === next.top &&
    current.right === next.right &&
    current.bottom === next.bottom &&
    current.left === next.left
      ? current
      : next,
  );
};

    updateBounds();

    window.addEventListener('resize', updateBounds);
    window.visualViewport?.addEventListener('resize', updateBounds);
    window.visualViewport?.addEventListener('scroll', updateBounds);
    const stage = document.querySelector<HTMLElement>('.watch-app .watch-stage');
    const drawer = document.querySelector<HTMLElement>('.watch-app .room-drawer');
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateBounds) : null;
    if (stage) observer?.observe(stage);
    if (drawer) observer?.observe(drawer);
    drawer?.addEventListener('transitionend', updateBounds);

    return () => {
    window.removeEventListener('resize', updateBounds);
    window.visualViewport?.removeEventListener('resize', updateBounds);
    window.visualViewport?.removeEventListener('scroll', updateBounds);
    observer?.disconnect();
    drawer?.removeEventListener('transitionend', updateBounds);
  };
  }, [mounted, isMobile, phase]);

  useEffect(() => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    if (open) {
      if (surfaceRef.current) {
        setPhase('open');
        return;
      }
      setMounted(true);
      setPhase('closed');
      let firstFrame = 0;
      let secondFrame = 0;
      firstFrame = requestAnimationFrame(() => {
        secondFrame = requestAnimationFrame(() => {
          const surface = surfaceRef.current;
          if (surface && isMobile && origin) {
            const rect = surface.getBoundingClientRect();
            surface.style.setProperty('--inflix-ai-origin-x', `${origin.x - rect.left}px`);
            surface.style.setProperty('--inflix-ai-origin-y', `${origin.y - rect.top}px`);
          }
          surface?.getBoundingClientRect();
          setPhase('open');
        });
      });
      return () => {
        cancelAnimationFrame(firstFrame);
        cancelAnimationFrame(secondFrame);
      };
    }
    if (mounted) {
      setPhase('closing');
      closeTimer.current = setTimeout(() => {
        setMounted(false);
        setPhase('closed');
        closeTimer.current = null;
      }, closeFallbackMs);
    }
    return () => {
      if (closeTimer.current) {
        clearTimeout(closeTimer.current);
        closeTimer.current = null;
      }
    };
  }, [open]);

useEffect(() => {
  if (!initialImage) return;

  if (objectUrl.current) {
    URL.revokeObjectURL(objectUrl.current);
  }

  objectUrl.current = URL.createObjectURL(initialImage);
  lastContextFile.current = initialImage;

  setImage(initialImage);
}, [initialImage]);

  useEffect(() => () => {
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    active.current?.controller.abort();
    active.current = null;
    sentImageUrls.current.forEach((url) => URL.revokeObjectURL(url));
    attachmentControllers.current.forEach((controller) => controller.abort());
    attachmentControllers.current.clear();
    attachmentUrls.current.forEach((url) => URL.revokeObjectURL(url));
    attachmentUrls.current.clear();
    localAttachmentPreviews.current.clear();
    attachmentRequests.current.clear();
    if (closeTimer.current) clearTimeout(closeTimer.current);
    if (modeToastTimer.current) clearTimeout(modeToastTimer.current);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') requestClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const removeImage = () => {
    setImage(null);
    lastContextFile.current = null;
if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = null;
    if (fileInput.current) fileInput.current.value = '';
  };

  const chooseImage = (file?: File) => {
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      window.alert('Please choose a JPEG, PNG or WebP image.');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      window.alert('Please choose an image smaller than 8 MB.');
      return;
    }
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = URL.createObjectURL(file);
    lastContextFile.current = file;
    setImage(file);
    if (fileInput.current) fileInput.current.value = '';
  };


useEffect(() => {
  if (!loading && !revealingMessageId) return;

  const timer = window.setInterval(() => {
    if (!active.current && !revealTarget.current) return;

    const content = streamBuffer.current;
    const remaining = content.length - streamPosition.current;

    if (remaining <= 0) {
      if (revealTarget.current) {
        revealTarget.current = null;
        setRevealingMessageId(null);
        streamBuffer.current = '';
        streamPosition.current = 0;
        setStreamPreview('');
      }
      return;
    }

    const speed = remaining > 1800 ? 24
      : remaining > 800 ? 18
      : remaining > 120 ? 11
      : remaining > 40 ? 7
      : 5;

    let next = Math.min(
      content.length,
      streamPosition.current + speed,
    );

    // Do not split Unicode surrogate pairs.
    const last = content.charCodeAt(next - 1);
    if (last >= 0xD800 && last <= 0xDBFF) {
      next--;
    }

    if (next <= streamPosition.current) return;

    streamPosition.current = next;
    setStreamPreview(content.slice(0, next));
  }, 30);

  return () => window.clearInterval(timer);
}, [loading, revealingMessageId]);

const submit = async (questionOverride?: string, retry?: Message) => {
  if (active.current || revealTarget.current || loading || sharedLoading) return;
  if (retry && (retry.mode !== mode || !outbox.current.includes(retry))) return;
  const requestImage = retry ? retry.retryFile : image;
  const question = retry?.text ?? (typeof questionOverride === 'string'
    ? questionOverride.trim()
    : prompt.trim() || (image ? 'What can you tell me about this image?' : ''));

  if (!question) return;

  if (requestImage && requestImage.size > 8 * 1024 * 1024) {
    window.alert('Please choose an image smaller than 8 MB.');
    return;
  }

  const priorVersion = (sharedMode ? sharedVersion : privateVersion).current;
  const priorSession = sessionIds.current[mode];
  const requestId = retry?.requestId ?? generateUUID();
  const sentImageUrl = retry ? retry.imageUrl : image
    ? (objectUrl.current || URL.createObjectURL(image)) : undefined;
  if (!retry && sentImageUrl) sentImageUrls.current.push(sentImageUrl);

  shouldAutoScroll.current = true;
  const optimisticMessage: Message = {
    requestId, role: 'user', mode, text: question, imageUrl: sentImageUrl,
    retryFile: requestImage ?? undefined, authorName: identity.name,
    authorParticipantId: identity.id, createdAt: retry?.createdAt ?? Date.now(),
  };
  const enqueue = (items: Message[]) => retry
    ? items.map(item => item === retry ? optimisticMessage : item)
    : [...items, optimisticMessage];
  outbox.current = enqueue(outbox.current);
  setMessages(enqueue);
  if (!retry) {
    setPrompt('');
    if (image) {
      setImage(null);
      objectUrl.current = null;
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  const controller = new AbortController();
  active.current = { controller, requestId };
  manuallyStopped.current = null;

  streamBuffer.current = '';
  streamPosition.current = 0;
  setStreamPreview('');

  scheduleRecovery.current?.();
  let retryAt: number | undefined;
  const deadline = window.setTimeout(() => controller.abort(), requestImage ? 120_000 : 60_000);
  setLoading(true);

  try {
    const formData = new FormData();

    if (requestImage) {
      formData.append('image', requestImage);
    }

    formData.append('requestId', requestId);
    formData.append('question', question);
    formData.append('mode', sharedMode ? 'shared' : 'private');

    const response = await fetch('/api/ai/respond', {
      method: 'POST',
      signal: controller.signal,
      credentials: 'same-origin',
      headers: {
        'X-INFLIX-Room-Code': roomCode,
        'X-INFLIX-Participant-Id': identity.id,
        'X-INFLIX-Participant-Token': identity.token,
        Accept: requestImage
          ? 'application/json'
          : 'text/event-stream',
      },
      body: formData,
    });

    const data: AiResponse = await readAiResponse(
      response,
      delta => {
        if (active.current?.controller !== controller) return;
        if (controller.signal.aborted) return;

        streamBuffer.current += delta;
      },
    );

    if (!response.ok) {
      const seconds = Number(response.headers.get('Retry-After'));
      if (response.status === 429 && seconds > 0 && seconds <= 86400) retryAt = Date.now() + seconds * 1000;
      throw new Error(
        data.error || (response.status === 413 ? 'Choose a smaller image and send it again.'
          : 'IZO could not process your message. Please retry in a moment.')
      );
    }

    if (active.current?.controller !== controller) return;
    if (!Array.isArray(data.session?.messages)) throw new Error('IZO returned an incomplete response.');
    // Older room servers omit requestId. Only the direct POST can establish
    // causality in that protocol. Never match a poll by question or position.
    const saved = data.session;
    const rows = data.session.messages;
    const user = rows.at(-2);
    const reply = rows.at(-1);
    if (saved.mode === mode && saved.roomCode === roomCode && saved.id &&
        (!priorSession || priorSession === saved.id) &&
        typeof saved.version === 'number' && saved.version > priorVersion &&
        user?.role === 'user' && reply?.role === 'assistant' &&
        !user.requestId && !reply.requestId && user.id && reply.id && user.id !== reply.id &&
        user.sequence === saved.version - 1 && reply.sequence === saved.version &&
        user.authorParticipantId === identity.id && reply.authorParticipantId === identity.id &&
        user.content === question && data.answer?.trim() && reply.content === data.answer &&
        Boolean(requestImage) === Boolean(Array.isArray(user.attachmentIds) && user.attachmentIds.length)) {
      user.requestId = requestId;
    }
    applySession(saved);
    if (outbox.current.includes(optimisticMessage)) {
      scheduleRecovery.current?.();
      throw new Error('IZO could not verify a saved reply. Check the conversation, then retry this message.');
    }
  } catch (error) {
    // A poll or socket update may already have confirmed this turn.
    if (active.current?.controller !== controller || !outbox.current.includes(optimisticMessage)) return;
    scheduleRecovery.current?.();
    const failure = manuallyStopped.current === controller
      ? 'Generation stopped. You can retry this message.'
      : controller.signal.aborted
      ? 'The reply is taking longer than expected. It may still arrive.'
      : error instanceof TypeError ? 'Connection interrupted. Check your network and retry this message.'
      : error instanceof Error ? error.message : 'IZO could not send this message. Please retry.';
    const failed = { ...optimisticMessage, failure, retryAt };
    const markFailed = (items: Message[]) => items.map(item => item === optimisticMessage ? failed : item);
    outbox.current = markFailed(outbox.current);
    setMessages(markFailed);
  } finally {
    window.clearTimeout(deadline);
    if (active.current?.controller === controller) {
      active.current = null;
      streamBuffer.current = '';
      streamPosition.current = 0;
      setStreamPreview('');
      setLoading(false);
    }
  }
};

const stopGeneration = () => {
  const current = active.current;
  if (!current || current.controller.signal.aborted) return;

  manuallyStopped.current = current.controller;
  current.controller.abort();
};

const switchAiMode = () => {
  if (loading || revealTarget.current) return;
  const nextShared = !sharedMode;
  shouldAutoScroll.current = true;

  if (sharedMode) {
  setSharedMode(false);
  setSharedLoading(false);
  setMessages(privateMessages.current);
} else {
  setSharedLoading(true);
    privateMessages.current = messages;
    sharedVersion.current = -1;
    setSharedMode(true);
    setMessages(pendingSharedMessages.current);
    if (image) removeImage();
  }

  setModeToast(nextShared ? 'Switched to Room' : 'Switched to Private');

  if (modeToastTimer.current) clearTimeout(modeToastTimer.current);

  modeToastTimer.current = setTimeout(() => {
    setModeToast('');
    modeToastTimer.current = null;
  }, 1600);
};

  const requestClose = () => {
    if (phase !== 'closing') setPhase('closing');
    onClose();
  };

  const finishClose = (event: TransitionEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || phase !== 'closing') return;
    if (event.propertyName !== 'clip-path' && event.propertyName !== '-webkit-clip-path') return;
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    setMounted(false);
    setPhase('closed');
  };

  const renderResearchSources = (sources: VisualSource[]) => {
    const validSources = normalizeResearchSources(sources)
      .filter((item, index, all) =>
        all.findIndex(source => source.url === item.url) === index
      );

    if (!validSources.length) return null;

    return (
      <section className="izo-source-section" aria-label="Research sources">
        <div className="izo-source-heading">SEARCH</div>
        <div className="izo-source-list">
          {validSources.map(source => (
            <SourcePill key={source.url} source={source} />
          ))}
        </div>
      </section>
    );
  };

  const renderReport = (analysis: VisualAnalysis) => {
    const uncertain = analysis.confidence === 'uncertain';

    // Only short, meaningful metadata belongs in highlight pills.
    const highlightPattern = /^(year|release year|genre|runtime|duration|category|platform)$/i;

    const metadata = (analysis.metadata ?? []).filter(
      item => item.label.trim() && item.value.trim()
    );

    const highlights = uncertain ? [] : metadata.filter(
      item => highlightPattern.test(item.label.trim()) &&
        item.value.length <= 60
    ).slice(0, 4);

    const details = metadata.filter(
      item => !highlights.includes(item)
    );
    const hasDetails = analysis.visibleText.length || analysis.facts.length ||
      analysis.metadata?.length || analysis.identities.length || analysis.sources.length;
    if (!hasDetails && !analysis.suggestedQuestions?.length && !uncertain) return null;
    const suggestions = analysis.suggestedQuestions?.length ? analysis.suggestedQuestions : [
      { label: 'Look closer', question: 'Which details in this image are the strongest clues?', type: 'normal' },
      { label: 'Try a match', question: 'Give your best tentative match for this image and explain the evidence.', type: 'normal' },
    ];
    const validSources = normalizeResearchSources(analysis.sources)
      .filter((item, index, all) =>
        all.findIndex(source => source.url === item.url) === index
      )
      .slice(0, 4);
    const searchQuery = encodeURIComponent((uncertain ? analysis.objects.slice(0, 4) : [analysis.title, analysis.source]).filter(Boolean).join(' '));

    return (
      <section className="inflix-ai-report" aria-label="Visual intelligence report">
        {!uncertain && <div className="inflix-ai-report-primary">
          <div className="inflix-ai-report-title">{analysis.title || 'Visual analysis'}</div>
          {highlights.length > 0 && (
            <div className="inflix-ai-report-pills">
              {highlights.map((item, index) => (
                <span className="inflix-ai-report-pill" key={`highlight-${index}`}>
                  {item.value}
                </span>
              ))}
            </div>
          )}
        </div>}

        {details.length > 0 && (
          <div className="inflix-ai-report-section">
            <div className="inflix-ai-report-metadata">
              {details.map((item, index) => (
                <div className="inflix-ai-report-metadata-item" key={`metadata-${index}`}>
                  <span>{item.label}</span>
                  <strong>{item.value}</strong>
                </div>
              ))}
            </div>
          </div>
        )}

        {analysis.visibleText.length > 0 && (
          <div className="inflix-ai-report-section">
            <strong>TEXT IN IMAGE</strong>
            <div className="inflix-ai-report-facts">
              {analysis.visibleText.map((item, index) => (
                <div className="inflix-ai-report-fact" key={`visible-text-${index}`}>
                  <span className="inflix-ai-report-fact-dot" />
                  <span>{item}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {analysis.identities.length > 0 && (
          <div className="inflix-ai-report-section">
            <strong>RECOGNIZED SUBJECTS</strong>
            <div className="inflix-ai-report-metadata">
              <div className="inflix-ai-report-metadata-item">
                {analysis.identities.join(', ')}
              </div>
            </div>
          </div>
        )}

        {analysis.facts.length > 0 && (
          <div className="inflix-ai-report-section">
            <strong>KEY INFORMATION</strong>
            <div className="inflix-ai-report-facts">
              {analysis.facts.map((item, index) => (
                <div className="inflix-ai-report-fact" key={`fact-${index}`}>
                  <span className="inflix-ai-report-fact-dot" />
                  <span>{item}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {analysis.limitations.length > 0 && (
          <div className="inflix-ai-report-section">
            <strong>UNCERTAINTIES</strong>
            <div className="inflix-ai-report-facts">
              {analysis.limitations.map((item, index) => (
                <div className="inflix-ai-report-fact" key={`limitation-${index}`}>
                  <span className="inflix-ai-report-fact-dot" />
                  <span>{item}</span>
                </div>
              ))}
            </div>
          </div>
        )}


        {(validSources.length > 0 || searchQuery) && (
          <section className="izo-source-section" aria-label="Visual research sources">
            <div className="izo-source-heading">SEARCH</div>
            <div className="izo-source-list">
              {validSources.map(source => (
                <SourcePill key={source.url} source={source} />
              ))}
              {!validSources.length && searchQuery && (
                <SourcePill source={{
                  title: 'Search the web for this subject',
                  url: `https://www.google.com/search?q=${searchQuery}`,
                  domain: 'google.com',
                }} />
              )}
            </div>
          </section>
        )}

        {suggestions.length > 0 && (
          <div className="inflix-ai-report-section">
            <div className="inflix-ai-report-explore-heading">
              <strong>EXPLORE FURTHER</strong>
            </div>
            <div className="inflix-ai-report-question-list">
              {suggestions.slice(0, 3).map((item, index) => (
                <button
                  className={`inflix-ai-report-question${item.type === 'spoiler' ? ' is-spoiler' : ''}`}
                  type="button"
                  key={`suggestion-${index}`}
                  disabled={loading || sharedLoading}
                  onClick={() => { void submit(item.question); }}
                >
                  <span className="inflix-ai-report-question-label">{item.label}</span>
                  <span className="inflix-ai-report-question-arrow" aria-hidden="true">⤵</span>
                </button>
              ))}
            </div>
          </div>
        )}

      </section>
    );
  };

  // Suppress the mobile portal during a direct switch without losing the conversation.
  if (!mounted || covered) return null;

  const x = origin?.x != null ? origin.x : (isMobile ? window.innerWidth / 2 : 28);
  const y = isMobile ? (origin?.y ?? window.innerHeight / 2) - mobileBounds.top : (origin?.y ?? 28);
  const localX = isMobile ? x - mobileBounds.left : x;
  const style = {
    '--inflix-ai-origin-x': `${localX}px`,
    '--inflix-ai-origin-y': `${y}px`,
    '--inflix-ai-mobile-top': `${mobileBounds.top}px`,
    '--inflix-ai-mobile-right': `${mobileBounds.right}px`,
    '--inflix-ai-mobile-bottom': `${mobileBounds.bottom}px`,
    '--inflix-ai-mobile-left': `${mobileBounds.left}px`,
  } as CSSProperties;

  const panel = (
    <section
      ref={surfaceRef}
      className={`inflix-ai ${isMobile ? 'inflix-ai-mobile' : 'inflix-ai-desktop'} ${phase === 'open' ? 'is-open' : ''} ${phase === 'closing' ? 'is-closing' : ''}`}
      style={style}
      onTransitionEnd={finishClose}
      role="dialog"
      aria-modal="true"
      aria-label="IZO"
    >



<div className="inflix-ai-backdrop" />

<div className="inflix-ai-panel">
  <header className="inflix-ai-header">
    <div className="inflix-ai-brand">
      <button
        type="button"
        className={`inflix-ai-close ${phase === 'open' ? 'is-active' : ''}`}
        onClick={requestClose}
        aria-label="Close IZO"
        title="Close IZO"
      >
        <span className="inflix-ai-trigger-glyph" aria-hidden="true">
          <Sparkles size={23} strokeWidth={1.9} />
          <span className="inflix-ai-trigger-accent" />
        </span>
      </button>

      <div><strong>IZO</strong></div>
    </div>

    <div className="inflix-ai-header-actions">
      {modeToast && (
        <span className="inflix-ai-mode-toast" key={modeToast}>
          {modeToast}
        </span>
      )}

      <button
        type="button"
        className={`inflix-ai-mode-icon ${sharedMode ? 'is-shared' : 'is-private'}`}
        onClick={switchAiMode}
        disabled={loading || Boolean(revealingMessageId)}
        aria-label={sharedMode ? 'Switch to Private AI' : 'Switch to Room AI'}
        title={sharedMode ? 'Switch to Private AI' : 'Switch to Room AI'}
        aria-pressed={sharedMode}
      >
        {sharedMode ? (
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="9" cy="8" r="3.1" />
            <path d="M3.5 19c.4-3.2 2.3-5 5.5-5s5.1 1.8 5.5 5" />
            <path d="M16 5.5a3 3 0 0 1 0 5.8M17 14c2.1.5 3.3 2.1 3.5 4.5" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="8" r="3.5" />
            <path d="M5 20c.5-4 2.8-6 7-6s6.5 2 7 6" />
          </svg>
        )}
      </button>
    </div>
  </header>



        <div className="inflix-ai-content">

          <main className="inflix-ai-conversation">
            <div className="inflix-ai-messages" ref={messagesContainerRef} onScroll={(event) => { const element = event.currentTarget; shouldAutoScroll.current = element.scrollHeight - element.scrollTop - element.clientHeight < 120; }}>
              {messages.length === 0 && !sharedLoading ? (
                <div className="inflix-ai-welcome">
                  <h2>Ask anything.</h2>
                  <p>Curious about a scene, a character or something you spotted? Bring it here.</p>
                  <div className="inflix-ai-suggestions">
                    {questions.map(group => (
                      <div className="inflix-ai-prompt-group" key={group[0]}>
                        {group.map(suggestion => (
                          <button key={suggestion} type="button" onClick={() => setPrompt(suggestion)}>
                            {suggestion}
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              ) : messages.map((message, index) => (
                message.role === 'user' ? (
                  <div className="inflix-ai-user-message-row" key={message.id || `${message.mode || 'chat'}-${index}`}>
                    {sharedMode && message.authorName && message.authorParticipantId !== identity.id && (
                      <span className="inflix-ai-shared-author">{message.authorName}</span>
                    )}
                    {message.imageUrl && (
                      <img className="inflix-ai-sent-image" src={message.imageUrl} alt="Image you sent" />
                    )}
                    <div className={`inflix-ai-user-message ${!message.failure && message.text.length <= (isMobile ? 28 : 48) && !message.text.includes('\n') ? 'is-single-line' : 'is-multiline'}`}>
                      <FormattedMessage text={message.text} />
                      {message.failure && (
                        <div className="izo-send-failure" role="alert">
                          {message.failure}
                          <RetryButton retryAt={message.retryAt} disabled={loading || sharedLoading}
                            retry={() => void submit(undefined, message)} />
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="inflix-ai-assistant-message" key={message.id || `${message.mode || 'chat'}-${index}`}>
                    {revealingMessageId && message.id === revealingMessageId ? (
                      <FormattedMessage
                        text={streamPreview}
                        sources={message.sources}
                        allowLinks={false}
                      />
                    ) : (
                      <>
                        <FormattedMessage text={message.text} sources={message.sources} allowLinks />
                        {message.analysis && renderReport(message.analysis)}
                        {!message.analysis && message.sources && message.sources.length > 0 && renderResearchSources(message.sources)}
                        {!message.analysis &&
                          message.suggestedQuestions &&
                          message.suggestedQuestions.length > 0 && (
                            <div className="inflix-ai-report-section">
                              <div className="inflix-ai-report-explore-heading">
                                <strong>EXPLORE FURTHER</strong>
                              </div>
                              <div className="inflix-ai-report-question-list">
                                {message.suggestedQuestions.slice(0, 3).map((item, index) => (
                                  <button
                                    className="inflix-ai-report-question"
                                    type="button"
                                    key={`chat-suggestion-${index}`}
                                    disabled={
                                      loading ||
                                      sharedLoading ||
                                      Boolean(revealingMessageId)
                                    }
                                    onClick={() => {
                                      void submit(item.question);
                                    }}
                                  >
                                    <span className="inflix-ai-report-question-label">
                                      {item.label}
                                    </span>
                                    <span
                                      className="inflix-ai-report-question-arrow"
                                      aria-hidden="true"
                                    >⤵</span>
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                      </>
                    )}
                  </div>
                )
              ))}

              {loading && !revealingMessageId && (
                <div className="inflix-ai-assistant-message inflix-ai-live-message">
                  {streamPreview ? (
                    <FormattedMessage
                      text={streamPreview}
                      allowLinks={false}
                    />
                  ) : (
                    <span>IZO is thinking...</span>
                  )}
                </div>
              )}
            </div>

            <div className={`chat-composer-wrap inflix-ai-composer-wrap${image && objectUrl.current ? ' has-pending-image' : ''}`}>
              {image && objectUrl.current && (
                <div className="inflix-ai-mobile-image-preview">
                  <img src={objectUrl.current} alt="Image attached for analysis" />
                  <button type="button" onClick={removeImage} aria-label="Remove attached image" title="Remove image"><X size={14} /></button>
                </div>
              )}
              <input
                ref={fileInput}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                hidden
                onChange={(event) => chooseImage(event.target.files?.[0])}
              />
              <form
                className={`chat-composer inflix-ai-composer${prompt.length > 48 || prompt.includes('\n') ? ' is-expanded' : ''}`}
                onSubmit={(event) => { event.preventDefault(); void submit(); }}
              >
                <button className="inflix-ai-attach" type="button" onClick={() => fileInput.current?.click()} aria-label="Attach image" title="Attach image">
                  <Plus size={20} strokeWidth={1.8} />
                </button>
                <textarea
                  ref={promptInput}
                  aria-label="Ask IZO"
                  placeholder={sharedMode ? 'Ask everyone in this room…' : 'Ask IZO anything…'}
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      if (!loading && !revealingMessageId && (prompt.trim() || image)) void submit();
                    }
                  }}
                  rows={1}
                  maxLength={1500}
                />
                {loading ? (
                  <button
                    className="send-message"
                    type="button"
                    onClick={stopGeneration}
                    aria-label="Stop generation"
                    title="Stop generation"
                  >
                    <Square size={14} fill="currentColor" strokeWidth={1.5} />
                  </button>
                ) : (
                  <button
                    className="send-message"
                    type="submit"
                    disabled={sharedLoading || Boolean(revealingMessageId) || (!prompt.trim() && !image)}
                    aria-label="Send message"
                  >
                    <Send size={17} />
                  </button>
                )}
              </form>
            </div>
          </main>
        </div>
      </div>
    </section>
  );

  return isMobile ? createPortal(panel, document.body) : panel;
}
