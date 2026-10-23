import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  admin,
  apiUrl,
  createEvidenceFixture,
  createIntent,
  env,
  q,
  request,
  rpc,
  serviceKey,
  sql,
  uuid,
} from './evidence-test-fixtures.mjs';

const root = resolve(import.meta.dirname, '..');
const functionUrl = `${apiUrl}/functions/v1/finalize-evidence`;

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])));
  return Buffer.concat([length, typeBytes, data, crc]);
}

function pngBytes() {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    signature,
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0, 255]))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function startBarrier(commands, readyMarker) {
  const child = spawn('psql', [env.DB_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    errors += chunk;
  });
  child.stdin.write(`${commands}\nselect ${q(readyMarker)};\n`);
  return {
    output: () => output,
    errors: () => errors,
    async ready() {
      await waitFor(() => output.includes(readyMarker), `${readyMarker} barrier`);
      if (child.exitCode !== null) throw new Error(`Barrier exited: ${errors}`);
    },
    async release() {
      child.stdin.write(`commit; select ${q(`${readyMarker}_RELEASED`)};\n`);
      await waitFor(() => output.includes(`${readyMarker}_RELEASED`), `${readyMarker} release`);
      child.stdin.end();
      await new Promise((resolvePromise) => child.once('exit', resolvePromise));
    },
    async close() {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await new Promise((resolvePromise) => child.once('exit', resolvePromise));
    },
  };
}

