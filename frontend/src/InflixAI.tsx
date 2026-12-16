import { Fragment, useEffect, useRef, useState, type CSSProperties, type TransitionEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Plus, Send, Sparkles, X } from 'lucide-react';
import './InflixAI.css';
import type { Identity } from './types';

type InflixAIProps = {
  open: boolean;
  onClose: () => void;
  initialImage?: File | null;
  origin?: { x: number; y: number } | null;
  roomCode: string;
  identity: Identity;
};

type Message = {
  role: 'user' | 'assistant';
  text: string;
  imageUrl?: string;
  analysis?: VisualAnalysis;
};
type VisualSource = { title: string; url: string; domain: string };
type VisualAnalysis = {
  title: string;
  category: string;
  source: string;
  identities: string[];
  facts: string[];
  confidence: 'high' | 'medium' | 'low' | 'uncertain';
  answer: string;
  sources: VisualSource[];
};


function formatInline(text: string): ReactNode[] {
  const pattern = /(\[[^\]]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s<>()]+|\*\*[^*]+\*\*|\*[^*]+\*)/g;

  return text.split(pattern).filter(Boolean).map((part, index) => {
    const markdownLink = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);

    if (markdownLink) {
      try {
        const url = new URL(markdownLink[2]);
        if (!['http:', 'https:'].includes(url.protocol)) return part;

        return (
          <a key={index} href={url.href} target="_blank" rel="noopener noreferrer">
            {markdownLink[1]}
          </a>
        );
      } catch {
        return part;
      }
    }

    if (/^https?:\/\//i.test(part)) {
      const match = part.match(/^(https?:\/\/[^\s<>()]*[^\s<>().,!?;:])([.,!?;:]*)$/i);
      const candidate = match?.[1] || part;
      const trailing = match?.[2] || '';

      try {
        const url = new URL(candidate);
        if (!['http:', 'https:'].includes(url.protocol)) return part;

        return (
          <Fragment key={index}>
            <a href={url.href} target="_blank" rel="noopener noreferrer">
              {candidate}
            </a>
            {trailing}
          </Fragment>
        );
      } catch {
        return part;
      }
    }

    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }

    if (part.startsWith('*') && part.endsWith('*')) {
      return <em key={index}>{part.slice(1, -1)}</em>;
    }

    return part;
  });
}

