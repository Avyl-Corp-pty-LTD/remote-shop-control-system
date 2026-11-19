import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OwnerInventoryValuationV1 } from '@avyl/sync-contracts';
import {
  OwnerCostingWorkspace,
  type EmergencyCostItem,
  type EmergencyCostRead,
} from './OwnerCostingWorkspace';
import type { StockProductRow } from '../../features/inventory/inventory-client';
import {
  CLIENT_UNAVAILABLE,
  type CostingSetupState,
  type CostingStatus,
} from './ownerCostingSetupState';

afterEach(cleanup);

type Product = OwnerInventoryValuationV1['costProducts'][number];
const product = (over: Partial<Product> = {}): Product => ({
  productId: '10000000-0000-4000-8000-000000000001',
  name: 'Tea',
  unitCode: 'unit',
  unitMaxDecimals: 0,
  stockQuantity: '5',
  costCoverage: 'COMPLETE',
  costedQuantity: '5',
  knownCostShareNumeratorMilli: '1',
  knownCostShareDenominatorMilli: '1',
  unknownQuantity: '0',
  knownCostSubminor: '0',
  knownCostCents: '1000',
  averageKnownCostCents: '200',
  averageKnownCostSubminorNumerator: '1',
  averageKnownCostSubminorDenominator: '1',
  sellingPriceCents: '300',
  retailValueMilliCents: '1',
  retailValueCents: '1500',
  retailExclusionReason: null,
  integrityState: 'PASS',
  ...over,
});
const valuation = (over: Partial<OwnerInventoryValuationV1> = {}): OwnerInventoryValuationV1 => ({
  asOf: '2026-11-10T10:00:00Z',
  definitionVersion: 1,
  report: 'inventory_valuation',
  costingActivated: true,
  calculationContractVersion: 'luna.wac.bounded.v1',
  costValuationState: 'COMPLETE',
  knownCostValueCents: '1000',
  costCoverage: {
    completeProducts: 1,
    partialProducts: 0,
    unknownProducts: 0,
    stockedProductsWithPartialOrUnknownCost: 0,
  },
  costProducts: [product()],
  retailValuationState: 'COMPLETE',
  retailValueCents: '1500',
  retailExclusions: {
    totalExcludedProducts: 0,
    negativeStockProducts: 0,
    inactiveProducts: 0,
    notForSaleProducts: 0,
    unsupportedPricingProducts: 0,
    missingPriceProducts: 0,
  },
  retailProducts: [],
  integrity: { cost: 'PASS', retail: 'PASS' },
  rounding: {
    method: 'HALF_EVEN',
    costExactMinusRoundedSubminor: '0',
    retailExactMinusRoundedMilliCents: '0',
  },
  ...over,
});
const status = (over: Partial<CostingStatus> = {}): CostingStatus => ({
  state: 'ACTIVE',
  globalRelease: true,
  shopAuthorizationAvailable: true,
  positionCount: 1,
  missingDeclarations: 0,
  negativePositions: 0,
  unresolvedOperations: 0,
  checkpointReady: true,
  reconciliationPending: false,
  sessionConflict: false,
  lastRefusalCode: null,
  offlineCompleteness: 'OWNER_ATTESTATION_REQUIRED',
  ...over,
});
const setupOf = (
  s: CostingStatus | null,
  loadState: CostingSetupState['loadState'] = 'loaded',
): CostingSetupState => ({
  status: s,
  revisions: [],
  loadState,
  statusDiagnostic: loadState === 'failed' ? 'PGRST202' : null,
  declarationsState: 'loaded',
  declarationsDiagnostic: null,
  reload: vi.fn(async () => undefined),
});

const emergencyItem = (over: Partial<EmergencyCostItem> = {}): EmergencyCostItem => ({
  purchaseId: '40000000-0000-4000-8000-000000000001',
  purchaseLineId: '40000000-0000-4000-8000-000000000002',
  operationId: '40000000-0000-4000-8000-000000000003',
  supplierName: 'Corner Wholesale',
  productName: 'Bread',
  recordedAt: '2026-11-09T08:30:00Z',
  ...over,
});

