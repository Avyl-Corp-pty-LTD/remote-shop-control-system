import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const databaseUrl = process.env.RCSS_TEST_DB_URL;
const targetContainer = process.env.RCSS_S3D_TEST_DB_CONTAINER;
const expectedContainer = 'rcss-s14-internal-s3d-expense-20261102-db';
const expectedDatabase = 'luna_s3d_expense_seed_20261030';
const expectedSystemIdentifier = '7703584262823354421';
const containerTarget = targetContainer === expectedContainer;
if ((targetContainer && !containerTarget) || (!databaseUrl && !containerTarget))
  throw new Error('Run this test through the approved disposable Supabase wrapper.');

const psqlArgs = containerTarget
  ? [
      'exec',
      '-i',
      targetContainer,
      'psql',
      '-X',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'postgres',
      '-d',
      expectedDatabase,
    ]
  : null;
function psql(sql) {
  return execFileSync(
    containerTarget ? 'docker' : 'psql',
    containerTarget ? psqlArgs : ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', databaseUrl],
    {
      input: sql,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  ).trim();
}

function psqlAsync(sql) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      containerTarget ? 'docker' : 'psql',
      containerTarget ? psqlArgs : ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', databaseUrl],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 ? resolve(stdout.trim()) : reject(new Error(`psql exited ${code}: ${stderr}`)),
    );
    child.stdin.end(sql);
  });
}

if (containerTarget) {
  const identity = psql(
    `select current_database()||'|'||(select system_identifier::text from pg_catalog.pg_control_system())||'|'||current_setting('server_version_num')||'|'||(select count(*)::text||'|'||max(version) from supabase_migrations.schema_migrations);`,
  );
  assert.equal(
    identity,
    `${expectedDatabase}|${expectedSystemIdentifier}|170011|180|20261106170000`,
    'container target is the explicitly approved isolated PG17.11 Sprint 3D database',
  );
  const roleIdentity = execFileSync(
    'docker',
    ['inspect', targetContainer, '--format', '{{json .Config.Labels}}'],
    { encoding: 'utf8' },
  );
  assert.match(
    roleIdentity,
    /rcss-s14-internal-s3d-expense-20261102/u,
    'container carries the isolated Sprint 3D target label',
  );
}

const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
const userId = randomUUID();
const shopId = randomUUID();
const membershipId = randomUUID();
const deviceId = randomUUID();
const sourceOperationId = randomUUID();
const expenseId = randomUUID();
const sourceEnvelope = {
  envelopeVersion: 1,
  operationId: sourceOperationId,
  operationType: 'owner.expense.record_off_session',
  payloadVersion: 1,
  shopId,
  actorId: userId,
  actorMembershipId: membershipId,
  deviceId,
  localSequence: 1,
  shopSessionId: null,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: {
    expenseId,
    categoryCode: 'utilities',
    description: 'Correction race source fixture',
    amountCents: '76543',
    paymentSource: 'non_till',
  },
};
const claims = JSON.stringify({ sub: userId, role: 'authenticated', aud: 'authenticated' });
const sourceCall = `set role authenticated;
select set_config('request.jwt.claim.sub',${q(userId)},false);
select set_config('request.jwt.claims',${q(claims)},false);
select public.owner_record_off_session_expense_v1(${q(JSON.stringify(sourceEnvelope))}::jsonb);`;

psql(`
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values (${q(userId)},'authenticated','authenticated',${q(`${userId}@s3d.test`)},'',clock_timestamp(),'{}','{}');
insert into public.shops(id,name) values (${q(shopId)},'Sprint 3D correction race fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values (${q(membershipId)},${q(shopId)},${q(userId)},'owner');
insert into public.devices(shop_id,id,first_seen_by) values (${q(shopId)},${q(deviceId)},${q(userId)});
`);
const sourceResult = JSON.parse(psql(sourceCall).split('\n').at(-1));
assert.equal(sourceResult.state, 'accepted', 'eligible non-till source expense is accepted');

function correctionEnvelope(sequence, reason) {
  return {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'owner.expense.correct',
    payloadVersion: 1,
    shopId,
    actorId: userId,
    actorMembershipId: membershipId,
    deviceId,
    localSequence: sequence,
    shopSessionId: null,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: { originalExpenseId: expenseId, correctionType: 'erroneous_reversal', reason },
  };
}

function correctionCall(envelope) {
  return `set role authenticated;
select set_config('request.jwt.claim.sub',${q(userId)},false);
select set_config('request.jwt.claims',${q(claims)},false);
select public.owner_correct_expense_v1(${q(JSON.stringify(envelope))}::jsonb);`;
}

const correctionOne = correctionEnvelope(2, 'Concurrent correction request one');
const correctionTwo = correctionEnvelope(3, 'Concurrent correction request two');
const [firstRaw, secondRaw] = await Promise.all([
  psqlAsync(correctionCall(correctionOne)),
  psqlAsync(correctionCall(correctionTwo)),
]);
const outcomes = [firstRaw, secondRaw].map((value) => JSON.parse(value.split('\n').at(-1)));
assert.deepEqual(
  outcomes.map((item) => item.state).sort(),
  ['accepted', 'rejected'],
  'the concurrent race accepts one correction and rejects the other',
);
assert.equal(outcomes.filter((item) => item.code === 'expense_already_corrected').length, 1);
const winnerEnvelope = outcomes[0].state === 'accepted' ? correctionOne : correctionTwo;
const winnerReplay = JSON.parse(psql(correctionCall(winnerEnvelope)).split('\n').at(-1));
assert.equal(
  winnerReplay.replayed,
  true,
  'the winning correction operation remains exactly replayable',
);

const stored = JSON.parse(
  psql(`select jsonb_build_object(
    'correctionFacts',(select count(*) from public.owner_expense_corrections where shop_id=${q(shopId)} and original_expense_id=${q(expenseId)}),
    'acceptedCorrections',(select count(*) from public.operations where shop_id=${q(shopId)} and operation_type='owner.expense.correct' and state='accepted'),
    'cashMovements',(select count(*) from public.cash_movements where shop_id=${q(shopId)} and operation_id in
      (select operation_id from public.operations where shop_id=${q(shopId)} and operation_type='owner.expense.correct')),
    'stockMovements',(select count(*) from public.inventory_movements where shop_id=${q(shopId)} and operation_id in
      (select operation_id from public.operations where shop_id=${q(shopId)} and operation_type='owner.expense.correct')));`),
);
assert.deepEqual(stored, {
  correctionFacts: 1,
  acceptedCorrections: 1,
  cashMovements: 0,
  stockMovements: 0,
});
console.log(
  JSON.stringify(
    {
      result: 'PASS',
      target: containerTarget ? expectedDatabase : 'approved-wrapper-target',
      sourceExpense: 'accepted non-till Owner expense',
      outcomes: outcomes.map(({ state, code, resultCode, replayed }) => ({
        state,
        code,
        resultCode,
        replayed,
      })),
      winnerReplay,
      stored,
      assertions: [
        'exactly one accepted correction',
        'losing distinct request rejected expense_already_corrected',
        'winner exact replay',
        'one correction fact',
        'zero cash movements',
        'zero stock movements',
      ],
    },
    null,
    2,
  ),
);
