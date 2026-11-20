import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: { rpc } }),
}));
import { OwnerOpeningFloat } from './OwnerOpeningFloat';

afterEach(() => {
  cleanup();
  rpc.mockReset();
  sessionStorage.clear();
});

describe('OwnerOpeningFloat', () => {
  it('records an explicitly counted amount through the canonical online RPC', async () => {
    const user = userEvent.setup();
    const onRecorded = vi.fn();
    rpc.mockResolvedValue({ data: { openingFloatRecorded: false }, error: null });
    render(
      <OwnerOpeningFloat
        shopId="10000000-0000-4000-8000-000000000001"
        sessionId="20000000-0000-4000-8000-000000000001"
        online
        onRecorded={onRecorded}
      />,
    );
    await user.type(await screen.findByLabelText('Cash counted (R)'), '250.50');
    rpc.mockResolvedValueOnce({ data: { id: 'float-1' }, error: null });
    await user.click(screen.getByRole('button', { name: 'Record opening float' }));
    await waitFor(() => expect(onRecorded).toHaveBeenCalledOnce());
    const write = rpc.mock.calls.find(([name]) => name === 'record_opening_cash_float');
    expect(write?.[1]).toMatchObject({ p_amount_cents: '25050' });
    expect(screen.getByText('Opening cash float recorded')).toBeTruthy();
  });

  it('with no session, prepares a not-yet-trading one and records the float against it', async () => {
    const user = userEvent.setup();
    const onRecorded = vi.fn();
    const ensureSession = vi
      .fn()
      .mockResolvedValue({ ok: true, sessionId: '20000000-0000-4000-8000-0000000000aa' });
    rpc.mockResolvedValue({ data: { openingFloatRecorded: false }, error: null });
    render(
      <OwnerOpeningFloat
        shopId="10000000-0000-4000-8000-000000000001"
        sessionId={null}
        ensureSession={ensureSession}
        online
        onRecorded={onRecorded}
      />,
    );
    await user.type(await screen.findByLabelText('Cash counted (R)'), '100');
    rpc.mockResolvedValueOnce({ data: { id: 'float-1' }, error: null });
    await user.click(screen.getByRole('button', { name: 'Record opening float' }));
    await waitFor(() => expect(onRecorded).toHaveBeenCalledOnce());
    expect(ensureSession).toHaveBeenCalledOnce();
    const write = rpc.mock.calls.find(([name]) => name === 'record_opening_cash_float');
    expect(write?.[1]).toMatchObject({
      p_shop_session_id: '20000000-0000-4000-8000-0000000000aa',
      p_amount_cents: '10000',
    });
  });

  it('records nothing when no session can be prepared', async () => {
    const user = userEvent.setup();
    const ensureSession = vi.fn().mockResolvedValue({ ok: false, message: 'The shop is closing.' });
    rpc.mockResolvedValue({ data: { openingFloatRecorded: false }, error: null });
    render(
      <OwnerOpeningFloat
        shopId="10000000-0000-4000-8000-000000000001"
        sessionId={null}
        ensureSession={ensureSession}
        online
        onRecorded={vi.fn()}
      />,
    );
    await user.type(await screen.findByLabelText('Cash counted (R)'), '100');
    await user.click(screen.getByRole('button', { name: 'Record opening float' }));
    expect(await screen.findByText('The shop is closing.')).toBeTruthy();
    expect(rpc.mock.calls.some(([name]) => name === 'record_opening_cash_float')).toBe(false);
  });

  it('does not permit a privileged write while offline', async () => {
    const user = userEvent.setup();
    rpc.mockResolvedValue({ data: { openingFloatRecorded: false }, error: null });
    render(
      <OwnerOpeningFloat
        shopId="10000000-0000-4000-8000-000000000001"
        sessionId="20000000-0000-4000-8000-000000000001"
        online={false}
        onRecorded={vi.fn()}
      />,
    );
    await screen.findByLabelText('Cash counted (R)');
    expect(
      screen.getByRole('button', { name: 'Record opening float' }).hasAttribute('disabled'),
    ).toBe(true);
    await user.type(screen.getByLabelText('Cash counted (R)'), '10.00');
    expect(rpc.mock.calls.some(([name]) => name === 'record_opening_cash_float')).toBe(false);
  });
});
