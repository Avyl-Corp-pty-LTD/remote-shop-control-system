import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkerCustomerRegistrationPage from './WorkerCustomerRegistrationPage';

const mocks = vi.hoisted(() => ({
  startupState: 'ONLINE_READY',
  registerWorkerCustomer: vi.fn(),
  searchWorkerCreditCustomers: vi.fn(),
  client: {},
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      userId: '20000000-0000-4000-8000-000000000001',
      shopId: '10000000-0000-4000-8000-000000000001',
      membershipId: '40000000-0000-4000-8000-000000000001',
      role: 'worker',
      deviceId: '50000000-0000-4000-8000-000000000001',
      shopName: 'Test Shop',
      verifiedAt: '2026-10-11T08:00:00.000Z',
      authGeneration: 1,
    },
    startupState: mocks.startupState,
  }),
}));

vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({ session: { state: 'active' }, stale: false, loading: false }),
}));

vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: mocks.client }),
}));

vi.mock('../../features/owner/worker-customer-registration-client', () => ({
  registerWorkerCustomer: (...args: unknown[]) => mocks.registerWorkerCustomer(...args),
}));

vi.mock('../../features/sales/credit-client', () => ({
  searchWorkerCreditCustomers: (...args: unknown[]) => mocks.searchWorkerCreditCustomers(...args),
}));

function mount() {
  return render(
    <MemoryRouter>
      <WorkerCustomerRegistrationPage />
    </MemoryRouter>,
  );
}

async function fillDetails(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/First name/u), 'Ada');
  await user.type(screen.getByLabelText(/Surname/u), 'Example');
  await user.type(screen.getByLabelText(/Mobile number/u), '0820000000');
  await user.type(screen.getByLabelText(/South African ID number/u), '8001015009087');
}

async function reviewDetails(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByLabelText(/physically inspected the customer/u));
  await user.click(screen.getByRole('button', { name: 'Review customer' }));
  expect(screen.getByRole('region', { name: 'Review customer registration' })).toBeInTheDocument();
}

