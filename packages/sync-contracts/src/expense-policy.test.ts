import { describe, expect, it } from 'vitest';
import {
  containsControlOrFormatCharacter,
  expenseNoteProblem,
  isOfflineEligibleOperation,
  isWorkerExpenseCategory,
  membershipProvenanceMode,
  normalizeExpenseNote,
  WORKER_EXPENSE_CATEGORIES,
  workerExpenseCanonicalDescription,
  workerExpensePolicyViolation,
} from './index';

const ch = (code: number) => String.fromCodePoint(code);
const id = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c1';
const expense = (overrides: Record<string, unknown> = {}) => ({
  expenseId: id,
  categoryCode: 'supplies',
  description: 'Supplies',
  amountCents: '500',
  paymentSource: 'till_cash',
  ...overrides,
});

describe('Worker expense categories', () => {
  it('are exactly the five frozen Worker categories with frozen labels', () => {
    expect(WORKER_EXPENSE_CATEGORIES.map((category) => [category.code, category.label])).toEqual([
      ['purchase_transport', 'Transport'],
      ['supplies', 'Supplies'],
      ['repairs_maintenance', 'Repairs and maintenance'],
      ['utilities', 'Utilities'],
      ['other', 'Other'],
    ]);
  });

  it.each(['bank_charges', 'purchase_payment', 'mystery', '', null, undefined, 7])(
    'does not allow %s for a Worker',
    (code) => {
      expect(isWorkerExpenseCategory(code)).toBe(false);
    },
  );
});

describe('Worker expense note guard', () => {
  it('normalizes Unicode whitespace to single ASCII spaces', () => {
    expect(normalizeExpenseNote(`  Bread${ch(0xa0)}${ch(0x2003)}and \t milk \n`)).toBe(
      'Bread and milk',
    );
  });

  it.each([
    ['plain text', 'Bread', null],
    ['empty', '', 'empty'],
    ['whitespace only with NBSP and em space', `  ${ch(0xa0)}${ch(0x2003)}`, 'empty'],
    ['60 characters', 'a'.repeat(60), null],
    ['61 characters', 'a'.repeat(61), 'too_long'],
    ['a control character', `Bread${ch(7)}`, 'control_or_format'],
    ['DEL', `Bread${ch(0x7f)}`, 'control_or_format'],
    ['a zero-width space', `Bread${ch(0x200b)}`, 'control_or_format'],
    ['a zero-width joiner hidden in digits', `80${ch(0x200d)}01015009087`, 'control_or_format'],
    ['a byte-order mark', `Bread${ch(0xfeff)}`, 'control_or_format'],
    ['13 contiguous digits', '8001015009087', 'id_like_digits'],
    ['12 contiguous digits', '123456789012', null],
    ['an 11-digit phone number', 'Phone 07212345678', null],
    ['space separated digits', '800101 5009 087', 'id_like_digits'],
    ['NBSP separated digits', `800101${ch(0xa0)}5009${ch(0xa0)}087`, 'id_like_digits'],
    ['hyphen separated digits', '800101-5009-087', 'id_like_digits'],
    ['U+2010 separated digits', `800101${ch(0x2010)}5009${ch(0x2010)}087`, 'id_like_digits'],
    ['U+2013 separated digits', `800101${ch(0x2013)}5009${ch(0x2013)}087`, 'id_like_digits'],
    ['mixed separators', '80.01.01/5009_087', 'id_like_digits'],
    ['doubled separators', '800101--5009--087', 'id_like_digits'],
    ['finely grouped digits', '8-0-0-1-0-1-5-0-0-9-0-8-7', 'id_like_digits'],
  ])('%s', (_label, note, expected) => {
    expect(expenseNoteProblem(note)).toBe(expected);
  });

  it('keeps its enumerated control/format set equal to Unicode Cc plus Cf', () => {
    const unicode = /[\p{Cc}\p{Cf}]/u;
    const disagreements: string[] = [];
    for (let code = 0; code <= 0x10ffff; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      const character = String.fromCodePoint(code);
      if (unicode.test(character) !== containsControlOrFormatCharacter(character))
        disagreements.push(code.toString(16));
    }
    expect(disagreements).toEqual([]);
  });
});

