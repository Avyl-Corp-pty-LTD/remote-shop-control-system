import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { OwnerCreditCustomerRows } from './OwnerCreditCustomersPage';
import type { OwnerCreditSummary } from '@avyl/sync-contracts';

afterEach(cleanup);

describe('Owner Credit customer presentation privacy', () => {
  it('renders allowed summary fields and ignores forbidden runtime extras', () => {
    const rows = [
      {
        customerRef: 'abcdef123456',
        name: 'Privacy',
        surname: 'Sentinel',
        outstandingCents: '2500',
        overdueCents: '500',
        oldestOpenDueOn: '2026-10-01',
        banActive: false,
        banUntilExclusive: null,
        availableHeadroomCents: '1500',
        eligibilityReason: 'eligible' as const,
        phone: 'PHONE_SENTINEL',
        idNumber: 'ID_NUMBER_SENTINEL',
        idImage: 'ID_IMAGE_SENTINEL',
        predictiveScore: 'PREDICTIVE_SCORE_SENTINEL',
        limit: 'POLICY_LIMIT_SENTINEL',
      },
    ] as unknown as NonNullable<OwnerCreditSummary['customers']>;

    const { container } = render(<OwnerCreditCustomerRows customers={rows} />);
    expect(container).toHaveTextContent('Privacy Sentinel');
    // Label/value rows: each value sits beside its label.
    expect(container).toHaveTextContent(/Outstanding\s*R25\.00/u);
    expect(container).toHaveTextContent(/Overdue\s*R5\.00/u);
    expect(container).toHaveTextContent(/Oldest open due date\s*2026-10-01/u);
    expect(container).toHaveTextContent(/Available credit\s*R15\.00/u);
    expect(container).toHaveTextContent('Eligible for credit');
    for (const forbidden of [
      'PHONE_SENTINEL',
      'ID_NUMBER_SENTINEL',
      'ID_IMAGE_SENTINEL',
      'PREDICTIVE_SCORE_SENTINEL',
      'POLICY_LIMIT_SENTINEL',
    ])
      expect(container).not.toHaveTextContent(forbidden);
  });
});