describe('Worker customer registration', () => {
  beforeEach(() => {
    mocks.startupState = 'ONLINE_READY';
    mocks.registerWorkerCustomer.mockImplementation(
      (_client: unknown, input: { customerId: string }) => Promise.resolve(input.customerId),
    );
    mocks.searchWorkerCreditCustomers.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('uses one checkbox state for appearance, review, and the registration payload', async () => {
    const user = userEvent.setup();
    mount();
    await fillDetails(user);

    const checkbox = screen.getByRole('checkbox', { name: /physically inspected the customer/u });
    expect(checkbox).not.toBeChecked();
    expect(document.getElementById('worker-registration-id-help')).toHaveTextContent(
      "Confirm that you physically inspected the customer's ID before continuing.",
    );
    await user.click(screen.getByRole('button', { name: 'Review customer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Confirm that you physically inspected the customer's ID before continuing.",
    );
    expect(checkbox).toHaveAttribute('aria-invalid', 'true');
    expect(
      screen.queryByRole('region', { name: 'Review customer registration' }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByText('I physically inspected the customer’s ID'));
    expect(checkbox).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Review customer' }));
    expect(screen.getByText('Physically inspected')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit details' }));
    const editableCheckbox = screen.getByRole('checkbox', {
      name: /physically inspected the customer/u,
    });
    expect(editableCheckbox).toBeChecked();
    await user.click(editableCheckbox);
    expect(editableCheckbox).not.toBeChecked();
    expect(editableCheckbox).toHaveAttribute('aria-invalid', 'true');
  });

  it('confirms a server-acknowledged registration and offers the next actions', async () => {
    const user = userEvent.setup();
    mount();
    await fillDetails(user);
    await reviewDetails(user);
    await user.click(screen.getByRole('button', { name: 'Confirm and register' }));
    await waitFor(() => expect(mocks.registerWorkerCustomer).toHaveBeenCalledTimes(1));
    expect(mocks.registerWorkerCustomer.mock.calls[0]?.[1]).toMatchObject({
      identityInspected: true,
      name: 'Ada',
      surname: 'Example',
      phone: '0820000000',
    });
    expect(await screen.findByRole('heading', { name: 'Customer registered' })).toBeInTheDocument();
    expect(screen.getByText('Credit not enabled. Spendable credit: R0.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Find customer' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Register another customer' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Return home' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/South African ID number/u)).not.toBeInTheDocument();
    mocks.searchWorkerCreditCustomers.mockResolvedValue([
      {
        customerId: mocks.registerWorkerCustomer.mock.calls[0]?.[1].customerId,
        name: 'Ada',
        surname: 'Example',
        phone: '+27820000000',
      },
    ]);
    await user.click(screen.getByRole('button', { name: 'Find customer' }));
    expect(await screen.findByText('Ada Example')).toBeInTheDocument();
  });

  it('preserves the expected duplicate rejection and routes to safe lookup', async () => {
    const user = userEvent.setup();
    mocks.registerWorkerCustomer.mockRejectedValueOnce(
      new Error('This customer is already registered. Search the customer list.'),
    );
    mount();
    await fillDetails(user);
    await reviewDetails(user);
    await user.click(screen.getByRole('button', { name: 'Confirm and register' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Customer already registered');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'This customer is already registered. Search the customer list.',
    );
    mocks.searchWorkerCreditCustomers.mockResolvedValue([
      {
        customerId: '81000000-0000-4000-8000-000000000001',
        name: 'Ada',
        surname: 'Example',
        phone: '+27820000000',
      },
    ]);
    await user.click(screen.getByRole('button', { name: 'Find customer' }));
    expect(screen.getByRole('heading', { name: 'Find a customer' })).toBeInTheDocument();
    expect(screen.getByRole('searchbox')).toHaveValue('Ada Example');
    expect(await screen.findByText('Ada Example')).toBeInTheDocument();
  });

  it('blocks review while offline and keeps the registration lookup separate', () => {
    mocks.startupState = 'OFFLINE_READY';
    mount();
    expect(
      screen.getByText('Customer registration requires an internet connection.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review customer' })).toBeDisabled();
    expect(screen.queryByRole('heading', { name: 'Find a customer' })).not.toBeInTheDocument();
  });

  it('rejects an invalid South African ID before review and identifies the field issue', async () => {
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText(/First name/u), 'Synthetic');
    await user.type(screen.getByLabelText(/Surname/u), 'Customer');
    await user.type(screen.getByLabelText(/Mobile number/u), '0820000000');
    await user.type(screen.getByLabelText(/South African ID number/u), '8001015009088');
    await user.click(screen.getByLabelText(/physically inspected the customer/u));
    await user.click(screen.getByRole('button', { name: 'Review customer' }));
    expect(
      screen.queryByRole('region', { name: 'Review customer registration' }),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText(/South African ID number/u)).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByLabelText(/South African ID number/u)).toHaveAccessibleDescription(
      'Check the ID number; its check digit does not match.',
    );
    expect(mocks.registerWorkerCustomer).not.toHaveBeenCalled();
  });

  it('turns a canonical identity rejection into an actionable ID field error', async () => {
    const user = userEvent.setup();
    mocks.registerWorkerCustomer.mockRejectedValueOnce(
      new Error(
        'This ID number could not be verified. Check the digits, date and check digit, then try again.',
      ),
    );
    mount();
    await fillDetails(user);
    await reviewDetails(user);
    await user.click(screen.getByRole('button', { name: 'Confirm and register' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Check South African ID');
    expect(screen.getByLabelText(/South African ID number/u)).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByLabelText(/South African ID number/u)).toHaveAccessibleDescription(
      'This ID number could not be verified. Check the digits, date and check digit, then try again.',
    );
    expect(
      screen.queryByRole('region', { name: 'Review customer registration' }),
    ).not.toBeInTheDocument();
  });

  it('shows an actionable Worker permission denial without losing registration details', async () => {
    const user = userEvent.setup();
    mocks.registerWorkerCustomer.mockRejectedValueOnce(
      new Error('Your Worker access could not be verified. Refresh your sign-in and try again.'),
    );
    mount();
    await fillDetails(user);
    await reviewDetails(user);
    await user.click(screen.getByRole('button', { name: 'Confirm and register' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Worker access could not be verified/u,
    );
    await user.click(screen.getByRole('button', { name: 'Edit details' }));
    expect(screen.getByLabelText(/South African ID number/u)).toHaveValue('8001015009087');
  });

  it('shows network failure, retains details, and reuses the same customer identity on retry', async () => {
    const user = userEvent.setup();
    mocks.registerWorkerCustomer
      .mockRejectedValueOnce(
        new Error(
          'The server did not confirm registration. Your details are still here. Search for this customer before retrying.',
        ),
      )
      .mockImplementationOnce((_client: unknown, input: { customerId: string }) =>
        Promise.resolve(input.customerId),
      );
    mount();
    await fillDetails(user);
    await reviewDetails(user);
    await user.click(screen.getByRole('button', { name: 'Confirm and register' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/server did not confirm/u);
    expect(
      screen.getByRole('region', { name: 'Review customer registration' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit details' }));
    expect(screen.getByLabelText(/South African ID number/u)).toHaveValue('8001015009087');
    expect(
      screen.getByRole('checkbox', { name: /physically inspected the customer/u }),
    ).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Review customer' }));
    await user.click(screen.getByRole('button', { name: 'Confirm and register' }));
    await waitFor(() => expect(mocks.registerWorkerCustomer).toHaveBeenCalledTimes(2));
    const firstId = mocks.registerWorkerCustomer.mock.calls[0]?.[1].customerId;
    expect(mocks.registerWorkerCustomer.mock.calls[1]?.[1].customerId).toBe(firstId);
    expect(await screen.findByRole('heading', { name: 'Customer registered' })).toBeInTheDocument();
  });

  it('locks the confirm action while a registration result is pending', async () => {
    const user = userEvent.setup();
    let resolveRegistration: ((value: string) => void) | undefined;
    mocks.registerWorkerCustomer.mockImplementationOnce(
      (_client: unknown, input: { customerId: string }) =>
        new Promise<string>((resolve) => {
          resolveRegistration = () => resolve(input.customerId);
        }),
    );
    mount();
    await fillDetails(user);
    await reviewDetails(user);
    const confirm = screen.getByRole('button', { name: 'Confirm and register' });
    await user.click(confirm);
    expect(confirm).toBeDisabled();
    await user.click(confirm);
    expect(mocks.registerWorkerCustomer).toHaveBeenCalledTimes(1);
    resolveRegistration?.('confirmed');
    expect(await screen.findByRole('heading', { name: 'Customer registered' })).toBeInTheDocument();
  });

  it('shows a possible phone match before review without weakening server duplicate checks', async () => {
    const user = userEvent.setup();
    mocks.searchWorkerCreditCustomers.mockResolvedValue([
      {
        customerId: '81000000-0000-4000-8000-000000000001',
        name: 'Existing',
        surname: 'Customer',
        phone: '+27820000000',
      },
    ]);
    mount();
    await user.type(screen.getByLabelText(/First name/u), 'New');
    await user.type(screen.getByLabelText(/Surname/u), 'Person');
    await user.type(screen.getByLabelText(/Mobile number/u), '0820000000');
    expect(await screen.findByText('Possible existing customer')).toBeInTheDocument();
    expect(screen.getByText(/Existing Customer has a matching phone number/u)).toBeInTheDocument();
    expect(mocks.registerWorkerCustomer).not.toHaveBeenCalled();
  });
});
