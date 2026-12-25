import 'fake-indexeddb/auto';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import type { OutboxRecord } from '@avyl/sync';
import { ShopLocalDatabase } from '../../data/local/database';
import {
  beginResolutionSend,
  getResolutionAttempt,
  ResolutionJournalRefusedError,
  runResolutionSend,
  deriveAttemptPresentation,
  type FrozenTransport,
} from '../../data/local/resolution-journal';
import {
  mergeWorkerResolutionObservations,
  readEffectiveObservations,
} from '../../data/local/resolution-observation';
import { operationResolutionReads } from '../../data/remote/operation-resolution';
import { frozenResolutionTransport } from '../../data/remote/resolution-transport';
import type { Database } from '../../data/remote/database.types';
import { seedTestEnqueueAuthority } from '../../test/support/enqueue';
import { noteLiveAuthIdentity } from '../../data/local/auth-context';
import {
  localSupabaseEnvironment,
  requireLocalUrl,
} from '../../../../../scripts/local-supabase-env.mjs';
import { attemptKey, prepareOwnerDecision, sendOwnerAttempt } from './owner-commands';
import { sendRecoveryClaim, type WorkerClaimContext } from './worker-claim';
import { deriveTabletReference } from './tablet-reference';

// Sprint 13.4 Phase 9: the 13.4 client stack (journal, frozen transport, classifier, claim
// adapter, observation merge) against the real server on the approved disposable stack only.
// RES-T1/T3/T4/T6, STALE-T1, RC-T1…T3, J-T41, J-T52, CLM-API-T1…T3, OBS-API-T2 (Worker token,
// two subjects), SEC-T2, SEC-T3. Runs only through scripts/run-gated-vitest.mjs.
const integration = process.env.RUN_LOCAL_SUPABASE_INTEGRATION === '1' ? describe : describe.skip;

