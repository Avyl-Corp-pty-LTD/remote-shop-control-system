import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { OwnerCustomersSection } from './OwnerPages';

type Read = {
  data?: { asOf: string; customers: unknown[] };
  isLoading?: boolean;
  isError?: boolean;
  isFetching?: boolean;
};
const mocks = vi.hoisted(() => ({
  read: {} as Read,
  refresh: vi.fn(async () => undefined),
  register: vi.fn(),
  setCredit: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({ account: { shopId: 's1', role: 'owner', shopName: 'Test Shop' } }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: () => ({ ...mocks.read, refresh: mocks.refresh }),
}));
vi.mock('../../features/owner/customer-management-client', () => ({
  readOwnerCustomers: vi.fn(),
  registerOwnerCustomer: (...args: unknown[]) => mocks.register(...args),
  setOwnerCustomerCreditAccess: (...args: unknown[]) => mocks.setCredit(...args),
}));

const customer = (overrides: Record<string, unknown>) => ({
  customerId: '10000000-0000-4000-8000-000000000001',
  name: 'Nomsa',
  surname: 'Dlamini',
  phone: '+27710000101',
  identityVerified: true,
  registeredAt: '2026-11-10T08:00:00.000Z',
  creditEnabled: false,
  legacyDefault: false,
  creditDecisionVersion: 1,
  eligible: null,
  eligibilityReason: null,
  banActive: null,
  banUntilExclusive: null,
  creditLimitCents: null,
  outstandingCents: '0',
  availableCreditCents: '0',
  creditHistory: [],
  ...overrides,
});
const nomsa = customer({});
const thabo = customer({
  customerId: '10000000-0000-4000-8000-000000000002',
  name: 'Thabo',
  surname: 'Mokoena',
  phone: '+27710000102',
  creditEnabled: true,
  eligible: true,
  creditDecisionVersion: 2,
  creditLimitCents: '50000',
  outstandingCents: '12000',
  availableCreditCents: '38000',
  creditHistory: [
    {
      version: 2,
      enabled: true,
      limitCents: '50000',
      recordedAt: '2026-11-11T08:00:00.000Z',
      recordedBy: '20000000-0000-4000-8000-000000000001',
    },
  ],
});
const loaded = (customers: unknown[]) => ({
  data: { asOf: '2026-11-13T10:00:00.000Z', customers },
});

function renderCustomers() {
  return render(
    <MemoryRouter>
      <OwnerCustomersSection />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.read = loaded([nomsa, thabo]);
  mocks.register.mockResolvedValue(undefined);
  mocks.setCredit.mockResolvedValue(undefined);
  vi.stubGlobal(
    'confirm',
    vi.fn(() => true),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Shop Customers workspace', () => {
  it('keeps registration and credit approval explicitly separate', () => {
    renderCustomers();
    expect(
      screen.getByText(
        'Registration and credit approval are separate. A new customer cannot buy on credit until you approve a limit.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Register customer' })).toHaveTextContent(
      'It does not allow them to buy on credit.',
    );
  });

  it('summarises counts that come straight from the customer reader', () => {
    renderCustomers();
    expect(screen.getByRole('article', { name: 'Registered customers' })).toHaveTextContent('2');
    expect(screen.getByRole('article', { name: 'Credit approved' })).toHaveTextContent('1');
    expect(screen.getByRole('article', { name: 'Credit not enabled' })).toHaveTextContent('1');
  });

  it('labels every registration field and keeps the ID out of autofill', () => {
    renderCustomers();
    const form = screen.getByRole('region', { name: 'Register customer' });
    for (const label of ['First name', 'Surname', 'Phone number', 'South African ID number'])
      expect(within(form).getByLabelText(label)).toBeRequired();
    const id = within(form).getByLabelText('South African ID number');
    expect(id).toHaveAttribute('autocomplete', 'off');
    expect(id).toHaveAttribute('inputmode', 'numeric');
    expect(id).toHaveAccessibleDescription(/not kept in activity history/u);
    expect(within(form).getByLabelText('I physically inspected this ID')).toBeRequired();
  });

  it('registers through the existing writer with the inspection confirmation', async () => {
    renderCustomers();
    const form = screen.getByRole('region', { name: 'Register customer' });
    fireEvent.change(within(form).getByLabelText('First name'), { target: { value: 'Lerato' } });
    fireEvent.change(within(form).getByLabelText('Surname'), { target: { value: 'Khumalo' } });
    fireEvent.change(within(form).getByLabelText('Phone number'), {
      target: { value: '0710000103' },
    });
    fireEvent.change(within(form).getByLabelText('South African ID number'), {
      target: { value: '0000000000000' },
    });
    fireEvent.click(within(form).getByLabelText('I physically inspected this ID'));
    fireEvent.submit(
      within(form).getByRole('button', { name: 'Register customer' }).closest('form')!,
    );
    expect(
      await screen.findByText('Customer registered. Credit purchasing is not enabled.'),
    ).toBeInTheDocument();
    expect(mocks.register).toHaveBeenCalledWith(expect.anything(), {
      shopId: 's1',
      name: 'Lerato',
      surname: 'Khumalo',
      phone: '0710000103',
      idNumber: '0000000000000',
      identityInspected: true,
    });
    expect(within(form).getByLabelText('South African ID number')).toHaveValue('');
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it('asks for a duplicate review before registering a matching phone number', async () => {
    renderCustomers();
    const form = screen.getByRole('region', { name: 'Register customer' });
    fireEvent.change(within(form).getByLabelText('Phone number'), {
      target: { value: '071 000 0101' },
    });
    expect(
      within(form).getByText(/Possible existing customer with this number/u),
    ).toHaveTextContent('Nomsa Dlamini');
    fireEvent.submit(
      within(form).getByRole('button', { name: 'Register customer' }).closest('form')!,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Review the match below');
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it('shows writer refusals without clearing the form', async () => {
    mocks.register.mockRejectedValueOnce(
      new Error('Check the ID number and confirm it was physically inspected.'),
    );
    renderCustomers();
    const form = screen.getByRole('region', { name: 'Register customer' });
    fireEvent.change(within(form).getByLabelText('First name'), { target: { value: 'Sipho' } });
    fireEvent.submit(
      within(form).getByRole('button', { name: 'Register customer' }).closest('form')!,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Check the ID number');
    expect(within(form).getByLabelText('First name')).toHaveValue('Sipho');
  });

  it('lists customers with their credit state, balances and actions', () => {
    renderCustomers();
    const list = screen.getByRole('region', { name: 'Customer list' });
    const row = within(list).getByRole('heading', { name: 'Thabo Mokoena' }).closest('li')!;
    expect(within(row).getByText('Credit enabled', { selector: '.luna-ws-status' })).toBeVisible();
    expect(row).toHaveTextContent(/Credit limit\s*R500\.00/u);
    expect(row).toHaveTextContent(/Outstanding balance\s*R120\.00/u);
    expect(row).toHaveTextContent(/Available credit\s*R380\.00/u);
    expect(
      within(row).getByRole('button', { name: 'Review or change credit limit' }),
    ).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Suspend credit' })).toBeInTheDocument();
    expect(within(row).getByText('Credit decision history (1)')).toBeInTheDocument();
    const other = within(list).getByRole('heading', { name: 'Nomsa Dlamini' }).closest('li')!;
    expect(within(other).getByRole('button', { name: 'Approve credit' })).toBeInTheDocument();
    expect(within(other).queryByRole('button', { name: 'Suspend credit' })).toBeNull();
  });

  it('approves credit through the existing decision writer after confirmation', async () => {
    renderCustomers();
    const row = screen.getByRole('heading', { name: 'Nomsa Dlamini' }).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Approve credit' }));
    fireEvent.change(within(row).getByLabelText('Proposed credit limit (rands)'), {
      target: { value: '250' },
    });
    fireEvent.click(within(row).getByRole('button', { name: 'Approve credit' }));
    await waitFor(() =>
      expect(mocks.setCredit).toHaveBeenCalledWith(expect.anything(), {
        shopId: 's1',
        customerId: nomsa.customerId,
        enabled: true,
        limitCents: '25000',
        expectedVersion: 1,
      }),
    );
    expect(window.confirm).toHaveBeenCalledOnce();
    expect(await screen.findByText('Credit approved and limit saved.')).toBeInTheDocument();
  });

  it('searches by name or phone, and shows a distinct no-match state with Clear search', () => {
    renderCustomers();
    const list = screen.getByRole('region', { name: 'Customer list' });
    const search = within(list).getByLabelText('Find a customer');
    fireEvent.change(search, { target: { value: '0102' } });
    expect(list.querySelectorAll('.luna-customer')).toHaveLength(1);
    expect(within(list).getByText('Showing 1 of 2 customers')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'nobody' } });
    expect(within(list).getByRole('heading', { name: 'No matching customers' })).toBeVisible();
    expect(within(list).queryByText('No customers registered yet')).toBeNull();
    fireEvent.click(within(list).getByRole('button', { name: 'Clear search' }));
    expect(search).toHaveValue('');
    expect(list.querySelectorAll('.luna-customer')).toHaveLength(2);
  });

  it('shows a genuinely empty list differently from a failed reader', () => {
    mocks.read = loaded([]);
    const empty = renderCustomers();
    expect(screen.getByRole('heading', { name: 'No customers registered yet' })).toBeVisible();
    expect(screen.queryByText('No matching customers')).toBeNull();
    empty.unmount();

    mocks.read = { isError: true };
    renderCustomers();
    expect(screen.getByRole('alert')).toHaveTextContent('Customers could not be loaded');
    expect(screen.queryByText('No customers registered yet')).toBeNull();
    expect(screen.queryByRole('article', { name: 'Registered customers' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading customers' }));
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it('shows loading without claiming the list is empty, and refreshes on request', () => {
    mocks.read = { isLoading: true, isFetching: true };
    const loading = renderCustomers();
    expect(screen.getByText('Loading customers…')).toBeInTheDocument();
    expect(screen.queryByText('No customers registered yet')).toBeNull();
    expect(screen.getByRole('button', { name: 'Refreshing customers…' })).toBeDisabled();
    loading.unmount();

    mocks.read = loaded([nomsa]);
    renderCustomers();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh customer list' }));
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it('never renders an ID number', () => {
    renderCustomers();
    expect(document.body.textContent).not.toMatch(/\d{13}/u);
  });
});
