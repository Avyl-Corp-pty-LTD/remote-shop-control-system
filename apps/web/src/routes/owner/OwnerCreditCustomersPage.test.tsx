import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';

type Read = {
  data?: unknown;
  isLoading?: boolean;
  isPending?: boolean;
  isError?: boolean;
  fetchStatus?: string;
};
const mocks = vi.hoisted(() => ({
  summary: {} as Read,
  pages: {} as Record<string, Read>,
  pageParams: [] as unknown[],
  refresh: vi.fn(),
}));

vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: (module: string, params: unknown) => {
    if (module === 'credit') return { ...mocks.summary, refresh: mocks.refresh };
    if (module === 'credit-customers-page-v1') {
      mocks.pageParams.push(params);
      const cursor = (params as { cursor: string | null }).cursor ?? 'first';
      return { ...(mocks.pages[cursor] ?? {}), refresh: mocks.refresh };
    }
    throw new Error(`unexpected read ${module}`);
  },
}));
vi.mock('./OwnerPages', () => ({
  OwnerCustomersSection: () => <p>Customer registration and credit decisions</p>,
}));

import OwnerCreditCustomersPage, {
  CreditOverviewSection,
  CreditPortfolioSection,
} from './OwnerCreditCustomersPage';
import { OwnerCustomersSection } from './OwnerPages';
import { creditCustomersSections, ownerDestinations, searchOwnerEntries } from './owner-navigation';

const available = {
  asOf: '2026-11-13T10:00:00.000Z',
  asOfDate: '2026-11-13',
  status: 'AVAILABLE',
  quality: 'GOOD',
  outstandingCents: '125050',
  customerCount: 3,
  overdueCents: '40000',
  overdueCustomers: 1,
  bannedCustomers: 1,
  repaymentsCurrentSessionCents: '15000',
  customersWithHeadroom: 2,
  recentCreditSales: [
    {
      saleId: '60000000-0000-4000-8000-000000000001',
      sessionId: '70000000-0000-4000-8000-000000000001',
      recordedAt: '2026-11-13T09:00:00.000Z',
      grossCents: '25000',
      creditCents: '20000',
    },
  ],
  customers: [],
};
const row = (n: number, overrides: Record<string, unknown> = {}) => ({
  customerRef: `customer-${n}`,
  name: `Customer ${n}`,
  surname: 'Test',
  outstandingCents: '1000',
  overdueCents: '0',
  oldestOpenDueOn: '2026-11-20',
  banActive: false,
  banUntilExclusive: null,
  availableHeadroomCents: '4000',
  eligibilityReason: 'eligible',
  ...overrides,
});
const page = (items: unknown[], nextCursor: string | null) => ({
  data: {
    contractVersion: 1,
    status: 'AVAILABLE',
    asOf: '2026-11-13T10:00:00.000Z',
    items,
    hasMore: nextCursor !== null,
    nextCursor,
  },
});