function renderWorkspace(
  v: OwnerInventoryValuationV1 | undefined,
  s: CostingStatus | null,
  extra: {
    failed?: boolean;
    loading?: boolean;
    loadState?: CostingSetupState['loadState'];
    diagnostic?: string | null;
    emergency?: Partial<EmergencyCostRead>;
    setup?: Partial<CostingSetupState>;
    rows?: StockProductRow[];
  } = {},
) {
  const retry = vi.fn(async () => undefined);
  const retrySetup = vi.fn(async () => undefined);
  const retryEmergency = vi.fn(async () => undefined);
  render(
    <MemoryRouter>
      <OwnerCostingWorkspace
        valuation={{
          data: v,
          loading: extra.loading ?? false,
          failed: extra.failed ?? false,
          diagnostic: extra.diagnostic ?? null,
          retry,
        }}
        setup={{ ...setupOf(s, extra.loadState), ...extra.setup }}
        retrySetup={retrySetup}
        rows={extra.rows ?? []}
        emergency={{
          state: 'loaded',
          items: [],
          diagnostic: null,
          retry: retryEmergency,
          ...extra.emergency,
        }}
      >
        {null}
      </OwnerCostingWorkspace>
    </MemoryRouter>,
  );
  return { retry, retrySetup, retryEmergency };
}
const card = (name: string) =>
  within(screen.getByRole('list', { name: 'Costing summary' }))
    .getByText(name)
    .closest('li')!;

