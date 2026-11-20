import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { AccessState } from '../../auth/access-context';

const mocks = vi.hoisted(() => ({
  access: { kind: 'unauthenticated' } as AccessState,
  invoke: vi.fn(),
  verifyOtp: vi.fn(),
  updateUser: vi.fn(),
  getUser: vi.fn(),
  setSession: vi.fn(),
  getSession: vi.fn(),
  rpc: vi.fn(),
  signOut: vi.fn(),
  hardNavigate: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    access: mocks.access,
    capabilities: { canAccessOwnerOnlineRoutes: false },
    signOut: mocks.signOut,
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({
    kind: 'ready',
    client: {
      functions: { invoke: mocks.invoke },
      rpc: mocks.rpc,
      auth: {
        verifyOtp: mocks.verifyOtp,
        updateUser: mocks.updateUser,
        getUser: mocks.getUser,
        setSession: mocks.setSession,
        getSession: mocks.getSession,
      },
    },
  }),
}));
vi.mock('../../features/setup/registration-session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/setup/registration-session')>()),
  hardNavigate: mocks.hardNavigate,
}));

import {
  rememberPassword,
  resetRegistrationSessionForTests,
  writePendingRegistration,
} from '../../features/setup/registration-session';
import { AuthCallbackPage, FirstRunEntry, FirstShopSetupPage } from './FirstRunPages';

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<FirstRunEntry />} />
        <Route path="/sign-in" element={<h1>Sign in</h1>} />
        <Route path="/auth/callback" element={<AuthCallbackPage />} />
        <Route path="/first-run/shop" element={<FirstShopSetupPage />} />
        <Route path="/worker/invitations" element={<h1>Invitations</h1>} />
      </Routes>
    </MemoryRouter>,
  );
}

function statusReply(state: 'available' | 'initialized') {
  return { data: { state }, error: null };
}

async function fillRegistration(
  user: ReturnType<typeof userEvent.setup>,
  values: { name?: string; email?: string; password?: string; confirm?: string } = {},
) {
  await user.type(screen.getByLabelText('Full name'), values.name ?? 'Thandi Mokoena');
  await user.type(screen.getByLabelText('Email address'), values.email ?? 'Owner@Example.test');
  await user.type(screen.getByLabelText('Password'), values.password ?? 'correct horse battery');
  await user.type(
    screen.getByLabelText('Confirm password'),
    values.confirm ?? values.password ?? 'correct horse battery',
  );
}