describe('canonical Worker descriptions', () => {
  it.each([
    ['purchase_transport', undefined, 'Transport'],
    ['supplies', undefined, 'Supplies'],
    ['repairs_maintenance', undefined, 'Repairs and maintenance'],
    ['utilities', undefined, 'Utilities'],
    ['other', '  Bread   and milk ', 'Other: Bread and milk'],
  ] as const)('%s', (code, note, expected) => {
    expect(workerExpenseCanonicalDescription(code, note)).toBe(expected);
  });

  it('has no description for an Other without a valid note', () => {
    expect(workerExpenseCanonicalDescription('other')).toBeNull();
    expect(workerExpenseCanonicalDescription('other', '8001015009087')).toBeNull();
  });
});

describe('Worker policy violations (mirror of private.expense_worker_violation)', () => {
  const v = (categoryCode: string, description: string, paymentSource = 'till_cash') =>
    workerExpensePolicyViolation({ categoryCode, description, paymentSource });
  it('allows a canonical expense', () => {
    expect(v('supplies', 'Supplies')).toBeNull();
    expect(v('other', 'Other: Bread')).toBeNull();
  });
  it('rejects non_till as not_authorized', () => {
    expect(v('supplies', 'Supplies', 'non_till')).toEqual({
      state: 'REJECTED',
      code: 'not_authorized',
    });
    expect(v('bank_charges', 'x', 'non_till')).toEqual({
      state: 'REJECTED',
      code: 'not_authorized',
    });
  });
  it('treats bank_charges till_cash as Needs Attention not_authorized', () => {
    expect(v('bank_charges', 'Bank charges')).toEqual({
      state: 'NEEDS_ATTENTION',
      code: 'not_authorized',
    });
  });
  it.each([
    ['supplies', 'Cleaning supplies'],
    ['supplies', 'Supplies: extra'],
    ['other', 'Bread'],
    ['other', 'Other: '],
    ['other', 'Other: Bread  and'],
    ['other', 'Other: 8001015009087'],
  ])(
    'rejects the non-canonical description %s / %s as invalid_payload',
    (category, description) => {
      expect(v(category, description)).toEqual({ state: 'REJECTED', code: 'invalid_payload' });
    },
  );
});

describe('role-aware offline eligibility', () => {
  const eligible = (
    payload: unknown,
    extra: { role?: 'owner' | 'worker'; dependencyIds?: readonly string[] } = {},
  ) =>
    isOfflineEligibleOperation({
      operationType: 'expense.record',
      payloadVersion: 2,
      payload,
      ...extra,
    });
  it('queues a canonical Worker expense', () => {
    expect(eligible(expense(), { role: 'worker', dependencyIds: [] })).toBe(true);
  });
  it('refuses bank_charges, non_till and free text for a Worker only', () => {
    expect(eligible(expense({ categoryCode: 'bank_charges' }), { role: 'worker' })).toBe(false);
    expect(eligible(expense({ paymentSource: 'non_till' }), { role: 'worker' })).toBe(false);
    expect(eligible(expense({ description: 'Cleaning' }), { role: 'worker' })).toBe(false);
    expect(eligible(expense({ categoryCode: 'bank_charges' }), { role: 'owner' })).toBe(true);
    expect(eligible(expense({ paymentSource: 'non_till' }), { role: 'owner' })).toBe(true);
  });
  it('refuses any dependency for either role', () => {
    expect(eligible(expense(), { role: 'worker', dependencyIds: [id] })).toBe(false);
    expect(eligible(expense(), { role: 'owner', dependencyIds: [id] })).toBe(false);
  });
  it('never makes Worker or Owner v1 offline-eligible', () => {
    expect(
      isOfflineEligibleOperation({
        operationType: 'expense.record',
        payloadVersion: 1,
        payload: expense(),
        role: 'owner',
      }),
    ).toBe(false);
  });
  it('mirrors the server membership provenance registry', () => {
    expect(membershipProvenanceMode('expense.record', 2)).toBe('required');
    expect(membershipProvenanceMode('expense.record', 1)).toBe('checked_when_present');
    expect(membershipProvenanceMode('sale.create', 2)).toBe('unchecked');
    expect(membershipProvenanceMode('sale.create', 3)).toBe('unchecked');
  });
});