function FormattedMessage({ text }: { text: string }) {
  return (
    <div className="inflix-ai-formatted-message">
      {text.split(/\r?\n/).map((line, index) => {
        const bullet = line.match(/^\s*[*•-]\s+(.*)$/);
        if (bullet) {
          return (
            <div className="inflix-ai-formatted-bullet" key={index}>
              {formatInline(bullet[1])}
            </div>
          );
        }

        if (!line.trim()) {
          return <div className="inflix-ai-formatted-spacer" key={index} />;
        }

        return <p key={index}>{formatInline(line)}</p>;
      })}
    </div>
  );
}
function isVisualAnalysis(value: unknown): value is VisualAnalysis {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof item.title === 'string' &&
    typeof item.answer === 'string' &&
    Array.isArray(item.identities) &&
    Array.isArray(item.facts) &&
    Array.isArray(item.sources);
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
  const [showSharedNotice, setShowSharedNotice] = useState(false);
  const [mobileBounds, setMobileBounds] = useState({ top: 0, right: 12, bottom: 76, left: 12 });

  const fileInput = useRef<HTMLInputElement>(null);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const surfaceRef = useRef<HTMLElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const objectUrl = useRef<string | null>(null);
  const sentImageUrls = useRef<string[]>([]);
  const lastContextFile = useRef<File | null>(initialImage);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeFallbackMs = 500;

  useEffect(() => {
    if (phase !== 'open') return;

    const frame = requestAnimationFrame(() => {
      messagesEndRef.current?.scrollIntoView({
        behavior: 'auto',
        block: 'end',
      });
    });

    return () => cancelAnimationFrame(frame);
  }, [messages, loading, phase]);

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
    if (closeTimer.current) clearTimeout(closeTimer.current);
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


const submit = async () => {
  if (loading) return;

  // Keep existing image follow-up support.
  // Remove the image using the sidebar X button to switch to normal chat.
  const requestImage = image ?? lastContextFile.current;
  const question = prompt.trim() || (
    image ? 'What can you tell me about this image?' : ''
  );

  if (!question) return;

  if (requestImage && requestImage.size > 8 * 1024 * 1024) {
    window.alert('Please choose an image smaller than 8 MB.');
    return;
  }

  const isNewImage = Boolean(image);

  const sentImageUrl = image
    ? (objectUrl.current || URL.createObjectURL(image))
    : undefined;

  if (sentImageUrl) {
    sentImageUrls.current.push(sentImageUrl);
  }

  setMessages((current) => [
    ...current,
    {
      role: 'user',
      text: question,
      ...(sentImageUrl ? { imageUrl: sentImageUrl } : {}),
    },
  ]);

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

    const history = messages.map((message) => ({
      role: message.role,
      content: message.text,
    }));

    formData.append('history', JSON.stringify(history));
    formData.append('newImage', String(isNewImage));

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
    } = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(
        data.error || 'INFLIX AI could not process your message.'
      );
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
    setMessages((current) => [
      ...current,
      {
        role: 'assistant',
        text: error instanceof Error
          ? error.message
          : 'Something went wrong. Please try again.',
      },
    ]);
  } finally {
    setLoading(false);
  }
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

  const renderReport = (analysis: VisualAnalysis) => {
    const validSources = analysis.sources.filter((item) =>
      typeof item.url === 'string' && /^https?:\/\//i.test(item.url),
    );
    const searchQuery = encodeURIComponent([analysis.title, analysis.source].filter(Boolean).join(' '));

    return (
      <section className="inflix-ai-report" aria-label="Visual intelligence report">
        <div className="inflix-ai-report-primary">
          <span className="inflix-ai-report-eyebrow">IDENTIFICATION</span>
          <div className="inflix-ai-report-title">{analysis.title || 'Visual analysis'}</div>
          <div className="inflix-ai-report-meta">
            {[analysis.category, analysis.source].filter(Boolean).join(' · ') || 'Image analysis'}
          </div>
        </div>

        {analysis.identities.length > 0 && (
          <div className="inflix-ai-report-section">
            <strong>IDENTIFIED</strong>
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

        <div className={`inflix-ai-report-confidence confidence-${analysis.confidence || 'uncertain'}`}>
          <span>Confidence</span>
          <strong>{analysis.confidence || 'uncertain'}</strong>
        </div>

        <div className="inflix-ai-report-section inflix-ai-report-references">
          <strong>REFERENCES</strong>
          {validSources.length > 0 ? validSources.map((item, index) => (
            <a className="inflix-ai-report-source" href={item.url} target="_blank" rel="noopener noreferrer" key={`${item.url}-${index}`}>
              {item.title || item.domain || item.url}
            </a>
          )) : <span className="inflix-ai-report-no-sources">No verified references available yet.</span>}
          {searchQuery && (
            <a className="inflix-ai-report-source" href={`https://www.google.com/search?q=${searchQuery}`} target="_blank" rel="noopener noreferrer">
              Search the web for this subject ↗
            </a>
          )}
        </div>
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
          <button
            className={`inflix-ai-close ${phase === 'open' ? 'is-active' : ''}`}
            onClick={requestClose}
            aria-label="Close INFLIX AI"
            title="Close INFLIX AI"
          >
            <span className="inflix-ai-trigger-glyph" aria-hidden="true">
              <Sparkles size={20} strokeWidth={2.1} />
              <span className="inflix-ai-trigger-accent" />
            </span>
          </button>
          <div className="inflix-ai-brand"><div><strong>INFLIX AI</strong></div></div>
          <div className="inflix-ai-header-actions">
            <button
              type="button"
              className="inflix-ai-shared-button"
              onClick={() => setShowSharedNotice((current) => !current)}
              aria-expanded={showSharedNotice}
            >
              <span className="inflix-ai-shared-indicator" />
              Shared AI
            </button>
            {showSharedNotice && (
              <div className="inflix-ai-shared-notice" role="status">
                <strong>Shared AI is coming soon</strong>
                <span>
                  Your conversation is still private. Shared conversations
                  will only begin after you explicitly switch modes and confirm.
                </span>
                <button type="button" onClick={() => setShowSharedNotice(false)}>
                  Got it
                </button>
              </div>
            )}
          </div>
        </header>

        <div className="inflix-ai-content">

          <main className="inflix-ai-conversation">
            <div className="inflix-ai-messages">
              {messages.length === 0 ? (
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
                  <div className="inflix-ai-user-message-row" key={index}>
                    {message.imageUrl && (
                      <img className="inflix-ai-sent-image" src={message.imageUrl} alt="Image you sent" />
                    )}
                    <div className={`inflix-ai-user-message ${message.text.length <= (isMobile ? 28 : 48) && !message.text.includes('\n') ? 'is-single-line' : 'is-multiline'}`}>
                      <FormattedMessage text={message.text} />
                    </div>
                  </div>
                ) : (
                  <div className="inflix-ai-assistant-message" key={index}>
                    <FormattedMessage text={message.text} />
                    {message.analysis && renderReport(message.analysis)}
                  </div>
                )
              ))}

              {loading && <div className="inflix-ai-assistant-message">INFLIX AI is thinking...</div>}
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
                <button className="inflix-ai-attach" type="button" onClick={() => fileInput.current?.click()} aria-label="Attach image">
                  <Plus size={20} strokeWidth={1.8} />
                </button>
                <textarea
                  ref={promptInput}
                  aria-label="Ask INFLIX AI"
                  placeholder="Ask INFLIX AI anything…"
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
                <button className="send-message" type="submit" disabled={loading || (!prompt.trim() && !image)} aria-label="Send message">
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
