
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import {
  Send,
  Lightbulb,
  Bug,
  MessageCircle,
  Check,
} from 'lucide-react';
import './FeedbackWidget.css';

type FeedbackCategory = 'bug' | 'feature' | 'other';

const categories = [
  { id: 'bug' as const, label: 'Bug', icon: Bug },
  { id: 'feature' as const, label: 'Feature idea', icon: Lightbulb },
  { id: 'other' as const, label: 'Other', icon: MessageCircle },
];

export default function FeedbackWidget() {
  const [open, setOpen] = useState(false);
  const [showTrigger, setShowTrigger] = useState(false);
  const [category, setCategory] = useState<FeedbackCategory>('other');
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<
    'idle' | 'sending' | 'success' | 'error'
  >('idle');
  const [error, setError] = useState('');

  // Show the feedback button 12 seconds after the widget mounts.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setShowTrigger(true);
    }, 12_000);

    return () => window.clearTimeout(timer);
  }, []);

  // Close the panel when Escape is pressed.
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open]);

  const close = () => {
    setOpen(false);
    setError('');

    if (status !== 'sending') {
      setStatus('idle');
    }
  };

  const submitFeedback = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (message.trim().length < 5) {
      setError('Please write a little more before sending.');
      return;
    }

    setStatus('sending');
    setError('');

    try {
      const response = await fetch('/api/feedback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          category,
          message: message.trim(),
          email: null,
        }),
      });

      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          result.error || 'Could not send feedback. Please try again.',
        );
      }

      setStatus('success');
      setMessage('');
    } catch (err) {
      setStatus('error');
      setError(
        err instanceof Error
          ? err.message
          : 'Something went wrong. Please try again.',
      );
    }
  };

  return (
    <>
      {/* Floating feedback button */}
      {showTrigger && !open && (
        <button
          type="button"
          className="feedback-trigger"
          onClick={() => setOpen(true)}
          aria-label="Send feedback"
          aria-expanded={open}
        >
          <svg
            width="19"
            height="19"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M12 3.2C7.03 3.2 3 6.72 3 11.05c0 2.1.96 4.02 2.55 5.39L5 20.5l4.42-2.08c.83.25 1.69.38 2.58.38 4.97 0 9-3.52 9-7.75s-4.03-7.85-9-7.85Z"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M12 15.5s-4.1-2.45-4.1-5.05a2.15 2.15 0 0 1 4.1-.85 2.15 2.15 0 0 1 4.1.85c0 2.6-4.1 5.05-4.1 5.05Z"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>

          <span>Feedback</span>
        </button>
      )}

      {/* Feedback panel */}
      {open && (
        <div
          className="feedback-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) close();
          }}
        >
          <section
            className="feedback-panel"
            role="dialog"
            aria-modal="true"
            aria-label="Feedback"
          >
            {status === 'success' ? (
              <div className="feedback-success" role="status">
                <Check size={21} />
                <p>Thanks for your feedback.</p>

                <button
                  type="button"
                  onClick={close}
                >
                  Done
                </button>
              </div>
            ) : (
              <>
                <div className="feedback-heading">
                  <span>FEEDBACK</span>
                </div>

                <form onSubmit={submitFeedback}>
                  <p className="feedback-question">
                    Help us make INFLIX better.
                  </p>

                  <div className="feedback-categories">
                    {categories.map((item) => {
                      const Icon = item.icon;

                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={`feedback-category ${
                            category === item.id ? 'is-selected' : ''
                          }`}
                          onClick={() => setCategory(item.id)}
                          aria-pressed={category === item.id}
                        >
                          <Icon size={14} />
                          <span>{item.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <textarea
                    className="feedback-textarea"
                    placeholder="Talk to us... (optional)"
                    value={message}
                    onChange={(event) => setMessage(event.target.value)}
                    maxLength={2000}
                    rows={4}
                  />

                  {error && (
                    <p className="feedback-error" role="alert">
                      {error}
                    </p>
                  )}

                  <div className="feedback-actions">
                    <button
                      type="submit"
                      className="feedback-submit"
                      disabled={
                        status === 'sending' ||
                        message.trim().length < 5
                      }
                    >
                      {status === 'sending' ? 'Sending...' : 'Send'}

                      {status !== 'sending' && <Send size={14} />}
                    </button>

                    <button
                      type="button"
                      className="feedback-skip"
                      onClick={close}
                    >
                      Skip
                    </button>
                  </div>
                </form>
              </>
            )}
          </section>
        </div>
      )}
    </>
  );
}
