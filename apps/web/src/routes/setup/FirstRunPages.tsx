import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Check, Eye, EyeOff, MailCheck, Store } from 'lucide-react';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import {
  clearRegistration,
  completeRegistrationOnce,
  getRegistrationAvailability,
  hardNavigate,
  markRegistrationClosed,
  readPendingRegistration,
  rememberPassword,
  rememberedPassword,
  setAccountPassword,
  writePendingRegistration as writePending,
  type PendingRegistration,
} from '../../features/setup/registration-session';
import {
  authStepMessage,
  createFirstShop,
  newRequestId,
  OTHER_ACCOUNT_ON_DEVICE_MESSAGE,
  passwordMaxLength,
  registrationMessages,
  requestOwnerRegistration,
  validateEmail,
  validateFullName,
  validateNewPassword,
  validatePasswordConfirmation,
  validateVerificationCode,
  type RegistrationAvailability,
} from '../../features/setup/onboarding-client';
import '../../styles/luna-onboarding.css';

// ---------------------------------------------------------------------------
// Shared layout and fields

export function AuthCard({
  title,
  intro,
  icon,
  wide,
  children,
}: {
  title: string;
  intro?: ReactNode;
  icon?: ReactNode;
  wide?: boolean;
  children?: ReactNode;
}) {
  const titleId = useId();
  return (
    <div className="luna-onboarding-page">
      <header className="luna-onboarding-brand">
        <img src="/brand/luna/luna-symbol.png" alt="" />
        <span>LUNA</span>
      </header>
      <section
        className={wide ? 'luna-onboarding-card luna-onboarding-wide' : 'luna-onboarding-card'}
        aria-labelledby={titleId}
      >
        {icon && <div className="luna-onboarding-icon">{icon}</div>}
        <h1 id={titleId}>{title}</h1>
        {intro && <p className="luna-onboarding-intro">{intro}</p>}
        {children}
      </section>
    </div>
  );
}

type FieldProps = { label: string; error?: string | null | undefined; hint?: string | undefined };

function describedBy(id: string, error?: string | null, hint?: string) {
  return (
    [error ? `${id}-error` : null, hint && !error ? `${id}-hint` : null]
      .filter(Boolean)
      .join(' ') || undefined
  );
}

function FieldMessages({
  id,
  error,
  hint,
}: {
  id: string;
  error?: string | null | undefined;
  hint?: string | undefined;
}) {
  return (
    <>
      {hint && !error && (
        <p className="luna-field-hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {error && (
        <p className="luna-field-error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </>
  );
}

export function TextField({
  label,
  error,
  hint,
  ...input
}: FieldProps & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="luna-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, error, hint)}
        {...input}
      />
      <FieldMessages id={id} error={error} hint={hint} />
    </div>
  );
}

export function PasswordField({
  label,
  error,
  hint,
  ...input
}: FieldProps & Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  return (
    <div className="luna-field">
      <label htmlFor={id}>{label}</label>
      <div className="luna-password-input">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(id, error, hint)}
          {...input}
        />
        <button
          type="button"
          className="luna-password-toggle"
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={visible}
          onClick={() => setVisible((value) => !value)}
        >
          {visible ? <EyeOff aria-hidden="true" size={20} /> : <Eye aria-hidden="true" size={20} />}
        </button>
      </div>
      <FieldMessages id={id} error={error} hint={hint} />
    </div>
  );
}

export function FormAlert({ children }: { children: ReactNode }) {
  return (
    <p className="luna-onboarding-error" role="alert">
      {children}
    </p>
  );
}

