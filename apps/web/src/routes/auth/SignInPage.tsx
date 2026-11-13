import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import { validateEmail } from '../../features/setup/onboarding-client';
import {
  getRegistrationAvailability,
  readPendingRegistration,
} from '../../features/setup/registration-session';
import { AuthCard, FormAlert, PasswordField, TextField } from '../setup/FirstRunPages';

export default function SignInPage() {
  const { access, account, capabilities, signIn } = useAccess();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'sign-in' | 'reset' | 'reset-sent'>('sign-in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{
    email?: string | null;
    password?: string | null;
  }>({});
  const [registrationOpen, setRegistrationOpen] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    let live = true;
    getRegistrationAvailability()
      .then((value) => live && setRegistrationOpen(value === 'available'))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  if (capabilities.canAccessOwnerOnlineRoutes) return <Navigate to="/owner" replace />;
  if (
    capabilities.canUseCachedWorkerShell ||
    (capabilities.canViewOperationalProjection && account?.role === 'worker')
  )
    return <Navigate to="/worker" replace />;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setError('');
    const nextErrors = {
      email: validateEmail(email),
      password: !password
        ? 'Enter your password.'
        : password.length < 10
          ? 'Password must be at least 10 characters.'
          : null,
    };
    setFieldErrors(nextErrors);
    if (nextErrors.email || nextErrors.password) return;
    inFlight.current = true;
    setBusy(true);
    const normalizedEmail = email.trim().toLowerCase();
    const result = await signIn(normalizedEmail, password);
    inFlight.current = false;
    setBusy(false);
    if (result === 'ok') navigate('/', { replace: true });
    else if (result === 'configuration')
      setError('LUNA isn’t configured on this device. Contact the person who set it up.');
    else if (result === 'offline')
      setError('You’re offline. Connect to the internet and try again.');
    else if (result === 'invalid_credentials')
      setError(
        readPendingRegistration()?.email === normalizedEmail
          ? 'Verify your email first. Open the email we sent you, then come back to continue.'
          : 'Email or password is incorrect.',
      );
    else if (result === 'rate_limited')
      setError('Too many sign-in attempts. Wait a moment and try again.');
    else if (result === 'server_error')
      setError('Sign-in is temporarily unavailable. Please try again shortly.');
    else setError('Sign-in could not be completed. Check your details and try again.');
  }

  async function requestReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setError('');
    const emailError = validateEmail(email);
    setFieldErrors({ email: emailError });
    if (emailError) return;
    const client = getSupabaseClient();
    if (client.kind !== 'ready') {
      setError('LUNA isn’t configured on this device. Contact the person who set it up.');
      return;
    }
    inFlight.current = true;
    setBusy(true);
    try {
      const { error: resetError } = await client.client.auth.resetPasswordForEmail(
        email.trim().toLowerCase(),
        { redirectTo: `${window.location.origin}/auth/callback?flow=recovery` },
      );
      if (!resetError) setMode('reset-sent');
      else if (resetError.status === 429)
        setError('Too many attempts. Please wait a few minutes and try again.');
      else setError('We couldn’t send a reset email just now. Please try again shortly.');
    } catch {
      setError('You’re offline. Connect to the internet and try again.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const accessNotice =
    access.kind === 'configuration_error'
      ? 'LUNA isn’t configured on this device. Contact the person who set it up.'
      : access.kind === 'offline_blocked'
        ? 'Connect to the internet before signing in.'
        : access.kind === 'auth_failure'
          ? 'Your session has ended. Sign in again.'
          : access.kind === 'revoked'
            ? 'Your shop access has ended. Contact the shop Owner.'
            : null;

  if (mode === 'reset-sent')
    return (
      <AuthCard
        title="Check your email"
        intro="If there’s a LUNA account for that email address, we’ve sent a link to reset your password."
      >
        <div className="luna-onboarding-actions">
          <button
            type="button"
            className="luna-onboarding-secondary"
            onClick={() => {
              setMode('sign-in');
              setPassword('');
            }}
          >
            Back to sign in
          </button>
        </div>
      </AuthCard>
    );

  if (mode === 'reset')
    return (
      <AuthCard
        title="Reset your password"
        intro="Enter your email address and we’ll send you a link to choose a new password."
      >
        <form
          className="luna-onboarding-form"
          onSubmit={(event) => void requestReset(event)}
          noValidate
        >
          <TextField
            label="Email address"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            value={email}
            error={fieldErrors.email}
            onChange={(event) => setEmail(event.target.value)}
          />
          {error && <FormAlert>{error}</FormAlert>}
          <button className="luna-onboarding-primary" type="submit" disabled={busy}>
            {busy ? 'Sending…' : 'Send reset link'}
          </button>
        </form>
        <p className="luna-onboarding-switch">
          <button
            type="button"
            className="luna-onboarding-link"
            onClick={() => {
              setError('');
              setMode('sign-in');
            }}
          >
            Back to sign in
          </button>
        </p>
      </AuthCard>
    );

  return (
    <AuthCard title="Sign in" intro="Welcome back to LUNA.">
      {accessNotice && <FormAlert>{accessNotice}</FormAlert>}
      <form className="luna-onboarding-form" onSubmit={(event) => void submit(event)} noValidate>
        <TextField
          label="Email address"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          error={fieldErrors.email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <PasswordField
          label="Password"
          name="password"
          autoComplete="current-password"
          value={password}
          error={fieldErrors.password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <div className="luna-onboarding-inline-link">
          <button
            type="button"
            className="luna-onboarding-link"
            onClick={() => {
              setError('');
              setFieldErrors({});
              setMode('reset');
            }}
          >
            Forgot your password?
          </button>
        </div>
        {error && <FormAlert>{error}</FormAlert>}
        <button
          className="luna-onboarding-primary"
          type="submit"
          disabled={busy || access.kind === 'configuration_error'}
        >
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      {registrationOpen && (
        <p className="luna-onboarding-switch">
          New to LUNA? <Link to="/">Create an account</Link>
        </p>
      )}
    </AuthCard>
  );
}