async function waitFor(predicate, label, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function blockedQueryCount(fragments) {
  const alternatives = fragments
    .map((fragment) => `query ilike ${q(`%${fragment}%`)}`)
    .join(' or ');
  return Number(
    sql(`select count(*) from pg_stat_activity where wait_event_type='Lock' and (${alternatives})`),
  );
}

async function waitForBlocked(fragments, count, label) {
  await waitFor(() => blockedQueryCount(fragments) >= count, `${count} blocked ${label}`);
}

async function startFunctionServer() {
  const directory = mkdtempSync(join(tmpdir(), 'avyl-evidence-race-edge-'));
  const envFile = join(directory, 'edge.env');
  writeFileSync(
    envFile,
    `SUPABASE_URL=${apiUrl}\nSUPABASE_ANON_KEY=${env.ANON_KEY}\nSUPABASE_SERVICE_ROLE_KEY=${serviceKey}\n`,
    { mode: 0o600 },
  );
  const child = spawn('pnpm', ['exec', 'supabase', 'functions', 'serve', '--env-file', envFile], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, SUPABASE_TELEMETRY_DISABLED: 'true' },
    detached: true,
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    output += chunk;
  });
  await waitFor(
    async () => {
      try {
        const response = await fetch(functionUrl, {
          method: 'GET',
          signal: AbortSignal.timeout(1000),
        });
        return [401, 405].includes(response.status);
      } catch {
        return false;
      }
    },
    'finalize-evidence Edge Function readiness',
    90_000,
  );
  return {
    output: () =>
      output.replaceAll(env.ANON_KEY ?? '', '[redacted]').replaceAll(serviceKey, '[redacted]'),
    async close() {
      try {
        if (child.exitCode === null) {
          try {
            process.kill(-child.pid, 'SIGTERM');
          } catch {
            child.kill('SIGTERM');
          }
          await new Promise((resolvePromise) => {
            if (child.exitCode !== null) resolvePromise();
            else child.once('exit', resolvePromise);
          });
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  };
}

function upload(user, objectPath, bytes) {
  return request(`/storage/v1/object/shop-evidence/${objectPath}`, {
    token: user.token,
    method: 'POST',
    body: new Uint8Array(bytes),
    headers: { 'Content-Type': 'image/png', 'x-upsert': 'false' },
  });
}

function finalize(user, evidenceId) {
  return (async () => {
    let lastResponse;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      lastResponse = await fetch(functionUrl, {
        method: 'POST',
        headers: {
          apikey: env.ANON_KEY,
          Authorization: `Bearer ${user.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ evidence_id: evidenceId }),
        signal: AbortSignal.timeout(60_000),
      });
      if (![502, 503].includes(lastResponse.status) || attempt === 2) return lastResponse;
      await lastResponse.clone().arrayBuffer();
    }
    return lastResponse;
  })();
}

async function commitEvidence(fixture, user, edge, subjectId = fixture.amendmentId) {
  const made = await createIntent(fixture, user, uuid(), subjectId);
  assert.equal(made.response.status, 200, JSON.stringify(made.body));
  const uploaded = await upload(user, made.value.object_path, pngBytes());
  assert.equal(uploaded.response.status, 200, JSON.stringify(uploaded.body));
  const committed = await finalize(user, made.value.evidence_id);
  assert.equal(
    committed.status,
    200,
    `${await committed.clone().text()}\n${edge.output().slice(-2000)}`,
  );
  return made.value;
}

function evidenceConsumerSnapshot(fixture) {
  const shop = `${q(fixture.shopId)}::uuid`;
  const sale = `${q(fixture.saleId)}::uuid`;
  const session = `${q(fixture.sessionId)}::uuid`;
  return sql(`select jsonb_build_object(
    'sale',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from private.effective_sale_lines(${shop},${sale}) x),
    'tender',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.sale_tender_view x where x.shop_id=${shop}),
    'cashPosition',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from private._cash_position_view x where x.shop_id=${shop}),
    'cashBasis',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from private.cash_session_basis(${shop},${session}) x),
    'inventory',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.inventory_balance_view x where x.shop_id=${shop}),
    'stockCount',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.stock_counts x where x.shop_id=${shop}),
    'stockReconciliation',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.stock_reconciliation_decisions x where x.shop_id=${shop}),
    'credit',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.credit_obligation_view x where x.shop_id=${shop}),
    'deposit',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.bank_deposit_view x where x.shop_id=${shop}),
    'purchase',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.purchases x where x.shop_id=${shop}),
    'receipt',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.receipts x where x.shop_id=${shop})
  )::text`);
}

const fixture = await createEvidenceFixture('evidence-race');
const edge = await startFunctionServer();
const barriers = [];
try {
  const { owner, worker, otherWorker, foreignOwner } = fixture;

  const sameKeyRequest = uuid();
  const sameKeyBarrier = startBarrier(
    `begin; select id from public.shop_memberships where id=${q(worker.membershipId)}::uuid for update;`,
    'EVIDENCE_SAME_KEY_HELD',
  );
  barriers.push(sameKeyBarrier);
  await sameKeyBarrier.ready();
  const sameKeyCalls = Promise.all([
    createIntent(fixture, worker, sameKeyRequest),
    createIntent(fixture, worker, sameKeyRequest),
  ]);
  await waitForBlocked(['create_evidence_upload_intent'], 2, 'same-key intent contenders');
  await sameKeyBarrier.release();
  const sameKeyResults = await sameKeyCalls;
  assert.ok(
    sameKeyResults.every((result) => result.response.status === 200),
    JSON.stringify(sameKeyResults.map((result) => result.body)),
  );
  assert.equal(
    sameKeyResults[0].value.evidence_id,
    sameKeyResults[1].value.evidence_id,
    'two blocked devices receive the same intent ID',
  );
  assert.equal(
    sameKeyResults[0].value.object_path,
    sameKeyResults[1].value.object_path,
    'same-key replay returns the immutable same Storage path',
  );

  const changedKeyRequest = uuid();
  const changedKeyBarrier = startBarrier(
    `begin; select id from public.shop_memberships where id=${q(worker.membershipId)}::uuid for update;`,
    'EVIDENCE_CHANGED_KEY_HELD',
  );
  barriers.push(changedKeyBarrier);
  await changedKeyBarrier.ready();
  const changedKeyCalls = Promise.all([
    createIntent(fixture, worker, changedKeyRequest, fixture.amendmentId),
    createIntent(fixture, worker, changedKeyRequest, fixture.secondAmendmentId),
  ]);
  await waitForBlocked(['create_evidence_upload_intent'], 2, 'changed-binding intent contenders');
  await changedKeyBarrier.release();
  const changedKeyResults = await changedKeyCalls;
  assert.equal(
    changedKeyResults.filter((result) => result.response.status === 200).length,
    1,
    'same idempotency key with different canonical binding has exactly one winner',
  );
  assert.equal(
    changedKeyResults.filter((result) => result.response.status >= 400).length,
    1,
    'changed intent binding conflicts for the losing contender',
  );

  const doubleFinalizeIntent = await createIntent(fixture, worker);
  assert.equal(
    (await upload(worker, doubleFinalizeIntent.value.object_path, pngBytes())).response.status,
    200,
  );
  const doubleFinalizeBarrier = startBarrier(
    `begin; select evidence_id from private.evidence_records where evidence_id=${q(doubleFinalizeIntent.value.evidence_id)}::uuid for update;`,
    'EVIDENCE_DOUBLE_FINALIZE_HELD',
  );
  barriers.push(doubleFinalizeBarrier);
  await doubleFinalizeBarrier.ready();
  const doubleFinalizeCalls = Promise.all([
    finalize(worker, doubleFinalizeIntent.value.evidence_id),
    finalize(worker, doubleFinalizeIntent.value.evidence_id),
  ]);
  await waitForBlocked(['evidence_finalize_context'], 2, 'double-finalization contenders');
  await doubleFinalizeBarrier.release();
  const doubleFinalizeResponses = await doubleFinalizeCalls;
  const doubleFinalizeBodies = await Promise.all(
    doubleFinalizeResponses.map(async (response) => ({
      status: response.status,
      body: await response.json(),
    })),
  );
  assert.ok(
    doubleFinalizeBodies.every(
      (result) => result.status === 200 && result.body.status === 'COMMITTED',
    ),
    JSON.stringify(doubleFinalizeBodies),
  );
  assert.equal(
    doubleFinalizeBodies[0].body.finalized_at,
    doubleFinalizeBodies[1].body.finalized_at,
    'concurrent finalization returns one stable commit observation',
  );
  assert.equal(
    sql(
      `select count(*) from private.evidence_state_transitions where evidence_id=${q(doubleFinalizeIntent.value.evidence_id)}::uuid and to_state='COMMITTED'`,
    ),
    '1',
    'double finalization appends exactly one COMMITTED transition',
  );

  const ownerCommitted = await commitEvidence(fixture, worker, edge);
  for (const actor of [foreignOwner]) {
    assert.notEqual(
      (
        await rpc(actor.token, 'review_evidence', {
          p_evidence_id: ownerCommitted.evidence_id,
          p_decision: 'ACCEPTED',
          p_reason_code: 'foreign_owner',
        })
      ).response.status,
      200,
      'foreign-shop Owner cannot review',
    );
    assert.notEqual(
      (
        await rpc(actor.token, 'revoke_evidence', {
          p_evidence_id: ownerCommitted.evidence_id,
          p_reason_code: 'foreign_owner',
        })
      ).response.status,
      200,
      'foreign-shop Owner cannot revoke',
    );
  }

  const reviewLockOrderBarrier = startBarrier(
    `begin; select id from public.shop_memberships where id=${q(owner.membershipId)}::uuid for update;`,
    'EVIDENCE_REVIEW_MEMBERSHIP_FIRST_HELD',
  );
  barriers.push(reviewLockOrderBarrier);
  await reviewLockOrderBarrier.ready();
  const membershipBlockedReview = rpc(owner.token, 'review_evidence', {
    p_evidence_id: ownerCommitted.evidence_id,
    p_decision: 'ACCEPTED',
    p_reason_code: 'lock_order_review',
  });
  await waitForBlocked(['review_evidence'], 1, 'membership-first review');
  assert.equal(
    sql(
      `select evidence_id from private.evidence_records where evidence_id=${q(ownerCommitted.evidence_id)}::uuid for update nowait`,
    ),
    ownerCommitted.evidence_id,
    'review waits on current membership before acquiring the evidence row',
  );
  await reviewLockOrderBarrier.release();
  assert.equal((await membershipBlockedReview).response.status, 200);

  const revokeLockOrderEvidence = await commitEvidence(fixture, worker, edge);
  const revokeLockOrderBarrier = startBarrier(
    `begin; select id from public.shop_memberships where id=${q(owner.membershipId)}::uuid for update;`,
    'EVIDENCE_REVOKE_MEMBERSHIP_FIRST_HELD',
  );
  barriers.push(revokeLockOrderBarrier);
  await revokeLockOrderBarrier.ready();
  const membershipBlockedRevoke = rpc(owner.token, 'revoke_evidence', {
    p_evidence_id: revokeLockOrderEvidence.evidence_id,
    p_reason_code: 'lock_order_revoke',
  });
  await waitForBlocked(['revoke_evidence'], 1, 'membership-first revocation');
  assert.equal(
    sql(
      `select evidence_id from private.evidence_records where evidence_id=${q(revokeLockOrderEvidence.evidence_id)}::uuid for update nowait`,
    ),
    revokeLockOrderEvidence.evidence_id,
    'revocation waits on current membership before acquiring the evidence row',
  );
  await revokeLockOrderBarrier.release();
  assert.equal((await membershipBlockedRevoke).response.status, 200);

  const reviewRevokeEvidence = await commitEvidence(fixture, worker, edge);
  const reviewRevokeBarrier = startBarrier(
    `begin; select evidence_id from private.evidence_records where evidence_id=${q(reviewRevokeEvidence.evidence_id)}::uuid for update;`,
    'EVIDENCE_REVIEW_REVOKE_HELD',
  );
  barriers.push(reviewRevokeBarrier);
  await reviewRevokeBarrier.ready();
  const reviewRace = rpc(owner.token, 'review_evidence', {
    p_evidence_id: reviewRevokeEvidence.evidence_id,
    p_decision: 'ACCEPTED',
    p_reason_code: 'race_review',
  });
  const revokeRace = rpc(owner.token, 'revoke_evidence', {
    p_evidence_id: reviewRevokeEvidence.evidence_id,
    p_reason_code: 'race_revoke',
  });
  await waitForBlocked(['review_evidence', 'revoke_evidence'], 2, 'review/revocation contenders');
  await reviewRevokeBarrier.release();
  const [reviewResult, revokeResult] = await Promise.all([reviewRace, revokeRace]);
  assert.ok(
    [200, 400, 409].includes(reviewResult.response.status),
    'review resolves in the evidence-row lock order',
  );
  assert.equal(revokeResult.response.status, 200, JSON.stringify(revokeResult.body));
  assert.equal(
    sql(
      `select state from private.evidence_records where evidence_id=${q(reviewRevokeEvidence.evidence_id)}::uuid`,
    ),
    'REVOKED',
  );
  assert.ok(
    ['0', '1'].includes(
      sql(
        `select count(*) from private.evidence_reviews where evidence_id=${q(reviewRevokeEvidence.evidence_id)}::uuid`,
      ),
    ),
    'review/revoke race appends at most the review that acquired the row first',
  );

  const reviewDecisionsEvidence = await commitEvidence(fixture, worker, edge);
  const reviewDecisionsBarrier = startBarrier(
    `begin; select evidence_id from private.evidence_records where evidence_id=${q(reviewDecisionsEvidence.evidence_id)}::uuid for update;`,
    'EVIDENCE_TWO_REVIEWS_HELD',
  );
  barriers.push(reviewDecisionsBarrier);
  await reviewDecisionsBarrier.ready();
  const twoReviews = Promise.all([
    rpc(owner.token, 'review_evidence', {
      p_evidence_id: reviewDecisionsEvidence.evidence_id,
      p_decision: 'ACCEPTED',
      p_reason_code: 'first_review',
    }),
    rpc(owner.token, 'review_evidence', {
      p_evidence_id: reviewDecisionsEvidence.evidence_id,
      p_decision: 'REJECTED',
      p_reason_code: 'second_review',
    }),
  ]);
  await waitForBlocked(['review_evidence'], 2, 'two review decisions');
  await reviewDecisionsBarrier.release();
  const twoReviewResults = await twoReviews;
  assert.ok(
    twoReviewResults.every((result) => result.response.status === 200),
    JSON.stringify(twoReviewResults.map((result) => result.body)),
  );
  const reviewSequence = sql(
    `select string_agg(review_seq::text||':'||decision,',' order by review_seq) from private.evidence_reviews where evidence_id=${q(reviewDecisionsEvidence.evidence_id)}::uuid`,
  );
  const sequenceParts = reviewSequence.split(',');
  assert.deepEqual(
    sequenceParts.map((part) => part.split(':')[0]),
    ['1', '2'],
    'concurrent review decisions allocate per-evidence sequences under the evidence row lock',
  );
  assert.deepEqual(
    sequenceParts.map((part) => part.split(':')[1]).sort(),
    ['ACCEPTED', 'REJECTED'],
    'both concurrent review decisions remain append-only regardless of lock acquisition order',
  );

  const finalizeRevokeEvidence = await commitEvidence(fixture, worker, edge);
  const finalizeRevokeBarrier = startBarrier(
    `begin; select evidence_id from private.evidence_records where evidence_id=${q(finalizeRevokeEvidence.evidence_id)}::uuid for update;`,
    'EVIDENCE_FINALIZE_REVOKE_HELD',
  );
  barriers.push(finalizeRevokeBarrier);
  const finalizerRace = finalize(worker, finalizeRevokeEvidence.evidence_id);
  const revokerRace = rpc(owner.token, 'revoke_evidence', {
    p_evidence_id: finalizeRevokeEvidence.evidence_id,
    p_reason_code: 'finalize_race',
  });
  await waitForBlocked(
    ['evidence_finalize_context', 'revoke_evidence'],
    2,
    'finalization/revocation contenders',
  );
  const financialBeforeRace = evidenceConsumerSnapshot(fixture);
  await finalizeRevokeBarrier.release();
  const [finalizerResponse, revokerResponse] = await Promise.all([finalizerRace, revokerRace]);
  assert.ok(
    [200, 409, 410].includes(finalizerResponse.status),
    `finalizer resolves in the evidence lock order (${finalizerResponse.status})`,
  );
  assert.equal(revokerResponse.response.status, 200, JSON.stringify(revokerResponse.body));
  assert.equal(
    sql(
      `select state from private.evidence_records where evidence_id=${q(finalizeRevokeEvidence.evidence_id)}::uuid`,
    ),
    'REVOKED',
  );
  assert.equal(
    evidenceConsumerSnapshot(fixture),
    financialBeforeRace,
    'financial consumers remain unchanged while evidence finalization/revocation contend',
  );

  const concurrentReadEvidence = await commitEvidence(fixture, worker, edge);
  const readRevocationBarrier = startBarrier(
    `begin; update public.shop_memberships set revoked_at=clock_timestamp() where id=${q(worker.membershipId)}::uuid;`,
    'EVIDENCE_READ_MEMBERSHIP_REVOKE_HELD',
  );
  barriers.push(readRevocationBarrier);
  await readRevocationBarrier.ready();
  const inFlightRead = await request(
    `/storage/v1/object/authenticated/shop-evidence/${concurrentReadEvidence.object_path}`,
    {
      token: worker.token,
    },
  );
  assert.equal(
    inFlightRead.response.status,
    200,
    'an in-flight read observes membership before revocation commits',
  );
  await readRevocationBarrier.release();
  const afterRevocationRead = await request(
    `/storage/v1/object/authenticated/shop-evidence/${concurrentReadEvidence.object_path}`,
    {
      token: worker.token,
    },
  );
  assert.ok(
    afterRevocationRead.response.status >= 400,
    'the next read is denied after membership revocation commits',
  );

  const uploadRaceIntent = await createIntent(
    fixture,
    otherWorker,
    uuid(),
    fixture.secondAmendmentId,
  );
  assert.equal(uploadRaceIntent.response.status, 200, JSON.stringify(uploadRaceIntent.body));
  const uploadRevocationBarrier = startBarrier(
    `begin; update public.shop_memberships set revoked_at=clock_timestamp() where id=${q(otherWorker.membershipId)}::uuid;`,
    'EVIDENCE_UPLOAD_MEMBERSHIP_REVOKE_HELD',
  );
  barriers.push(uploadRevocationBarrier);
  await uploadRevocationBarrier.ready();
  const raceUpload = await upload(otherWorker, uploadRaceIntent.value.object_path, pngBytes());
  assert.equal(raceUpload.response.status, 200, JSON.stringify(raceUpload.body));
  await uploadRevocationBarrier.release();
  const uploadRaceFinalize = await finalize(otherWorker, uploadRaceIntent.value.evidence_id);
  assert.equal(
    uploadRaceFinalize.status,
    403,
    `${await uploadRaceFinalize.clone().text()}\n${edge.output().slice(-2000)}`,
  );
  assert.equal(
    sql(
      `select state from private.evidence_records where evidence_id=${q(uploadRaceIntent.value.evidence_id)}::uuid`,
    ),
    'PENDING_UPLOAD',
    'a racing upload may leave pending bytes, but revoked membership prevents trusted finalization',
  );
  assert.equal(
    sql(
      `select count(*) from private.eligible_evidence_for_operation(${q(fixture.shopId)}::uuid,${q(fixture.amendmentOperationId)}::uuid,'correction_support',1) where evidence_id=${q(uploadRaceIntent.value.evidence_id)}::uuid`,
    ),
    '0',
  );

  const revokedOwnerMembership = await admin(
    `/rest/v1/shop_memberships?id=eq.${fixture.revokedOwner.membershipId}`,
    'PATCH',
    {
      revoked_at: new Date().toISOString(),
    },
  );
  assert.ok([200, 204].includes(revokedOwnerMembership.response.status));
  for (const operation of [
    rpc(fixture.revokedOwner.token, 'review_evidence', {
      p_evidence_id: ownerCommitted.evidence_id,
      p_decision: 'ACCEPTED',
      p_reason_code: 'revoked_owner',
    }),
    rpc(fixture.revokedOwner.token, 'revoke_evidence', {
      p_evidence_id: ownerCommitted.evidence_id,
      p_reason_code: 'revoked_owner',
    }),
  ])
    assert.notEqual(
      (await operation).response.status,
      200,
      'revoked Owner cannot review or revoke',
    );

  console.log('evidence deterministic lock-barrier concurrency acceptance passed');
} finally {
  for (const barrier of barriers.reverse()) await barrier.close();
  await edge.close();
}