function Location() {
  const location = useLocation();
  return <p data-testid="location">{location.pathname}</p>;
}
function Back() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate(-1)}>
      Browser back
    </button>
  );
}
function renderWorkspace(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/owner/credit-customers" element={<OwnerCreditCustomersPage />}>
          <Route index element={<Navigate to="overview" replace />} />
          <Route path="overview" element={<CreditOverviewSection />} />
          <Route path="customers" element={<OwnerCustomersSection />} />
          <Route path="credit" element={<CreditPortfolioSection />} />
        </Route>
        <Route
          path="/owner/customers"
          element={<Navigate to="/owner/credit-customers/customers" replace />}
        />
        <Route
          path="/owner/credit"
          element={<Navigate to="/owner/credit-customers/credit" replace />}
        />
      </Routes>
      <Location />
      <Back />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.summary = { data: available };
  mocks.pages = { first: page([row(1)], null) };
  mocks.pageParams = [];
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Credit Customers navigation', () => {
  it('is one sidebar destination with the credit-card icon, replacing Customers and Credit', () => {
    const paths = ownerDestinations.map((destination) => destination.path);
    expect(paths).toContain('/owner/credit-customers');
    expect(paths).not.toContain('/owner/customers');
    expect(paths).not.toContain('/owner/credit');
    const destination = ownerDestinations.find((item) => item.path === '/owner/credit-customers');
    expect(destination?.label).toBe('Credit Customers');
    expect(destination?.icon.displayName ?? destination?.icon.name).toMatch(/CreditCard/u);
  });

  it('has Overview, Customers and Credit sections, and search reaches each part', () => {
    expect(creditCustomersSections.map(({ label, path }) => [label, path])).toEqual([
      ['Overview', '/owner/credit-customers/overview'],
      ['Customers', '/owner/credit-customers/customers'],
      ['Credit', '/owner/credit-customers/credit'],
    ]);
    expect(searchOwnerEntries('register customer')[0]?.path).toBe(
      '/owner/credit-customers/customers',
    );
    expect(searchOwnerEntries('overdue')[0]?.path).toBe('/owner/credit-customers/credit');
    expect(searchOwnerEntries('credit customers')[0]?.path).toBe('/owner/credit-customers');
  });

  it('opens on Overview and marks only the selected tab as current', () => {
    renderWorkspace('/owner/credit-customers');
    expect(screen.getByTestId('location')).toHaveTextContent('/owner/credit-customers/overview');
    const tabs = within(screen.getByRole('navigation', { name: 'Credit Customers sections' }));
    expect(tabs.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
    expect(tabs.getByRole('link', { name: 'Customers' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('heading', { level: 1, name: 'Credit Customers' })).toBeInTheDocument();
    expect(
      screen.getByText('Manage customer registration, credit access and outstanding balances.'),
    ).toBeInTheDocument();
  });

  it('renders only the selected section and keeps history working', () => {
    renderWorkspace('/owner/credit-customers/overview');
    const tabs = within(screen.getByRole('navigation', { name: 'Credit Customers sections' }));
    fireEvent.click(tabs.getByRole('link', { name: 'Customers' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/owner/credit-customers/customers');
    expect(screen.getByText('Customer registration and credit decisions')).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: 'Outstanding credit' })).toBeNull();
    fireEvent.click(tabs.getByRole('link', { name: 'Credit' }));
    expect(screen.getByRole('region', { name: 'Customers with outstanding credit' })).toBeVisible();
    expect(screen.queryByText('Customer registration and credit decisions')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/owner/credit-customers/customers');
  });

  it('keeps the intent of the old Customers and Credit links', () => {
    const customers = renderWorkspace('/owner/customers');
    expect(screen.getByTestId('location')).toHaveTextContent('/owner/credit-customers/customers');
    customers.unmount();
    renderWorkspace('/owner/credit');
    expect(screen.getByTestId('location')).toHaveTextContent('/owner/credit-customers/credit');
    expect(
      within(screen.getByRole('navigation', { name: 'Credit Customers sections' })).getByRole(
        'link',
        { name: 'Credit' },
      ),
    ).toHaveAttribute('aria-current', 'page');
  });
});

describe('Credit Customers → Overview', () => {
  it('shows the reader’s current position with quality and freshness', () => {
    renderWorkspace('/owner/credit-customers/overview');
    expect(screen.getByRole('article', { name: 'Outstanding credit' })).toHaveTextContent(
      'R1,250.50',
    );
    expect(screen.getByRole('article', { name: 'Overdue credit' })).toHaveTextContent('R400.00');
    expect(screen.getByRole('article', { name: 'Overdue credit' })).toHaveTextContent('1 customer');
    expect(screen.getByRole('article', { name: 'Customers owing money' })).toHaveTextContent('3');
    expect(screen.getByText('Data quality: Good')).toBeInTheDocument();
    expect(screen.getByText(/business date 2026-11-13/u)).toBeInTheDocument();
    const access = screen.getByRole('region', { name: 'Credit access' });
    expect(access).toHaveTextContent(/Automatically restricted\s*1 customer/u);
    expect(access).toHaveTextContent('This is not an Owner suspension.');
    expect(access).toHaveTextContent(/Customers with available credit\s*2 customers/u);
    expect(screen.getByRole('region', { name: 'Repayments' })).toHaveTextContent(
      /Recorded in the current session\s*R150\.00/u,
    );
    expect(screen.getByRole('region', { name: 'Repayments' })).toHaveTextContent(
      'they are not sales',
    );
  });

  it('shows session repayments and headroom as unavailable instead of zero', () => {
    mocks.summary = {
      data: { ...available, repaymentsCurrentSessionCents: null, customersWithHeadroom: null },
    };
    renderWorkspace('/owner/credit-customers/overview');
    const repayments = screen.getByRole('region', { name: 'Repayments' });
    expect(repayments).toHaveTextContent('Unavailable');
    expect(repayments).toHaveTextContent('Unavailable when no shop session is open.');
    expect(repayments).not.toHaveTextContent('R0.00');
    expect(screen.getByRole('region', { name: 'Credit access' })).toHaveTextContent(
      /Customers with available credit\s*Unavailable/u,
    );
  });

  it('never shows R0.00 for a failed or unavailable reader, and offers a retry', () => {
    mocks.summary = { isError: true };
    const failed = renderWorkspace('/owner/credit-customers/overview');
    expect(screen.getByRole('alert')).toHaveTextContent('Credit information could not be loaded');
    expect(document.body).not.toHaveTextContent('R0.00');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(mocks.refresh).toHaveBeenCalledOnce();
    failed.unmount();

    mocks.summary = {
      data: {
        ...available,
        status: 'UNAVAILABLE',
        asOfDate: null,
        outstandingCents: null,
        customerCount: null,
        overdueCents: null,
        overdueCustomers: null,
        bannedCustomers: null,
        customers: null,
      },
    };
    renderWorkspace('/owner/credit-customers/overview');
    expect(screen.getByRole('alert')).toHaveTextContent('Credit information unavailable');
    expect(screen.queryByRole('article', { name: 'Outstanding credit' })).toBeNull();
  });

  it('shows loading and offline without amounts', () => {
    mocks.summary = { isLoading: true, isPending: true, fetchStatus: 'fetching' };
    const loading = renderWorkspace('/owner/credit-customers/overview');
    expect(screen.getByText('Loading credit position…')).toBeInTheDocument();
    loading.unmount();
    mocks.summary = { isPending: true, fetchStatus: 'paused' };
    renderWorkspace('/owner/credit-customers/overview');
    expect(screen.getByRole('heading', { name: 'You are offline' })).toBeVisible();
    expect(document.body).not.toHaveTextContent('R0.00');
  });

  it('points to Customers and Credit without offering credit actions itself', () => {
    renderWorkspace('/owner/credit-customers/overview');
    const next = screen.getByRole('navigation', { name: 'Go to' });
    expect(
      within(next)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual(['/owner/credit-customers/customers', '/owner/credit-customers/credit']);
    expect(screen.queryByRole('button', { name: /Approve|Suspend|Record/u })).toBeNull();
  });
});

describe('Credit Customers → Credit', () => {
  it('lists who owes money with overdue, restriction and eligibility shown in words', () => {
    mocks.pages = {
      first: page(
        [
          row(1),
          row(2, {
            overdueCents: '2500',
            oldestOpenDueOn: '2026-11-01',
            banActive: true,
            banUntilExclusive: '2026-12-01',
            availableHeadroomCents: '0',
            eligibilityReason: 'banned',
          }),
        ],
        null,
      ),
    };
    renderWorkspace('/owner/credit-customers/credit');
    const owing = screen.getByRole('region', { name: 'Customers with outstanding credit' });
    const overdue = within(owing).getByRole('heading', { name: 'Customer 2 Test' }).closest('li')!;
    expect(overdue).toHaveAttribute('data-tone', 'bad');
    expect(overdue).toHaveTextContent('Overdue');
    expect(overdue).toHaveTextContent('Restricted until 2026-12-01');
    expect(overdue).toHaveTextContent('Credit restricted');
    expect(overdue).toHaveTextContent(/Overdue\s*R25\.00/u);
    expect(overdue).toHaveTextContent(/Oldest open due date\s*2026-11-01/u);
    const current = within(owing).getByRole('heading', { name: 'Customer 1 Test' }).closest('li')!;
    expect(current).not.toHaveAttribute('data-tone');
    expect(current).toHaveTextContent('Eligible for credit');
  });

  it('pages beyond 50 customers with the reader’s cursor, and back again', () => {
    mocks.pages = {
      first: page(
        Array.from({ length: 50 }, (_, index) => row(index + 1)),
        'a'.repeat(32),
      ),
      ['a'.repeat(32)]: page([row(51)], null),
    };
    renderWorkspace('/owner/credit-customers/credit');
    const owing = screen.getByRole('region', { name: 'Customers with outstanding credit' });
    expect(within(owing).getAllByRole('heading', { level: 3 })).toHaveLength(50);
    fireEvent.click(within(owing).getByRole('button', { name: 'Next customers' }));
    expect(mocks.pageParams.at(-1)).toEqual({ limit: 50, cursor: 'a'.repeat(32) });
    expect(within(owing).getByRole('heading', { name: 'Customer 51 Test' })).toBeVisible();
    expect(within(owing).getByText('Page 2')).toBeVisible();
    expect(within(owing).getByRole('button', { name: 'Next customers' })).toBeDisabled();
    fireEvent.click(within(owing).getByRole('button', { name: 'Previous page' }));
    expect(mocks.pageParams.at(-1)).toEqual({ limit: 50, cursor: null });
  });

  it('distinguishes nobody owing from a failed list', () => {
    mocks.pages = { first: page([], null) };
    const empty = renderWorkspace('/owner/credit-customers/credit');
    expect(
      screen.getByRole('heading', { name: 'No customers have an outstanding balance' }),
    ).toBeVisible();
    empty.unmount();
    mocks.pages = { first: { isError: true } };
    renderWorkspace('/owner/credit-customers/credit');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Outstanding balances could not be loaded');
    expect(alert).toHaveTextContent('This does not mean nobody owes money.');
    expect(screen.queryByText('No customers have an outstanding balance')).toBeNull();
  });

  it('warns when a refresh fails while older balances are still shown', () => {
    mocks.pages = { first: { ...page([row(1)], null), isError: true } };
    renderWorkspace('/owner/credit-customers/credit');
    const owing = screen.getByRole('region', { name: 'Customers with outstanding credit' });
    const alert = within(owing).getByRole('alert');
    expect(alert).toHaveTextContent('The latest update did not load; balances shown are as of');
    expect(within(owing).getByRole('heading', { name: 'Customer 1 Test' })).toBeVisible();
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it('lists recent credit sales with links to the sale, and points history to Reports', () => {
    renderWorkspace('/owner/credit-customers/credit');
    const recent = screen.getByRole('region', { name: 'Recent credit sales' });
    expect(recent).toHaveTextContent('R200.00 on credit');
    expect(recent).toHaveTextContent('sale total R250.00');
    expect(within(recent).getByRole('link', { name: 'Sale details' })).toHaveAttribute(
      'href',
      '/owner/reports/sale/60000000-0000-4000-8000-000000000001',
    );
    expect(within(recent).getByRole('link', { name: 'Reports' })).toHaveAttribute(
      'href',
      '/owner/reports',
    );
  });

  it('keeps the outstanding list available even when the summary fails', () => {
    mocks.summary = { isError: true };
    renderWorkspace('/owner/credit-customers/credit');
    expect(screen.getByRole('region', { name: 'Customers with outstanding credit' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Recent credit sales' })).toBeNull();
  });
});
