import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const databaseUrl = process.env.RCSS_S3C_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('RCSS_S3C_TEST_DATABASE_URL is required.');

function psql(sql) {
  return execFileSync(
    'psql',
    ['--no-psqlrc', '--tuples-only', '--no-align', '--set', 'ON_ERROR_STOP=1', databaseUrl],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  ).trim();
}

function psqlAsync(sql) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'psql',
      ['--no-psqlrc', '--tuples-only', '--no-align', '--set', 'ON_ERROR_STOP=1', databaseUrl],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`psql exited ${code}: ${stderr}`));
      else resolve(stdout.trim());
    });
    child.stdin.end(sql);
  });
}

const suffix = randomUUID().replaceAll('-', '');
const userId = `${suffix.slice(0, 8)}-0000-4000-8000-${suffix.slice(8, 20)}`;
const shopId = `${suffix.slice(0, 8)}-1000-4000-8000-${suffix.slice(8, 20)}`;
const membershipId = `${suffix.slice(0, 8)}-2000-4000-8000-${suffix.slice(8, 20)}`;
const deviceId = `${suffix.slice(0, 8)}-3000-4000-8000-${suffix.slice(8, 20)}`;
const operationId = randomUUID();
const expenseId = randomUUID();

psql(`
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values ('${userId}','authenticated','authenticated','${suffix}@s3c.test','',clock_timestamp(),'{}','{}');
insert into public.shops(id,name) values ('${shopId}','Sprint 3C concurrency fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values ('${membershipId}','${shopId}','${userId}','owner');
`);

const envelope = {
  envelopeVersion: 1,
  operationId,
  operationType: 'owner.expense.record_off_session',
  payloadVersion: 1,
  shopId,
  actorId: userId,
  actorMembershipId: membershipId,
  deviceId,
  localSequence: 840001,
  shopSessionId: null,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: {
    expenseId,
    categoryCode: 'utilities',
    description: 'Concurrent duplicate fixture',
    amountCents: '76543',
    paymentSource: 'non_till',
  },
};
const encodedEnvelope = JSON.stringify(envelope).replaceAll("'", "''");
const claims = JSON.stringify({
  sub: userId,
  role: 'authenticated',
  aud: 'authenticated',
}).replaceAll("'", "''");
const call = `
set role authenticated;
select set_config('request.jwt.claim.sub','${userId}',false);
select set_config('request.jwt.claims','${claims}',false);
select jsonb_build_object('state',r->>'state','replayed',r->>'replayed','operationId',r->>'operationId',
  'businessDate',r->>'businessDate','recordedAt',r->>'recordedAt')
from (select public.owner_record_off_session_expense_v1('${encodedEnvelope}'::jsonb) r) result;
`;

const results = await Promise.all([psqlAsync(call), psqlAsync(call)]);
const parsed = results.map((value) => JSON.parse(value.split('\n').at(-1)));
assert.equal(parsed.length, 2);
assert.ok(
  parsed.every((result) => result.state === 'accepted' && result.operationId === operationId),
);
assert.deepEqual(parsed.map((result) => result.replayed).sort(), ['false', 'true']);
assert.equal(parsed[0].businessDate, parsed[1].businessDate);
assert.equal(parsed[0].recordedAt, parsed[1].recordedAt);

const stored = JSON.parse(
  psql(`select jsonb_build_object('operationCount',count(distinct o.operation_id),
    'expenseCount',count(distinct e.id),'cashMovementCount',(select count(*) from public.cash_movements m
      where m.shop_id='${shopId}' and m.operation_id='${operationId}'),
    'stockMovementCount',(select count(*) from public.inventory_movements im
      where im.shop_id='${shopId}' and im.operation_id='${operationId}'))
    from public.operations o left join public.expenses e on e.shop_id=o.shop_id and e.operation_id=o.operation_id
    where o.shop_id='${shopId}' and o.operation_id='${operationId}';`),
);
assert.deepEqual(stored, {
  operationCount: 1,
  expenseCount: 1,
  cashMovementCount: 0,
  stockMovementCount: 0,
});
console.log(
  'PASS off-session concurrent duplicate: one accepted operation, one immutable expense, one original replay',
);
