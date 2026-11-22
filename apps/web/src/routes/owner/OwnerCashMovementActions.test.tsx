import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: { rpc } }),
}));

import { CashRecordGuide, OwnerOpeningCashPanel } from './OwnerCashMovementActions';
import type { OpeningCashSession } from './opening-cash';

const SHOP = '10000000-0000-4000-8000-000000000001';
const SESSION = '20000000-0000-4000-8000-000000000001';
const OPEN: OpeningCashSession = { kind: 'state', state: 'OPEN', sessionId: SESSION };

let readinessResult: { data: unknown; error: unknown } | 'reject' = {
  data: { openingFloatRecorded: false },
  error: null,
};
let writeResult: { data: unknown; error: unknown } | 'reject' = { data: { id: 'f' }, error: null };

beforeEach(() => {
  localStorage.clear();
  rpc.mockReset();
  readinessResult = { data: { openingFloatRecorded: false }, error: null };
  writeResult = { data: { id: 'f' }, error: null };
  rpc.mockImplementation(async (name: string) => {
    const result = name === 'luna_owner_setup_readiness_v1' ? readinessResult : writeResult;
    if (result === 'reject') throw new TypeError('Failed to fetch');
    return result;
  });
});
afterEach(cleanup);

const writes = () => rpc.mock.calls.filter(([name]) => name === 'record_opening_cash_float');

function renderPanel(over: Partial<Parameters<typeof OwnerOpeningCashPanel>[0]> = {}) {
  const props = {
    shopId: SHOP,
    session: OPEN,
    basisSource: 'no_basis' as string | null,
    cashStarted: false,
    online: true,
    ensureSession: vi.fn(async () => ({ ok: true as const, sessionId: SESSION })),
    onRecorded: vi.fn(async () => true),
    ...over,
  };
  const view = render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <OwnerOpeningCashPanel {...props} />
    </QueryClientProvider>,
  );
  return { ...view, props };
}

const field = () => screen.findByLabelText('Cash in the till (R)');
// A failed status read is retried once before the panel gives up, so allow for that delay.
const unavailable = () =>
  screen.findByText('Opening cash status unavailable', {}, { timeout: 4000 });

