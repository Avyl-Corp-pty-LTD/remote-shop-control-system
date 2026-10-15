import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'vitest';
import {
  expenseNoteProblem,
  isOfflineEligibleOperation,
  normalizeExpenseNote,
  WORKER_EXPENSE_CATEGORIES,
} from '@avyl/sync-contracts';
import {
  localSupabaseEnvironment,
  requireLocalUrl,
} from '../../../../scripts/local-supabase-env.mjs';

/**
 * Policy parity: the SAME cases run through the REAL SQL authority
 * (`public.expense_record` -> private.expense_worker_violation and the kernel)
 * and the REAL TypeScript guard (`isOfflineEligibleOperation`). The fixture
 * supplies the cases and the frozen expected outcome; neither implementation is
 * derived from it. Opt-in: RUN_LOCAL_SUPABASE_INTEGRATION=1 against local Supabase.
 */
interface Matrix {
  readonly dimensions: {
    readonly category: readonly string[];
    readonly role: readonly ('worker' | 'owner')[];
    readonly version: readonly (1 | 2)[];
    readonly source: readonly ('till_cash' | 'non_till')[];
    readonly purchaseId: readonly ('absent' | 'present')[];
    readonly deps: readonly ('empty' | 'non_empty')[];
  };
  readonly descriptions: Record<'worker' | 'owner', Record<string, string>>;
  readonly rules: readonly { readonly when: Record<string, unknown>; readonly outcome: string }[];
}
const matrix = JSON.parse(
  readFileSync(
    resolve(process.cwd(), 'supabase/tests/fixtures/expense-policy-matrix.json'),
    'utf8',
  ),
) as Matrix;

function expectedOutcome(cell: Record<string, unknown>): string {
  const rule = matrix.rules.find((candidate) =>
    Object.entries(candidate.when).every(([key, value]) => cell[key] === value),
  );
  assert.ok(rule, `a rule matches ${JSON.stringify(cell)}`);
  return rule.outcome;
}