beforeEach(() => {
  mocks.access = { kind: 'unauthenticated' };
  mocks.invoke.mockImplementation(async (_name: string, options: { body: { action: string } }) =>
    options.body.action === 'status'
      ? statusReply('available')
      : { data: { state: 'verification_sent' }, error: null },
  );
  mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
  mocks.getSession.mockResolvedValue({ data: { session: { access_token: 'live' } }, error: null });
  mocks.updateUser.mockResolvedValue({ data: {}, error: null });
  mocks.verifyOtp.mockResolvedValue({ data: {}, error: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  resetRegistrationSessionForTests();
  sessionStorage.clear();
});

describe('Welcome to LUNA registration', () => {
  it('shows a familiar sign-up form with no authorization code or backend terms', async () => {
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Welcome to LUNA' })).toBeTruthy();
    expect(screen.getByText('Create your account to get started.')).toBeTruthy();
    expect(screen.getByLabelText('Full name').getAttribute('autocomplete')).toBe('name');
    const email = screen.getByLabelText('Email address');
    expect(email.getAttribute('type')).toBe('email');
    expect(email.getAttribute('autocomplete')).toBe('email');
    expect(screen.getByLabelText('Password').getAttribute('type')).toBe('password');
    expect(screen.getByLabelText('Password').getAttribute('autocomplete')).toBe('new-password');
    expect(screen.getByLabelText('Confirm password').getAttribute('type')).toBe('password');
    expect(screen.getByRole('button', { name: 'Create account' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/sign-in');
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/authori[sz]ation|token|bootstrap|supabase|administrator/iu);
  });

  it('toggles password visibility with an accessible button', async () => {
    const user = userEvent.setup();
    renderAt('/');
    await screen.findByRole('heading', { name: 'Welcome to LUNA' });
    const toggle = screen.getByRole('button', { name: 'Show password' });
    await user.click(toggle);
    expect(screen.getByLabelText('Password').getAttribute('type')).toBe('text');
    expect(screen.getByRole('button', { name: 'Hide password' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('explains invalid input in plain language and does not contact the server', async () => {
    const user = userEvent.setup();
    renderAt('/');
    await screen.findByRole('heading', { name: 'Welcome to LUNA' });
    await fillRegistration(user, {
      email: 'owner@',
      password: 'short',
      confirm: 'different',
    });
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(screen.getByText('Enter a valid email address, like name@example.com.')).toBeTruthy();
    expect(screen.getByText('Use at least 10 characters.')).toBeTruthy();
    expect(screen.getByText('Your passwords don’t match.')).toBeTruthy();
    expect(screen.getByLabelText('Email address').getAttribute('aria-invalid')).toBe('true');
    expect(mocks.invoke).not.toHaveBeenCalledWith('owner-bootstrap', {
      body: expect.objectContaining({ action: 'register' }),
    });
  });

  it('sends a single request without the password and shows Check your email', async () => {
    const user = userEvent.setup();
    let release: (value: unknown) => void = () => undefined;
    mocks.invoke.mockImplementation(async (_name: string, options: { body: { action: string } }) =>
      options.body.action === 'status'
        ? statusReply('available')
        : new Promise((resolve) => {
            release = resolve;
          }),
    );
    renderAt('/');
    await screen.findByRole('heading', { name: 'Welcome to LUNA' });
    await fillRegistration(user);
    const submit = screen.getByRole('button', { name: 'Create account' });
    await user.click(submit);
    expect(screen.getByRole('button', { name: 'Creating account…' })).toHaveProperty(
      'disabled',
      true,
    );
    await user.click(screen.getByRole('button', { name: 'Creating account…' }));
    release({ data: { state: 'verification_sent' }, error: null });
    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeTruthy();
    const registerCalls = mocks.invoke.mock.calls.filter(
      ([, options]) => (options as { body: { action: string } }).body.action === 'register',
    );
    expect(registerCalls).toHaveLength(1);
    expect(registerCalls[0]?.[1]).toEqual({
      body: { action: 'register', fullName: 'Thandi Mokoena', email: 'owner@example.test' },
    });
    expect(screen.getByText('owner@example.test')).toBeTruthy();
    expect(sessionStorage.getItem('luna.registration.pending')).not.toContain('correct horse');
  });

  it('shows a generic message for an email that is not permitted', async () => {
    const user = userEvent.setup();
    const { FunctionsHttpError } = await import('@supabase/supabase-js');
    mocks.invoke.mockImplementation(async (_name: string, options: { body: { action: string } }) =>
      options.body.action === 'status'
        ? statusReply('available')
        : {
            data: null,
            error: new FunctionsHttpError(
              new Response(JSON.stringify({ error: 'registration_not_permitted' }), {
                status: 403,
              }),
            ),
          },
    );
    renderAt('/');
    await screen.findByRole('heading', { name: 'Welcome to LUNA' });
    await fillRegistration(user, { email: 'stranger@example.test' });
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/can’t create an account with this email address/u);
    expect(alert.textContent).not.toMatch(/registration_not_permitted|403/u);
    expect(screen.queryByRole('heading', { name: 'Check your email' })).toBeNull();
  });

  it('sends visitors of an already set-up deployment to Sign in', async () => {
    mocks.invoke.mockResolvedValue(statusReply('initialized'));
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByLabelText('Full name')).toBeNull();
  });

  it('tells an offline person to check their connection, and offers a retry', async () => {
    const { FunctionsFetchError } = await import('@supabase/supabase-js');
    mocks.invoke.mockResolvedValue({
      data: null,
      error: new FunctionsFetchError(new TypeError('Failed to fetch')),
    });
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'We couldn’t reach LUNA' })).toBeTruthy();
    expect(screen.getByText('Check your internet connection, then try again.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('never blames the internet connection when LUNA refused or failed while the person is online', async () => {
    const { FunctionsHttpError } = await import('@supabase/supabase-js');
    for (const status of [403, 500, 503]) {
      cleanup();
      mocks.invoke.mockResolvedValue({
        data: null,
        error: new FunctionsHttpError(new Response('forbidden', { status })),
      });
      renderAt('/');
      expect(await screen.findByRole('heading', { name: 'LUNA isn’t responding' })).toBeTruthy();
      expect(screen.queryByText(/Check your internet connection/u)).toBeNull();
      expect(screen.getByText(/You are connected to the internet/u)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
      // A person who already has an account is never stuck behind a setup-service failure.
      expect(screen.getByRole('link', { name: 'Sign in' })).toBeTruthy();
    }
  });
});

describe('email verification', () => {
  it('verifies the code, then sets the chosen password and opens shop setup', async () => {
    const user = userEvent.setup();
    renderAt('/');
    await screen.findByRole('heading', { name: 'Welcome to LUNA' });
    await fillRegistration(user);
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    await screen.findByRole('heading', { name: 'Check your email' });
    await user.type(screen.getByLabelText('Verification code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify email' }));
    await waitFor(() => expect(mocks.hardNavigate).toHaveBeenCalledWith('/first-run/shop'));
    expect(mocks.verifyOtp).toHaveBeenCalledWith({
      email: 'owner@example.test',
      token: '123456',
      type: 'email',
    });
    expect(mocks.updateUser).toHaveBeenCalledWith({
      password: 'correct horse battery',
      data: { display_name: 'Thandi Mokoena' },
    });
    expect(mocks.verifyOtp.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.updateUser.mock.invocationCallOrder[0] ?? 0,
    );
    expect(sessionStorage.getItem('luna.registration.pending')).toBeNull();
  });

  it('explains an expired or wrong code', async () => {
    const user = userEvent.setup();
    writePendingRegistration({ email: 'owner@example.test', fullName: 'Thandi Mokoena' });
    mocks.verifyOtp.mockResolvedValue({
      data: {},
      error: { code: 'otp_expired', status: 403, message: 'Token has expired or is invalid' },
    });
    renderAt('/');
    await screen.findByRole('heading', { name: 'Check your email' });
    await user.type(screen.getByLabelText('Verification code'), '000000');
    await user.click(screen.getByRole('button', { name: 'Verify email' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/incorrect or has expired/u);
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });

  it('after a refresh, asks for a password once the email is verified', async () => {
    const user = userEvent.setup();
    writePendingRegistration({ email: 'owner@example.test', fullName: 'Thandi Mokoena' });
    renderAt('/');
    await screen.findByRole('heading', { name: 'Check your email' });
    await user.type(screen.getByLabelText('Verification code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify email' }));
    expect(await screen.findByRole('heading', { name: 'Email verified' })).toBeTruthy();
    expect(mocks.updateUser).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Password'), 'another strong pass');
    await user.type(screen.getByLabelText('Confirm password'), 'another strong pass');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(mocks.hardNavigate).toHaveBeenCalledWith('/first-run/shop'));
    expect(mocks.updateUser).toHaveBeenCalledWith({
      password: 'another strong pass',
      data: { display_name: 'Thandi Mokoena' },
    });
  });

  it('opening the email link asks the verified owner to create a password', async () => {
    const user = userEvent.setup();
    mocks.setSession.mockResolvedValue({
      data: { user: { email: 'owner@example.test' } },
      error: null,
    });
    window.history.replaceState(
      {},
      '',
      '/auth/callback?flow=owner-registration#access_token=a&refresh_token=r&type=invite',
    );
    renderAt('/auth/callback?flow=owner-registration');
    expect(await screen.findByRole('heading', { name: 'Email verified' })).toBeTruthy();
    expect(window.location.hash).toBe('');
    await user.type(screen.getByLabelText('Password'), 'link chosen password');
    await user.type(screen.getByLabelText('Confirm password'), 'link chosen password');
    // The link signed the Owner in, so shop setup sees the verified account.
    mocks.getUser.mockResolvedValue({
      data: { user: { email: 'owner@example.test' } },
      error: null,
    });
    mocks.rpc.mockResolvedValue({ data: { state: 'create_shop' }, error: null });
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('heading', { name: 'Set up your shop' })).toBeTruthy();
    // Wait for the settled form, not the loading card that shares the heading.
    expect(await screen.findByLabelText('Shop name')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Sign in' })).toBeNull();
  });

  it('explains a discarded session instead of showing a password form that cannot work', async () => {
    mocks.setSession.mockResolvedValue({
      data: { user: { email: 'worker@example.test' } },
      error: null,
    });
    // The app removed the new session because the browser holds another account's device data.
    mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
    window.history.replaceState(
      {},
      '',
      '/auth/callback?flow=worker-invitation#access_token=a&refresh_token=r&type=invite',
    );
    renderAt('/auth/callback?flow=worker-invitation');
    expect(
      await screen.findByRole(
        'heading',
        { name: 'This browser can’t use the link yet' },
        { timeout: 4000 },
      ),
    ).toBeTruthy();
    expect(screen.getByText(/still holding a different LUNA account/u)).toBeTruthy();
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it('explains an expired email link without technical detail', async () => {
    mocks.setSession.mockResolvedValue({
      data: { user: null },
      error: { code: 'otp_expired', message: 'Email link is invalid or has expired' },
    });
    window.history.replaceState(
      {},
      '',
      '/auth/callback?flow=owner-registration#access_token=a&refresh_token=r&type=invite',
    );
    renderAt('/auth/callback?flow=owner-registration');
    expect(await screen.findByRole('heading', { name: 'This link has expired' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/otp_expired/u);
  });
});

describe('signed-in accounts without a shop', () => {
  it('sends the verified approved Owner to shop setup', async () => {
    mocks.access = { kind: 'no_active_membership' };
    mocks.getUser.mockResolvedValue({
      data: { user: { email: 'owner@example.test' } },
      error: null,
    });
    mocks.rpc.mockResolvedValue({ data: { state: 'create_shop' }, error: null });
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Set up your shop' })).toBeTruthy();
    expect(mocks.rpc).toHaveBeenCalledWith('luna_first_owner_setup_state_v1');
  });

  it('never offers shop setup to an account the server does not approve', async () => {
    mocks.access = { kind: 'no_active_membership' };
    mocks.getUser.mockResolvedValue({
      data: { user: { email: 'other@example.test' } },
      error: null,
    });
    mocks.rpc.mockResolvedValue({ data: { state: 'none' }, error: null });
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'No shop access yet' })).toBeTruthy();
    expect(screen.queryByLabelText('Shop name')).toBeNull();
  });

  it('finishes the password before shop setup when the same browser verified elsewhere', async () => {
    mocks.access = { kind: 'no_active_membership' };
    writePendingRegistration({ email: 'owner@example.test', fullName: 'Thandi Mokoena' });
    rememberPassword('owner@example.test', 'correct horse battery');
    mocks.getUser.mockResolvedValue({
      data: { user: { email: 'owner@example.test' } },
      error: null,
    });
    renderAt('/');
    await waitFor(() => expect(mocks.hardNavigate).toHaveBeenCalledWith('/first-run/shop'));
    expect(mocks.updateUser).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe('shop setup', () => {
  it('shows a plain message when the server refuses shop creation', async () => {
    const user = userEvent.setup();
    mocks.getUser.mockResolvedValue({
      data: { user: { email: 'owner@example.test' } },
      error: null,
    });
    mocks.rpc.mockImplementation(async (name: string) =>
      name === 'luna_first_owner_setup_state_v1'
        ? { data: { state: 'create_shop' }, error: null }
        : { data: null, error: { message: 'bootstrap_closed', code: '55000' } },
    );
    renderAt('/first-run/shop');
    await user.type(await screen.findByLabelText('Shop name'), 'Corner Shop');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Create shop' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/already been set up/u);
    expect(alert.textContent).not.toMatch(/bootstrap_closed|55000/u);
    expect(mocks.hardNavigate).not.toHaveBeenCalled();
  });

  it('creates the shop with an idempotent request id and opens the dashboard', async () => {
    const user = userEvent.setup();
    mocks.getUser.mockResolvedValue({
      data: { user: { email: 'owner@example.test' } },
      error: null,
    });
    mocks.rpc.mockImplementation(async (name: string) =>
      name === 'luna_first_owner_setup_state_v1'
        ? { data: { state: 'create_shop' }, error: null }
        : {
            data: {
              ok: true,
              shopId: 'shop-1',
              membershipId: 'membership-1',
              shopName: 'Corner Shop',
              replayed: false,
            },
            error: null,
          },
    );
    renderAt('/first-run/shop');
    await user.type(await screen.findByLabelText('Shop name'), 'Corner Shop');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Create shop' }));
    await waitFor(() => expect(mocks.hardNavigate).toHaveBeenCalledWith('/owner'));
    expect(mocks.rpc).toHaveBeenCalledWith('luna_create_first_owner_shop_v1', {
      p_shop_name: 'Corner Shop',
      p_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/u),
    });
  });
});
