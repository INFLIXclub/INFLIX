
import { useEffect, useRef, useState, type FormEvent } from 'react';
import './AuthScreen.css';

type AuthUser = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl?: string | null;
};

type AuthScreenProps = {
  onClose: () => void;
  onAuthenticated: (user: AuthUser) => void;
  initialMode?: 'login' | 'signup';
};

type AuthMode = 'login' | 'signup' | 'verify' | 'forgot' | 'reset';

type AuthResponse = {
  ok?: boolean;
  user?: AuthUser | null;
  error?: {
    code?: string;
    message?: string;
  };
  message?: string;
};

type GoogleCredentialResponse = {
  credential: string;
};

type GoogleIdentity = {
  initialize: (options: {
    client_id: string;
    callback: (response: GoogleCredentialResponse) => void;
    use_fedcm_for_button?: boolean;
  }) => void;
  renderButton: (
    element: HTMLElement,
    options: {
      type: 'standard';
      theme: 'outline' | 'filled_blue' | 'filled_black';
      size: 'large';
      text: 'continue_with';
      shape: 'pill';
      width: number;
      logo_alignment: 'left';
    },
  ) => void;
};

declare global {
  interface Window {
    google?: {
      accounts: {
        id: GoogleIdentity;
      };
    };
  }
}

const GOOGLE_SCRIPT_URL = 'https://accounts.google.com/gsi/client';

function PasswordEyeIcon({ visible }: { visible: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="19"
      height="19"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {visible ? (
        <>
          <path d="M3 3l18 18" />
          <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" />
          <path d="M9.9 5.2A10.8 10.8 0 0 1 12 5c5 0 8.5 4.5 9.5 7-.4 1-1.2 2.1-2.3 3.2" />
          <path d="M6.6 6.6C4.3 8 3 10.3 2.5 12c1 2.5 4.5 7 9.5 7 1.3 0 2.5-.3 3.5-.8" />
        </>
      ) : (
        <>
          <path d="M2.5 12s3.5-7 9.5-7 9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7Z" />
          <circle cx="12" cy="12" r="3" />
        </>
      )}
    </svg>
  );
}

