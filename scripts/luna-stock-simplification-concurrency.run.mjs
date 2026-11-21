import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadInternalProfile, verifyInternalTarget } from './internal-disposable-target.mjs';

const workdir = resolve(process.env.RCSS_TEST_WORKDIR ?? '');
const profilePath = process.env.RCSS_INTERNAL_TEST_PROFILE;
if (!profilePath || !process.env.RCSS_TEST_WORKDIR)
  throw new Error(
    'Set RCSS_INTERNAL_TEST_PROFILE and RCSS_TEST_WORKDIR to the dedicated internal target.',
  );
const profile = loadInternalProfile(profilePath, workdir);
const dockerContext = 'desktop-linux';
const runDocker = (command, args, options) =>
  execFileSync(
    command,
    command === 'docker' ? ['--context', dockerContext, ...args] : args,
    options,
  );
const proof = verifyInternalTarget(profile, { run: runDocker, expectedWorkdir: workdir });
const sourceVersions = readdirSync(new URL('../supabase/migrations/', import.meta.url))
  .filter((name) => name.endsWith('.sql'))
  .map((name) => name.slice(0, 14))
  .sort();
const docker = (args, input) =>
  runDocker('docker', args, {
    encoding: 'utf8',
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
const db = profile.dbContainer;
const admin = (text) =>
  docker(
    [
      'exec',
      '-i',
      db,
      'psql',
      '-X',
      '-q',
      '-A',
      '-t',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    text,
  );
const ledger = admin('select version from supabase_migrations.schema_migrations order by version;')
  .split(/\r?\n/u)
  .filter(Boolean);
assert.deepEqual(ledger, sourceVersions, 'live migration ledger differs from source');
assert.match(
  proof.databaseIdentity,
  new RegExp(
    `^postgres\\|\\d{10,20}\\|170011\\|${sourceVersions.length}\\|${sourceVersions.at(-1)}$`,
    'u',
  ),
);
assert.equal(
  admin(
    "select count(*) from public.shops where id<>'00000000-0000-4000-8000-000000000001' or name<>'AVYL Local Demo Shop';",
  ),
  '0',
  'concurrency harness permits only the repository seed shop before creating synthetic fixtures',
);
assert.equal(
  admin('select count(*) from public.operations;'),
  '0',
  'concurrency harness requires no pre-existing operations',
);
assert.equal(
  admin('select count(*) from private.inventory_costing_release_approvals;'),
  '0',
  'concurrency harness requires no pre-existing test approval',
);

const runTag = `luna-stock-race-${randomUUID().slice(0, 8)}`;
const id = () => randomUUID();
const sessions = new Set();
let writesStarted = false;
const ps = (sql) => admin(`${sql}\n`);

class PsqlSession {
  constructor(label) {
    this.label = label;
    this.lines = [];
    this.failure = null;
    this.appName = `${runTag}-${label}`;
    this.proc = spawn(
      'docker',
      [
        '--context',
        dockerContext,
        'exec',
        '-i',
        '-e',
        `PGAPPNAME=${this.appName}`,
        db,
        'psql',
        '-X',
        '-q',
        '-A',
        '-t',
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-v',
        'ON_ERROR_STOP=0',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    this.exited = new Promise((resolvePromise) => this.proc.once('exit', resolvePromise));
    for (const stream of [this.proc.stdout, this.proc.stderr]) {
      let buffer = '';
      stream.on('data', (chunk) => {
        buffer += chunk;
        const rows = buffer.split(/\r?\n/u);
        buffer = rows.pop() ?? '';
        for (const line of rows.filter(Boolean)) {
          this.lines.push(line);
          if (/^(ERROR|FATAL|PANIC|psql:)/u.test(line))
            this.failure ??= new Error(`${label}: ${line}`);
        }
      });
    }
    sessions.add(this);
  }

  send(sql) {
    this.proc.stdin.write(`${sql}\n`);
  }

  async waitFor(expression, timeoutMs = 30_000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (this.failure) throw this.failure;
      const hit = this.lines.find((line) => expression.test(line));
      if (hit) return hit;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
    }
    throw new Error(
      `${this.label}: timed out waiting for ${expression}; recent=${JSON.stringify(this.lines.slice(-8))}`,
    );
  }

  async close() {
    this.proc.stdin.end();
    const timeout = new Promise((resolvePromise) =>
      setTimeout(() => resolvePromise('timeout'), 10_000),
    );
    if ((await Promise.race([this.exited, timeout])) === 'timeout') {
      this.proc.kill('SIGKILL');
      throw new Error(`${this.label}: psql did not exit`);
    }
    sessions.delete(this);
  }
}

function userShop(label) {
  const owner = id();
  const worker = id();
  const shop = id();
  const session = id();
  const ownerDevice = id();
  const workerDevice = id();
  const product = id();
  const price = id();
  const ownerMembership = id();
  const workerMembership = id();
  const setupOp = id();
  const now = new Date().toISOString();
  ps(`begin;
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('${owner}','authenticated','authenticated','${runTag}+${label}-owner@example.test','',now(),'{}','{}'),
 ('${worker}','authenticated','authenticated','${runTag}+${label}-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('${shop}','${runTag} ${label}');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('${ownerMembership}','${shop}','${owner}','owner'),('${workerMembership}','${shop}','${worker}','worker');
insert into public.devices(shop_id,id,first_seen_by) values ('${shop}','${ownerDevice}','${owner}'),('${shop}','${workerDevice}','${worker}');
set local role authenticated;
set local request.jwt.claim.sub='${owner}';
set local request.jwt.claims='{"sub":"${owner}","role":"authenticated","aud":"authenticated"}';
select public.open_shop_session('${session}','${shop}');
select public.create_product('${product}','${shop}','${runTag} ${label}','physical','each','fixed','${price}',1000);
select public.inventory_opening_balance(jsonb_build_object('envelopeVersion',1,'operationId','${setupOp}','operationType','inventory.opening_balance','payloadVersion',1,
 'shopId','${shop}','actorId','${owner}','actorMembershipId','${ownerMembership}','deviceId','${ownerDevice}','localSequence',1,'shopSessionId','${session}',
 'clientCreatedAt','${now}','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',jsonb_build_object('openingId','${id()}','lines',jsonb_build_array(
   jsonb_build_object('lineId','${id()}','productId','${product}','quantityThousandths','${label === 'receive' ? '5000' : '10000'}')))));
commit;`);
  return {
    owner,
    worker,
    shop,
    session,
    ownerDevice,
    workerDevice,
    product,
    price,
    ownerMembership,
    workerMembership,
  };
}

function activateCosting(fixture, { basis, valueMinor }) {
  const declarations = [
    {
      productId: fixture.product,
      expectedQuantityThousandths: basis === 'unknown' ? '10000' : '5000',
      basis,
      ...(basis === 'known'
        ? { valueMinor, evidence: 'Verified synthetic opening invoice' }
        : { evidence: 'Synthetic unresolved opening stock' }),
    },
  ];
  const env = JSON.stringify({
    envelopeVersion: 1,
    operationId: id(),
    operationType: 'inventory.costing.activate',
    payloadVersion: 1,
    shopId: fixture.shop,
    actorId: fixture.owner,
    actorMembershipId: fixture.ownerMembership,
    deviceId: fixture.ownerDevice,
    localSequence: 10,
    shopSessionId: fixture.session,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: { calculationContractVersion: 'luna.wac.bounded.v1', declarations },
  }).replaceAll("'", "''");
  const saveSql = declarations
    .map((declaration, index) => {
      const save = JSON.stringify({
        envelopeVersion: 1,
        operationId: id(),
        operationType: 'inventory.costing.declaration_save',
        payloadVersion: 1,
        shopId: fixture.shop,
        actorId: fixture.owner,
        actorMembershipId: fixture.ownerMembership,
        deviceId: fixture.ownerDevice,
        localSequence: index + 2,
        shopSessionId: fixture.session,
        clientCreatedAt: new Date().toISOString(),
        timezone: 'Africa/Johannesburg',
        dependencyIds: [],
        payload: { ...declaration, expectedRevisionId: null },
      }).replaceAll("'", "''");
      return `select public.inventory_costing_declaration_save_v1('${save}'::jsonb)->>'code';`;
    })
    .join('\n');
  const result = admin(
    `begin; set local role authenticated; set local request.jwt.claim.sub='${fixture.owner}'; set local request.jwt.claims='{"sub":"${fixture.owner}","role":"authenticated","aud":"authenticated"}'; ${saveSql} select public.inventory_costing_activate('${env}'::jsonb)->>'code'; select public.activate_shop_session('${fixture.session}'); commit;`,
  )
    .split(/\r?\n/u)
    .filter(Boolean);
  assert.ok(result.includes('costing_activated'), `costing activation failed: ${result.join(',')}`);
}

function envelope(
  fixture,
  { operationId, operationType, payload, actor = fixture.owner, device = fixture.ownerDevice, seq },
) {
  const membership = actor === fixture.owner ? fixture.ownerMembership : fixture.workerMembership;
  return {
    envelopeVersion: 1,
    operationId,
    operationType,
    payloadVersion: operationType === 'sale.create' ? 2 : 1,
    shopId: fixture.shop,
    actorId: actor,
    actorMembershipId: membership,
    deviceId: device,
    localSequence: seq,
    shopSessionId: fixture.session,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  };
}

function writerSql(fixture, fn, request, roleActor) {
  const json = JSON.stringify(request).replaceAll("'", "''");
  return `begin; set local role authenticated; set local request.jwt.claim.sub='${roleActor}'; set local request.jwt.claims='{"sub":"${roleActor}","role":"authenticated","aud":"authenticated"}';
select 'RESULT:'||coalesce(r->>'code',r->>'state')||'|'||coalesce(r->>'replayed','false') from (select public.${fn}('${json}'::jsonb) r) result;`;
}

function saleRequest(fixture, opId, seq, actor = fixture.worker) {
  const quantity = '1000';
  return envelope(fixture, {
    operationId: opId,
    operationType: 'sale.create',
    actor,
    device: actor === fixture.worker ? fixture.workerDevice : fixture.ownerDevice,
    seq,
    payload: {
      saleId: id(),
      payments: [{ paymentId: id(), method: 'card', amountCents: '1000', terminalApproved: true }],
      lines: [
        {
          lineId: id(),
          productId: fixture.product,
          pricingMode: 'fixed',
          quantityThousandths: quantity,
          priceId: fixture.price,
          expectedLineTotalCents: '1000',
        },
      ],
    },
  });
}

function receiveRequest(fixture, opId, seq) {
  return envelope(fixture, {
    operationId: opId,
    operationType: 'inventory.stock_receive',
    payload: {
      receiptId: id(),
      lines: [
        {
          lineId: id(),
          productId: fixture.product,
          quantityThousandths: '5000',
          cost: { basis: 'known', totalCostCents: '10000', evidence: 'Synthetic receipt cost' },
        },
      ],
    },
    seq,
  });
}

function resolveRequest(fixture, opId, seq, position) {
  return envelope(fixture, {
    operationId: opId,
    operationType: 'inventory.cost_resolution',
    payload: {
      resolutionId: id(),
      productId: fixture.product,
      expectedPosition: position,
      resolveQuantityThousandths: '10000',
      totalCostCents: '10000',
      basis: 'known',
      evidence: 'Synthetic invoice verified',
    },
    seq,
  });
}

async function assertWaitsForLock(session) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (session.failure) throw session.failure;
    const waiting = Number(
      admin(
        `select count(*) from pg_stat_activity where application_name='${session.appName}' and wait_event_type='Lock';`,
      ),
    );
    if (waiting === 1) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  throw new Error(
    `${session.label} never waited on a PostgreSQL lock; output=${JSON.stringify(session.lines.slice(-12))}`,
  );
}

async function race(label, firstCall, secondCall) {
  const first = new PsqlSession(`${label}-first`);
  const second = new PsqlSession(`${label}-second`);
  first.send(firstCall);
  const firstResult = await first.waitFor(/^RESULT:/u);
  second.send(secondCall);
  try {
    await assertWaitsForLock(second);
  } catch (error) {
    throw new Error(`${error.message}; firstResult=${firstResult}`, { cause: error });
  }
  first.send("commit; select 'DONE';");
  await first.waitFor(/^DONE$/u);
  const secondResult = await second.waitFor(/^RESULT:/u);
  second.send("commit; select 'DONE';");
  await second.waitFor(/^DONE$/u);
  await first.close();
  await second.close();
  return { firstResult, secondResult };
}

try {
  writesStarted = true;
  admin(`insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by)
    values('luna.wac.bounded.v1','${runTag}','guarded concurrency verification') on conflict do nothing;`);

  // Sale holds the product row; a concurrent Owner receipt waits, then appends its quantity and cost once.
  const receiptFixture = userShop('receive');
  activateCosting(receiptFixture, { basis: 'known', valueMinor: '5000' });
  const saleOp = id(),
    receiptOp = id();
  const sale = saleRequest(receiptFixture, saleOp, 10);
  const receive = receiveRequest(receiptFixture, receiptOp, 11);
  const receiveRace = await race(
    'sale-receipt',
    writerSql(receiptFixture, 'create_sale', sale, receiptFixture.worker),
    writerSql(receiptFixture, 'inventory_stock_receive', receive, receiptFixture.owner),
  );
  assert.match(receiveRace.firstResult, /RESULT:sale_recorded\|false/u);
  assert.match(receiveRace.secondResult, /RESULT:stock_received\|false/u);
  const saleReplay = admin(
    `begin; set local role authenticated; set local request.jwt.claim.sub='${receiptFixture.worker}'; set local request.jwt.claims='{"sub":"${receiptFixture.worker}","role":"authenticated","aud":"authenticated"}'; select (public.create_sale('${JSON.stringify(sale).replaceAll("'", "''")}'::jsonb)->>'replayed'); commit;`,
  );
  assert.equal(saleReplay, 'true', 'sale replay must return the exact stored result');
  assert.equal(
    admin(
      `select count(*) from public.stock_receipt_line_costs where shop_id='${receiptFixture.shop}' and operation_id='${receiptOp}';`,
    ),
    '1',
  );
  assert.equal(
    admin(
      `select (costed_milli+uncosted_milli)::bigint from private.cost_position('${receiptFixture.shop}','${receiptFixture.product}');`,
    ),
    '9000',
  );

  // Resolution holds the product lock; a sale waits and then uses the newly resolved cost.
  const resolutionFixture = userShop('resolve-first');
  activateCosting(resolutionFixture, { basis: 'unknown' });
  const position = JSON.parse(
    admin(
      `select json_build_object('entryCount',(select count(*)::text from private.inventory_cost_entries where shop_id='${resolutionFixture.shop}' and product_id='${resolutionFixture.product}'),'costedThousandths',costed_milli::text,'uncostedThousandths',uncosted_milli::text,'valueSubminor',value_subminor::text) from private.cost_position('${resolutionFixture.shop}','${resolutionFixture.product}');`,
    ),
  );
  const resolutionOp = id(),
    saleAfterResolutionOp = id();
  const resolution = resolveRequest(resolutionFixture, resolutionOp, 20, position);
  const afterSale = saleRequest(resolutionFixture, saleAfterResolutionOp, 21);
  const resolutionRace = await race(
    'resolve-sale',
    writerSql(resolutionFixture, 'inventory_cost_resolve', resolution, resolutionFixture.owner),
    writerSql(resolutionFixture, 'create_sale', afterSale, resolutionFixture.worker),
  );
  assert.match(resolutionRace.firstResult, /RESULT:cost_resolved\|false/u);
  assert.match(resolutionRace.secondResult, /RESULT:sale_recorded\|false/u);
  const resolvedSnapshot = admin(
    `select cost_state||'|'||value_minor_numerator::text from private.inventory_cost_entries where shop_id='${resolutionFixture.shop}' and operation_id='${saleAfterResolutionOp}' and entry_purpose='sale_snapshot';`,
  );
  assert.match(resolvedSnapshot, /^KNOWN\|/u, 'sale after resolution must snapshot known COGS');
  assert.equal(
    admin(
      `select count(*) from public.inventory_cost_resolutions where shop_id='${resolutionFixture.shop}' and resolution_id='${resolution.payload.resolutionId}';`,
    ),
    '1',
  );
  const resolutionReplay = admin(
    `begin; set local role authenticated; set local request.jwt.claim.sub='${resolutionFixture.owner}'; set local request.jwt.claims='{"sub":"${resolutionFixture.owner}","role":"authenticated","aud":"authenticated"}'; select (public.inventory_cost_resolve('${JSON.stringify(resolution).replaceAll("'", "''")}'::jsonb)->>'replayed'); commit;`,
  );
  assert.equal(resolutionReplay, 'true', 'exact cost-resolution replay must not duplicate a fact');
  assert.equal(
    admin(
      `select count(*) from private.inventory_cost_entries where shop_id='${resolutionFixture.shop}' and operation_id='${resolutionOp}' and entry_purpose='cost_resolution';`,
    ),
    '1',
  );

  // A sale that wins the lock first leaves its historical snapshot UNKNOWN and makes the old position stale.
  const staleFixture = userShop('sale-first');
  activateCosting(staleFixture, { basis: 'unknown' });
  const stalePosition = JSON.parse(
    admin(
      `select json_build_object('entryCount',(select count(*)::text from private.inventory_cost_entries where shop_id='${staleFixture.shop}' and product_id='${staleFixture.product}'),'costedThousandths',costed_milli::text,'uncostedThousandths',uncosted_milli::text,'valueSubminor',value_subminor::text) from private.cost_position('${staleFixture.shop}','${staleFixture.product}');`,
    ),
  );
  const staleSaleOp = id(),
    staleResolutionOp = id();
  const staleSale = saleRequest(staleFixture, staleSaleOp, 20);
  const staleResolution = resolveRequest(staleFixture, staleResolutionOp, 21, stalePosition);
  const staleRace = await race(
    'sale-stale-resolution',
    writerSql(staleFixture, 'create_sale', staleSale, staleFixture.worker),
    writerSql(staleFixture, 'inventory_cost_resolve', staleResolution, staleFixture.owner),
  );
  assert.match(staleRace.firstResult, /RESULT:sale_recorded\|false/u);
  assert.match(staleRace.secondResult, /RESULT:position_changed\|false/u);
  assert.equal(
    admin(
      `select cost_state from private.inventory_cost_entries where shop_id='${staleFixture.shop}' and operation_id='${staleSaleOp}' and entry_purpose='sale_snapshot';`,
    ),
    'UNKNOWN',
  );
  assert.equal(
    admin(
      `select count(*) from public.inventory_cost_resolutions where shop_id='${staleFixture.shop}';`,
    ),
    '0',
  );
  console.log(
    JSON.stringify({
      status: 'PASS',
      target: profile.projectId,
      targetStatus: 'CONSUMED_REPROVISION_BEFORE_REUSE',
      databaseIdentity: proof.databaseIdentity,
      scenarios: 3,
      claims: [
        'sale locks against receipt',
        'resolution locks against sale',
        'stale resolution refusal',
      ],
      replays: 2,
      history: 'pre-resolution sale snapshot remains UNKNOWN',
    }),
  );
} finally {
  await Promise.all([...sessions].map((session) => session.close().catch(() => {})));
  if (writesStarted)
    console.error(
      `Disposable concurrency target ${profile.projectId} is consumed; provision a fresh isolated target before running this harness again.`,
    );
}