describe('Costing workspace — financial display', () => {
  it('shows fully known cost, potential sales and coverage', () => {
    renderWorkspace(valuation(), status());
    expect(card('Recorded cost of stock')).toHaveTextContent('R10.00');
    expect(card('Recorded cost of stock')).toHaveTextContent(
      'Cost is known for all recorded stock',
    );
    expect(card('Potential sales value')).toHaveTextContent('R15.00');
    expect(card('Potential sales value')).toHaveTextContent('Not profit or expected cash');
    expect(card('Products fully costed')).toHaveTextContent('1 of 1');
  });

  it('labels partial cost as known-cost stock only', () => {
    renderWorkspace(
      valuation({
        costValuationState: 'PARTIAL',
        knownCostValueCents: '190',
        costCoverage: {
          completeProducts: 0,
          partialProducts: 1,
          unknownProducts: 0,
          stockedProductsWithPartialOrUnknownCost: 1,
        },
        costProducts: [
          product({
            costCoverage: 'PARTIAL',
            knownCostCents: '190',
            unknownQuantity: '2',
            costedQuantity: '3',
          }),
        ],
      }),
      status(),
    );
    expect(card('Recorded cost of stock')).toHaveTextContent('R1.90');
    expect(card('Recorded cost of stock')).toHaveTextContent('Known-cost stock only');
    expect(card('Products fully costed')).toHaveTextContent(
      '0 fully costed · 1 partly costed · 0 unknown cost',
    );
    const attention = screen
      .getByRole('heading', { name: 'Products needing attention' })
      .closest('section')!;
    expect(attention).toHaveTextContent('Tea');
    expect(attention).toHaveTextContent('Part of this stock has unknown cost (2 unit)');
    expect(attention).toHaveTextContent('does not correct stock that already has unknown cost');
  });

  it('shows Not available (never R0.00) for unknown and not-activated cost', () => {
    renderWorkspace(
      valuation({
        costingActivated: false,
        costValuationState: 'NOT_ACTIVATED',
        knownCostValueCents: null,
        costProducts: [product({ costCoverage: 'UNKNOWN', knownCostCents: null })],
      }),
      status({ state: 'NOT_RELEASED' }),
    );
    expect(card('Recorded cost of stock')).toHaveTextContent('Not available');
    expect(card('Recorded cost of stock')).not.toHaveTextContent('R0');
    expect(card('Products fully costed')).toHaveTextContent('Not available');
    const row = screen.getByRole('row', { name: /Tea/ });
    expect(within(row).getByText('Not activated')).toBeInTheDocument();
    // The badge style follows the displayed state, not the raw UNKNOWN coverage.
    expect(within(row).getByText('Not activated')).toHaveClass('costing-badge-not_activated');
    expect(within(row).getByText('Not activated')).not.toHaveClass('costing-badge-unknown');
    expect(row).not.toHaveTextContent('R0');
  });

  it('distinguishes a genuine recorded zero from an unknown or null cost', () => {
    renderWorkspace(
      valuation({
        knownCostValueCents: '0',
        costProducts: [
          product({ knownCostCents: '0' }),
          product({
            productId: '10000000-0000-4000-8000-000000000002',
            name: 'Mystery',
            costCoverage: 'UNKNOWN',
            knownCostCents: null,
          }),
        ],
      }),
      status(),
    );
    expect(card('Recorded cost of stock')).toHaveTextContent('R0.00');
    expect(
      within(screen.getByRole('row', { name: /Tea/ })).getAllByText('R0.00').length,
    ).toBeGreaterThan(0);
    expect(
      within(screen.getByRole('row', { name: /Mystery/ })).getAllByText('Unknown'),
    ).toHaveLength(2);
  });

  it('never turns a null amount into zero when the cost total is missing', () => {
    renderWorkspace(valuation({ knownCostValueCents: null }), status());
    expect(card('Recorded cost of stock')).toHaveTextContent('Unavailable');
    expect(card('Recorded cost of stock')).not.toHaveTextContent('R0');
  });

  it('flags missing prices and retail exclusions without implying full coverage', async () => {
    renderWorkspace(
      valuation({
        retailValuationState: 'PARTIAL',
        retailValueCents: '1500',
        retailExclusions: {
          totalExcludedProducts: 1,
          negativeStockProducts: 0,
          inactiveProducts: 0,
          notForSaleProducts: 0,
          unsupportedPricingProducts: 0,
          missingPriceProducts: 1,
        },
        costProducts: [
          product(),
          product({
            productId: '10000000-0000-4000-8000-000000000003',
            name: 'Unpriced',
            sellingPriceCents: null,
            retailValueCents: null,
            retailExclusionReason: 'MISSING_PRICE',
          }),
        ],
      }),
      status(),
    );
    expect(card('Potential sales value')).toHaveTextContent('1 product is not included');
    const row = screen.getByRole('row', { name: /Unpriced/ });
    expect(row).toHaveTextContent('No current selling price');
    expect(within(row).getByText('Not included')).toBeInTheDocument();
    expect(screen.getByText('Left out of potential sales value')).toBeInTheDocument();
    await userEvent.setup().click(within(row).getByRole('button', { name: /Details/ }));
    expect(screen.getByText(/Not included: No current selling price/)).toBeInTheDocument();
  });

  it('suppresses amounts on integrity errors', () => {
    renderWorkspace(
      valuation({
        costValuationState: 'INTEGRITY_ERROR',
        retailValuationState: 'INTEGRITY_ERROR',
        knownCostValueCents: '999',
        retailValueCents: '999',
        costProducts: [
          product({ costCoverage: 'INTEGRITY_ERROR', integrityState: 'INTEGRITY_ERROR' }),
        ],
      }),
      status(),
    );
    expect(card('Recorded cost of stock')).toHaveTextContent('Unavailable');
    expect(card('Potential sales value')).toHaveTextContent('Unavailable');
    expect(card('Products fully costed')).toHaveTextContent('Unavailable');
    expect(document.body).not.toHaveTextContent('R9.99');
  });

  it('expands product details with a keyboard-accessible control', async () => {
    renderWorkspace(valuation(), status());
    const button = screen.getByRole('button', { name: /Details for Tea/ });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    button.focus();
    await userEvent.setup().keyboard('{Enter}');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Known-cost quantity')).toBeInTheDocument();
    expect(screen.getByText('Average known unit cost')).toBeInTheDocument();
  });

  it('uses a table with column headers and row headers', () => {
    renderWorkspace(valuation(), status());
    for (const name of ['Product', 'On hand', 'Cost coverage', 'Known cost', 'Potential sales'])
      expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: /Tea/ })).toBeInTheDocument();
  });
});