export default function AuthScreen({
  onClose,
  onAuthenticated,
  initialMode = 'login',
}: AuthScreenProps) {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const googleButtonRef = useRef<HTMLDivElement>(null);

  async function request(
    action: string,
    body?: Record<string, string>,
  ): Promise<AuthResponse> {
    const response = await fetch(`/api/auth/${action}`, {
      method: body ? 'POST' : 'GET',
      credentials: 'include',
      headers: body
        ? { 'Content-Type': 'application/json' }
        : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });

    const result = (await response.json()) as AuthResponse;

    if (!response.ok || !result.ok) {
      throw new Error(
        result.error?.message || 'Something went wrong. Please try again.',
      );
    }

    return result;
  }

  async function handleGoogleCredential(
    response: GoogleCredentialResponse,
  ) {
    setError('');
    setNotice('');
    setBusy(true);

    try {
      const result = await request('google', {
        credential: response.credential,
      });

      if (!result.user) {
        throw new Error('Unable to retrieve your account. Please try again.');
      }

      onAuthenticated(result.user);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Google sign-in failed. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (mode === 'verify' || mode === 'forgot' || mode === 'reset') return;

    const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;

    if (!clientId) {
      setError('Google sign-in is not configured yet.');
      return;
    }

    let cancelled = false;

    const initializeGoogle = () => {
      if (cancelled || !window.google?.accounts.id || !googleButtonRef.current) {
        return;
      }

      googleButtonRef.current.innerHTML = '';

      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: (response) => {
          void handleGoogleCredential(response);
        },
        use_fedcm_for_button: true,
      });

      window.google.accounts.id.renderButton(googleButtonRef.current, {
        type: 'standard',
        theme: 'filled_black',
        size: 'large',
        text: 'continue_with',
        shape: 'pill',
        width: Math.min(
          360,
          Math.max(240, googleButtonRef.current.clientWidth),
        ),
        logo_alignment: 'left',
      });
    };

    if (window.google?.accounts.id) {
      initializeGoogle();
    } else {
      let script = document.querySelector<HTMLScriptElement>(
        `script[src="${GOOGLE_SCRIPT_URL}"]`,
      );

      const handleLoad = () => initializeGoogle();

      if (!script) {
        script = document.createElement('script');
        script.src = GOOGLE_SCRIPT_URL;
        script.async = true;
        script.defer = true;
        script.addEventListener('load', handleLoad);
        document.head.appendChild(script);
      } else {
        script.addEventListener('load', handleLoad);

        if (window.google?.accounts.id) {
          initializeGoogle();
        }
      }

      return () => {
        cancelled = true;
        script?.removeEventListener('load', handleLoad);
      };
    }

    return () => {
      cancelled = true;
    };
  }, [mode]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);

    try {
      if (mode === 'forgot') {
        await request('forgot', { email: email.trim() });
        setMode('reset');
        setNotice('If an eligible account exists, a reset code has been sent.');
        return;
      }

      if (mode === 'reset') {
        if (password !== confirmPassword) {
          throw new Error('Your passwords do not match.');
        }

        await request('reset', {
          email: email.trim(),
          code: code.trim(),
          newPassword: password,
        });

        setMode('login');
        setPassword('');
        setConfirmPassword('');
        setCode('');
        setShowPassword(false);
        setShowConfirmPassword(false);
        setNotice('Your password has been reset. You can now sign in.');
        return;
      }

      if (mode === 'signup') {
        await request('signup', {
          displayName: displayName.trim(),
          email: email.trim(),
          password,
        });

        setMode('verify');
        setNotice('We sent a verification code to your email.');
        return;
      }

      if (mode === 'verify') {
        const result = await request('verify', {
          email: email.trim(),
          code: code.trim(),
        });

        if (result.user) {
          onAuthenticated(result.user);
        } else {
          setMode('login');
          setNotice('Your email is verified. You can now sign in.');
        }

        return;
      }

      const result = await request('login', {
        email: email.trim(),
        password,
      });

      if (!result.user) {
        throw new Error('Unable to retrieve your account. Please try again.');
      }

      onAuthenticated(result.user);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Something went wrong. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleResendCode() {
    setError('');
    setNotice('');
    setBusy(true);

    try {
      await request('resend', { email: email.trim() });
      setNotice('A new verification code has been sent.');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to resend the code. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  function switchMode(nextMode: AuthMode) {
    setMode(nextMode);
    setError('');
    setNotice('');
    setPassword('');
    setConfirmPassword('');
    setCode('');
    setShowPassword(false);
    setShowConfirmPassword(false);
  }

  const isLogin = mode === 'login';
  const isSignup = mode === 'signup';
  const isVerify = mode === 'verify';
  const isForgot = mode === 'forgot';
  const isReset = mode === 'reset';
  const isRecovery = isForgot || isReset;

  return (
    <main className="auth-screen">
      <div className="auth-screen__glow" aria-hidden="true" />

      <section className="auth-panel">
        <button
          className="auth-brand"
          type="button"
          onClick={onClose}
          aria-label="INFLIX home"
        >
          INFLIX
        </button>

        <header className="auth-heading">
          <h1>
            {isLogin
              ? 'Welcome back'
              : isSignup
                ? 'Create your account'
                : isForgot
                  ? 'Forgot password?'
                  : isReset
                    ? 'Reset your password'
                    : 'Check your email'}
          </h1>

          <p className="auth-tagline">
            {isVerify
              ? `Enter the verification code sent to ${email}.`
              : isForgot
                ? 'ENTER YOUR ACCOUNT EMAIL'
                : isReset
                  ? `Enter the reset code sent to ${email}.`
                  : 'YOUR WORLD, IN SYNC'}
          </p>
        </header>

        <form className="auth-form" onSubmit={handleSubmit}>
          {isSignup && (
            <input
              className="auth-input"
              type="text"
              placeholder="Your name"
              aria-label="Your name"
              autoComplete="name"
              maxLength={80}
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              required
            />
          )}

          {!isVerify && (
            <input
              className="auth-input"
              type="email"
              placeholder="Email"
              aria-label="Email address"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          )}

          {(isLogin || isSignup) && (
            <div className="auth-password-field">
              <input
                className="auth-input"
                type={showPassword ? 'text' : 'password'}
                placeholder={
                  isSignup ? 'Password (min 8 characters)' : 'Password'
                }
                aria-label="Password"
                autoComplete={isSignup ? 'new-password' : 'current-password'}
                minLength={8}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />

              <button
                className="auth-password-toggle"
                type="button"
                onClick={() => setShowPassword((value) => !value)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
              >
                <PasswordEyeIcon visible={showPassword} />
              </button>
            </div>
          )}

          {isReset && (
            <>
              <input
                className="auth-input auth-input--code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="6-digit reset code"
                aria-label="Reset code"
                maxLength={6}
                value={code}
                onChange={(event) =>
                  setCode(event.target.value.replace(/\D/g, '').slice(0, 6))
                }
                required
              />

              <div className="auth-password-field">
                <input
                  className="auth-input"
                  type={showPassword ? 'text' : 'password'}
                  placeholder="New password (min 8 characters)"
                  aria-label="New password"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />

                <button
                  className="auth-password-toggle"
                  type="button"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                >
                  <PasswordEyeIcon visible={showPassword} />
                </button>
              </div>

              <div className="auth-password-field">
                <input
                  className="auth-input"
                  type={showConfirmPassword ? 'text' : 'password'}
                  placeholder="Confirm new password"
                  aria-label="Confirm new password"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  required
                />

                <button
                  className="auth-password-toggle"
                  type="button"
                  onClick={() =>
                    setShowConfirmPassword((value) => !value)
                  }
                  aria-label={
                    showConfirmPassword ? 'Hide password' : 'Show password'
                  }
                  aria-pressed={showConfirmPassword}
                >
                  <PasswordEyeIcon visible={showConfirmPassword} />
                </button>
              </div>
            </>
          )}

          {isVerify && (
            <input
              className="auth-input auth-input--code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="6-digit verification code"
              aria-label="Verification code"
              maxLength={6}
              value={code}
              onChange={(event) =>
                setCode(event.target.value.replace(/\D/g, '').slice(0, 6))
              }
              required
            />
          )}

          {error && (
            <p className="auth-feedback auth-feedback--error" role="alert">
              {error}
            </p>
          )}

          {notice && (
            <p className="auth-feedback auth-feedback--success" role="status">
              {notice}
            </p>
          )}

          <button
            className="auth-submit"
            type="submit"
            disabled={busy || ((isVerify || isReset) && code.length !== 6)}
          >
            {busy
              ? 'Please wait...'
              : isLogin
                ? 'Sign in'
                : isSignup
                  ? 'Create account'
                  : isVerify
                    ? 'Verify email'
                    : isForgot
                      ? 'Send reset code'
                      : 'Reset password'}

            {!busy && <span aria-hidden="true"></span>}
          </button>
        </form>

        {isVerify ? (
          <div className="auth-switch">
            <span>Didn't receive the code?</span>
            <button type="button" onClick={handleResendCode} disabled={busy}>
              Resend
            </button>
          </div>
        ) : isLogin ? (
          <div className="auth-login-links">
            <button type="button" onClick={() => switchMode('signup')}>
              Create account
            </button>
            <button type="button" onClick={() => switchMode('forgot')}>
              Forgot password?
            </button>
          </div>
        ) : isRecovery ? (
          <div className="auth-switch">
            <span>Remembered your password?</span>
            <button type="button" onClick={() => switchMode('login')}>
              Sign in
            </button>
          </div>
        ) : (
          <div className="auth-switch">
            <span>Already have an account?</span>
            <button type="button" onClick={() => switchMode('login')}>
              Sign in
            </button>
          </div>
        )}

        {(isLogin || isSignup) && (
          <div className="auth-divider">
            <span />
            <p>OR</p>
            <span />
          </div>
        )}

        {(isLogin || isSignup) && (
          <div className="auth-google">
            <div className="auth-google__button">
              <div className="auth-google__visual" aria-hidden="true">
                <svg viewBox="0 0 48 48" width="21" height="21">
                  <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.2v5.1h6.6c3.9-3.6 6.1-8.9 6.1-15z" />
                  <path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.6-5.1c-1.8 1.2-4.1 2-6.9 2-5.3 0-9.8-3.6-11.4-8.4H5.8v5.2A20 20 0 0 0 24 44z" />
                  <path fill="#FBBC05" d="M12.6 27.6a12 12 0 0 1 0-7.2v-5.2H5.8a20 20 0 0 0 0 17.6z" />
                  <path fill="#EA4335" d="M24 12c3 0 5.7 1 7.8 3.1l5.8-5.8A19.4 19.4 0 0 0 24 4 20 20 0 0 0 5.8 15.2l6.8 5.2C14.2 15.6 18.7 12 24 12z" />
                </svg>
                <span>Continue with Google</span>
              </div>

              <div
                className="auth-google__gis"
                ref={googleButtonRef}
                aria-label="Google sign-in"
              />
            </div>
          </div>
        )}

        {(isLogin || isSignup) && (
          <p className="auth-guest-note">
            You can still create or join rooms without an account.
          </p>
        )}

        <button
          className="auth-back"
          type="button"
          onClick={onClose}
        >
          <span aria-hidden="true">←</span>
          Back to INFLIX
        </button>
      </section>
    </main>
  );
}
