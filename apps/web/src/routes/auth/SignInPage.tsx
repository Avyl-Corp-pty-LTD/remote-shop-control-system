import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useAccess } from '../../auth/useAccess';

export default function SignInPage() {
  const { access, account, capabilities, signIn } = useAccess();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fieldError, setFieldError] = useState('');

  if (capabilities.canAccessOwnerOnlineRoutes) return <Navigate to="/owner" replace />;
  if (
    capabilities.canUseCachedWorkerShell ||
    (capabilities.canViewOperationalProjection && account?.role === 'worker')
  )
    return <Navigate to="/worker" replace />;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setFieldError('');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setFieldError('Enter a valid email address.');
      return;
    }
    if (password.length < 10) {
      setFieldError('Password must be at least 10 characters.');
      return;
    }
    setBusy(true);
    const result = await signIn(email.trim(), password);
    setBusy(false);
    if (result === 'ok') navigate('/', { replace: true });
    else if (result === 'configuration')
      setError('Authentication is not configured. Contact your administrator.');
    else if (result === 'offline')
      setError('You are offline. Connect to the internet and try again.');
    else if (result === 'invalid_credentials') setError('Email or password is incorrect.');
    else if (result === 'rate_limited')
      setError('Too many sign-in attempts. Wait a moment and try again.');
    else if (result === 'server_error')
      setError('The sign-in service is unavailable. Try again shortly.');
    else setError('Sign-in could not be completed. Check your details and try again.');
  }

  return (
    <section className="placeholder sign-in-card">
      <p className="eyebrow">AVYL DIGITAL LABS</p>
      <h1>Sign in</h1>
      <p>Use your individual shop account.</p>
      {access.kind === 'configuration_error' && <p role="alert">{access.message}</p>}
      {access.kind === 'offline_blocked' && (
        <p role="alert">Connect to the internet before signing in.</p>
      )}
      {access.kind === 'auth_failure' && (
        <p role="alert">Your saved sign-in could not be restored. Sign in again.</p>
      )}
      {access.kind === 'revoked' && (
        <p role="alert">Shop access has ended. Contact the shop owner.</p>
      )}
      <form onSubmit={(event) => void submit(event)} noValidate>
        <label htmlFor="email">Email</label>
        <input
          id="email"
          type="email"
          autoComplete="username"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
        />
        <label htmlFor="password">Password</label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
          minLength={10}
        />
        {fieldError && <p role="alert">{fieldError}</p>}
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={busy || access.kind === 'configuration_error'}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </section>
  );
}
