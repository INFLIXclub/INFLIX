import { useEffect, useRef, useState, type CSSProperties, type TransitionEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { createPortal } from 'react-dom';
import { Plus, Send, Sparkles, X } from 'lucide-react';
import './InflixAI.css';
import type { Identity } from './types';
import { socket } from './lib';

type InflixAIProps = {
  open: boolean;
  onClose: () => void;
  initialImage?: File | null;
  origin?: { x: number; y: number } | null;
  roomCode: string;
  identity: Identity;
};

type Message = {
  id?: string;
  role: 'user' | 'assistant';
  mode?: 'private' | 'shared';
  text: string;
  attachmentId?: string;
  imageUrl?: string;
  analysis?: VisualAnalysis;
  sources?: VisualSource[];
  authorName?: string;
  authorParticipantId?: string;
  createdAt?: number;
};
type VisualSource = { title: string; url: string; domain: string };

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


function FormattedMessage({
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
}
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

export default function InflixAI({
  open,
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
  const [prompt, setPrompt] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  const [sharedMode, setSharedMode] = useState(false);
  const [sharedLoading, setSharedLoading] = useState(false);
  const [modeToast, setModeToast] = useState('');
  const modeToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const privateMessages = useRef<Message[]>([]);
  const sharedVersion = useRef(-1);
  const privateVersion = useRef(-1);
  const sessionRoomCode = useRef(roomCode);
  const pendingSharedMessages = useRef<Message[]>([]);
  const pendingPrivateMessages = useRef<Message[]>([]);
  const shouldAutoScroll = useRef(true);
  const [mobileBounds, setMobileBounds] = useState({ top: 0, right: 12, bottom: 76, left: 12 });

  const fileInput = useRef<HTMLInputElement>(null);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const surfaceRef = useRef<HTMLElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const objectUrl = useRef<string | null>(null);
  const sentImageUrls = useRef<string[]>([]);
  const attachmentUrls = useRef<Map<string, string>>(new Map());
  const attachmentRequests = useRef<Map<string, Promise<string | null>>>(new Map());
  const lastContextFile = useRef<File | null>(initialImage);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeFallbackMs = 500;

  const loadAttachmentUrl = (attachmentId: string, mode: 'private' | 'shared') => {
    const cacheKey = `${mode}:${attachmentId}`;
    const cached = attachmentUrls.current.get(cacheKey);
    if (cached) return Promise.resolve(cached);
    const pending = attachmentRequests.current.get(cacheKey);
    if (pending) return pending;

    const request = fetch(`/api/ai/attachment?mode=${mode}&id=${encodeURIComponent(attachmentId)}`, {
      credentials: 'same-origin',
      headers: {
        'X-INFLIX-Room-Code': roomCode,
        'X-INFLIX-Participant-Id': identity.id,
        'X-INFLIX-Participant-Token': identity.token,
      },
    }).then(async (response) => {
      if (!response.ok) return null;
      const url = URL.createObjectURL(await response.blob());
      attachmentUrls.current.set(cacheKey, url);
      return url;
    }).catch(() => null).finally(() => {
      attachmentRequests.current.delete(cacheKey);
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
      if (container) container.scrollTo({ top: container.scrollHeight, behavior: 'auto' });
    });

    return () => cancelAnimationFrame(frame);
  }, [messages, loading, phase]);

  useEffect(() => {
    if (sessionRoomCode.current !== roomCode) {
      sessionRoomCode.current = roomCode;
      sharedVersion.current = -1;
      privateVersion.current = -1;
      pendingSharedMessages.current = [];
      pendingPrivateMessages.current = [];
      privateMessages.current = [];
    }
    if (!open) return;
    let cancelled = false;
    const mode = sharedMode ? 'shared' : 'private';
    const applySession = (session: { roomCode?: string; version?: number; messages?: Array<Record<string, unknown>> }) => {
      if (session.roomCode && session.roomCode !== roomCode) return;
      if (sharedMode && typeof session.version === 'number' && session.version < sharedVersion.current) return;
      if (!sharedMode && typeof session.version === 'number' && session.version < privateVersion.current) return;
      if (sharedMode && typeof session.version === 'number') sharedVersion.current = session.version;
      if (!sharedMode && typeof session.version === 'number') privateVersion.current = session.version;
      if (!Array.isArray(session.messages)) return;
      const next: Message[] = session.messages.flatMap((item) => {
        if ((item.role !== 'user' && item.role !== 'assistant') || typeof item.content !== 'string') return [];
        const rawAttachment = Array.isArray(item.attachmentIds) && typeof item.attachmentIds[0] === 'string'
          ? item.attachmentIds[0]
          : undefined;
        const attachmentId = rawAttachment;
        const cachedUrl = attachmentId ? attachmentUrls.current.get(`${mode}:${attachmentId}`) : undefined;
        const analysis = isVisualAnalysis(item.analysis) ? item.analysis : undefined;
        const sources = item.role === 'assistant' ? normalizeResearchSources(item.sources) : [];
        return [{
          id: typeof item.id === 'string' ? item.id : undefined,
          role: item.role,
          mode,
          text: item.content,
          ...(attachmentId ? { attachmentId } : {}),
          ...(cachedUrl ? { imageUrl: cachedUrl } : {}),
          ...(analysis ? { analysis } : {}),
          ...(sources.length ? { sources } : {}),
          ...(typeof item.authorName === 'string' ? { authorName: item.authorName } : {}),
          ...(typeof item.authorParticipantId === 'string' ? { authorParticipantId: item.authorParticipantId } : {}),
          ...(typeof item.createdAt === 'number' ? { createdAt: item.createdAt } : {}),
        }];
      });

      if (!sharedMode) {
        const pending = pendingPrivateMessages.current.filter((message) =>
          !next.some((saved) => saved.role === 'user' && saved.text === message.text && saved.authorParticipantId === message.authorParticipantId),
        );
        pendingPrivateMessages.current = pending;
        const merged = [...next, ...pending];
        privateMessages.current = merged;
        const signature = (items: Message[]) => JSON.stringify(items.map(({ id, role, text, imageUrl, attachmentId, authorParticipantId, createdAt, sources }) => ({ id, role, text, imageUrl, attachmentId, authorParticipantId, createdAt, sources })));
        setMessages((current) => signature(current) === signature(merged) ? current : merged);
        void hydrateMessageImages(merged, 'private');
        return;
      }

      const pending = pendingSharedMessages.current.filter((message) =>
        !next.some((saved) => saved.role === 'user' && saved.text === message.text && saved.authorParticipantId === message.authorParticipantId),
      );
      pendingSharedMessages.current = pending;
      const merged = [...next, ...pending];
      const signature = (items: Message[]) => JSON.stringify(items.map(({ id, role, text, imageUrl, attachmentId, authorParticipantId, createdAt, sources }) => ({ id, role, text, imageUrl, attachmentId, authorParticipantId, createdAt, sources })));
      setMessages((current) => signature(current) === signature(merged) ? current : merged);
      void hydrateMessageImages(merged, 'shared');
    };

    const receiveSession = (session: { roomCode?: string; version?: number; messages?: Array<Record<string, unknown>> }) => applySession(session);
    if (sharedMode) {
      socket.on('ai:session', receiveSession);
      setSharedLoading(true);
    }

    const refreshSession = async (initial = false) => {
      try {
        const response = await fetch(`/api/ai/session?mode=${mode}`, {
          credentials: 'same-origin',
          headers: {
            'X-INFLIX-Room-Code': roomCode,
            'X-INFLIX-Participant-Id': identity.id,
            'X-INFLIX-Participant-Token': identity.token,
          },
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `Could not load the ${mode} conversation.`);
        if (!cancelled) applySession(data.session);
      } catch (error) {
        if (!cancelled && initial) window.alert(error instanceof Error ? error.message : `Could not load the ${mode} conversation.`);
      } finally {
        if (!cancelled && initial && sharedMode) setSharedLoading(false);
      }
    };

    void refreshSession(true);

    // Poll both modes so a reconnect or a lost response can recover the
    // authoritative transcript. Room AI also receives live socket updates.
    const poll = window.setInterval(
      () => { void refreshSession(false); },
      sharedMode ? 2000 : 5000,
    );

    return () => {
      cancelled = true;
      if (poll !== null) window.clearInterval(poll);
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
    sentImageUrls.current.forEach((url) => URL.revokeObjectURL(url));
    attachmentUrls.current.forEach((url) => URL.revokeObjectURL(url));
    attachmentUrls.current.clear();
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


const submit = async (questionOverride?: string) => {
  if (loading || sharedLoading) return;

  // Keep existing image follow-up support.
  // Remove the image using the sidebar X button to switch to normal chat.
  // Only analyze an image when the user attaches it to this message. Previous image context
  // remains in the conversation transcript; never resend the old file for ordinary chat.
  const requestImage = image;
  const question = typeof questionOverride === 'string'
    ? questionOverride.trim()
    : prompt.trim() || (
      image ? 'What can you tell me about this image?' : ''
    );

  if (!question) return;

  if (requestImage && requestImage.size > 8 * 1024 * 1024) {
    window.alert('Please choose an image smaller than 8 MB.');
    return;
  }

  const sentImageUrl = image
    ? (objectUrl.current || URL.createObjectURL(image))
    : undefined;

  if (sentImageUrl) {
    sentImageUrls.current.push(sentImageUrl);
  }

  shouldAutoScroll.current = true;
  const optimisticMessage: Message = {
    role: 'user',
    mode: sharedMode ? 'shared' : 'private',
    text: question,
    ...(sentImageUrl ? { imageUrl: sentImageUrl } : {}),
    authorName: identity.name,
    authorParticipantId: identity.id,
    createdAt: Date.now(),
  };
  if (sharedMode) pendingSharedMessages.current = [...pendingSharedMessages.current, optimisticMessage];
  else pendingPrivateMessages.current = [...pendingPrivateMessages.current, optimisticMessage];
  setMessages((current) => [...current, optimisticMessage]);

  setPrompt('');

  if (image) {
    setImage(null);
    objectUrl.current = null;

    if (fileInput.current) {
      fileInput.current.value = '';
    }
  }

  setLoading(true);

  try {
    const formData = new FormData();

    if (requestImage) {
      formData.append('image', requestImage);
    }

    formData.append('question', question);
    formData.append('mode', sharedMode ? 'shared' : 'private');

    const response = await fetch('/api/ai/respond', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'X-INFLIX-Room-Code': roomCode,
        'X-INFLIX-Participant-Id': identity.id,
        'X-INFLIX-Participant-Token': identity.token,
      },
      body: formData,
    });

    const data: {
      answer?: string;
      analysis?: unknown;
      error?: string;
      session?: { roomCode?: string; version?: number; messages?: Array<Record<string, unknown>> };
    } = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(
        data.error || 'INFLIX AI could not process your message.'
      );
    }

    if (data.session?.messages) {
      const responseMode = sharedMode ? 'shared' : 'private';
      if (typeof data.session.version === 'number') {
        if (sharedMode) sharedVersion.current = Math.max(sharedVersion.current, data.session.version);
        else privateVersion.current = Math.max(privateVersion.current, data.session.version);
      }
      const savedMessages = data.session.messages.flatMap((item): Message[] => {
        if ((item.role !== 'user' && item.role !== 'assistant') || typeof item.content !== 'string') return [];
        const rawAttachment = Array.isArray(item.attachmentIds) && typeof item.attachmentIds[0] === 'string'
          ? item.attachmentIds[0]
          : undefined;
        const attachmentId = rawAttachment;
        const cachedUrl = attachmentId ? attachmentUrls.current.get(`${responseMode}:${attachmentId}`) : undefined;
        const analysis = isVisualAnalysis(item.analysis) ? item.analysis : undefined;
        const sources = item.role === 'assistant' ? normalizeResearchSources(item.sources) : [];
        return [{
          id: typeof item.id === 'string' ? item.id : undefined,
          role: item.role,
          mode: responseMode,
          text: item.content,
          ...(attachmentId ? { attachmentId } : {}),
          ...(cachedUrl ? { imageUrl: cachedUrl } : {}),
          ...(analysis ? { analysis } : {}),
          ...(sources.length ? { sources } : {}),
          ...(typeof item.authorName === 'string' ? { authorName: item.authorName } : {}),
          ...(typeof item.authorParticipantId === 'string' ? { authorParticipantId: item.authorParticipantId } : {}),
          ...(typeof item.createdAt === 'number' ? { createdAt: item.createdAt } : {}),
        }];
      });

      if (sharedMode) pendingSharedMessages.current = [];
      else {
        pendingPrivateMessages.current = [];
        privateMessages.current = savedMessages;
      }

      setMessages(savedMessages);
      void hydrateMessageImages(savedMessages, responseMode);
      return;
    }

    const responseAnalysis = isVisualAnalysis(data.analysis)
      ? data.analysis
      : undefined;

    setMessages((current) => [
      ...current,
      {
        role: 'assistant',
        text: data.answer || responseAnalysis?.answer || 'I could not generate a response. Please try again.',
        ...(responseAnalysis ? { analysis: responseAnalysis } : {}),
      },
    ]);
  } catch (error) {
    if (sharedMode) {
      pendingSharedMessages.current = pendingSharedMessages.current.filter((message) => message !== optimisticMessage);
      setMessages((current) => [...current, {
        role: 'assistant',
        mode: 'shared',
        text: error instanceof Error ? error.message : 'Something went wrong. Please try again.',
      }]);
      return;
    }
    pendingPrivateMessages.current = pendingPrivateMessages.current.filter((message) => message !== optimisticMessage);
    setMessages((current) => [
      ...current,
      {
        role: 'assistant',
        mode: 'private',
        text: error instanceof Error
          ? error.message
          : 'Something went wrong. Please try again.',
      },
    ]);
  } finally {
    setLoading(false);
  }
};


const switchAiMode = () => {
  if (loading) return;
  const nextShared = !sharedMode;

  if (sharedMode) {
  setSharedMode(false);
  setSharedLoading(false);
  setMessages(privateMessages.current);
} else {
  setSharedLoading(true);
    privateMessages.current = messages;
    sharedVersion.current = -1;
    setSharedMode(true);
    setMessages([]);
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

  const renderResearchSources = (sources: VisualSource[]) => (
    <section className="inflix-ai-research-sources" aria-label="Research sources">
      <div className="inflix-ai-research-sources-heading">RESEARCH SOURCES</div>
      <div className="inflix-ai-research-source-list">
        {sources.map((source, index) => (
          <a
            className="inflix-ai-research-source"
            href={source.url}
            target="_blank"
            rel="noopener noreferrer"
            key={`${source.url}-${index}`}
          >
            <span className="inflix-ai-research-source-domain">{source.domain}</span>
            <span className="inflix-ai-research-source-title">{source.title}</span>
            <span className="inflix-ai-research-source-arrow" aria-hidden="true">↗</span>
          </a>
        ))}
      </div>
    </section>
  );

  const renderReport = (analysis: VisualAnalysis) => {
    const validSources = analysis.sources.filter((item) =>
      typeof item.url === 'string' && /^https?:\/\//i.test(item.url),
    );
    const searchQuery = encodeURIComponent([analysis.title, analysis.source].filter(Boolean).join(' '));

    return (
      <section className="inflix-ai-report" aria-label="Visual intelligence report">
        <div className="inflix-ai-report-primary">
          <span className="inflix-ai-report-eyebrow">VISUAL ANALYSIS</span>
          <div className="inflix-ai-report-title">{analysis.title || 'Visual analysis'}</div>
          <div className="inflix-ai-report-meta">
            {[analysis.category, analysis.source].filter(Boolean).join(' · ') || 'Image analysis'}
          </div>
        </div>

        {analysis.metadata && analysis.metadata.length > 0 && (
          <div className="inflix-ai-report-section">
            <strong>KEY DETAILS</strong>
            <div className="inflix-ai-report-metadata">
              {analysis.metadata.map((item, index) => (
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
            <div className="inflix-ai-report-pills">
              {analysis.identities.map((item, index) => (
                <span className="inflix-ai-report-pill" key={`identity-${index}`}>{item}</span>
              ))}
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


        <div className="inflix-ai-report-section inflix-ai-report-references">
          <strong>REFERENCES</strong>
          {validSources.length > 0 ? validSources.map((item, index) => (
            <a className="inflix-ai-report-source" href={item.url} target="_blank" rel="noopener noreferrer" key={`${item.url}-${index}`}>
              <span className="inflix-ai-report-source-copy">
                <span className="inflix-ai-report-source-domain">{item.domain || "External source"}</span>
                <span className="inflix-ai-report-source-title">{item.title || item.domain || item.url}</span>
              </span>
              <span className="inflix-ai-report-source-arrow" aria-hidden="true">⤴</span>
            </a>
          )) : <span className="inflix-ai-report-no-sources">No external references available.</span>}
          {searchQuery && (
            <a className="inflix-ai-report-source" href={`https://www.google.com/search?q=${searchQuery}`} target="_blank" rel="noopener noreferrer">
              Search the web for this subject ⤴
            </a>
          )}
        </div>

        {analysis.suggestedQuestions && analysis.suggestedQuestions.length > 0 && (
          <div className="inflix-ai-report-section">
            <div className="inflix-ai-report-explore-heading">
              <strong>EXPLORE FURTHER</strong>
            </div>
            <div className="inflix-ai-report-question-list">
              {analysis.suggestedQuestions.slice(0, 3).map((item, index) => (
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

  if (!mounted) return null;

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
      aria-label="INFLIX AI"
    >



<div className="inflix-ai-backdrop" />

<div className="inflix-ai-panel">
  <header className="inflix-ai-header">
    <div className="inflix-ai-brand">
      <button
        type="button"
        className={`inflix-ai-close ${phase === 'open' ? 'is-active' : ''}`}
        onClick={requestClose}
        aria-label="Close INFLIX AI"
        title="Close INFLIX AI"
      >
        <span className="inflix-ai-trigger-glyph" aria-hidden="true">
          <Sparkles size={23} strokeWidth={1.9} />
          <span className="inflix-ai-trigger-accent" />
        </span>
      </button>

      <div><strong>INFLIX AI</strong></div>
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
              {messages.length === 0 && !(sharedMode && sharedLoading) ? (
                <div className="inflix-ai-welcome">
                  <h2>Ask anything.</h2>
                  <p>Curious about a scene, a character or something you spotted? Bring it here.</p>
                  <div className="inflix-ai-suggestions">
                    {['Who is this character?', 'What is happening in this scene?', 'Where was this filmed?'].map((suggestion) => (
                      <button key={suggestion} type="button" onClick={() => setPrompt(suggestion)}>{suggestion}</button>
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
                    <div className={`inflix-ai-user-message ${message.text.length <= (isMobile ? 28 : 48) && !message.text.includes('\n') ? 'is-single-line' : 'is-multiline'}`}>
                      <FormattedMessage text={message.text} />
                    </div>
                  </div>
                ) : (
                  <div className="inflix-ai-assistant-message" key={message.id || `${message.mode || 'chat'}-${index}`}>
                    <FormattedMessage text={message.text} sources={message.sources} allowLinks />
                    {message.analysis && renderReport(message.analysis)}
                    {!message.analysis && message.sources && message.sources.length > 0 && renderResearchSources(message.sources)}
                  </div>
                )
              ))}

              {(loading || sharedLoading) && <div className="inflix-ai-assistant-message">{sharedLoading ? 'Loading shared conversation…' : 'INFLIX AI is thinking...'}</div>}
              <div ref={messagesEndRef} aria-hidden="true" />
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
                  aria-label="Ask INFLIX AI"
                  placeholder={sharedMode ? 'Ask everyone in this room…' : 'Ask INFLIX AI anything…'}
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      if (!loading && (prompt.trim() || image)) void submit();
                    }
                  }}
                  rows={1}
                  maxLength={1500}
                />
                <button className="send-message" type="submit" disabled={loading || sharedLoading || (!prompt.trim() && !image)} aria-label="Send message">
                  <Send size={17} />
                </button>
              </form>
            </div>
          </main>
        </div>
      </div>
    </section>
  );

  return isMobile ? createPortal(panel, document.body) : panel;
}
