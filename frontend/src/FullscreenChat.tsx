import { useState } from 'react';
import { MessageCircle, MessageCircleOff, Send } from 'lucide-react';
import type { Message } from './types';
import NoticeStack, { type Notice } from './Notices';

import { quickReactions } from './ReactionBurst';
const load = () => {
  try {
    return localStorage.getItem('inflix-fullscreen-chat') !== 'hidden';
  } catch {
    return true;
  }
};

/** See-through chat and reactions over the fullscreen player, which can be tucked away. */
export default function FullscreenChat({
  messages,
  meId,
  connected,
  onSend,
  failedIds,
  onRetry,
  onReact,
  notices,
  dismiss,
}: {
  messages: Message[];
  meId: string;
  connected: boolean;
  onSend: (text: string) => boolean;
  failedIds: ReadonlySet<string>;
  onRetry: (id: string) => void;
  onReact: (emoji: string) => void;
  notices: Notice[];
  dismiss: (id: string) => void;
}) {
  const [open, setOpen] = useState(load);
  const [draft, setDraft] = useState('');
  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem('inflix-fullscreen-chat', open ? 'hidden' : 'shown');
    } catch {
      /* remembered for this visit only */
    }
  };
  return (
    <div className="fs-overlay">
      {/* New messages already show in the chat here, while it's open. */}
      <NoticeStack
        notices={open ? notices.filter((n) => n.kind !== 'chat') : notices}
        dismiss={dismiss}
      />
      <button
        className="fs-toggle"
        onClick={toggle}
        aria-label={open ? 'Hide chat' : 'Show chat'}
        aria-pressed={open}
      >
        {open ? <MessageCircleOff size={18} /> : <MessageCircle size={18} />}
      </button>
      {open && (
        <div className="fs-chat">
          {/* Newest at the bottom, and the list stays scrolled there. */}
          <div className="fs-messages" aria-live="polite">
            {messages
              .slice(-40)
              .reverse()
              .map((message) =>
                message.system ? (
                  <p className="fs-system" key={message.id}>
                    {message.text}
                  </p>
                ) : (
                  <p key={message.id} className={message.personId === meId ? 'own' : ''}>
                    <strong>{message.name}</strong> {message.text}
                    {failedIds.has(message.id) && (
                      <button
                        type="button"
                        disabled={!connected}
                        aria-label={`Retry message: ${message.text}`}
                        onClick={() => onRetry(message.id)}
                        style={{
                          background: 'none',
                          border: 0,
                          color: 'inherit',
                          fontSize: 11,
                          textDecoration: 'underline',
                          marginLeft: 6,
                          cursor: connected ? 'pointer' : 'default',
                        }}
                      >
                        Retry
                      </button>
                    )}
                  </p>
                ),
              )}
          </div>
          <div className="fs-emoji">
            {quickReactions.map((emoji) => (
              <button
                key={emoji}
                onClick={() => onReact(emoji)}
                aria-label={`React ${emoji}`}
                disabled={!connected}
              >
                {emoji}
              </button>
            ))}
          </div>
          <form
            className="fs-composer"
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim() && onSend(draft.trim())) setDraft('');
            }}
          >
            <input
              aria-label="Chat while watching"
              placeholder="Say something…"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={1500}
              disabled={!connected}
            />
            <button type="submit" aria-label="Send" disabled={!draft.trim() || !connected}>
              <Send size={15} />
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