function focusFirstInvalid(form: HTMLFormElement | null) {
  window.setTimeout(() => form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
}

function LoadingCard({ title, text }: { title: string; text: string }) {
  return (
    <AuthCard title={title}>
      <p className="luna-onboarding-status" role="status">
        {text}
      </p>
    </AuthCard>
  );
}

/**
 * "Check your internet connection" is only true when the browser is actually offline. When the person is online
 * and LUNA's service refused or failed, telling them to check their connection sends them nowhere, so that case
 * says what is true and offers the other way in.
 */
function browserIsOffline(error?: unknown): boolean {
  if (error instanceof Error && error.message === 'offline') return true;
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function UnreachableCard({
  offline = browserIsOffline(),
  children,
}: {
  offline?: boolean;
  children?: ReactNode;
}) {
  return (
    <AuthCard
      title={offline ? 'We couldn’t reach LUNA' : 'LUNA isn’t responding'}
      intro={
        offline
          ? 'Check your internet connection, then try again.'
          : 'You are connected to the internet, but LUNA did not answer as expected. Try again in a moment. If it keeps happening, contact the person who set up LUNA.'
      }
    >
      <div className="luna-onboarding-actions">
        <button className="luna-onboarding-primary" onClick={() => window.location.reload()}>
          Try again
        </button>
        {children}
      </div>
    </AuthCard>
  );
}

const expiredSetupText =
  'The time allowed to set up this LUNA workspace has ended. Contact the person who set up LUNA for you to reopen it.';

// ---------------------------------------------------------------------------
// Entry: "/" for visitors without a shop

export function FirstRunEntry() {
  const { access, capabilities } = useAccess();
  if (capabilities.canAccessOwnerOnlineRoutes) return <Navigate to="/owner" replace />;
  if (
    access.kind === 'worker_ready' ||
    (access.kind === 'offline_unverified' && access.role === 'worker')
  )
    return <Navigate to="/worker" replace />;
  if (access.kind === 'no_active_membership') return <SignedInWithoutShop />;
  return <OwnerRegistration />;
}

function OwnerRegistration() {
  const [availability, setAvailability] = useState<
    'loading' | 'error' | 'offline' | RegistrationAvailability
  >('loading');
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<PendingRegistration | null>(() =>
    readPendingRegistration(),
  );
  const [justSent, setJustSent] = useState(false);

  useEffect(() => {
    let live = true;
    getRegistrationAvailability()
      .then((value) => live && setAvailability(value))
      .catch(
        (error: unknown) => live && setAvailability(browserIsOffline(error) ? 'offline' : 'error'),
      );
    return () => {
      live = false;
    };
  }, [attempt]);

  // An initialized deployment never shows first-Owner registration (state F).
  if (availability === 'initialized') return <Navigate to="/sign-in" replace />;
  if (availability === 'error' || availability === 'offline') {
    const offline = availability === 'offline';
    return (
      <AuthCard
        title={offline ? 'We couldn’t reach LUNA' : 'LUNA isn’t responding'}
        intro={
          offline
            ? 'Check your internet connection, then try again.'
            : 'You are connected to the internet, but LUNA did not answer as expected. Try again in a moment. If it keeps happening, contact the person who set up LUNA.'
        }
      >
        <div className="luna-onboarding-actions">
          <button
            className="luna-onboarding-primary"
            onClick={() => {
              setAvailability('loading');
              setAttempt((value) => value + 1);
            }}
          >
            Try again
          </button>
          {/* Someone who already has a LUNA account must never be stuck behind a setup-service failure. */}
          <Link className="luna-onboarding-secondary" to="/sign-in">
            Sign in
          </Link>
        </div>
      </AuthCard>
    );
  }
  if (availability === 'loading') return <LoadingCard title="Welcome to LUNA" text="Loading…" />;
  if (pending)
    return (
      <CheckEmail
        pending={pending}
        justSent={justSent}
        onUseDifferentEmail={() => {
          clearRegistration();
          setPending(null);
        }}
      />
    );
  return (
    <RegistrationForm
      onSent={(value) => {
        writePending(value);
        setJustSent(true);
        setPending(value);
      }}
    />
  );
}

function RegistrationForm({ onSent }: { onSent: (value: PendingRegistration) => void }) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const [formError, setFormError] = useState<ReactNode>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const nextErrors = {
      fullName: validateFullName(fullName),
      email: validateEmail(email),
      password: validateNewPassword(password),
      confirmation: validatePasswordConfirmation(password, confirmation),
    };
    setErrors(nextErrors);
    setFormError(null);
    if (Object.values(nextErrors).some(Boolean)) {
      focusFirstInvalid(formRef.current);
      return;
    }
    const client = getSupabaseClient();
    if (client.kind !== 'ready') {
      setFormError('LUNA isn’t configured on this device. Contact the person who set it up.');
      return;
    }
    inFlight.current = true;
    setBusy(true);
    const normalizedName = fullName.replace(/\s+/gu, ' ').trim();
    const normalizedEmail = email.trim().toLowerCase();
    try {
      const result = await requestOwnerRegistration(client.client, normalizedName, normalizedEmail);
      // "Recently sent": an email to this address was accepted within the last minute
      // (for example from a double submit), so continue to the same Check your email step.
      if (result.kind === 'verification_sent' || result.kind === 'recently_sent') {
        rememberPassword(normalizedEmail, password);
        onSent({ email: normalizedEmail, fullName: normalizedName });
        return;
      }
      if (result.kind === 'initialized') {
        markRegistrationClosed();
        setFormError(
          <>
            {registrationMessages.initialized} <Link to="/sign-in">Sign in</Link>
          </>,
        );
        return;
      }
      setFormError(registrationMessages[result.kind]);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <AuthCard title="Welcome to LUNA" intro="Create your account to get started.">
      <form
        ref={formRef}
        className="luna-onboarding-form"
        onSubmit={(event) => void submit(event)}
        noValidate
        aria-busy={busy}
      >
        <TextField
          label="Full name"
          name="name"
          autoComplete="name"
          autoCapitalize="words"
          maxLength={80}
          value={fullName}
          error={errors.fullName}
          onChange={(event) => setFullName(event.target.value)}
        />
        <TextField
          label="Email address"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={254}
          value={email}
          error={errors.email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <PasswordField
          label="Password"
          name="new-password"
          autoComplete="new-password"
          maxLength={passwordMaxLength}
          hint="At least 10 characters."
          value={password}
          error={errors.password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <PasswordField
          label="Confirm password"
          name="confirm-password"
          autoComplete="new-password"
          maxLength={passwordMaxLength}
          value={confirmation}
          error={errors.confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
        />
        {formError && <FormAlert>{formError}</FormAlert>}
        <button className="luna-onboarding-primary" type="submit" disabled={busy}>
          {busy ? 'Creating account…' : 'Create account'}
        </button>
      </form>
      <p className="luna-onboarding-switch">
        Already have an account? <Link to="/sign-in">Sign in</Link>
      </p>
    </AuthCard>
  );
}

function CheckEmail({
  pending,
  justSent,
  onUseDifferentEmail,
}: {
  pending: PendingRegistration;
  justSent: boolean;
  onUseDifferentEmail: () => void;
}) {
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<'verify' | 'resend' | null>(null);
  const [verified, setVerified] = useState(false);
  const [cooldown, setCooldown] = useState(justSent ? 60 : 0);
  const inFlight = useRef(false);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  if (verified) return <CompleteRegistration email={pending.email} fullName={pending.fullName} />;

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const invalid = validateVerificationCode(code);
    setCodeError(invalid);
    setMessage(null);
    setNotice(null);
    if (invalid) return;
    const client = getSupabaseClient();
    if (client.kind !== 'ready') return;
    inFlight.current = true;
    setBusy('verify');
    try {
      const { error } = await client.client.auth.verifyOtp({
        email: pending.email,
        token: code.replace(/\s+/gu, ''),
        type: 'email',
      });
      if (error) {
        setMessage(authStepMessage(error));
        return;
      }
      // Finish here rather than through rendering: the new session re-runs app startup,
      // which can replace this screen before an effect would get to run.
      const remembered = rememberedPassword(pending.email);
      if (remembered) {
        const result = await completeRegistrationOnce(remembered, pending.fullName);
        if (result.ok) {
          clearRegistration();
          hardNavigate('/first-run/shop');
          return;
        }
      }
      setVerified(true);
    } catch {
      setMessage(authStepMessage({ code: 'request_timeout', status: 503 }));
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  async function resend() {
    if (inFlight.current || cooldown > 0) return;
    const client = getSupabaseClient();
    if (client.kind !== 'ready') return;
    inFlight.current = true;
    setBusy('resend');
    setMessage(null);
    setNotice(null);
    try {
      const result = await requestOwnerRegistration(client.client, pending.fullName, pending.email);
      if (result.kind === 'verification_sent') {
        setNotice('We’ve sent a new email. Use the newest code or link.');
        setCooldown(60);
      } else setMessage(registrationMessages[result.kind]);
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  return (
    <AuthCard
      title="Check your email"
      icon={<MailCheck aria-hidden="true" />}
      intro={
        <>
          We’ve sent instructions to verify your email address to{' '}
          <strong className="luna-onboarding-email">{pending.email}</strong>.
        </>
      }
    >
      <form className="luna-onboarding-form" onSubmit={(event) => void verify(event)} noValidate>
        <p>Enter the code from the email, or open the link in the email on this device.</p>
        <TextField
          label="Verification code"
          name="one-time-code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={12}
          className="luna-code-input"
          value={code}
          error={codeError}
          onChange={(event) => setCode(event.target.value.replace(/[^\d\s]/gu, ''))}
        />
        {message && <FormAlert>{message}</FormAlert>}
        {notice && (
          <p className="luna-onboarding-notice" role="status">
            {notice}
          </p>
        )}
        <button className="luna-onboarding-primary" type="submit" disabled={busy !== null}>
          {busy === 'verify' ? 'Verifying…' : 'Verify email'}
        </button>
      </form>
      <div className="luna-onboarding-links">
        <button
          type="button"
          className="luna-onboarding-link"
          onClick={() => void resend()}
          disabled={busy !== null || cooldown > 0}
        >
          {busy === 'resend'
            ? 'Sending…'
            : cooldown > 0
              ? `Resend email (${cooldown}s)`
              : 'Resend email'}
        </button>
        <button type="button" className="luna-onboarding-link" onClick={onUseDifferentEmail}>
          Use a different email
        </button>
      </div>
    </AuthCard>
  );
}

/** Runs after Auth has verified the email: sets the chosen password, then opens shop setup. */
function CompleteRegistration({
  email,
  fullName,
}: {
  email: string;
  fullName?: string | undefined;
}) {
  const remembered = rememberedPassword(email);
  const [mode, setMode] = useState<'working' | 'password'>(remembered ? 'working' : 'password');
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!remembered) return;
    let live = true;
    void completeRegistrationOnce(remembered, fullName).then((result) => {
      if (result.ok) {
        clearRegistration();
        hardNavigate('/first-run/shop');
      } else if (live) {
        setMessage(result.message);
        setMode('password');
      }
    });
    return () => {
      live = false;
    };
  }, [remembered, fullName]);

  if (mode === 'working')
    return <LoadingCard title="Email verified" text="Finishing your account…" />;
  return (
    <SetPasswordCard
      title="Email verified"
      intro="Create a password to finish setting up your account."
      initialError={message}
      displayName={fullName}
      submitLabel="Continue"
      onDone={() => {
        clearRegistration();
        hardNavigate('/first-run/shop');
      }}
    />
  );
}

function SetPasswordCard({
  title,
  intro,
  submitLabel,
  initialError,
  displayName,
  onDone,
  secondary,
}: {
  title: string;
  intro: string;
  submitLabel: string;
  initialError?: string | null | undefined;
  displayName?: string | undefined;
  onDone: () => void;
  secondary?: ReactNode;
}) {
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const [message, setMessage] = useState<string | null>(initialError ?? null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const nextErrors = {
      password: validateNewPassword(password),
      confirmation: validatePasswordConfirmation(password, confirmation),
    };
    setErrors(nextErrors);
    setMessage(null);
    if (Object.values(nextErrors).some(Boolean)) {
      focusFirstInvalid(formRef.current);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    const result = await setAccountPassword(password, displayName);
    inFlight.current = false;
    setBusy(false);
    if (result.ok) onDone();
    else setMessage(result.message);
  }

  return (
    <AuthCard title={title} intro={intro} icon={<Check aria-hidden="true" />}>
      <form
        ref={formRef}
        className="luna-onboarding-form"
        onSubmit={(event) => void submit(event)}
        noValidate
      >
        <PasswordField
          label="Password"
          name="new-password"
          autoComplete="new-password"
          maxLength={passwordMaxLength}
          hint="At least 10 characters."
          value={password}
          error={errors.password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <PasswordField
          label="Confirm password"
          name="confirm-password"
          autoComplete="new-password"
          maxLength={passwordMaxLength}
          value={confirmation}
          error={errors.confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
        />
        {message && <FormAlert>{message}</FormAlert>}
        <button className="luna-onboarding-primary" type="submit" disabled={busy}>
          {busy ? 'Saving…' : submitLabel}
        </button>
        {secondary}
      </form>
    </AuthCard>
  );
}

type SetupState = 'create_shop' | 'expired' | 'none';

async function readSetupState(): Promise<SetupState | 'error'> {
  const client = getSupabaseClient();
  if (client.kind !== 'ready') return 'error';
  const { data, error } = await client.client.rpc('luna_first_owner_setup_state_v1');
  if (error) return 'error';
  const value = data && typeof data === 'object' && !Array.isArray(data) ? data.state : undefined;
  return value === 'create_shop' ? 'create_shop' : value === 'expired' ? 'expired' : 'none';
}

/** A verified account with no shop: finish Owner registration, open shop setup, or explain. */
function SignedInWithoutShop() {
  const { signOut } = useAccess();
  const [state, setState] = useState<
    | { kind: 'loading' }
    | { kind: 'finish_registration'; email: string; fullName?: string | undefined }
    | { kind: SetupState | 'error' }
  >({ kind: 'loading' });

  useEffect(() => {
    const client = getSupabaseClient();
    if (client.kind !== 'ready') return;
    let live = true;
    void (async () => {
      const { data } = await client.client.auth.getUser();
      const email = data.user?.email?.toLowerCase();
      const pending = readPendingRegistration();
      // This browser started registration for this email: make sure the account has
      // a password the Owner chose before any shop is created.
      if (email && (pending?.email === email || rememberedPassword(email) !== null)) {
        if (live) setState({ kind: 'finish_registration', email, fullName: pending?.fullName });
        return;
      }
      const setup = await readSetupState();
      if (live) setState({ kind: setup });
    })();
    return () => {
      live = false;
    };
  }, []);

  if (state.kind === 'finish_registration')
    return <CompleteRegistration email={state.email} fullName={state.fullName} />;
  if (state.kind === 'create_shop') return <Navigate to="/first-run/shop" replace />;
  if (state.kind === 'loading')
    return <LoadingCard title="Welcome to LUNA" text="Loading your account…" />;
  const signOutButton = (
    <button className="luna-onboarding-secondary" onClick={() => void signOut()}>
      Sign out
    </button>
  );
  if (state.kind === 'expired')
    return (
      <AuthCard title="Setup has expired" intro={expiredSetupText}>
        <div className="luna-onboarding-actions">{signOutButton}</div>
      </AuthCard>
    );
  if (state.kind === 'error') return <UnreachableCard>{signOutButton}</UnreachableCard>;
  return (
    <AuthCard
      title="No shop access yet"
      intro="Your account isn’t linked to a shop. If a shop Owner invited you, open your invitation to join."
    >
      <div className="luna-onboarding-actions">
        <Link className="luna-onboarding-primary" to="/worker/invitations">
          View invitations
        </Link>
        {signOutButton}
      </div>
    </AuthCard>
  );
}

// ---------------------------------------------------------------------------
// Shop setup (unchanged authority: luna_create_first_owner_shop_v1)

// Tab-scoped idempotency key, so a reload retries shop creation as the same request (C-ACT, 11.6-F).
const firstShopRequestKey = 'luna.first-shop.request-id';

export function FirstShopSetupPage() {
  const clientConfigured = getSupabaseClient().kind === 'ready';
  const [shopName, setShopName] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [setup, setSetup] = useState<
    'loading' | 'signed_out' | 'finish_registration' | SetupState | 'error'
  >('loading');
  const inFlight = useRef(false);

  useEffect(() => {
    const client = getSupabaseClient();
    if (client.kind !== 'ready') return;
    let live = true;
    void (async () => {
      const { data } = await client.client.auth.getUser();
      if (!live) return;
      if (!data.user) return setSetup('signed_out');
      if (readPendingRegistration()?.email === data.user.email?.toLowerCase())
        return setSetup('finish_registration');
      const state = await readSetupState();
      if (live) setSetup(state);
    })();
    return () => {
      live = false;
    };
  }, []);

  if (!clientConfigured || setup === 'signed_out') return <Navigate to="/sign-in" replace />;
  if (setup === 'finish_registration' || setup === 'none') return <Navigate to="/" replace />;
  if (setup === 'expired') return <AuthCard title="Setup has expired" intro={expiredSetupText} />;
  if (setup === 'error') return <UnreachableCard />;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const name = shopName.replace(/\s+/gu, ' ').trim();
    const invalid = !name
      ? 'Enter your shop’s name.'
      : name.length > 120
        ? 'Use 120 characters or fewer.'
        : null;
    setNameError(invalid);
    if (invalid) return;
    const client = getSupabaseClient();
    if (client.kind !== 'ready') {
      setError('LUNA isn’t configured on this device. Contact the person who set it up.');
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      let requestId = sessionStorage.getItem(firstShopRequestKey);
      if (!requestId) {
        requestId = newRequestId();
        sessionStorage.setItem(firstShopRequestKey, requestId);
      }
      const result = await createFirstShop(client.client, shopName, requestId);
      if (result.shopId) {
        sessionStorage.removeItem(firstShopRequestKey);
        hardNavigate('/owner');
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Your shop wasn’t created. Please try again.',
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <AuthCard
      wide
      title="Set up your shop"
      icon={<Store aria-hidden="true" />}
      intro="Tell us your shop’s name. You’ll go straight to your dashboard, where you can add products, stock and Workers when you’re ready."
    >
      {setup === 'loading' ? (
        <p className="luna-onboarding-status" role="status">
          Loading…
        </p>
      ) : (
        <form className="luna-onboarding-form" onSubmit={(event) => void submit(event)} noValidate>
          <TextField
            label="Shop name"
            name="organization"
            autoComplete="organization"
            autoFocus
            maxLength={120}
            value={shopName}
            error={nameError}
            placeholder="For example, Corner Shop"
            onChange={(event) => setShopName(event.target.value)}
          />
          <div className="luna-onboarding-facts">
            <span>
              Currency <strong>ZAR</strong>
            </span>
            <span>
              Business time <strong>Africa/Johannesburg</strong>
            </span>
          </div>
          <label className="luna-onboarding-confirm">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            <span>
              This is my shop’s correct name. No opening cash or stock will be recorded
              automatically — I’ll add those myself.
            </span>
          </label>
          {error && <FormAlert>{error}</FormAlert>}
          <button className="luna-onboarding-primary" type="submit" disabled={busy || !confirmed}>
            {busy ? 'Creating your shop…' : 'Create shop'}
          </button>
        </form>
      )}
    </AuthCard>
  );
}

// ---------------------------------------------------------------------------
// Email link landing page (Owner registration, Worker invitation, password reset)

type CallbackFlow = 'owner-registration' | 'worker-invitation' | 'recovery' | 'other';

export function AuthCallbackPage() {
  const clientConfigured = getSupabaseClient().kind === 'ready';
  const [status, setStatus] = useState<'loading' | 'ready' | 'error' | 'discarded'>('loading');
  const [linkType, setLinkType] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const navigate = useNavigate();
  const callbackStarted = useRef(false);
  const rawFlow = new URLSearchParams(window.location.search).get('flow');
  const flow: CallbackFlow =
    rawFlow === 'owner-registration' || rawFlow === 'worker-invitation' || rawFlow === 'recovery'
      ? rawFlow
      : 'other';

  useEffect(() => {
    // StrictMode replays effects in development. Consuming an email link is a one-shot
    // operation, so process and clear the URL only once per mounted callback.
    if (callbackStarted.current) return;
    callbackStarted.current = true;
    const client = getSupabaseClient();
    if (client.kind !== 'ready') return;
    const url = new URL(window.location.href);
    const hash = new URLSearchParams(url.hash.slice(1));
    const accessToken = hash.get('access_token');
    const refreshToken = hash.get('refresh_token');
    const code = url.searchParams.get('code');
    const type = hash.get('type');
    window.history.replaceState({}, document.title, `${url.pathname}${url.search}`);
    const establish =
      accessToken && refreshToken
        ? client.client.auth.setSession({ access_token: accessToken, refresh_token: refreshToken })
        : code
          ? client.client.auth.exchangeCodeForSession(code)
          : Promise.resolve({ data: { user: null }, error: new Error('incomplete') } as const);
    void establish
      .then(({ data, error }) => {
        setLinkType(type);
        if (error || !data.user) setStatus('error');
        else {
          setEmail(data.user.email?.toLowerCase() ?? null);
          setStatus('ready');
        }
      })
      .catch(() => setStatus('error'));
  }, []);

  useEffect(() => {
    // The app may discard a newly verified session when this browser still holds another
    // account's device data. Check once that the session survived before showing a password form.
    if (status !== 'ready') return;
    const timer = window.setTimeout(() => {
      const client = getSupabaseClient();
      if (client.kind !== 'ready') return;
      void client.client.auth
        .getSession()
        .then(({ data }) => {
          if (!data.session) setStatus('discarded');
        })
        .catch(() => undefined);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [status]);

  if (!clientConfigured)
    return (
      <AuthCard title="This link can’t be opened" intro="LUNA isn’t configured on this device." />
    );
  if (status === 'loading')
    return <LoadingCard title="Checking your link…" text="Verifying your email with LUNA." />;
  if (status === 'discarded')
    return (
      <AuthCard title="This browser can’t use the link yet" intro={OTHER_ACCOUNT_ON_DEVICE_MESSAGE}>
        <div className="luna-onboarding-actions">
          <Link className="luna-onboarding-primary" to="/">
            Return to LUNA
          </Link>
        </div>
      </AuthCard>
    );
  if (status === 'error')
    return (
      <AuthCard
        title="This link has expired"
        intro={
          flow === 'worker-invitation'
            ? 'This link has expired or has already been used. Ask your shop Owner to send a new invitation.'
            : flow === 'owner-registration'
              ? 'This link has expired or has already been used. Go back to LUNA and create your account again to get a new email.'
              : 'This link has expired or has already been used. Return to LUNA to try again.'
        }
      >
        <div className="luna-onboarding-actions">
          <Link className="luna-onboarding-primary" to="/">
            Return to LUNA
          </Link>
        </div>
      </AuthCard>
    );

  const existingAccount = linkType === 'magiclink';
  if (flow === 'owner-registration') {
    if (email && rememberedPassword(email) !== null)
      return <CompleteRegistration email={email} fullName={readPendingRegistration()?.fullName} />;
    return (
      <SetPasswordCard
        title="Email verified"
        intro={
          existingAccount
            ? 'Choose a new password, or continue with the one you already have.'
            : 'Create a password to finish setting up your account.'
        }
        submitLabel={existingAccount ? 'Save password and continue' : 'Continue'}
        onDone={() => {
          clearRegistration();
          navigate('/first-run/shop', { replace: true });
        }}
        secondary={
          existingAccount ? (
            <button
              type="button"
              className="luna-onboarding-secondary"
              onClick={() => {
                clearRegistration();
                navigate('/first-run/shop', { replace: true });
              }}
            >
              Continue with my current password
            </button>
          ) : undefined
        }
      />
    );
  }
  if (flow === 'recovery')
    return (
      <SetPasswordCard
        title="Choose a new password"
        intro="Create a new password for your LUNA account."
        submitLabel="Save password"
        onDone={() => navigate('/', { replace: true })}
      />
    );
  const next = flow === 'worker-invitation' ? '/worker/invitations' : '/';
  return (
    <SetPasswordCard
      title="Welcome to LUNA"
      intro={
        existingAccount
          ? 'Your email is verified. Continue with your current password, or choose a new one.'
          : 'Create a password for your account. You’ll use it to sign in to LUNA.'
      }
      submitLabel={existingAccount ? 'Save password and continue' : 'Continue'}
      onDone={() => navigate(next, { replace: true })}
      secondary={
        existingAccount ? (
          <button
            type="button"
            className="luna-onboarding-secondary"
            onClick={() => navigate(next, { replace: true })}
          >
            Continue with my current password
          </button>
        ) : undefined
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Worker invitations (unchanged authority: luna_worker_redeem_invitation_v1)

export function WorkerInvitationPage() {
  const clientConfigured = getSupabaseClient().kind === 'ready';
  const [invitations, setInvitations] = useState<
    Array<{ invitationId: string; shopName: string; invitedBy: string }>
  >([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error' | 'accepted'>('loading');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    const client = getSupabaseClient();
    if (client.kind !== 'ready') return;
    void client.client
      .rpc('luna_worker_pending_invitations_v1')
      .then(({ data, error: rpcError }) => {
        if (rpcError || !data || typeof data !== 'object' || Array.isArray(data)) {
          setState('error');
          // 42501 means the request carried no signed-in user: say that, not "no internet".
          setError(
            rpcError?.code === '42501'
              ? `You’re not signed in on this device. ${OTHER_ACCOUNT_ON_DEVICE_MESSAGE}`
              : 'Invitations could not be checked. Connect to the internet and try again.',
          );
          return;
        }
        const rows = Array.isArray(data.invitations) ? data.invitations : [];
        setInvitations(
          rows
            .filter(
              (row): row is { invitationId: string; shopName: string; invitedBy: string } =>
                typeof row === 'object' &&
                row !== null &&
                'invitationId' in row &&
                'shopName' in row &&
                typeof row.invitationId === 'string' &&
                typeof row.shopName === 'string',
            )
            .map((row) => ({
              invitationId: row.invitationId,
              shopName: row.shopName,
              invitedBy: typeof row.invitedBy === 'string' ? row.invitedBy : 'Shop Owner',
            })),
        );
        setState('ready');
      });
  }, []);
  async function accept(invitationId: string) {
    const client = getSupabaseClient();
    if (client.kind !== 'ready' || busy) return;
    setError('');
    setBusy(invitationId);
    const { error: rpcError } = await client.client.rpc('luna_worker_redeem_invitation_v1', {
      p_invitation_id: invitationId,
    });
    setBusy(null);
    if (rpcError) {
      setError(
        'This invitation could not be accepted. It may have expired or your account may already belong to another shop.',
      );
      return;
    }
    setState('accepted');
    window.setTimeout(() => hardNavigate('/worker'), 600);
  }
  return (
    <AuthCard
      title={state === 'accepted' ? 'You’re all set' : 'Your invitations'}
      intro={
        state === 'ready' && invitations.length > 0
          ? 'Accept an invitation to join a shop.'
          : undefined
      }
    >
      {clientConfigured && state === 'loading' && (
        <p className="luna-onboarding-status" role="status">
          Checking invitations…
        </p>
      )}
      {(!clientConfigured || state === 'error') && (
        <FormAlert>{clientConfigured ? error : 'LUNA isn’t configured on this device.'}</FormAlert>
      )}
      {state === 'accepted' && (
        <p className="luna-onboarding-status" role="status">
          Your Worker access is active. Opening your shop…
        </p>
      )}
      {clientConfigured &&
        state === 'ready' &&
        invitations.map((invitation) => (
          <article className="luna-invitation-row" key={invitation.invitationId}>
            <div>
              <strong>{invitation.shopName}</strong>
              <span>Invited by {invitation.invitedBy}</span>
            </div>
            <button
              className="luna-onboarding-primary"
              disabled={busy !== null}
              onClick={() => void accept(invitation.invitationId)}
            >
              {busy === invitation.invitationId ? 'Accepting…' : 'Accept invitation'}
            </button>
          </article>
        ))}
      {clientConfigured && state === 'ready' && invitations.length === 0 && (
        <>
          <p className="luna-onboarding-intro">
            There are no current invitations for this account. Ask your shop Owner to send a new
            one.
          </p>
          <p className="luna-onboarding-switch">
            <Link to="/sign-in">Return to sign in</Link>
          </p>
        </>
      )}
      {clientConfigured && error && state === 'ready' && <FormAlert>{error}</FormAlert>}
    </AuthCard>
  );
}