integration('Resolution client stack on the disposable stack (Sprint 13.4 Phase 9)', () => {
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
      {
        encoding: 'utf8',
      },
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
  async function rpc(token: string, name: string, args: Record<string, unknown>) {
    const result = await http(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
    expect(result.status, JSON.stringify({ name, body: result.body })).toBe(200);
    return (Array.isArray(result.body) ? result.body[0] : result.body) as Record<string, unknown>;
  }
  type Actor = { id: string; token: string; email: string; password: string; membershipId: string };
  async function user(label: string): Promise<Actor> {
    const email = `cs-${label}-${randomUUID()}@example.test`;
    const password = `ClientStack-${randomUUID()}-Aa9!`;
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
      email,
      password,
      membershipId: '',
    };
  }
  const client = (token?: string) =>
    createClient<Database>(target().apiUrl, target().anon, {
      auth: { persistSession: false, autoRefreshToken: false },
      ...(token ? { global: { headers: { Authorization: `Bearer ${token}` } } } : {}),
    });
  const transportFor = (actor: Actor, timeoutMs?: number): FrozenTransport =>
    frozenResolutionTransport(
      client(),
      { actorId: actor.id, accessToken: actor.token },
      globalThis.fetch.bind(globalThis),
      timeoutMs,
    );

  /** One shop with an Owner, a second Owner and a Worker, an active session and a product. */
  async function shop() {
    const shopId = randomUUID();
    const sessionId = randomUUID();
    expect(
      (await admin('/rest/v1/shops', 'POST', { id: shopId, name: `Client stack ${randomUUID()}` }))
        .status,
    ).toBe(201);
    const actors = {
      owner: await user('owner'),
      owner2: await user('owner2'),
      worker: await user('worker'),
    };
    for (const [label, role] of [
      ['owner', 'owner'],
      ['owner2', 'owner'],
      ['worker', 'worker'],
    ] as const) {
      expect(
        (
          await admin('/rest/v1/shop_memberships', 'POST', {
            shop_id: shopId,
            user_id: actors[label].id,
            role,
          })
        ).status,
      ).toBe(201);
      actors[label].membershipId = sql(
        `select id from public.shop_memberships where shop_id=${q(shopId)}::uuid and user_id=${q(actors[label].id)}::uuid`,
      );
    }
    await rpc(actors.owner.token, 'open_shop_session', {
      p_session_id: sessionId,
      p_shop_id: shopId,
    });
    await rpc(actors.owner.token, 'record_opening_cash_float', {
      p_shop_id: shopId,
      p_float_id: randomUUID(),
      p_amount_cents: '10000',
      p_shop_session_id: sessionId,
    });
    await rpc(actors.owner.token, 'activate_shop_session', { p_session_id: sessionId });
    const productId = randomUUID();
    const priceId = randomUUID();
    await rpc(actors.owner.token, 'create_product', {
      p_product_id: productId,
      p_shop_id: shopId,
      p_name: 'Client stack physical',
      p_kind: 'physical',
      p_unit_code: 'each',
      p_pricing_mode: 'fixed',
      p_price_id: priceId,
      p_price_cents: 100,
    });
    const device = async (actor: Actor) => {
      const id = randomUUID();
      await rpc(actor.token, 'register_device_actor', { p_shop_id: shopId, p_device_id: id });
      return id;
    };
    const saleEnvelope = (actor: Actor, deviceId: string, localSequence: number) => ({
      envelopeVersion: 1,
      operationId: randomUUID(),
      operationType: 'sale.create',
      payloadVersion: 1,
      shopId,
      actorId: actor.id,
      actorMembershipId: actor.membershipId,
      deviceId,
      localSequence,
      shopSessionId: sessionId,
      clientCreatedAt: new Date().toISOString(),
      timezone: 'Africa/Johannesburg' as const,
      dependencyIds: [],
      payload: {
        saleId: randomUUID(),
        lines: [
          {
            lineId: randomUUID(),
            productId,
            pricingMode: 'fixed',
            quantityThousandths: '1000',
            priceId,
            expectedLineTotalCents: '100',
          },
        ],
      },
    });
    /** A genuine needs_attention operation (sale.create v1 has no tender facts). */
    const attentionSale = async (actor: Actor, deviceId: string, localSequence: number) => {
      const envelope = saleEnvelope(actor, deviceId, localSequence);
      const outcome = await rpc(actor.token, 'create_sale', { p_envelope: envelope });
      expect(outcome.state).toBe('needs_attention');
      return envelope;
    };
    return { shopId, sessionId, actors, productId, priceId, device, saleEnvelope, attentionSale };
  }
  type Shop = Awaited<ReturnType<typeof shop>>;

  /** A fresh device journal (fake-indexeddb) bound to `actor` on `deviceId`. */
  async function journal(
    s: Shop,
    actor: Actor,
    role: 'owner' | 'worker',
    deviceId: string,
    nextSequence = 1,
  ) {
    const db = new ShopLocalDatabase(`client-stack-${randomUUID()}`);
    await seedTestEnqueueAuthority(db, {
      shopId: s.shopId,
      actorId: actor.id,
      membershipId: actor.membershipId,
      shopSessionId: s.sessionId,
      bindingRole: role,
      deviceId,
    });
    await db.authContexts.update('current', { operationalState: 'ready' });
    await db.deviceStates.update(`${s.shopId}:${deviceId}`, { nextLocalSequence: nextSequence });
    const generation = (await db.authContexts.get('current'))!.generation;
    return { db, generation };
  }
  const ownerContext = (s: Shop, actor: Actor, deviceId: string) => ({
    shopId: s.shopId,
    actorId: actor.id,
    deviceId,
    membershipId: actor.membershipId,
    shopSessionId: s.sessionId,
  });
  const subjectRead = (s: Shop, actor: Actor, kind: 'operation' | 'local_claim', id: string) =>
    operationResolutionReads.subject(client(actor.token), s.shopId, kind, id);
  const recordCount = (s: Shop, subjectOperationId: string) =>
    Number(
      sql(
        `select count(*) from rcss_resolution.resolution_records where shop_id=${q(s.shopId)}::uuid and subject_operation_id=${q(subjectOperationId)}::uuid`,
      ),
    );

  it(
    'RES-T1/T3/T4/T6 and STALE-T1 through the Owner journal and frozen transport',
    { timeout: 120_000 },
    async () => {
      const s = await shop();
      const { owner, owner2 } = s.actors;
      const subjectSale = await s.attentionSale(owner, await s.device(owner), 1);
      const subject = { subjectKind: 'operation' as const, subjectId: subjectSale.operationId };
      const ownerDevice = await s.device(owner);
      const { db } = await journal(s, owner, 'owner', ownerDevice);

      // RES-T1 classify a cash sale.
      const verify = await prepareOwnerDecision(
        db,
        ownerContext(s, owner, ownerDevice),
        subject,
        0,
        {
          kind: 'verify',
          reasonCode: 'initial_review',
        },
      );
      const verified = await sendOwnerAttempt(db, verify, transportFor(owner));
      expect(verified).toMatchObject({ state: 'TERMINAL', terminalOutcome: 'ACCEPTED' });
      const afterVerify = (await subjectRead(s, owner, 'operation', subject.subjectId))!;
      expect(afterVerify).toMatchObject({
        resolutionSeq: 1,
        recordKind: 'verify',
        ackActive: false,
        closesSubject: false,
      });

      // RES-T3 acknowledge.
      const ack = await prepareOwnerDecision(db, ownerContext(s, owner, ownerDevice), subject, 1, {
        kind: 'acknowledge',
        reasonCode: 'awaiting_external_information',
        note: '  waiting  ',
      });
      expect(await sendOwnerAttempt(db, ack, transportFor(owner))).toMatchObject({
        terminalOutcome: 'ACCEPTED',
      });
      expect(await subjectRead(s, owner, 'operation', subject.subjectId)).toMatchObject({
        resolutionSeq: 2,
        ackActive: true,
        note: 'waiting',
      });

      // RES-T6 replacement acknowledgement: seq+1, reason/note replaced, nothing verified, still listed.
      const replace = await prepareOwnerDecision(
        db,
        ownerContext(s, owner, ownerDevice),
        subject,
        2,
        {
          kind: 'acknowledge',
          reasonCode: 'other_reviewed',
          note: 'second look',
        },
      );
      expect(await sendOwnerAttempt(db, replace, transportFor(owner))).toMatchObject({
        terminalOutcome: 'ACCEPTED',
      });
      const replaced = (await subjectRead(s, owner, 'operation', subject.subjectId))!;
      expect(replaced).toMatchObject({
        resolutionSeq: 3,
        reasonCode: 'other_reviewed',
        note: 'second look',
        ackActive: true,
      });
      expect(replaced.dispositions.every((row) => row.tier !== 'verified')).toBe(true);
      const attention = (await rpc(owner.token, 'owner_attention_page', {
        p_shop_id: s.shopId,
        p_limit: 100,
        p_cursor: null,
      })) as {
        items: { attentionId: string }[];
      };
      expect(
        attention.items.some((item) => item.attentionId === `operation:${subject.subjectId}`),
      ).toBe(true);

      // STALE-T1: a second Owner still holding seq 3 loses to the first Owner's withdrawal at seq 3.
      const owner2Device = await s.device(owner2);
      const second = await journal(s, owner2, 'owner', owner2Device);
      const stale = await prepareOwnerDecision(
        second.db,
        ownerContext(s, owner2, owner2Device),
        subject,
        3,
        {
          kind: 'verify',
          reasonCode: 'recheck_other',
        },
      );
      // RES-T4 withdraw (first Owner) moves the sequence to 4. Each tablet acts as its own signed-in
      // Owner; the live identity hint is process-wide in this test, so it is switched explicitly.
      noteLiveAuthIdentity(owner.id);
      const withdraw = await prepareOwnerDecision(
        db,
        ownerContext(s, owner, ownerDevice),
        subject,
        3,
        {
          kind: 'withdraw',
          reasonCode: 'new_information',
          note: '',
        },
      );
      expect(await sendOwnerAttempt(db, withdraw, transportFor(owner))).toMatchObject({
        terminalOutcome: 'ACCEPTED',
      });
      expect(await subjectRead(s, owner, 'operation', subject.subjectId)).toMatchObject({
        resolutionSeq: 4,
        recordKind: 'withdraw',
        ackActive: false,
      });
      noteLiveAuthIdentity(owner2.id);
      const staleResult = await sendOwnerAttempt(second.db, stale, transportFor(owner2));
      expect(staleResult).toMatchObject({
        state: 'TERMINAL',
        terminalOutcome: 'REJECTED',
        resultCode: 'resolution_seq_stale',
      });
      await expect(
        beginResolutionSend(second.db, attemptKey(stale), Date.now()),
      ).rejects.toBeInstanceOf(ResolutionJournalRefusedError);
      // A new decision at the new sequence (a re-check would be answered resolution_unchanged).
      const fresh = await prepareOwnerDecision(
        second.db,
        ownerContext(s, owner2, owner2Device),
        subject,
        4,
        {
          kind: 'acknowledge',
          reasonCode: 'owner_believes_effect_occurred',
          note: '',
        },
      );
      expect(await sendOwnerAttempt(second.db, fresh, transportFor(owner2))).toMatchObject({
        terminalOutcome: 'ACCEPTED',
      });
      expect(recordCount(s, subject.subjectId)).toBe(5);
      // SEC-T3: another shop's subject reads as null.
      const other = await shop();
      expect(
        await operationResolutionReads.subject(
          client(other.actors.owner.token),
          other.shopId,
          'operation',
          subject.subjectId,
        ),
      ).toBeNull();
    },
  );

  it(
    'RC-T1 observable RC-4 rollback stays retryable; timed-out PostgREST work stays unknown and same-envelope resend is idempotent; RC-T2/T3; J-T41',
    { timeout: 120_000 },
    async () => {
      const s = await shop();
      const { owner } = s.actors;
      const subjectSale = await s.attentionSale(owner, await s.device(owner), 1);
      const subject = { subjectKind: 'operation' as const, subjectId: subjectSale.operationId };
      const ownerDevice = await s.device(owner);
      const { db } = await journal(s, owner, 'owner', ownerDevice);

      // RC-T1: inject the exact RC-4 signal for this shop only, then remove it.
      const fn = `public.sprint13_4_rc4_${randomUUID().replaceAll('-', '')}`;
      sql(`create function ${fn}() returns trigger language plpgsql security invoker set search_path='' as $f$
begin if new.shop_id=${q(s.shopId)}::uuid then raise exception 'resolution_concurrent_canonical_state_changed' using errcode='40001'; end if; return new; end$f$;
revoke all on function ${fn}() from public,anon,authenticated,service_role;
create trigger sprint13_4_rc4 before insert on rcss_resolution.resolution_records for each row execute function ${fn}();`);
      let attempt;
      try {
        attempt = await prepareOwnerDecision(db, ownerContext(s, owner, ownerDevice), subject, 0, {
          kind: 'verify',
          reasonCode: 'initial_review',
        });
        const conflicted = await sendOwnerAttempt(db, attempt, transportFor(owner, 20_000));
        const evidence = conflicted?.sends.at(-1);
        // Observed server answer under a persistent RC-4, reported in the sprint report.
        console.info('RC-T1 observed', {
          evidence: evidence?.evidence,
          code: evidence?.code,
          httpStatus: evidence?.httpStatus,
          lastSignal: conflicted?.lastSignal,
        });
        // A returned trusted 40001 proves this send rolled back; an aborted/unreadable response is
        // unknown because PostgREST may still be retrying the transaction. Neither outcome invents
        // success, and an unknown outcome is never presented as a definite rollback.
        expect(conflicted).toMatchObject({ state: 'SUBMITTED' });
        expect(['D', 'E']).toContain(evidence?.evidence);
        if (evidence?.evidence === 'D') {
          expect(conflicted?.lastSignal).toBe('concurrent_state_changed');
          expect(deriveAttemptPresentation(conflicted!, Date.now())).toMatchObject({
            key: 'retryable_conflict',
            mayResend: true,
          });
        } else {
          expect(deriveAttemptPresentation(conflicted!, Date.now())).toMatchObject({
            key: 'ambiguous',
            mayResend: true,
          });
        }
      } finally {
        sql(
          `drop trigger if exists sprint13_4_rc4 on rcss_resolution.resolution_records; drop function if exists ${fn}();`,
        );
      }
      // The same frozen envelope applies to the latest records on explicit resend.
      expect(await sendOwnerAttempt(db, attempt!, transportFor(owner))).toMatchObject({
        terminalOutcome: 'ACCEPTED',
      });
      expect(recordCount(s, subject.subjectId)).toBe(1);

      // RC-T2/RC-T3: a 1 ms client timeout is E (possibly committed); nothing resends by itself.
      const timed = await prepareOwnerDecision(
        db,
        ownerContext(s, owner, ownerDevice),
        subject,
        1,
        {
          kind: 'acknowledge',
          reasonCode: 'investigated_cause_unknown',
          note: '',
        },
      );
      const timedOut = await sendOwnerAttempt(db, timed, transportFor(owner, 1));
      expect(timedOut).toMatchObject({
        state: 'SUBMITTED',
        possiblyCommittedSends: 1,
        sendCount: 1,
        terminalOutcome: null,
      });
      const uncertain = await getResolutionAttempt(db, attemptKey(timed));
      expect(uncertain?.envelopeDigest).toBe(timed.envelopeDigest);
      expect(uncertain?.sends.at(-1)?.evidence).toBe('E');
      expect(deriveAttemptPresentation(uncertain!, Date.now())).toMatchObject({
        key: 'ambiguous',
        mayResend: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect((await getResolutionAttempt(db, attemptKey(timed)))?.sendCount).toBe(1);
      const timedResend = await sendOwnerAttempt(db, timed, transportFor(owner));
      expect(timedResend).toMatchObject({
        terminalOutcome: 'ACCEPTED',
        sendCount: 2,
      });
      expect(timedResend?.envelopeDigest).toBe(timed.envelopeDigest);
      expect(recordCount(s, subject.subjectId)).toBe(2);

      // J-T41: send 1 commits but its response is lost; send 2 fails before the replay lookup
      // (invalid session); after signing in again send 3 replays the stored acceptance.
      const lost = await prepareOwnerDecision(db, ownerContext(s, owner, ownerDevice), subject, 2, {
        kind: 'withdraw',
        reasonCode: 'new_information',
        note: '',
      });
      const real = transportFor(owner);
      const dropping: FrozenTransport = (envelope) => {
        const started = real(envelope);
        return { result: started.result.then(() => ({ kind: 'network_error' as const })) };
      };
      expect(await sendOwnerAttempt(db, lost, dropping)).toMatchObject({ state: 'SUBMITTED' });
      expect(recordCount(s, subject.subjectId)).toBe(3);
      const expired = frozenResolutionTransport(client(), {
        actorId: owner.id,
        accessToken: 'not.a.valid-token',
      });
      expect(await sendOwnerAttempt(db, lost, expired)).toMatchObject({
        state: 'SUBMITTED',
        possiblyCommittedSends: 2,
      });
      const login = await http('/auth/v1/token?grant_type=password', {
        method: 'POST',
        body: { email: owner.email, password: owner.password },
      });
      const renewed = { ...owner, token: (login.body as { access_token: string }).access_token };
      const replayed = await sendOwnerAttempt(db, lost, transportFor(renewed));
      expect(replayed).toMatchObject({
        state: 'TERMINAL',
        terminalOutcome: 'ACCEPTED',
        resultReplayed: true,
      });
      expect(recordCount(s, subject.subjectId)).toBe(3);
    },
  );

  it(
    'RC-T1 transport evidence: PostgREST retry can outlive client abort; explicit resend preserves one canonical effect',
    { timeout: 120_000 },
    async () => {
      const s = await shop();
      const { owner } = s.actors;
      const subjectSale = await s.attentionSale(owner, await s.device(owner), 1);
      const ownerDevice = await s.device(owner);
      const { db } = await journal(s, owner, 'owner', ownerDevice);
      const fn = `public.sprint13_4_rc4_ev_${randomUUID().replaceAll('-', '')}`;
      sql(`create function ${fn}() returns trigger language plpgsql security invoker set search_path='' as $f$
begin if new.shop_id=${q(s.shopId)}::uuid then perform pg_sleep(5); raise exception 'resolution_concurrent_canonical_state_changed' using errcode='40001'; end if; return new; end$f$;
revoke all on function ${fn}() from public,anon,authenticated,service_role;
create trigger sprint13_4_rc4_ev before insert on rcss_resolution.resolution_records for each row execute function ${fn}();`);
      const attempt = await prepareOwnerDecision(
        db,
        ownerContext(s, owner, ownerDevice),
        { subjectKind: 'operation', subjectId: subjectSale.operationId },
        0,
        { kind: 'verify', reasonCode: 'initial_review' },
      );
      let removed = false;
      try {
        const aborted = await sendOwnerAttempt(db, attempt, transportFor(owner, 3_000));
        // The client never received a 40001: the send is E (possibly committed), not D.
        expect(aborted).toMatchObject({ state: 'SUBMITTED', possiblyCommittedSends: 1 });
        expect(aborted?.sends.at(-1)?.evidence).toBe('E');
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        sql(
          `drop trigger sprint13_4_rc4_ev on rcss_resolution.resolution_records; drop function ${fn}();`,
        );
        removed = true;
        await new Promise((resolve) => setTimeout(resolve, 3_000));
      } finally {
        if (!removed)
          sql(
            `drop trigger if exists sprint13_4_rc4_ev on rcss_resolution.resolution_records; drop function if exists ${fn}();`,
          );
      }
      // No resend has happened. Did the server commit the aborted request by itself?
      const committedWithoutResend = recordCount(s, subjectSale.operationId);
      const resent = await sendOwnerAttempt(db, attempt, transportFor(owner));
      console.info('RC-T1 transport evidence', {
        committedWithoutResend,
        resendOutcome: resent?.terminalOutcome,
        resendReplayed: resent?.resultReplayed,
        finalRecords: recordCount(s, subjectSale.operationId),
      });
      // Safety holds either way: one record, one terminal acceptance, never "not saved".
      expect(resent).toMatchObject({ state: 'TERMINAL', terminalOutcome: 'ACCEPTED' });
      expect(recordCount(s, subjectSale.operationId)).toBe(1);
      expect(resent?.resultReplayed).toBe(committedWithoutResend === 1);
    },
  );

  for (const order of ['second first', 'first first'] as const)
    it(
      `J-T52 overlapping identical sends after a forced early lease expiry (${order}) give one record and no fault`,
      { timeout: 120_000 },
      async () => {
        const s = await shop();
        const { owner } = s.actors;
        const subjectSale = await s.attentionSale(owner, await s.device(owner), 1);
        const ownerDevice = await s.device(owner);
        const { db } = await journal(s, owner, 'owner', ownerDevice);
        const attempt = await prepareOwnerDecision(
          db,
          ownerContext(s, owner, ownerDevice),
          { subjectKind: 'operation', subjectId: subjectSale.operationId },
          0,
          { kind: 'verify', reasonCode: 'initial_review' },
        );
        const real = transportFor(owner);
        let openFirst: () => void = () => undefined;
        const firstGate = new Promise<void>((resolve) => (openFirst = resolve));
        let openSecond: () => void = () => undefined;
        const secondGate = new Promise<void>((resolve) => (openSecond = resolve));
        const gated =
          (gate: Promise<void>): FrozenTransport =>
          (envelope) => ({ result: gate.then(() => real(envelope).result) });
        const t0 = Date.now();
        const first = runResolutionSend(db, attemptKey(attempt), gated(firstGate), () => t0);
        await new Promise((resolve) => setTimeout(resolve, 50));
        const second = runResolutionSend(
          db,
          attemptKey(attempt),
          gated(secondGate),
          () => t0 + 16_000,
        );
        await new Promise((resolve) => setTimeout(resolve, 50));
        if (order === 'second first') {
          openSecond();
          await second;
          openFirst();
          await first;
        } else {
          openFirst();
          await first;
          openSecond();
          await second;
        }
        const row = (await getResolutionAttempt(db, attemptKey(attempt)))!;
        expect(row).toMatchObject({ state: 'TERMINAL', terminalOutcome: 'ACCEPTED', sendCount: 2 });
        expect(row.journalIntegrityFaults).toEqual([]);
        expect(row.sends.map((entry) => entry.canonicalFingerprint)).toEqual([
          row.resultCanonicalFingerprint,
          row.resultCanonicalFingerprint,
        ]);
        expect(row.sends.map((entry) => entry.replayed).sort()).toEqual([false, true]);
        expect(recordCount(s, subjectSale.operationId)).toBe(1);
      },
    );

  it(
    'CLM-API-T1/T2/T3, SEC-T2 and OBS-API-T2 through the Worker claim adapter and merge',
    { timeout: 120_000 },
    async () => {
      const s = await shop();
      const { owner, worker } = s.actors;
      const workerDevice = await s.device(worker);
      // Canonical operation at (workerDevice, 5) so a later claim at sequence 5 is held by it.
      const canonical = await s.attentionSale(worker, workerDevice, 5);
      const local = await journal(s, worker, 'worker', workerDevice, 10);
      const context: WorkerClaimContext = {
        shopId: s.shopId,
        actorId: worker.id,
        deviceId: workerDevice,
        membershipId: worker.membershipId,
        authGeneration: local.generation,
        shopSessionId: s.sessionId,
      };
      const putRecovery = async (
        db: ShopLocalDatabase,
        envelope: ReturnType<Shop['saleEnvelope']>,
      ) => {
        await db.outbox.put({
          ...envelope,
          id: `${s.shopId}:${envelope.operationId}`,
          authorityVerifiedAt: null,
          deliveryState: 'LOCAL_RECOVERY',
          businessOutcome: 'NONE',
          leaseOwner: null,
          leaseExpiresAt: null,
          attemptCount: 1,
          nextRetryAt: null,
          lastAttemptAt: null,
          lastTransportClass: null,
          lastTransportMessageCode: 'local_sequence_conflict',
          createdAt: new Date().toISOString(),
        } as OutboxRecord);
      };
      const claimCount = () =>
        Number(
          sql(
            `select count(*) from rcss_resolution.local_recovery_claims where shop_id=${q(s.shopId)}::uuid`,
          ),
        );

      // CLM-API-T1: the same claim twice → one claim row; the second answer registers the same id.
      const kept = s.saleEnvelope(worker, workerDevice, 7);
      await putRecovery(local.db, kept);
      expect(
        await sendRecoveryClaim(local.db, context, kept.operationId, transportFor(worker)),
      ).toEqual({ kind: 'registered' });
      const claimId = (await local.db.outbox.get(`${s.shopId}:${kept.operationId}`))!
        .claimRegisteredId!;
      const again = await journal(s, worker, 'worker', workerDevice, 20);
      await putRecovery(again.db, kept);
      expect(
        await sendRecoveryClaim(
          again.db,
          { ...context, authGeneration: again.generation },
          kept.operationId,
          transportFor(worker),
        ),
      ).toEqual({ kind: 'registered' });
      expect(
        (await again.db.outbox.get(`${s.shopId}:${kept.operationId}`))!.claimRegisteredId,
      ).toBe(claimId);
      expect(claimCount()).toBe(1);
      // The derived tablet reference was frozen into the claim.
      expect(
        sql(
          `select device_recovery_code from rcss_resolution.local_recovery_claims where id=${q(claimId)}::uuid`,
        ),
      ).toBe(deriveTabletReference(workerDevice, 7));

      // CLM-API-T2: a claim at (device, 5) held by a different canonical operation classifies as such;
      // a second claim with the same device key and a different hash is a claim_key_conflict.
      const heldSeq = s.saleEnvelope(worker, workerDevice, 5);
      await putRecovery(local.db, heldSeq);
      expect(
        await sendRecoveryClaim(local.db, context, heldSeq.operationId, transportFor(worker)),
      ).toEqual({
        kind: 'registered',
      });
      const heldClaimId = (await local.db.outbox.get(`${s.shopId}:${heldSeq.operationId}`))!
        .claimRegisteredId!;
      const ownerDevice = await s.device(owner);
      const ownerJournal = await journal(s, owner, 'owner', ownerDevice);
      const claimVerify = await prepareOwnerDecision(
        ownerJournal.db,
        ownerContext(s, owner, ownerDevice),
        { subjectKind: 'local_claim', subjectId: heldClaimId },
        0,
        { kind: 'verify', reasonCode: 'initial_review' },
      );
      expect(
        await sendOwnerAttempt(ownerJournal.db, claimVerify, transportFor(owner)),
      ).toMatchObject({
        terminalOutcome: 'ACCEPTED',
      });
      const claimSubject = (await subjectRead(s, owner, 'local_claim', heldClaimId))!;
      expect(
        claimSubject.dispositions.some(
          (row) =>
            (row.code ?? row.classificationCode) === 'device_sequence_held_by_different_operation',
        ),
      ).toBe(true);
      // A second tablet database: one tablet cannot hold two rows at the same device sequence.
      const conflictJournal = await journal(s, worker, 'worker', workerDevice, 40);
      const conflicting = s.saleEnvelope(worker, workerDevice, 5);
      await putRecovery(conflictJournal.db, conflicting);
      expect(
        await sendRecoveryClaim(
          conflictJournal.db,
          { ...context, authGeneration: conflictJournal.generation },
          conflicting.operationId,
          transportFor(worker),
        ),
      ).toEqual({ kind: 'conflict' });
      expect(
        (await conflictJournal.db.outbox.get(`${s.shopId}:${conflicting.operationId}`))!
          .claimConflictId,
      ).toBe(heldClaimId);

      // CLM-API-T3: the submit envelope's own device sequence is already held (5) → 23505
      // local_sequence_conflict is class E: the attempt stays SUBMITTED, no claim row, no "sent".
      const blocked = await journal(s, worker, 'worker', workerDevice, 5);
      const other = s.saleEnvelope(worker, workerDevice, 8);
      await putRecovery(blocked.db, other);
      const before = claimCount();
      expect(
        await sendRecoveryClaim(
          blocked.db,
          { ...context, authGeneration: blocked.generation },
          other.operationId,
          transportFor(worker),
        ),
      ).toEqual({ kind: 'unconfirmed' });
      const [stuck] = await blocked.db.resolutionCommandAttempts.toArray();
      expect(stuck).toMatchObject({ state: 'SUBMITTED', lastSignal: 'untrusted_sqlstate' });
      expect(claimCount()).toBe(before);

      // SEC-T2: a Worker token cannot record an Owner decision.
      noteLiveAuthIdentity(worker.id);
      const workerVerify = await prepareOwnerDecision(
        local.db,
        ownerContext(s, worker, workerDevice),
        { subjectKind: 'operation', subjectId: canonical.operationId },
        0,
        { kind: 'verify', reasonCode: 'initial_review' },
      );
      expect(await sendOwnerAttempt(local.db, workerVerify, transportFor(worker))).toMatchObject({
        terminalOutcome: 'REJECTED',
        resultCode: 'not_authorized',
      });

      // OBS-API-T2 (Worker token, two subjects): the operation subject and a claim subject of the
      // same original operation are both stored without alarms; clearing is their union. The
      // operation sits at a device sequence (6) that no earlier claim holds.
      const obsCanonical = await s.attentionSale(worker, workerDevice, 6);
      noteLiveAuthIdentity(owner.id);
      const opVerify = await prepareOwnerDecision(
        ownerJournal.db,
        ownerContext(s, owner, ownerDevice),
        { subjectKind: 'operation', subjectId: obsCanonical.operationId },
        0,
        { kind: 'verify', reasonCode: 'initial_review' },
      );
      expect(await sendOwnerAttempt(ownerJournal.db, opVerify, transportFor(owner))).toMatchObject({
        terminalOutcome: 'ACCEPTED',
      });
      const claimOfCanonical = await journal(s, worker, 'worker', workerDevice, 30);
      await putRecovery(claimOfCanonical.db, obsCanonical);
      expect(
        await sendRecoveryClaim(
          claimOfCanonical.db,
          { ...context, authGeneration: claimOfCanonical.generation },
          obsCanonical.operationId,
          transportFor(worker),
        ),
      ).toEqual({ kind: 'registered' });
      const canonicalClaimId = (await claimOfCanonical.db.outbox.get(
        `${s.shopId}:${obsCanonical.operationId}`,
      ))!.claimRegisteredId!;
      noteLiveAuthIdentity(owner.id);
      const canonicalClaimVerify = await prepareOwnerDecision(
        ownerJournal.db,
        ownerContext(s, owner, ownerDevice),
        { subjectKind: 'local_claim', subjectId: canonicalClaimId },
        0,
        { kind: 'verify', reasonCode: 'initial_review' },
      );
      expect(
        await sendOwnerAttempt(ownerJournal.db, canonicalClaimVerify, transportFor(owner)),
      ).toMatchObject({
        terminalOutcome: 'ACCEPTED',
      });
      const observations = await operationResolutionReads.workerObservations(
        client(worker.token),
        s.shopId,
        workerDevice,
        [obsCanonical.operationId],
      );
      expect(new Set(observations.map((row) => row.subjectKind))).toEqual(
        new Set(['operation', 'local_claim']),
      );
      const merged = await mergeWorkerResolutionObservations(
        claimOfCanonical.db,
        s.shopId,
        workerDevice,
        claimOfCanonical.generation,
        observations,
      );
      expect(merged.every((row) => row.alarm === null)).toBe(true);
      const effective = (
        await readEffectiveObservations(claimOfCanonical.db, s.shopId, [obsCanonical.operationId])
      ).get(obsCanonical.operationId)!;
      expect(effective.fault).toBeNull();
      expect(effective.contributingSubjects).toHaveLength(2);
      const union = new Set(observations.flatMap((row) => row.verifiedProducts));
      expect(new Set(effective.verifiedProducts)).toEqual(union);
      // Scope isolation: another registered device of the same Worker reads nothing for this
      // operation; an unregistered device is denied.
      const otherDevice = await s.device(worker);
      expect(
        await operationResolutionReads.workerObservations(
          client(worker.token),
          s.shopId,
          otherDevice,
          [obsCanonical.operationId],
        ),
      ).toEqual([]);
      await expect(
        operationResolutionReads.workerObservations(client(worker.token), s.shopId, randomUUID(), [
          obsCanonical.operationId,
        ]),
      ).rejects.toMatchObject({ name: 'ResolutionApiError' });
    },
  );

  it(
    'RES-T2 corrected D8 criterion: goods verified by count; money/unknown unresolved; whole sale item stays open',
    { timeout: 120_000 },
    async () => {
      const s = await shop();
      const { owner, worker } = s.actors;
      const ownerDevice = await s.device(owner);
      const workerDevice = await s.device(worker);
      let ownerSeq = 100;
      const op = (
        actor: Actor,
        deviceId: string,
        seq: number,
        operationType: string,
        payload: unknown,
      ) => ({
        envelopeVersion: 1,
        operationId: randomUUID(),
        operationType,
        payloadVersion: 1,
        shopId: s.shopId,
        actorId: actor.id,
        actorMembershipId: actor.membershipId,
        deviceId,
        localSequence: seq,
        shopSessionId: s.sessionId,
        clientCreatedAt: new Date().toISOString(),
        timezone: 'Africa/Johannesburg' as const,
        dependencyIds: [],
        payload,
      });
      // Late sale (design D8): opening balance 5; one unit is sold at the till before closing, but
      // the tablet's sale is delivered only after the count (4 found) was approved (-1 adjustment).
      expect(
        (
          await rpc(owner.token, 'inventory_opening_balance', {
            p_envelope: op(owner, ownerDevice, ++ownerSeq, 'inventory.opening_balance', {
              openingId: randomUUID(),
              lines: [
                { lineId: randomUUID(), productId: s.productId, quantityThousandths: '5000' },
              ],
            }),
          })
        ).code,
      ).toBe('opening_recorded');
      const saleTime = new Date(Date.now() - 60_000).toISOString();
      const saleSequence = ++ownerSeq;
      const enabled = await admin('/rest/v1/rpc/enable_closing_regime_activation', 'POST', {
        p_capability_version: 'resolution-client-stack-closing-v1',
        p_enabled_by: owner.id,
      });
      expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
      const activationArgs = { p_shop_id: s.shopId, p_activated_by: owner.id };
      let closingRegime = await admin(
        '/rest/v1/rpc/activate_stock_count_regime',
        'POST',
        activationArgs,
      );
      if ((closingRegime.body as { code?: string } | null)?.code === '57014')
        closingRegime = await admin(
          '/rest/v1/rpc/activate_stock_count_regime',
          'POST',
          activationArgs,
        );
      expect(closingRegime.status, JSON.stringify(closingRegime.body)).toBe(200);
      await rpc(owner.token, 'begin_shop_closing_v2', {
        p_session_id: s.sessionId,
        p_blind_contract: 3,
      });
      const scope = (await rpc(worker.token, 'list_count_scope', {
        p_shop_id: s.shopId,
        p_session_id: s.sessionId,
      })) as {
        blindContext: { closingAttemptSeq: number };
        products: { productId: string; unitCode: string }[];
      };
      const countId = randomUUID();
      expect(
        (
          await rpc(worker.token, 'stock_count_submit', {
            p_envelope: op(worker, workerDevice, 1, 'stock.count_submit', {
              countId,
              closingAttemptSeq: scope.blindContext.closingAttemptSeq,
              blindContext: scope.blindContext,
              localUnsyncedPhysicalCount: 0,
              lines: scope.products.map((item) => ({
                productId: item.productId,
                unitCode: item.unitCode,
                entryMarker: 'entered',
                countedQuantityThousandths: item.productId === s.productId ? '4000' : '0',
              })),
            }),
          })
        ).code,
      ).toBe('stock_count_recorded');
      expect(
        (
          await rpc(owner.token, 'stock_reconciliation_decide', {
            p_envelope: op(owner, ownerDevice, ++ownerSeq, 'stock.reconciliation_decide', {
              decisionId: randomUUID(),
              countId,
              lines: [
                {
                  decisionLineId: randomUUID(),
                  countLineProductId: s.productId,
                  decision: 'approve',
                  seenDifferenceThousandths: '-1000',
                  reasonCode: 'count_confirmed',
                },
              ],
            }),
          })
        ).code,
      ).toBe('reconciliation_decided');
      const sale = {
        ...s.saleEnvelope(owner, ownerDevice, saleSequence),
        clientCreatedAt: saleTime,
      };
      const late = await rpc(owner.token, 'create_sale', { p_envelope: sale });
      console.info('RES-T2 late sale outcome', late.state, late.code);
      expect(late.state).toBe('needs_attention');
      // Reviews are recorded only while the shop is trading (F-9): close the counted session and
      // open the next one. The only close blocker of this shop is the cash count.
      const cashContext = await rpc<Record<string, unknown>>(
        worker.token,
        'get_cash_count_context',
        {
          p_shop_id: s.shopId,
          p_session_id: s.sessionId,
        },
      );
      const cashCountId = randomUUID();
      const cashCount = await rpc(worker.token, 'cash_count', {
        p_envelope: {
          ...op(worker, workerDevice, 2, 'cash.count', {
            countId: cashCountId,
            countedCents: '10000',
            blindContext: cashContext,
            localPhysicalOperationAttestation: {
              queued: 0,
              leased: 0,
              awaitingDependencies: 0,
              needsAttention: 0,
              rejected: 0,
              localRecovery: 0,
            },
          }),
          payloadVersion: 2,
        },
      });
      expect(cashCount.code, JSON.stringify(cashCount)).toBe('cash_counted');
      const sessionCloseResult = await rpc(owner.token, 'close_shop_session_v2', {
        p_session_id: s.sessionId,
        p_closing_attempt_seq: Number(scope.blindContext.closingAttemptSeq),
        p_close_id: randomUUID(),
        p_blind_contract: { countId: cashCountId },
      });
      expect(sessionCloseResult.state).toBe('closed');
      const nextSession = randomUUID();
      await rpc(owner.token, 'open_shop_session', {
        p_session_id: nextSession,
        p_shop_id: s.shopId,
      });
      await rpc(owner.token, 'activate_shop_session', { p_session_id: nextSession });
      const journalDevice = await s.device(owner);
      const { db } = await journal(s, owner, 'owner', journalDevice);
      const verify = await prepareOwnerDecision(
        db,
        { ...ownerContext(s, owner, journalDevice), shopSessionId: nextSession },
        { subjectKind: 'operation', subjectId: sale.operationId },
        0,
        { kind: 'verify', reasonCode: 'initial_review' },
      );
      const verified = await sendOwnerAttempt(db, verify, transportFor(owner));
      console.info('RES-T2 verify', verified?.terminalOutcome, verified?.resultCode);
      expect(verified).toMatchObject({ terminalOutcome: 'ACCEPTED' });
      const closed = (await subjectRead(s, owner, 'operation', sale.operationId))!;
      console.info(
        'RES-T2 dispositions',
        closed.dispositions,
        'closesSubject',
        closed.closesSubject,
      );
      const goods = closed.dispositions.find((row) => row.domain === 'goods')!;
      expect(goods).toMatchObject({
        tier: 'verified',
        code: 'represented_by_count_adjustment',
        proofCountId: countId,
      });
      expect(closed.closesSubject).toBe(
        closed.dispositions.every((row) => row.tier === 'verified'),
      );
      // Corrected RES-T2 separates the count-backed goods effect from the still-unresolved
      // money/unknown effect. A count does not close the entire sale subject.
      expect(closed.dispositions.filter((row) => row.tier !== 'verified')).toEqual([
        expect.objectContaining({
          domain: 'unknown',
          tier: 'unresolved',
          code: 'no_canonical_proof_available',
        }),
      ]);
      expect(closed.closesSubject).toBe(false);
      // Server facts after the D8 sequence: stock = 5 opening − 1 approved adjustment = 4; the
      // late needs_attention sale posted no stock or cash movement.
      const stock = sql(
        `select coalesce(sum(quantity_delta),0)::text from public.inventory_movements where shop_id=${q(s.shopId)}::uuid and product_id=${q(s.productId)}::uuid`,
      );
      const saleStock = sql(
        `select count(*) from public.inventory_movements where shop_id=${q(s.shopId)}::uuid and operation_id=${q(sale.operationId)}::uuid`,
      );
      const saleCash = sql(
        `select count(*) from public.cash_movements where shop_id=${q(s.shopId)}::uuid and operation_id=${q(sale.operationId)}::uuid`,
      );
      console.info('RES-T2 server facts', { stock, saleStock, saleCash });
      expect(Number(stock)).toBe(4);
      expect(saleStock).toBe('0');
      expect(saleCash).toBe('0');
    },
  );

  it(
    'RES-T5 Worker claim pathway: L-04 residue remains unresolved; clean verified match is inapplicable to current Worker authority',
    { timeout: 120_000 },
    async () => {
      // Clean verified-match fixtures in SQL 452 are constructed through its Owner-actor helper;
      // they are outside the currently authorized Worker-claim workflow. This scenario exercises
      // the reachable Worker claim path and preserves the L-04 unresolved residue branch.
      const op = (
        actor: Actor,
        deviceId: string,
        seq: number,
        operationType: string,
        payload: unknown,
      ) => ({
        envelopeVersion: 1,
        operationId: randomUUID(),
        operationType,
        payloadVersion: 1,
        shopId: '',
        actorId: actor.id,
        actorMembershipId: actor.membershipId,
        deviceId,
        localSequence: seq,
        shopSessionId: '',
        clientCreatedAt: new Date().toISOString(),
        timezone: 'Africa/Johannesburg' as const,
        dependencyIds: [],
        payload,
      });
      const s2 = await shop();
      const w2 = s2.actors.worker;
      const o2 = s2.actors.owner;
      const w2Device = await s2.device(w2);
      const o2OpeningDevice = await s2.device(o2);
      expect(
        (
          await rpc(o2.token, 'inventory_opening_balance', {
            p_envelope: {
              ...op(o2, o2OpeningDevice, 1, 'inventory.opening_balance', {
                openingId: randomUUID(),
                lines: [
                  { lineId: randomUUID(), productId: s2.productId, quantityThousandths: '5000' },
                ],
              }),
              shopId: s2.shopId,
              shopSessionId: s2.sessionId,
            },
          })
        ).code,
      ).toBe('opening_recorded');
      const o2Device = await s2.device(o2);
      const o2Journal = await journal(s2, o2, 'owner', o2Device);
      let heldSequence = 10;
      /** Holds `envelope` locally in LOCAL_RECOVERY, submits its claim, and the Owner checks it. */
      const claimAndCheck = async (envelope: ReturnType<typeof op>) => {
        const held = await journal(s2, w2, 'worker', w2Device, (heldSequence += 10));
        await held.db.outbox.put({
          ...envelope,
          id: `${s2.shopId}:${envelope.operationId}`,
          authorityVerifiedAt: null,
          deliveryState: 'LOCAL_RECOVERY',
          businessOutcome: 'NONE',
          leaseOwner: null,
          leaseExpiresAt: null,
          attemptCount: 1,
          nextRetryAt: null,
          lastAttemptAt: null,
          lastTransportClass: null,
          lastTransportMessageCode: null,
          createdAt: new Date().toISOString(),
        } as OutboxRecord);
        expect(
          await sendRecoveryClaim(
            held.db,
            {
              shopId: s2.shopId,
              actorId: w2.id,
              deviceId: w2Device,
              membershipId: w2.membershipId,
              authGeneration: held.generation,
              shopSessionId: s2.sessionId,
            },
            envelope.operationId,
            transportFor(w2),
          ),
        ).toEqual({ kind: 'registered' });
        const claimId = (await held.db.outbox.get(`${s2.shopId}:${envelope.operationId}`))!
          .claimRegisteredId!;
        noteLiveAuthIdentity(o2.id);
        const verify = await prepareOwnerDecision(
          o2Journal.db,
          ownerContext(s2, o2, o2Device),
          { subjectKind: 'local_claim', subjectId: claimId },
          0,
          { kind: 'verify', reasonCode: 'initial_review' },
        );
        expect(await sendOwnerAttempt(o2Journal.db, verify, transportFor(o2))).toMatchObject({
          terminalOutcome: 'ACCEPTED',
        });
        return (await subjectRead(s2, o2, 'local_claim', claimId))!;
      };
      const inShop2 = <T extends ReturnType<typeof op>>(envelope: T, payloadVersion: number) => ({
        ...envelope,
        shopId: s2.shopId,
        shopSessionId: s2.sessionId,
        actorMembershipId: w2.membershipId,
        payloadVersion,
      });

      // The SQL 452 residue-free match uses a non-till expense. A Worker — the only 13.4
      // claimant (Owner claims are deferred, DQ-9) — cannot record one: evidence only, reported.
      const expense = inShop2(
        op(w2, w2Device, 3, 'expense.record', {
          expenseId: randomUUID(),
          categoryCode: 'supplies',
          description: 'Claim match',
          amountCents: '100',
          paymentSource: 'non_till',
        }),
        2,
      );
      const recordedExpense = await rpc(w2.token, 'expense_record', { p_envelope: expense });
      console.info('RES-T5 Worker non-till expense', recordedExpense.state, recordedExpense.code);
      expect(recordedExpense).toMatchObject({ state: 'rejected', code: 'not_authorized' });

      // L-04: a match whose accepted operation left canonical residue (a posted cash sale) never
      // verifies: integrity row, unresolved, the claim stays open.
      const sale = inShop2(
        op(w2, w2Device, 4, 'sale.create', {
          saleId: randomUUID(),
          lines: [
            {
              lineId: randomUUID(),
              productId: s2.productId,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: s2.priceId,
              expectedLineTotalCents: '100',
            },
          ],
          payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '100' }],
        }),
        2,
      );
      expect((await rpc(w2.token, 'create_sale', { p_envelope: sale })).state).toBe('accepted');
      const residue = await claimAndCheck(sale);
      console.info(
        'RES-T5 residue match',
        residue.dispositions,
        'closesSubject',
        residue.closesSubject,
      );
      expect(
        residue.dispositions.some(
          (row) =>
            row.domain === 'integrity' &&
            row.tier === 'unresolved' &&
            row.code === 'canonical_residue_present',
        ),
      ).toBe(true);
      expect(residue.dispositions.some((row) => row.tier === 'verified')).toBe(false);
      expect(residue.closesSubject).toBe(false);
    },
  );
});
