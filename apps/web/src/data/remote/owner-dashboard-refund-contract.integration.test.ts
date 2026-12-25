import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  attentionEnvelopeSchema,
  attentionReasonCodeSchema,
  ownerActivityPageSchema,
  ownerAttentionPageSchema,
  ownerHomeSummarySchema,
  parseOwnerActivityItemsPage,
  parseOwnerAttentionItemsPage,
  REFUND_LIFECYCLE_KEYS,
  refundExecutionTasksSchema,
} from '@avyl/sync-contracts';
import {
  refundActivitySchema,
  refundAttentionSchema,
} from '@avyl/sync-contracts/owner-refund-compat';
import {
  localSupabaseEnvironment,
  requireLocalUrl,
} from '../../../../../scripts/local-supabase-env.mjs';

// DRIFT-T1 and DRIFT-T2 (design §12.1). Runs only through scripts/run-gated-vitest.mjs on the
// approved disposable stack; never against the working RCSS database or a hosted URL.
const integration = process.env.RUN_LOCAL_SUPABASE_INTEGRATION === '1' ? describe : describe.skip;

integration('Owner refund read-model contract on the disposable stack (DRIFT-T1, DRIFT-T2)', () => {
  // Resolved lazily: describe.skip still runs this body to collect tests.
  let resolved: { apiUrl: string; dbUrl: string; anon: string; service: string } | null = null;
  const target = () => {
    if (resolved) return resolved;
    const env =
      process.env.API_URL &&
      process.env.ANON_KEY &&
      process.env.SERVICE_ROLE_KEY &&
      process.env.DB_URL
        ? process.env
        : localSupabaseEnvironment();
    resolved = {
      apiUrl: requireLocalUrl(env.API_URL),
      dbUrl: String(env.DB_URL),
      anon: String(env.ANON_KEY),
      service: String(env.SERVICE_ROLE_KEY),
    };
    return resolved;
  };
  const sql = (statement: string) =>
    execFileSync(
      'psql',
      [target().dbUrl, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement],
      { encoding: 'utf8' },
    ).trim();
  const q = (value: string) => `'${value.replaceAll("'", "''")}'`;

  async function http(
    path: string,
    options: { token?: string; key?: string; method?: string; body?: unknown } = {},
  ) {
    const method = options.method ?? 'GET';
    const { apiUrl, anon } = target();
    const response = await fetch(`${apiUrl}${path}`, {
      method,
      headers: {
        apikey: options.key ?? anon,
        Authorization: `Bearer ${options.token ?? anon}`,
        'Content-Type': 'application/json',
        ...(method === 'GET' ? {} : { Prefer: 'return=representation' }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    return { status: response.status, body: (await response.json().catch(() => null)) as unknown };
  }
  const admin = (path: string, method: string, body: unknown) =>
    http(path, { token: target().service, key: target().service, method, body });
  type Actor = { id: string; token: string; membershipId: string; device: string };
  async function user(label: string): Promise<Omit<Actor, 'membershipId' | 'device'>> {
    const email = `drift-${label}-${randomUUID()}@example.test`;
    const password = `Drift-${randomUUID()}-Aa9!`;
    const made = await admin('/auth/v1/admin/users', 'POST', {
      email,
      password,
      email_confirm: true,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const login = await http('/auth/v1/token?grant_type=password', {
      method: 'POST',
      body: { email, password },
    });
    expect(login.status).toBe(200);
    return {
      id: (made.body as { id: string }).id,
      token: (login.body as { access_token: string }).access_token,
    };
  }
  async function rpc(token: string, name: string, args: Record<string, unknown>) {
    const result = await http(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
    expect(result.status, JSON.stringify({ name, body: result.body })).toBe(200);
    return (Array.isArray(result.body) ? result.body[0] : result.body) as {
      code: string;
      state: string;
      metadata: { entity_refs?: { type: string; id: string }[] };
    };
  }
  const entity = (result: Awaited<ReturnType<typeof rpc>>, type: string) => {
    const id = result.metadata.entity_refs?.find((ref) => ref.type === type)?.id;
    expect(id, JSON.stringify(result)).toBeTruthy();
    return id!;
  };

  it('DRIFT-T1: every real refund lifecycle state parses with the strict client schemas and zero fallback items', async () => {
    const shopId = randomUUID();
    const sessionId = randomUUID();
    const nonce = randomUUID();
    expect(
      (await admin('/rest/v1/shops', 'POST', { id: shopId, name: `Drift ${nonce}` })).status,
    ).toBe(201);
    const actors: Record<'owner' | 'owner2' | 'worker', Actor> = {} as never;
    for (const [label, role] of [
      ['owner', 'owner'],
      ['owner2', 'owner'],
      ['worker', 'worker'],
    ] as const) {
      const made = await user(label);
      expect(
        (
          await admin('/rest/v1/shop_memberships', 'POST', {
            shop_id: shopId,
            user_id: made.id,
            role,
          })
        ).status,
      ).toBe(201);
      actors[label] = { ...made, membershipId: '', device: randomUUID() };
    }
    const { owner, owner2, worker } = actors;
    await rpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
    await rpc(owner.token, 'record_opening_cash_float', {
      p_shop_id: shopId,
      p_float_id: randomUUID(),
      p_amount_cents: '50000',
      p_shop_session_id: sessionId,
    });
    await rpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
    for (const actor of [owner, owner2, worker]) {
      await rpc(actor.token, 'register_device_actor', {
        p_shop_id: shopId,
        p_device_id: actor.device,
      });
      actor.membershipId = sql(
        `select id from public.shop_memberships where shop_id=${q(shopId)}::uuid and user_id=${q(actor.id)}::uuid`,
      );
    }
    let sequence = 0;
    const envelope = (
      actor: Actor,
      operationType: string,
      payload: unknown,
      payloadVersion = 1,
    ) => ({
      envelopeVersion: 1,
      operationId: randomUUID(),
      operationType,
      payloadVersion,
      shopId,
      actorId: actor.id,
      actorMembershipId: actor.membershipId,
      deviceId: actor.device,
      localSequence: ++sequence,
      shopSessionId: sessionId,
      clientCreatedAt: new Date().toISOString(),
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload,
    });
    const productId = randomUUID();
    const priceId = randomUUID();
    await rpc(owner.token, 'create_product', {
      p_product_id: productId,
      p_shop_id: shopId,
      p_name: `Drift product ${nonce}`,
      p_kind: 'physical',
      p_unit_code: 'each',
      p_pricing_mode: 'fixed',
      p_price_id: priceId,
      p_price_cents: '1200',
    });
    expect(
      (
        await rpc(owner.token, 'inventory_opening_balance', {
          p_envelope: envelope(owner, 'inventory.opening_balance', {
            openingId: randomUUID(),
            lines: [{ lineId: randomUUID(), productId, quantityThousandths: '20000' }],
          }),
        })
      ).code,
    ).toBe('opening_recorded');

    const refundPolicy = await rpc(owner.token, 'owner_set_refund_policy_v2', {
      p_shop_id: shopId,
      p_return_window_days: 10,
      p_worker_per_refund_cents: '10000',
      p_worker_daily_cents: '20000',
      p_shop_daily_cents: '1000000000',
      p_allowed_reasons: ['customer_return'],
      p_allowed_conditions: ['returned_sellable'],
      p_require_return: false,
      p_allow_card_funded_cash: true,
      p_owner_approval_reasons: ['outside_policy'],
      p_blocked_reasons: ['fraud'],
      p_repeat_refund_threshold: 2,
      p_card_rules_confirmed: true,
    });
    expect(refundPolicy.code, JSON.stringify(refundPolicy)).toBe('refund_policy_saved');

    async function saleWithRefund(authorizer: Actor) {
      const saleId = randomUUID();
      const lineId = randomUUID();
      const sale = await rpc(owner.token, 'create_sale', {
        p_envelope: envelope(
          owner,
          'sale.create',
          {
            saleId,
            payments: [
              { paymentId: randomUUID(), method: 'cash', amountCents: '700' },
              {
                paymentId: randomUUID(),
                method: 'card',
                amountCents: '500',
                terminalApproved: true,
              },
            ],
            lines: [
              {
                lineId,
                productId,
                pricingMode: 'fixed',
                quantityThousandths: '1000',
                priceId,
                expectedLineTotalCents: '1200',
              },
            ],
          },
          2,
        ),
      });
      expect(sale.code).toBe('sale_recorded');
      const authorized = await rpc(authorizer.token, 'sale_refund_authorize', {
        p_envelope: envelope(authorizer, 'sale.refund.authorize', {
          saleId,
          expectedRevision: 0,
          lines: [
            {
              sourceType: 'sale_line',
              sourceLineId: lineId,
              reverseQuantityThousandths: '1000',
              returnDisposition: 'returned_sellable',
            },
          ],
          tenderInstruction: {
            cashReversalCents: '700',
            cardReversalCents: '500',
            creditReversalCents: '0',
          },
          reimbursementInstruction: { cashCents: '0', cardCents: '0' },
          stockEffectAck: 'defer_to_count',
          reasonCode: 'customer_return',
        }),
      });
      expect(authorized.code, JSON.stringify(authorized)).toBe('refund_authorized');
      return entity(authorized, 'refund_authorization');
    }
    const start = async (authorizationId: string) =>
      entity(
        await rpc(worker.token, 'sale_refund_attempt_start', {
          p_envelope: envelope(worker, 'sale.refund.attempt_start', {
            authorizationId,
            method: 'cash',
            expectedAmountCents: '1200',
          }),
        }),
        'refund_attempt',
      );
    const report = async (attemptId: string, outcome: 'executed' | 'not_executed' | 'uncertain') =>
      expect(
        (
          await rpc(worker.token, 'sale_refund_attempt_report', {
            p_envelope: envelope(worker, 'sale.refund.attempt_report', {
              attemptId,
              outcome,
              ...(outcome === 'executed' ? { externalReference: `drift-${randomUUID()}` } : {}),
            }),
          })
        ).code,
      ).toBe('refund_attempt_reported');

    // Authorised with legs, no attempt.
    await saleWithRefund(owner);
    // Executing with an unresolved attempt.
    await start(await saleWithRefund(owner));
    // An `uncertain` report (the attempt stays unresolved) and a `not_executed` report.
    await report(await start(await saleWithRefund(owner)), 'uncertain');
    await report(await start(await saleWithRefund(owner)), 'not_executed');
    // Executed, not finalised.
    const executed = await saleWithRefund(owner);
    await report(await start(executed), 'executed');
    // Completed.
    const completed = await saleWithRefund(owner);
    await report(await start(completed), 'executed');
    expect(
      (
        await rpc(worker.token, 'sale_refund_finalize', {
          p_envelope: envelope(worker, 'sale.refund.finalize', { authorizationId: completed }),
        })
      ).code,
    ).toBe('refund_completed');
    // Cancelled.
    const cancelled = await saleWithRefund(owner);
    expect(
      (
        await rpc(owner.token, 'sale_refund_cancel', {
          p_envelope: envelope(owner, 'sale.refund.cancel', {
            authorizationId: cancelled,
            reasonCode: 'drift_cancel',
          }),
        })
      ).code,
    ).toBe('refund_cancelled');
    // Authoriser revoked, untouched.
    await saleWithRefund(owner2);
    sql(
      `update public.shop_memberships set revoked_at=clock_timestamp() where id=${q(owner2.membershipId)}::uuid`,
    );

    // Read every page as the Owner and parse with the strict client schemas.
    const attentionItems: unknown[] = [];
    let cursor: unknown = null;
    let attentionTotals: { openParents: number } | null = null;
    for (let page = 0; page < 20; page += 1) {
      const raw = (
        await http('/rest/v1/rpc/owner_attention_page', {
          token: owner.token,
          method: 'POST',
          body: { p_shop_id: shopId, p_limit: 100, p_cursor: cursor },
        })
      ).body;
      const strict = ownerAttentionPageSchema.parse(raw);
      expect(
        parseOwnerAttentionItemsPage(raw).items.every((item) => item.kind === 'envelope'),
      ).toBe(true);
      if (attentionTotals) expect(strict.totals).toEqual(attentionTotals);
      attentionTotals = strict.totals;
      attentionItems.push(...strict.items);
      if (!strict.hasMore) break;
      cursor = strict.nextCursor;
    }
    expect(attentionItems.length).toBe(attentionTotals?.openParents);
    const refunds = attentionItems.filter(
      (item) => attentionEnvelopeSchema.parse(item).canonicalRef.kind === 'refund_authorization',
    );
    for (const item of refunds)
      expect(refundAttentionSchema.safeParse(item).success, JSON.stringify(item)).toBe(true);
    const reasons = new Set(
      refunds.map((item) => attentionEnvelopeSchema.parse(item).params.reasonCode),
    );
    expect([...reasons].sort()).toEqual([
      'refund_attempt_unresolved',
      'refund_authorizer_revoked',
      'refund_financial_finalization_pending',
    ]);

    const activity: unknown[] = [];
    cursor = null;
    for (let page = 0; page < 20; page += 1) {
      const raw = (
        await http('/rest/v1/rpc/owner_activity_page', {
          token: owner.token,
          method: 'POST',
          body: { p_shop_id: shopId, p_limit: 100, p_cursor: cursor },
        })
      ).body;
      const strict = ownerActivityPageSchema.parse(raw);
      expect(parseOwnerActivityItemsPage(raw).items.every((item) => item.kind === 'event')).toBe(
        true,
      );
      activity.push(...strict.items);
      if (!strict.hasMore) break;
      cursor = strict.nextCursor;
    }
    const refundEvents = activity.filter((event) =>
      String((event as { eventType: string }).eventType).startsWith('sale.refund.'),
    );
    for (const event of refundEvents)
      expect(refundActivitySchema.safeParse(event).success, JSON.stringify(event)).toBe(true);
    const eventKeys = new Set(
      refundEvents.map((event) => {
        const parsed = refundActivitySchema.parse(event);
        return parsed.eventType === 'sale.refund.attempt_reported'
          ? `${parsed.eventType}:${parsed.summaryCode}`
          : parsed.eventType;
      }),
    );
    for (const expected of [
      'sale.refund.authorized',
      'sale.refund.executing',
      'sale.refund.executed',
      'sale.refund.completed',
      'sale.refund.cancelled',
      'sale.refund.attempt_started',
      'sale.refund.attempt_reported:refund_attempt_executed',
      'sale.refund.attempt_reported:refund_attempt_not_executed',
      'sale.refund.attempt_reported:refund_attempt_uncertain',
    ])
      expect(eventKeys.has(expected), expected).toBe(true);

    const home = ownerHomeSummarySchema.parse(
      (
        await http('/rest/v1/rpc/owner_home_summary', {
          token: owner.token,
          method: 'POST',
          body: { p_shop_id: shopId },
        })
      ).body,
    );
    expect(Object.keys(home.refundLifecycle).sort()).toEqual([...REFUND_LIFECYCLE_KEYS].sort());
    expect(home.refundLifecycle.unresolvedAttempts).toBe(2);
    expect(home.refundLifecycle.executedNotCompleted).toBe(1);
    expect(home.refundLifecycle.revokedAuthorizerUntouched).toBe(1);

    const tasks = refundExecutionTasksSchema.parse(
      (
        await http('/rest/v1/rpc/refund_execution_tasks', {
          token: owner.token,
          method: 'POST',
          body: { p_shop_id: shopId },
        })
      ).body,
    );
    expect(tasks.tasks.length).toBeGreaterThan(0);
    expect(tasks.tasks.every((task) => !('authorizedBy' in task))).toBe(true);
  }, 180_000);

  it('DRIFT-T2: every literal the live Owner read models can emit is in the client enums', () => {
    const definition = (signature: string) =>
      sql(`select pg_get_functiondef(${q(signature)}::regprocedure)`);
    const checkDomain = (table: string, column: string) => {
      const definitions =
        sql(`select string_agg(pg_get_constraintdef(c.oid),' ') from pg_constraint c
        join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace
        where c.contype='c' and n.nspname||'.'||t.relname=${q(table)} and pg_get_constraintdef(c.oid) like ${q(`%${column}%`)}`);
      const list = definitions.match(
        new RegExp(`${column}\\s*=\\s*ANY\\s*\\(ARRAY\\[([^\\]]+)\\]`, 'u'),
      )?.[1];
      expect(list, `${table}.${column} CHECK domain`).toBeTruthy();
      return [...list!.matchAll(/'([^']+)'/gu)].map((match) => match[1]!);
    };
    // Reviewed non-literal emissions: each must resolve to a closed domain or the scan fails.
    const reviewedDynamic: Record<string, () => string[]> = {
      "'refund_attempt_'||x.outcome": () =>
        checkDomain('private.sale_refund_attempts', 'outcome').map(
          (value) => `refund_attempt_${value}`,
        ),
      // Sprint 11.5 closing prerequisites: the two missing-count codes tested by `?` in the same row.
      "missing.value#>>'{}'": () => ['cash_count_missing', 'stock_count_missing'],
    };
    function emitted(source: string, key: string) {
      const values = new Set<string>();
      const unresolved: string[] = [];
      for (const match of source.matchAll(new RegExp(`'${key}',\\s*`, 'gu'))) {
        const rest = source.slice(match.index! + match[0].length);
        const literal = rest.match(/^'([^']+)'(?!\s*\|\|)/u);
        if (literal) {
          values.add(literal[1]!);
          continue;
        }
        if (/^case\b/iu.test(rest)) {
          let depth = 0;
          let end = 0;
          for (const token of rest.matchAll(/\b(case|end)\b/giu)) {
            depth += token[1]!.toLowerCase() === 'case' ? 1 : -1;
            if (depth === 0) {
              end = token.index! + token[0].length;
              break;
            }
          }
          for (const branch of rest.slice(0, end).matchAll(/\b(?:then|else)\s+'([^']+)'/giu))
            values.add(branch[1]!);
          continue;
        }
        const expression = Object.keys(reviewedDynamic).find((candidate) =>
          rest.startsWith(candidate),
        );
        if (expression) for (const value of reviewedDynamic[expression]!()) values.add(value);
        else unresolved.push(rest.slice(0, 60));
      }
      return { values: [...values], unresolved };
    }
    const attention = definition('public.owner_attention_page(uuid,integer,jsonb)');
    const activityDefinition = definition('public.owner_activity_page(uuid,integer,jsonb)');
    const home = definition('public.owner_home_summary(uuid)');
    const shape = attentionEnvelopeSchema.shape;
    const allowed = {
      actionRoute: shape.actionRoute.options as readonly string[],
      kind: shape.canonicalRef.shape.kind.options as readonly string[],
      reasonCode: attentionReasonCodeSchema.options as readonly string[],
      titleCode: shape.titleCode.options as readonly string[],
      type: shape.type.options as readonly string[],
    };
    for (const key of Object.keys(allowed) as (keyof typeof allowed)[]) {
      const { values, unresolved } = emitted(attention, key);
      expect(unresolved, `unreviewed dynamic ${key} emissions`).toEqual([]);
      expect(values.length, key).toBeGreaterThan(0);
      for (const value of values) expect(allowed[key], `${key} ${value}`).toContain(value);
    }
    const activityKinds = ownerActivityPageSchema.shape.items.element.shape.canonicalRef.shape.kind
      .options as readonly string[];
    const { values: emittedActivityKinds, unresolved } = emitted(activityDefinition, 'kind');
    expect(unresolved).toEqual([]);
    for (const value of emittedActivityKinds)
      expect(activityKinds, `activity kind ${value}`).toContain(value);
    for (const key of REFUND_LIFECYCLE_KEYS) expect(home).toContain(`'${key}'`);
  });
});