describe('Opening cash panel: what is offered', () => {
  it('checks first, and offers nothing while the status is unknown', async () => {
    rpc.mockImplementation(() => new Promise(() => undefined));
    renderPanel();
    expect(await screen.findByText('Checking whether opening cash has been set…')).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('when the status cannot be read, it does not offer the form and offers a retry', async () => {
    readinessResult = 'reject';
    renderPanel();
    expect(await unavailable()).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(writes()).toHaveLength(0);
  });

  it('a malformed status reply is treated as unavailable, never as "not set"', async () => {
    readinessResult = { data: { somethingElse: true }, error: null };
    renderPanel();
    expect(await unavailable()).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('once opening cash is set it says so, shows the session basis, and offers no form', async () => {
    readinessResult = { data: { openingFloatRecorded: true }, error: null };
    renderPanel({ basisSource: 'opening_float' });
    expect(await screen.findByText(/Opening cash is set for this shop/u)).toBeVisible();
    expect(screen.getByText(/cash basis is: Opening float/u)).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Set opening cash' })).toBeNull();
  });

  it('a shop that already has opening cash never sees the form again, even in a later OPEN session with an unknown basis', async () => {
    readinessResult = { data: { openingFloatRecorded: true }, error: null };
    renderPanel({ basisSource: 'no_basis', session: OPEN });
    await screen.findByText(/Opening cash is set for this shop/u);
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it.each([
    ['ACTIVE', /Trading has started/u],
    ['CLOSING', /closing/u],
  ] as const)(
    'a %s session offers no form and explains why, even though expected cash shows Unknown',
    async (state, text) => {
      renderPanel({
        session: { kind: 'state', state, sessionId: SESSION },
        basisSource: 'no_basis',
      });
      expect(await screen.findByText(text)).toBeVisible();
      expect(screen.queryByRole('textbox')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Set opening cash' })).toBeNull();
      expect(writes()).toHaveLength(0);
    },
  );

  it('a failed session read is unavailable, not eligible', async () => {
    renderPanel({ session: { kind: 'failed' } });
    expect(await unavailable()).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('an OPEN session offers the form with the purple primary action', async () => {
    renderPanel();
    expect(await field()).toBeVisible();
    expect(screen.getByRole('button', { name: 'Set opening cash' })).toHaveClass(
      'luna-ws-button-primary',
    );
  });

  it('explains that opening cash is not a count, deposit, expense or sale', async () => {
    renderPanel();
    await field();
    expect(screen.getByText(/not a cash count, a deposit, an expense or a sale/u)).toBeVisible();
    expect(screen.getByText(/Enter 0\.00 if the till is empty/u)).toBeVisible();
  });
});

describe('Opening cash panel: setting it', () => {
  it('records R0.00 for an empty till after an explicit confirmation', async () => {
    const user = userEvent.setup();
    const { props } = renderPanel();
    await user.type(await field(), '0');
    await user.click(screen.getByRole('button', { name: 'Set opening cash' }));
    // Reviewing is not recording.
    expect(writes()).toHaveLength(0);
    const confirm = screen.getByRole('group', { name: 'Confirm opening cash' });
    expect(within(confirm).getByText('R0.00')).toBeVisible();
    expect(within(confirm).getByText(/cannot be changed afterwards/u)).toBeVisible();
    await user.click(within(confirm).getByRole('button', { name: 'Confirm opening cash' }));
    await waitFor(() => expect(props.onRecorded).toHaveBeenCalled());
    expect(writes()).toHaveLength(1);
    expect(writes()[0]![1]).toMatchObject({
      p_shop_id: SHOP,
      p_shop_session_id: SESSION,
      p_amount_cents: '0',
    });
    expect(await screen.findByText(/Opening cash set to/u)).toHaveTextContent('R0.00');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it.each([
    ['500', '50000', 'R500.00'],
    ['1500.5', '150050', 'R1500.50'],
  ])('sends %s as exact cents %s', async (typed, cents, display) => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(await field(), typed);
    await user.click(screen.getByRole('button', { name: 'Set opening cash' }));
    expect(screen.getByRole('group', { name: 'Confirm opening cash' })).toHaveTextContent(display);
    await user.click(screen.getByRole('button', { name: 'Confirm opening cash' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]![1]).toMatchObject({ p_amount_cents: cents });
  });

  it.each(['', 'abc', '-5', '12.345', '1,000'])(
    'refuses %j with a message and sends nothing',
    async (typed) => {
      const user = userEvent.setup();
      renderPanel();
      const input = await field();
      if (typed) await user.type(input, typed);
      await user.click(screen.getByRole('button', { name: 'Set opening cash' }));
      expect(await screen.findByRole('alert')).toBeVisible();
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(screen.queryByRole('group', { name: 'Confirm opening cash' })).toBeNull();
      expect(writes()).toHaveLength(0);
    },
  );

  it('Change amount goes back to editing and keeps what was typed', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(await field(), '250');
    await user.click(screen.getByRole('button', { name: 'Set opening cash' }));
    await user.click(screen.getByRole('button', { name: 'Change amount' }));
    expect(await field()).toHaveValue('250');
    expect(await field()).toBeEnabled();
    expect(writes()).toHaveLength(0);
  });

  it('with no session yet, opens a setup session first (never trading) and records against it', async () => {
    const user = userEvent.setup();
    const ensureSession = vi.fn(async () => ({
      ok: true as const,
      sessionId: '30000000-0000-4000-8000-0000000000aa',
    }));
    renderPanel({ session: { kind: 'none' }, ensureSession });
    await user.type(await field(), '100');
    await user.click(screen.getByRole('button', { name: 'Set opening cash' }));
    await user.click(screen.getByRole('button', { name: 'Confirm opening cash' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(ensureSession).toHaveBeenCalledOnce();
    expect(writes()[0]![1]).toMatchObject({
      p_shop_session_id: '30000000-0000-4000-8000-0000000000aa',
    });
  });

  it('records nothing when a setup session cannot be prepared, and says why', async () => {
    const user = userEvent.setup();
    const ensureSession = vi.fn(async () => ({
      ok: false as const,
      message: 'The shop is closing.',
    }));
    renderPanel({ session: { kind: 'none' }, ensureSession });
    await user.type(await field(), '100');
    await user.click(screen.getByRole('button', { name: 'Set opening cash' }));
    await user.click(screen.getByRole('button', { name: 'Confirm opening cash' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The shop is closing.');
    expect(writes()).toHaveLength(0);
  });

  it('while offline it cannot be submitted and says so', async () => {
    renderPanel({ online: false });
    await field();
    expect(screen.getByRole('button', { name: 'Set opening cash' })).toBeDisabled();
    expect(screen.getByText(/You are offline/u)).toBeVisible();
    expect(writes()).toHaveLength(0);
  });
});

describe('Opening cash panel: outcomes', () => {
  async function submit(typed: string) {
    const user = userEvent.setup();
    await user.type(await field(), typed);
    await user.click(screen.getByRole('button', { name: 'Set opening cash' }));
    await user.click(screen.getByRole('button', { name: 'Confirm opening cash' }));
    return user;
  }

  it.each([
    ['opening_float_already_initialized', /already set for this shop and cannot be changed/u],
    ['session_not_current', /only be set while the shop is open for setup/u],
    ['not_authorized', /Only the shop Owner/u],
  ])('shows the server refusal %s plainly and does not claim success', async (code, text) => {
    writeResult = { data: null, error: { message: code, code: 'P0001' } };
    renderPanel();
    await submit('100');
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.queryByText(/Opening cash set to/u)).toBeNull();
  });

  it('an accepted write followed by a failed refresh is still shown as recorded, with a separate notice', async () => {
    const onRecorded = vi.fn(async () => false);
    renderPanel({ onRecorded });
    await submit('500');
    expect(await screen.findByText(/Opening cash set to/u)).toHaveTextContent('R500.00');
    expect(await screen.findByText(/could not refresh the figures on this page/u)).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(writes()).toHaveLength(1);
  });

  it('a refresh that throws is handled the same way (never an unhandled failure)', async () => {
    const onRecorded = vi.fn(async () => {
      throw new Error('refetch failed');
    });
    renderPanel({ onRecorded });
    await submit('500');
    expect(await screen.findByText(/Opening cash set to/u)).toBeVisible();
    expect(await screen.findByText(/could not refresh the figures/u)).toBeVisible();
  });

  it('an unclear result is reported as unconfirmed, and retrying the same amount replays the same request id', async () => {
    writeResult = 'reject';
    const user = userEvent.setup();
    renderPanel();
    await user.type(await field(), '100');
    await user.click(screen.getByRole('button', { name: 'Set opening cash' }));
    await user.click(screen.getByRole('button', { name: 'Confirm opening cash' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not confirm/u);
    expect(screen.queryByText(/Opening cash set to/u)).toBeNull();
    // Retry: the server will replay the original, because the request id is the same.
    writeResult = { data: { id: 'f' }, error: null };
    await user.click(screen.getByRole('button', { name: 'Set opening cash' }));
    await user.click(screen.getByRole('button', { name: 'Confirm opening cash' }));
    await waitFor(() => expect(screen.getByText(/Opening cash set to/u)).toBeVisible());
    const ids = writes().map((call) => (call[1] as { p_float_id: string }).p_float_id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it('does not double-submit while a write is in flight', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    rpc.mockImplementation(async (name: string) => {
      if (name === 'luna_owner_setup_readiness_v1') return readinessResult;
      await gate;
      return writeResult;
    });
    const user = userEvent.setup();
    renderPanel();
    await user.type(await field(), '100');
    await user.click(screen.getByRole('button', { name: 'Set opening cash' }));
    const confirm = screen.getByRole('button', { name: 'Confirm opening cash' });
    await user.click(confirm);
    expect(await screen.findByRole('button', { name: 'Setting…' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Setting…' }));
    release();
    await waitFor(() => expect(screen.getByText(/Opening cash set to/u)).toBeVisible());
    expect(writes()).toHaveLength(1);
  });
});

describe('Opening cash panel: cash that has already started', () => {
  it('a shop whose basis comes from counts is still offered the form: the server refuses movements, not counts', async () => {
    renderPanel({ basisSource: 'prior_count', cashStarted: false });
    expect(await field()).toBeVisible();
  });

  it('offers no form when the cash summary already shows cash activity, and says why', async () => {
    renderPanel({ cashStarted: true });
    expect(await screen.findByText(/Cash has already been recorded for this shop/u)).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(writes()).toHaveLength(0);
  });

  it('when the server refuses because cash already exists, the form is withdrawn and stays withdrawn', async () => {
    writeResult = {
      data: null,
      error: { message: 'cash_control_already_initialized', code: 'P0001' },
    };
    const user = userEvent.setup();
    renderPanel();
    await user.type(await field(), '100');
    await user.click(screen.getByRole('button', { name: 'Set opening cash' }));
    await user.click(screen.getByRole('button', { name: 'Confirm opening cash' }));
    expect(await screen.findByText(/Cash has already been recorded for this shop/u)).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Set opening cash' })).toBeNull();
    expect(writes()).toHaveLength(1);
  });
});

describe('Opening cash panel: focus and lifecycle', () => {
  it('moves focus to the confirmation step so keyboard and screen-reader users land on it', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(await field(), '100');
    await user.click(screen.getByRole('button', { name: 'Set opening cash' }));
    expect(screen.getByRole('group', { name: 'Confirm opening cash' })).toHaveFocus();
  });

  it('a result that arrives after the panel is gone changes nothing and raises no error', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    rpc.mockImplementation(async (name: string) => {
      if (name === 'luna_owner_setup_readiness_v1') return readinessResult;
      await gate;
      return writeResult;
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const user = userEvent.setup();
    const { unmount, props } = renderPanel();
    await user.type(await field(), '100');
    await user.click(screen.getByRole('button', { name: 'Set opening cash' }));
    await user.click(screen.getByRole('button', { name: 'Confirm opening cash' }));
    unmount();
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(props.onRecorded).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

describe('Record guide', () => {
  it('separates opening cash, cash in and cash out, and says what each does to the till and expenses', () => {
    render(<CashRecordGuide />);
    expect(screen.getByRole('heading', { name: 'What do you want to record?' })).toBeVisible();
    for (const heading of ['Starting cash', 'Cash into the till', 'Cash out of the till']) {
      expect(screen.getByRole('heading', { name: heading })).toBeVisible();
    }
    expect(screen.getByText(/Reduces expected cash and counts as an expense/u)).toBeVisible();
    expect(screen.getByText(/Reduces the till; it is not an expense/u)).toBeVisible();
    expect(screen.getByText(/the till is unchanged/u)).toBeVisible();
  });

  it('is honest that adding Owner cash and Owner withdrawals are not supported, with no button that pretends otherwise', () => {
    render(<CashRecordGuide />);
    const unavailable = screen.getAllByText('Not available yet');
    expect(unavailable).toHaveLength(2);
    expect(screen.getByText(/Do not record it as a sale or an expense/u)).toBeVisible();
    expect(screen.getByText(/Do not record it as a business expense/u)).toBeVisible();
    expect(screen.queryByRole('button', { name: /add cash/iu })).toBeNull();
    expect(screen.queryByRole('link', { name: /add cash/iu })).toBeNull();
  });

  it('links each supported action to its form on the page', () => {
    render(<CashRecordGuide />);
    const targets = screen.getAllByRole('link').map((link) => link.getAttribute('href'));
    expect(targets).toEqual([
      '#cash-opening',
      '#cash-till-expense',
      '#cash-custody',
      '#cash-off-till-expense',
    ]);
  });
});