describe('Costing workspace — resilience', () => {
  it('shows the empty state without inventing a valuation', () => {
    renderWorkspace(
      valuation({
        costValuationState: 'NO_STOCK',
        retailValuationState: 'NO_STOCK',
        knownCostValueCents: null,
        retailValueCents: null,
        costProducts: [],
        costCoverage: {
          completeProducts: 0,
          partialProducts: 0,
          unknownProducts: 0,
          stockedProductsWithPartialOrUnknownCost: 0,
        },
      }),
      status(),
    );
    expect(card('Recorded cost of stock')).toHaveTextContent('No stock');
    expect(screen.getByText(/No stocked products/)).toBeInTheDocument();
  });

  it('keeps the three card frames while loading, without amounts or alerts', () => {
    renderWorkspace(undefined, null, { loading: true, loadState: 'loading' });
    expect(screen.getByText('Checking costing status…')).toBeInTheDocument();
    const cards = screen.getByRole('list', { name: 'Costing summary' });
    expect(within(cards).getAllByRole('listitem')).toHaveLength(3);
    expect(within(cards).getAllByText('Loading…')).toHaveLength(3);
    expect(cards).not.toHaveTextContent(/R\d/);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Loading valuation…')).toBeInTheDocument();
  });

  it('hides all figures on valuation failure with one alert and one retry', async () => {
    const { retry, retrySetup } = renderWorkspace(valuation(), status(), { failed: true });
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('no amounts are shown');
    const cards = screen.getByRole('list', { name: 'Costing summary' });
    expect(within(cards).getAllByText('Unavailable')).toHaveLength(3);
    expect(document.body).not.toHaveTextContent('R10.00');
    expect(document.body).not.toHaveTextContent('R15.00');
    expect(document.body).not.toHaveTextContent(/R0\.00/);
    expect(
      screen.getByText(/Product values appear here once stock valuation loads/),
    ).toBeInTheDocument();
    expect(screen.getByText('Valuation not loaded')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry valuation' }));
    expect(retry).toHaveBeenCalledTimes(1);
    cleanup();
    const second = renderWorkspace(undefined, null, { loadState: 'failed' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry costing status' }));
    expect(second.retrySetup).toHaveBeenCalledTimes(1);
    expect(retrySetup).not.toHaveBeenCalled();
  });

  it('shows the valuation time reported by the reader only', () => {
    renderWorkspace(valuation(), status());
    expect(screen.getByText(/^Valuation as of /)).toBeInTheDocument();
    expect(screen.queryByText(/^Updated /)).toBeNull();
  });

  it('a status failure does not hide a successfully loaded valuation', () => {
    renderWorkspace(valuation(), null, { loadState: 'failed' });
    expect(
      screen.getByRole('heading', { name: 'Costing status could not be loaded' }),
    ).toBeInTheDocument();
    expect(card('Recorded cost of stock')).toHaveTextContent('R10.00');
    expect(card('Potential sales value')).toHaveTextContent('R15.00');
    expect(screen.getByRole('row', { name: /Tea/ })).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('a valuation failure does not hide the costing status', () => {
    renderWorkspace(undefined, status({ state: 'NOT_RELEASED' }), { failed: true });
    expect(
      screen.getByRole('heading', { name: 'Costing is not yet released' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('refreshes every costing reader from one control', async () => {
    const { retry, retrySetup, retryEmergency } = renderWorkspace(valuation(), status());
    await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retrySetup).toHaveBeenCalledTimes(1);
    expect(retryEmergency).toHaveBeenCalledTimes(1);
  });

  it('records each reader state and failure code for support in the advanced section', async () => {
    renderWorkspace(undefined, null, {
      failed: true,
      diagnostic: 'PGRST202',
      loadState: 'failed',
      emergency: { state: 'failed', items: null, diagnostic: '25006' },
    });
    await userEvent.setup().click(screen.getByText('Advanced financial information'));
    const list = screen.getByRole('heading', { name: 'Support diagnostics' }).nextElementSibling!;
    expect(list).toHaveTextContent('Costing status: failed (PGRST202)');
    expect(list).toHaveTextContent('Opening declarations: loaded');
    expect(list).toHaveTextContent('Stock valuation: failed (PGRST202)');
    expect(list).toHaveTextContent('Emergency cost check: failed (25006)');
  });
});

describe('Costing workspace — NOT_RELEASED presentation', () => {
  it('uses the approved copy and offers no activation or declaration control', () => {
    renderWorkspace(
      valuation({
        costingActivated: false,
        calculationContractVersion: null,
        costValuationState: 'NOT_ACTIVATED',
        knownCostValueCents: null,
        costProducts: [product({ costCoverage: 'UNKNOWN', knownCostCents: null })],
      }),
      status({ state: 'NOT_RELEASED', globalRelease: false }),
    );
    expect(
      screen.getByRole('heading', { name: 'Costing is not yet released' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Your shop can view potential sales value, but acquisition-cost valuation and activation are not available yet.',
      ),
    ).toBeInTheDocument();
    expect(card('Potential sales value')).toHaveTextContent('R15.00');
    expect(card('Recorded cost of stock')).toHaveTextContent('Not available');
    expect(card('Products fully costed')).toHaveTextContent('Not available');
    expect(screen.queryByRole('button', { name: /activate|declar|authori/i })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Costing workspace — emergency purchases without a recorded cost', () => {
  it('lists them under products needing attention with a link to Procurement', () => {
    renderWorkspace(valuation(), status(), {
      emergency: { state: 'loaded', items: [emergencyItem()] },
    });
    const attention = screen
      .getByRole('heading', { name: 'Products needing attention' })
      .closest('section')!;
    expect(
      within(attention).getByText('Emergency purchases recorded without a cost'),
    ).toBeInTheDocument();
    expect(attention).toHaveTextContent('Bread');
    expect(attention).toHaveTextContent('Corner Wholesale');
    expect(attention).toHaveTextContent('No acquisition cost was recorded');
    expect(
      within(attention).getByRole('link', { name: /View emergency purchases/ }),
    ).toHaveAttribute('href', '/owner/stock?view=procurement&procurement=emergency');
  });

  it('adds no attention section when there are none', () => {
    renderWorkspace(valuation(), status(), { emergency: { state: 'loaded', items: [] } });
    expect(screen.queryByRole('heading', { name: 'Products needing attention' })).toBeNull();
  });

  it('a failed check shows one compact retry and leaves the rest of Costing usable', async () => {
    const { retryEmergency } = renderWorkspace(valuation(), status(), {
      emergency: { state: 'failed', items: null, diagnostic: '25006' },
    });
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Emergency purchases could not be checked for missing costs',
    );
    expect(card('Recorded cost of stock')).toHaveTextContent('R10.00');
    expect(screen.getByRole('row', { name: /Tea/ })).toBeInTheDocument();
    await userEvent
      .setup()
      .click(within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' }));
    expect(retryEmergency).toHaveBeenCalledTimes(1);
  });

  it('never presents unknown emergency cost as an amount', () => {
    renderWorkspace(valuation(), status(), {
      emergency: { state: 'loaded', items: [emergencyItem()] },
    });
    const attention = screen
      .getByRole('heading', { name: 'Products needing attention' })
      .closest('section')!;
    expect(attention).not.toHaveTextContent(/R\d/);
  });
});

describe('Costing workspace — status banner for all six states', () => {
  const cases: [CostingStatus['state'], string, Partial<CostingStatus>][] = [
    ['NOT_RELEASED', 'Costing is not yet released', { globalRelease: false }],
    ['PREPARING', 'Opening cost details need attention', { missingDeclarations: 2 }],
    ['BLOCKED', 'Costing setup needs attention', { unresolvedOperations: 1 }],
    [
      'AWAITING_AUTHORIZATION',
      'Costing is on hold for this shop',
      { shopAuthorizationAvailable: false },
    ],
    ['READY', 'Ready for final Owner review', {}],
    ['ACTIVE', 'Costing is active', {}],
  ];
  it.each(cases)('%s shows exactly one banner titled "%s"', (state, title, over) => {
    renderWorkspace(valuation(), status({ state, ...over }));
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
  });

  it('offers no authorization or activation control while awaiting AVYL', () => {
    renderWorkspace(valuation(), status({ state: 'AWAITING_AUTHORIZATION' }));
    expect(screen.queryByRole('button', { name: /activate|authori/i })).toBeNull();
  });

  it('points an Active shop to Procurement and never offers activation again', () => {
    renderWorkspace(valuation(), status({ state: 'ACTIVE' }));
    expect(screen.getByRole('link', { name: 'Go to Procurement' })).toHaveAttribute(
      'href',
      '/owner/stock?view=procurement',
    );
    expect(screen.queryByRole('button', { name: /activate/i })).toBeNull();
  });

  it('explains only blockers the server reported', () => {
    renderWorkspace(valuation(), status({ state: 'BLOCKED', unresolvedOperations: 3 }));
    expect(document.body).not.toHaveTextContent('negative stock');
  });
});

describe('Costing workspace — aggregate integrity gates row amounts', () => {
  it('shows no row cost amounts when the cost reader is unavailable or has an integrity error', async () => {
    for (const costValuationState of ['UNAVAILABLE', 'INTEGRITY_ERROR'] as const) {
      renderWorkspace(
        valuation({
          costValuationState,
          knownCostValueCents: null,
          costProducts: [product({ knownCostCents: '1000' })],
        }),
        status(),
      );
      const row = screen.getByRole('row', { name: /Tea/ });
      expect(row).not.toHaveTextContent('R10.00');
      expect(row).toHaveTextContent('Unavailable');
      await userEvent.setup().click(within(row).getByRole('button', { name: /details/i }));
      expect(document.body).not.toHaveTextContent('R2.00');
      expect(screen.getByText(/no cost amounts are shown/)).toBeInTheDocument();
      cleanup();
    }
  });

  it('shows no row potential-sales amounts when the retail reader is unavailable', () => {
    renderWorkspace(
      valuation({ retailValuationState: 'UNAVAILABLE', retailValueCents: null }),
      status(),
    );
    expect(screen.getByRole('row', { name: /Tea/ })).not.toHaveTextContent('R15.00');
  });
});

describe('Costing workspace — unverifiable setup state', () => {
  const stockedRow = {
    productId: '10000000-0000-4000-8000-000000000001',
    name: 'Tea',
    unitCode: 'unit',
    unitMaxDecimals: 0,
    expectedQuantityThousandths: '5000',
  } as unknown as StockProductRow;

  it('does not call declarations missing when the declarations reader failed', () => {
    renderWorkspace(valuation(), status({ state: 'PREPARING', missingDeclarations: 1 }), {
      rows: [stockedRow],
      setup: { declarationsState: 'failed', declarationsDiagnostic: 'PGRST202' },
    });
    expect(screen.queryByText(/Opening cost not declared yet/)).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Products needing attention' })).toBeNull();
  });

  it('still lists missing declarations once they are actually read', () => {
    renderWorkspace(valuation(), status({ state: 'PREPARING', missingDeclarations: 1 }), {
      rows: [stockedRow],
    });
    expect(screen.getByText(/Opening cost not declared yet/)).toBeInTheDocument();
  });

  it('explains a missing client without offering a retry that cannot work', () => {
    renderWorkspace(valuation(), null, {
      loadState: 'failed',
      setup: { statusDiagnostic: CLIENT_UNAVAILABLE },
    });
    expect(
      screen.getByRole('heading', { name: 'Costing status could not be loaded' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/not connected to its online service/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry costing status' })).toBeNull();
    expect(card('Potential sales value')).toHaveTextContent('R15.00');
  });
});