const integration = process.env.RUN_LOCAL_SUPABASE_INTEGRATION === '1' ? describe : describe.skip;
integration('expense policy parity: real SQL vs real TypeScript', () => {
  it('agrees on every case of the seven-category matrix and on the note guard', async () => {
    const env =
      process.env.API_URL && process.env.ANON_KEY && process.env.SERVICE_ROLE_KEY
        ? process.env
        : localSupabaseEnvironment();
    const url = requireLocalUrl(env.API_URL);
    const anon = env.ANON_KEY!;
    const service = env.SERVICE_ROLE_KEY!;
    async function http(
      path: string,
      options: { token?: string; key?: string; method?: string; body?: unknown } = {},
    ) {
      const method = options.method ?? 'GET';
      const response = await fetch(`${url}${path}`, {
        method,
        headers: {
          apikey: options.key ?? anon,
          Authorization: `Bearer ${options.token ?? anon}`,
          'Content-Type': 'application/json',
          ...(method === 'GET' ? {} : { Prefer: 'return=representation' }),
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
      const raw = await response.text();
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        data = null;
      }
      return { response, data, raw };
    }
    const admin = (path: string, method: string, body: unknown) =>
      http(path, { token: service, key: service, method, body });
    async function makeUser(label: string) {
      const email = `parity-${label}-${randomUUID()}@example.test`;
      const password = `Parity-${randomUUID()}-Aa9!`;
      const made = await admin('/auth/v1/admin/users', 'POST', {
        email,
        password,
        email_confirm: true,
      });
      assert.equal(made.response.status, 200, made.raw);
      const login = await http('/auth/v1/token?grant_type=password', {
        method: 'POST',
        body: { email, password },
      });
      assert.equal(login.response.status, 200, login.raw);
      return {
        id: (made.data as { id: string }).id,
        token: (login.data as { access_token: string }).access_token,
      };
    }
    async function rpc<T>(token: string, name: string, args: Record<string, unknown>): Promise<T> {
      const result = await http(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
      assert.equal(result.response.status, 200, `${name}: ${result.raw}`);
      return (Array.isArray(result.data) ? result.data[0] : result.data) as T;
    }

    const owner = await makeUser('owner');
    const worker = await makeUser('worker');
    const shopId = randomUUID();
    assert.equal(
      (await admin('/rest/v1/shops', 'POST', { id: shopId, name: `Parity ${shopId}` })).response
        .status,
      201,
    );
    const memberships = new Map<string, string>();
    for (const [user, role] of [
      [owner, 'owner'],
      [worker, 'worker'],
    ] as const) {
      const made = await admin('/rest/v1/shop_memberships', 'POST', {
        shop_id: shopId,
        user_id: user.id,
        role,
      });
      assert.equal(made.response.status, 201, made.raw);
      memberships.set(user.id, (made.data as { id: string }[])[0]!.id);
    }
    const sessionId = randomUUID();
    await rpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
    await rpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
    const deviceId = randomUUID();
    let sequence = 0;
    const envelopeFor = (
      user: { id: string },
      operationType: string,
      payloadVersion: number,
      payload: unknown,
      dependencyIds: string[] = [],
    ) => ({
      envelopeVersion: 1,
      operationId: randomUUID(),
      operationType,
      payloadVersion,
      shopId,
      actorId: user.id,
      deviceId,
      localSequence: ++sequence,
      shopSessionId: sessionId,
      clientCreatedAt: new Date().toISOString(),
      timezone: 'Africa/Johannesburg',
      dependencyIds,
      payload,
      actorMembershipId: memberships.get(user.id),
    });

    // Real purchases for Owner v1 cases that carry a purchaseId.
    const supplierId = randomUUID();
    await rpc(owner.token, 'create_supplier', {
      p_supplier_id: supplierId,
      p_shop_id: shopId,
      p_name: 'Parity supplier',
    });
    const productId = randomUUID();
    await rpc(owner.token, 'create_product', {
      p_product_id: productId,
      p_shop_id: shopId,
      p_name: 'Parity item',
      p_kind: 'physical',
      p_unit_code: 'each',
      p_pricing_mode: 'fixed',
      p_price_id: randomUUID(),
      p_price_cents: 100,
    });
    async function purchase(): Promise<string> {
      const purchaseId = randomUUID();
      const result = await rpc<{ code: string }>(owner.token, 'purchase_record', {
        p_envelope: envelopeFor(owner, 'purchase.record', 1, {
          purchaseId,
          supplierId,
          purchaseDate: new Date().toISOString().slice(0, 10),
          lines: [
            { lineId: randomUUID(), productId, quantityThousandths: '1000', lineCostCents: '100' },
          ],
        }),
      });
      assert.equal(result.code, 'purchase_recorded');
      return purchaseId;
    }
    const sharedPurchase = await purchase();

    // The canonical category universe is the live table; the matrix covers every code.
    const table = await http('/rest/v1/expense_categories?select=code', { token: worker.token });
    assert.equal(table.response.status, 200, table.raw);
    const tableCodes = (table.data as { code: string }[]).map((row) => row.code).sort();
    assert.deepEqual(
      tableCodes,
      matrix.dimensions.category.filter((code) => code !== 'mystery').sort(),
      'the matrix covers the seven canonical categories plus one unknown',
    );
    assert.ok(
      WORKER_EXPENSE_CATEGORIES.every((category) => tableCodes.includes(category.code)),
      'the TypeScript Worker categories are a subset of the live table',
    );

    const workerAccepted = new Set<string>();
    let cases = 0;
    for (const category of matrix.dimensions.category)
      for (const role of matrix.dimensions.role)
        for (const version of matrix.dimensions.version)
          for (const source of matrix.dimensions.source)
            for (const purchaseIdState of matrix.dimensions.purchaseId)
              for (const deps of matrix.dimensions.deps) {
                const cell = { category, role, version, source, purchaseId: purchaseIdState, deps };
                const user = role === 'worker' ? worker : owner;
                const payload: Record<string, unknown> = {
                  expenseId: randomUUID(),
                  categoryCode: category,
                  description: matrix.descriptions[role][category],
                  amountCents: '500',
                  paymentSource: source,
                };
                if (purchaseIdState === 'present')
                  payload.purchaseId =
                    version === 1 && role === 'owner' && category === 'purchase_payment'
                      ? await purchase()
                      : sharedPurchase;
                const dependencyIds = deps === 'non_empty' ? [randomUUID()] : [];
                const server = await rpc<{ state: string; code: string }>(
                  user.token,
                  'expense_record',
                  {
                    p_envelope: envelopeFor(
                      user,
                      'expense.record',
                      version,
                      payload,
                      dependencyIds,
                    ),
                  },
                );
                const actual = `${server.state}/${server.code}`;
                const expected = expectedOutcome(cell);
                assert.equal(actual, expected, `SQL outcome for ${JSON.stringify(cell)}`);
                const clientEligible = isOfflineEligibleOperation({
                  operationType: 'expense.record',
                  payloadVersion: version,
                  payload,
                  dependencyIds,
                  role,
                });
                assert.equal(
                  clientEligible,
                  version === 2 && expected === 'accepted/expense_recorded',
                  `TypeScript guard for ${JSON.stringify(cell)} must agree with the server`,
                );
                if (role === 'worker' && version === 2 && actual === 'accepted/expense_recorded')
                  workerAccepted.add(category);
                cases++;
              }
    assert.equal(cases, 8 * 2 * 2 * 2 * 2 * 2);
    // The categories a Worker can actually record on the server equal the TS list.
    assert.deepEqual(
      [...workerAccepted].sort(),
      WORKER_EXPENSE_CATEGORIES.map((category) => category.code).sort(),
      'server-accepted Worker categories equal the TypeScript mirror',
    );

    // Note guard parity: real RPC vs the TypeScript guard for the same Other notes.
    const ch = (code: number) => String.fromCodePoint(code);
    const notes = [
      'Bread',
      'x'.repeat(60),
      'x'.repeat(61),
      `Bread${ch(7)}`,
      `Bread${ch(0x7f)}`,
      `Bread${ch(0x200b)}`,
      `80${ch(0x200d)}01015009087`,
      `Bread${ch(0xfeff)}`,
      `${ch(0xad)}Bread`,
      '8001015009087',
      '123456789012',
      'Phone 07212345678',
      '800101 5009 087',
      `800101${ch(0xa0)}5009${ch(0xa0)}087`,
      '800101-5009-087',
      `800101${ch(0x2010)}5009${ch(0x2010)}087`,
      `800101${ch(0x2013)}5009${ch(0x2013)}087`,
      '80.01.01/5009_087',
      '800101--5009--087',
      '8-0-0-1-0-1-5-0-0-9-0-8-7',
      `  Bread${ch(0x2003)}and${ch(0xa0)}milk  `,
    ];
    for (const rawNote of notes) {
      const normalized = normalizeExpenseNote(rawNote);
      const payload = {
        expenseId: randomUUID(),
        categoryCode: 'other',
        description: `Other: ${normalized}`,
        amountCents: '100',
        paymentSource: 'till_cash',
      };
      const server = await rpc<{ code: string }>(worker.token, 'expense_record', {
        p_envelope: envelopeFor(worker, 'expense.record', 2, payload),
      });
      const serverAccepts = server.code === 'expense_recorded';
      const tsAccepts =
        expenseNoteProblem(rawNote) === null &&
        isOfflineEligibleOperation({
          operationType: 'expense.record',
          payloadVersion: 2,
          payload,
          dependencyIds: [],
          role: 'worker',
        });
      assert.equal(
        serverAccepts,
        tsAccepts,
        `note ${JSON.stringify(rawNote)}: SQL=${server.code} TS=${tsAccepts}`,
      );
    }
  }, 300_000);
});
