// Phase 2 / Sprint 1 / Batch 1B concurrency proof with real production writers.
//
// Runs ONLY against the database container of a dedicated `rcss-b1bp-verify-*` Supabase CLI stack
// (provisioned and destroyed by scripts/cost-posting-verification.run.mjs). Every business row is
// produced by a production writer, as an authenticated Owner or Worker, with every guard active; no
// session_replication_role change. The run's release approval, activations and cost rows are
// immutable; they disappear only with the disposable stack, never row by row.
//
// Each scenario holds one writer's transaction open after its insert, proves that the competing
// writer waits on a lock (pg_stat_activity), releases the first, and checks the posted values
// against reference arithmetic. A deadlock or an unexpected SQL error fails the scenario.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const projectId = process.env.RCSS_B1BP_PROJECT ?? '';
const expectedMigrations = Number(process.env.RCSS_B1BP_EXPECTED_MIGRATIONS ?? '0');
const container = `supabase_db_${projectId}`;
const WORKING_SYSTEM_IDENTIFIER = '7699070262237757477';
const PROTECTED_PORTS = new Set(['54321', '54322', '54331', '54332', '54442']);
const CONTRACT = 'luna.wac.bounded.v1';
const runTag = `b1b-${randomUUID().slice(0, 8)}`;
const psqlArgs = ['-X', '-q', '-A', '-t', '-U', 'postgres', '-h', '127.0.0.1', '-d', 'postgres'];
const docker = (args, input) =>
  execFileSync('docker', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const sql = (text) =>
  docker(
    [
      'exec',
      '-i',
      '-e',
      `PGAPPNAME=${runTag}-admin`,
      container,
      'psql',
      ...psqlArgs,
      '-v',
      'ON_ERROR_STOP=1',
    ],
    text,
  );

// ---- isolation guard ---------------------------------------------------------------------------
assert.match(
  projectId,
  /^rcss-b1bp-verify-[a-z0-9-]{6,}$/u,
  'RCSS_B1BP_PROJECT must name an rcss-b1bp-verify-* stack',
);
const inspected = JSON.parse(docker(['inspect', container]))[0];
const labels = inspected.Config.Labels ?? {};
assert.equal(labels['com.supabase.cli.project'], projectId, 'container project label mismatch');
assert.ok(
  (labels['com.supabase.cli.workdir'] ?? '').startsWith('/private/tmp/rcss-b1bp-verify/'),
  'container workdir is not a b1bp verification workdir',
);
const hostPorts = Object.values(inspected.NetworkSettings.Ports ?? {})
  .flat()
  .filter(Boolean)
  .map((p) => p.HostPort);
for (const port of hostPorts)
  assert.ok(!PROTECTED_PORTS.has(port), `refusing protected port ${port}`);
const [
  systemIdentifier,
  migrationCount,
  latestMigration,
  storageMigrations,
  authReal,
  capturePresent,
] = sql(
  `select (select system_identifier from pg_control_system())||'|'||(select count(*) from supabase_migrations.schema_migrations)||'|'||
  (select max(version) from supabase_migrations.schema_migrations)||'|'||(select count(*) from storage.migrations)||'|'||
  (to_regclass('auth.schema_migrations') is not null)::text||'|'||(to_regprocedure('private.cost_capture_movement()') is not null)::text`,
).split('|');
assert.notEqual(systemIdentifier, WORKING_SYSTEM_IDENTIFIER, 'refusing the working database');
assert.equal(
  Number(migrationCount),
  expectedMigrations,
  'migration count differs from the repository',
);
assert.equal(latestMigration, '20261103440000', 'latest applied migration is not Batch 1B');
assert.ok(Number(storageMigrations) > 0, 'storage service migrations absent');
assert.equal(authReal, 'true', 'auth schema was not created by the auth service');
assert.equal(capturePresent, 'true', 'Batch 1B capture trigger function missing');
console.log(
  `target ${container} system_identifier=${systemIdentifier} migrations=${migrationCount} latest=${latestMigration} storage_migrations=${storageMigrations} run=${runTag}`,
);

// ---- session driver ----------------------------------------------------------------------------
const sessions = new Set();
class Session {
  constructor(name) {
    this.name = name;
    this.lines = [];
    this.allowed = null;
    this.failure = null;
    this.proc = spawn(
      'docker',
      [
        'exec',
        '-i',
        '-e',
        `PGAPPNAME=${runTag}-${name}`,
        container,
        'psql',
        ...psqlArgs,
        '-v',
        'ON_ERROR_STOP=0',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    this.exited = new Promise((resolve) => this.proc.on('exit', resolve));
    for (const stream of [this.proc.stdout, this.proc.stderr]) {
      let buf = '';
      stream.on('data', (d) => {
        buf += d;
        const parts = buf.split('\n');
        buf = parts.pop();
        for (const line of parts.filter(Boolean)) {
          this.lines.push(line);
          if (/^(ERROR|FATAL|PANIC|psql:)/u.test(line) && !this.allowed?.test(line))
            this.failure ??= new Error(`${this.name}: unexpected SQL error: ${line}`);
        }
      });
    }
    sessions.add(this);
  }
  /** Permit exactly the errors matching `re` (the scenario's expected failure). */
  expectError(re) {
    this.allowed = re;
  }
  send(text) {
    this.proc.stdin.write(`${text}\n`);
  }
  async waitFor(re, ms = 60000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (this.failure) throw this.failure;
      const hit = this.lines.find((l) => re.test(l));
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(
      `${this.name}: timeout waiting for ${re}; saw ${JSON.stringify(this.lines.slice(-6))}`,
    );
  }
  async close() {
    this.proc.stdin.end();
    const timer = new Promise((r) => setTimeout(() => r('timeout'), 15000));
    if ((await Promise.race([this.exited, timer])) === 'timeout') {
      this.proc.kill('SIGKILL');
      throw new Error(`${this.name}: psql did not exit`);
    }
    sessions.delete(this);
  }
}
const testBackends = () =>
  Number(
    sql(
      `select count(*) from pg_stat_activity where application_name like '${runTag}-%' and application_name<>'${runTag}-admin'`,
    ),
  );
async function untilWaiting(session, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (session.failure) throw session.failure;
    const n = Number(
      sql(
        `select count(*) from pg_stat_activity where application_name='${runTag}-${session.name}' and wait_event_type='Lock'`,
      ),
    );
    if (n === 1) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`${session.name} never waited on a lock`);
}

// ---- fixtures and writer calls -----------------------------------------------------------------
const id = () => randomUUID();
const owner = id();
const worker = id();
const claims = (actor) =>
  `select set_config('request.jwt.claim.sub','${actor}',true), set_config('request.jwt.claims','{"sub":"${actor}","role":"authenticated","aud":"authenticated"}',true);`;

function newShop(label) {
  const shop = { id: id(), session: id(), label };
  sql(`begin;
insert into public.shops(id,name) values ('${shop.id}','${runTag} ${label}');
insert into public.shop_memberships(shop_id,user_id,role) values ('${shop.id}','${owner}','owner'),('${shop.id}','${worker}','worker');
set local role authenticated; ${claims(owner)}
select public.open_shop_session('${shop.session}','${shop.id}');
select public.activate_shop_session('${shop.session}');
select public.create_supplier('${(shop.supplier = id())}','${shop.id}','${runTag} supplier');
commit;`);
  return shop;
}
/** A writer call on a fresh device; prints `R:<result json>`. */
function writerCall(shop, fn, type, version, payload, { actor = owner, op = id() } = {}) {
  const device = id();
  const env = JSON.stringify({
    envelopeVersion: 1,
    operationId: op,
    operationType: type,
    payloadVersion: version,
    shopId: shop.id,
    actorId: actor,
    deviceId: device,
    localSequence: 1,
    shopSessionId: shop.session,
    clientCreatedAt: '2026-10-30T10:00:00+02:00',
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  }).replaceAll("'", "''");
  return {
    op,
    text: `insert into public.devices(shop_id,id,first_seen_by) values ('${shop.id}','${device}','${actor}');
set local role authenticated; ${claims(actor)}
select 'R:'||public.${fn}('${env}'::jsonb || jsonb_build_object('actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id='${shop.id}' and m.user_id='${actor}' and m.revoked_at is null)))::text;
reset role;`,
  };
}
const card = (cents) => [
  { paymentId: id(), method: 'card', amountCents: String(cents), terminalApproved: true },
];
const saleCall = (shop, p, qty, opts = {}) => {
  const lineId = id();
  const call = writerCall(
    shop,
    'create_sale',
    'sale.create',
    2,
    {
      saleId: (opts.saleId ??= id()),
      payments: opts.cash
        ? [{ paymentId: id(), method: 'cash', amountCents: String(qty) }]
        : card(qty),
      lines: [
        {
          lineId,
          productId: p.id,
          pricingMode: 'fixed',
          quantityThousandths: String(qty),
          priceId: p.price,
          expectedLineTotalCents: String(qty),
        },
      ],
    },
    opts,
  );
  return { ...call, saleId: opts.saleId, lineId };
};
const emergencyCall = (shop, lines) =>
  writerCall(shop, 'purchase_record_emergency', 'purchase.record_emergency', 2, {
    purchaseId: id(),
    receiptId: id(),
    supplierName: `${runTag} emergency`,
    reason: 'urgent_restock',
    paymentSource: 'non_till',
    paymentAmountCents: String(lines.reduce((a, l) => a + l.cents, 0)),
    lines: lines.map((l) => ({
      purchaseLineId: id(),
      receiptLineId: id(),
      productId: l.p.id,
      quantityThousandths: String(l.qty),
      lineCostCents: String(l.cents),
    })),
  });
const writeOffCall = (shop, p, qty) =>
  writerCall(shop, 'inventory_write_off', 'inventory.write_off', 1, {
    writeOffId: id(),
    lines: [
      { lineId: id(), productId: p.id, quantityThousandths: String(qty), reasonCode: 'damaged' },
    ],
  });
const convertCall = (shop, inputs, outputs) =>
  writerCall(shop, 'inventory_convert', 'inventory.convert', 1, {
    conversionId: id(),
    inputs: inputs.map((x) => ({
      lineId: id(),
      productId: x.p.id,
      quantityThousandths: String(x.qty),
      declaredLossThousandths: String(x.loss ?? 0),
    })),
    outputs: outputs.map((x) => ({
      lineId: id(),
      productId: x.p.id,
      quantityThousandths: String(x.qty),
    })),
  });
function purchase(shop, lines) {
  const purchaseId = id();
  const out = lines.map((l) => ({ ...l, lineId: id() }));
  const call = writerCall(shop, 'purchase_record', 'purchase.record', 1, {
    purchaseId,
    supplierId: shop.supplier,
    purchaseDate: '2026-10-30',
    lines: out.map((l) => ({
      lineId: l.lineId,
      productId: l.p.id,
      quantityThousandths: String(l.qty),
      lineCostCents: String(l.cents),
    })),
  });
  assert.match(sql(`begin; ${call.text} commit;`), /"code": "purchase_recorded"/u);
  return { purchaseId, lines: out };
}
const receiveCall = (shop, pur, lines) =>
  writerCall(shop, 'purchase_receive', 'purchase.receive', 1, {
    receiptId: id(),
    purchaseId: pur.purchaseId,
    lines: lines.map((l) => ({
      receiptLineId: id(),
      purchaseLineId: l.lineId,
      quantityThousandths: String(l.qty),
    })),
  });
const run1 = (call) => {
  const out = sql(`begin; ${call.text} commit;`);
  return JSON.parse(
    out
      .split('\n')
      .find((l) => l.startsWith('R:'))
      .slice(2),
  );
};
function newProduct(shop, openingMilli = 0) {
  const p = { id: id(), price: id() };
  sql(`begin; set local role authenticated; ${claims(owner)}
select public.create_product('${p.id}','${shop.id}','${runTag} ${p.id.slice(0, 8)}','physical','each','fixed','${p.price}',1000);
commit;`);
  const opening = writerCall(shop, 'inventory_opening_balance', 'inventory.opening_balance', 1, {
    openingId: id(),
    lines: [{ lineId: id(), productId: p.id, quantityThousandths: String(openingMilli) }],
  });
  assert.equal(run1(opening).code, 'opening_recorded');
  return p;
}
/** Known stock through a committed emergency receipt. */
function stockUp(shop, p, qty, cents) {
  assert.equal(run1(emergencyCall(shop, [{ p, qty, cents }])).code, 'emergency_purchase_recorded');
}
/**
 * Statements (inside the caller's transaction) that claim a dedicated inventory.costing.activate
 * operation for the Owner through the operation kernel and activate the shop with it; prints
 * `ACT:<activation id>`.
 */
function activationSql(shop, declarations = []) {
  const device = id();
  const env = JSON.stringify({
    envelopeVersion: 1,
    operationId: id(),
    operationType: 'inventory.costing.activate',
    payloadVersion: 1,
    shopId: shop.id,
    actorId: owner,
    deviceId: device,
    localSequence: 1,
    shopSessionId: shop.session,
    clientCreatedAt: '2026-10-30T10:00:00+02:00',
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: { calculationContractVersion: CONTRACT, declarations },
  }).replaceAll("'", "''");
  const declared = JSON.stringify(declarations).replaceAll("'", "''");
  return `insert into public.devices(shop_id,id,first_seen_by) values ('${shop.id}','${device}','${owner}');
${claims(owner)}
select 'ACT:'||private.cost_activate_shop('${shop.id}',
  (private.begin_operation('${env}'::jsonb || jsonb_build_object('actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id='${shop.id}' and m.user_id='${owner}' and m.revoked_at is null)),
    'inventory.costing.activate')->>'operationId')::uuid,'${CONTRACT}','${declared}'::jsonb);`;
}
function activate(shop, declarations = []) {
  return sql(`begin; ${activationSql(shop, declarations)} commit;`)
    .split('\n')
    .find((l) => l.startsWith('ACT:'))
    ?.slice(4);
}
const position = (shop, p) =>
  sql(
    `select costed_milli||','||value_subminor||','||uncosted_milli from private.cost_position('${shop.id}','${p.id}')`,
  );
const stock = (shop, p) =>
  sql(
    `select trunc(coalesce(sum(quantity_delta),0)*1000) from public.inventory_movements where shop_id='${shop.id}' and product_id='${p.id}'`,
  );
const entry = (shop, op, p) =>
  sql(`select e.cost_state||','||e.quantity_numerator||','||e.costed_quantity_numerator||','||e.uncosted_quantity_numerator||','||coalesce(e.value_minor_numerator::text,'null')
  from private.inventory_cost_entries e join public.inventory_movements m on m.id=e.movement_id
  where e.entry_purpose='inventory_movement' and m.shop_id='${shop.id}' and m.operation_id='${op}' and m.product_id='${p.id}'`);
const entryCount = (shop, op) =>
  Number(
    sql(
      `select count(*) from private.inventory_cost_entries where shop_id='${shop.id}' and operation_id='${op}'`,
    ),
  );

// ---- reference arithmetic (same contract as the domain engine) ---------------------------------
const halfEven = (n, d) => {
  const q = n / d;
  const r = n % d;
  return r * 2n > d || (r * 2n === d && q % 2n === 1n) ? q + 1n : q;
};
const issueValue = (v, k, q) => (q === k ? v : halfEven(v * q, k));
const M = 1_000_000n;

// ---- scenario helpers --------------------------------------------------------------------------
/** A holds `first` open; B starts `second` and must wait on a lock; A commits; B completes. */
async function heldThenWaiting(name, first, second, { secondCode = null } = {}) {
  const A = new Session(`${name}a`);
  const B = new Session(`${name}b`);
  A.send(`begin; ${first.text} select 'HELD';`);
  await A.waitFor(/^HELD$/u);
  B.send(`begin; ${second.text} commit; select 'DONE';`);
  await untilWaiting(B);
  A.send(`commit; select 'COMMITTED';`);
  await A.waitFor(/^COMMITTED$/u);
  await B.waitFor(/^DONE$/u);
  const results = [A, B].map((s) => JSON.parse(s.lines.find((l) => l.startsWith('R:')).slice(2)));
  await A.close();
  await B.close();
  if (secondCode) assert.equal(results[1].code, secondCode);
  return results;
}

const scenarios = [];
const scenario = (name, fn) => scenarios.push([name, fn]);
let shop;

scenario('sale versus sale on one product (both costed in lock order)', async () => {
  const p = newProduct(shop);
  stockUp(shop, p, 10000, 10000);
  const a = saleCall(shop, p, 3000);
  const b = saleCall(shop, p, 4000);
  const [ra, rb] = await heldThenWaiting('s1', a, b);
  assert.equal(ra.code, 'sale_recorded');
  assert.equal(rb.code, 'sale_recorded');
  assert.equal(entry(shop, a.op, p), `KNOWN,-3000,-3000,0,-${3000n * M}`);
  assert.equal(entry(shop, b.op, p), `KNOWN,-4000,-4000,0,-${issueValue(7000n * M, 7000n, 4000n)}`);
  assert.equal(position(shop, p), `3000,${3000n * M},0`);
});

scenario('sale versus ordinary receipt, receipt first', async () => {
  const p = newProduct(shop);
  stockUp(shop, p, 2000, 2000);
  const pur = purchase(shop, [{ p, qty: 3000, cents: 6000 }]);
  const r = receiveCall(shop, pur, [{ ...pur.lines[0], qty: 3000 }]);
  const s = saleCall(shop, p, 1000);
  await heldThenWaiting('s2', r, s, { secondCode: 'sale_recorded' });
  // pool 5 units for 2e9+6e9 = 8e9 → sale of 1 = 1.6e9
  assert.equal(entry(shop, s.op, p), `KNOWN,-1000,-1000,0,-${issueValue(8000n * M, 5000n, 1000n)}`);
  assert.equal(position(shop, p), `4000,${8000n * M - issueValue(8000n * M, 5000n, 1000n)},0`);
});

scenario('sale versus ordinary receipt, sale first', async () => {
  const p = newProduct(shop);
  stockUp(shop, p, 2000, 2000);
  const pur = purchase(shop, [{ p, qty: 3000, cents: 6000 }]);
  const s = saleCall(shop, p, 1000);
  const r = receiveCall(shop, pur, [{ ...pur.lines[0], qty: 3000 }]);
  await heldThenWaiting('s3', s, r, { secondCode: 'receipt_recorded' });
  assert.equal(entry(shop, s.op, p), `KNOWN,-1000,-1000,0,-${1000n * M}`);
  assert.equal(position(shop, p), `4000,${7000n * M},0`);
});

scenario('sale versus write-off', async () => {
  const p = newProduct(shop);
  stockUp(shop, p, 3000, 1000);
  const w = writeOffCall(shop, p, 1000);
  const s = saleCall(shop, p, 1000);
  await heldThenWaiting('s4', w, s, { secondCode: 'sale_recorded' });
  const wv = issueValue(1000n * M, 3000n, 1000n);
  assert.equal(entry(shop, w.op, p), `KNOWN,-1000,-1000,0,-${wv}`);
  assert.equal(
    entry(shop, s.op, p),
    `KNOWN,-1000,-1000,0,-${issueValue(1000n * M - wv, 2000n, 1000n)}`,
  );
});

scenario(
  'receipt versus receipt: two partial receipts of one purchase line conserve its cost',
  async () => {
    const p = newProduct(shop);
    const pur = purchase(shop, [{ p, qty: 3000, cents: 1000 }]);
    const r1 = receiveCall(shop, pur, [{ ...pur.lines[0], qty: 1000 }]);
    const r2 = receiveCall(shop, pur, [{ ...pur.lines[0], qty: 2000 }]);
    await heldThenWaiting('s5', r1, r2, { secondCode: 'receipt_recorded' });
    assert.equal(entry(shop, r1.op, p), 'KNOWN,1000,1000,0,333333333');
    assert.equal(entry(shop, r2.op, p), 'KNOWN,2000,2000,0,666666667');
    assert.equal(position(shop, p), `3000,${1000n * M},0`);
  },
);

scenario('six concurrent receipts of one product (no deadlock, exact total)', async () => {
  const p = newProduct(shop);
  const calls = Array.from({ length: 6 }, (_, i) =>
    emergencyCall(shop, [{ p, qty: 1000 * (i + 1), cents: 777 * (i + 1) }]),
  );
  const S = calls.map((_, i) => new Session(`s6${i}`));
  S.forEach((s, i) => s.send(`begin; ${calls[i].text} commit; select 'DONE';`));
  for (const s of S) await s.waitFor(/^DONE$/u);
  for (const s of S) await s.close();
  assert.equal(position(shop, p), `21000,${777n * 21n * M},0`);
});

scenario('refund finalisation versus sale: restoration at the frozen snapshot cost', async () => {
  const p = newProduct(shop);
  stockUp(shop, p, 4000, 4000);
  const sold = saleCall(shop, p, 2000, { cash: true });
  assert.equal(run1(sold).code, 'sale_recorded');
  stockUp(shop, p, 2000, 4000); // the pool's average changes after the sale: 4 units for R60
  const authorize = run1(
    writerCall(shop, 'sale_refund_authorize', 'sale.refund.authorize', 1, {
      saleId: sold.saleId,
      expectedRevision: 0,
      lines: [
        {
          sourceType: 'sale_line',
          sourceLineId: sold.lineId,
          reverseQuantityThousandths: '1000',
          returnDisposition: 'returned_sellable',
        },
      ],
      tenderInstruction: {
        cashReversalCents: '1000',
        cardReversalCents: '0',
        creditReversalCents: '0',
      },
      reimbursementInstruction: { cashCents: '0', cardCents: '0' },
      stockEffectAck: 'defer_to_count',
      reasonCode: 'customer_return',
    }),
  );
  const auth = authorize.metadata.entity_refs.find((r) => r.type === 'refund_authorization').id;
  const start = run1(
    writerCall(shop, 'sale_refund_attempt_start', 'sale.refund.attempt_start', 1, {
      authorizationId: auth,
      method: 'cash',
      expectedAmountCents: '1000',
    }),
  );
  const attempt = start.metadata.entity_refs.find((r) => r.type === 'refund_attempt').id;
  assert.equal(
    run1(
      writerCall(shop, 'sale_refund_attempt_report', 'sale.refund.attempt_report', 1, {
        attemptId: attempt,
        outcome: 'executed',
      }),
    ).code,
    'refund_attempt_reported',
  );
  const fin = writerCall(shop, 'sale_refund_finalize', 'sale.refund.finalize', 1, {
    authorizationId: auth,
  });
  const s = saleCall(shop, p, 1000);
  await heldThenWaiting('s7', fin, s, { secondCode: 'sale_recorded' });
  // Frozen snapshot: 2 units at R10 each = 2e9 → 1 unit restores 1e9, not the current R15 average.
  assert.equal(entry(shop, fin.op, p), `KNOWN,1000,1000,0,${1000n * M}`);
  assert.equal(entry(shop, s.op, p), `KNOWN,-1000,-1000,0,-${issueValue(7000n * M, 5000n, 1000n)}`);
});

scenario('sale correction versus sale on the replacement product', async () => {
  const p = newProduct(shop);
  const q = newProduct(shop);
  stockUp(shop, p, 3000, 3000);
  stockUp(shop, q, 3000, 6000);
  const sold = saleCall(shop, p, 2000, { cash: true });
  assert.equal(run1(sold).code, 'sale_recorded');
  const corr = writerCall(shop, 'correct_sale', 'sale.correct', 1, {
    saleId: sold.saleId,
    expectedRevision: 0,
    lineCorrections: [
      {
        sourceType: 'sale_line',
        sourceLineId: sold.lineId,
        reverseQuantityThousandths: '1000',
        replacement: {
          productId: q.id,
          quantityThousandths: '1000',
          pricingMode: 'fixed',
          priceId: q.price,
        },
      },
    ],
    effectiveTenderCents: { cash: '2000', card: '0', credit: '0' },
    stockEffectAck: 'none',
  });
  const s = saleCall(shop, q, 1000);
  await heldThenWaiting('s8', corr, s, { secondCode: 'sale_recorded' });
  assert.equal(entry(shop, corr.op, p), `KNOWN,1000,1000,0,${1000n * M}`);
  assert.equal(entry(shop, corr.op, q), `KNOWN,-1000,-1000,0,-${2000n * M}`);
  assert.equal(entry(shop, s.op, q), `KNOWN,-1000,-1000,0,-${2000n * M}`);
});

scenario('conversion versus receipt of its output product', async () => {
  const a = newProduct(shop);
  const b = newProduct(shop);
  stockUp(shop, a, 3000, 3000);
  stockUp(shop, b, 1000, 500);
  const conv = convertCall(shop, [{ p: a, qty: 3000, loss: 1000 }], [{ p: b, qty: 6000 }]);
  const rec = emergencyCall(shop, [{ p: b, qty: 1000, cents: 700 }]);
  await heldThenWaiting('s9', conv, rec, { secondCode: 'emergency_purchase_recorded' });
  // input 3e9, loss 1e9, output 2e9; then +0.7e9
  assert.equal(entry(shop, conv.op, b), `KNOWN,6000,6000,0,${2000n * M}`);
  assert.equal(position(shop, b), `8000,${(500n + 2000n + 700n) * M},0`);
});

scenario(
  'multi-product conversions in opposite directions (sorted locks, no deadlock)',
  async () => {
    const a = newProduct(shop);
    const b = newProduct(shop);
    stockUp(shop, a, 5000, 5000);
    stockUp(shop, b, 5000, 10000);
    const ab = convertCall(shop, [{ p: a, qty: 1000 }], [{ p: b, qty: 1000 }]);
    const ba = convertCall(shop, [{ p: b, qty: 1000 }], [{ p: a, qty: 1000 }]);
    await heldThenWaiting('s10', ab, ba, { secondCode: 'conversion_recorded' });
    // unheld race of the same pair: both must finish without 40P01
    const x = convertCall(shop, [{ p: a, qty: 1000 }], [{ p: b, qty: 1000 }]);
    const y = convertCall(shop, [{ p: b, qty: 1000 }], [{ p: a, qty: 1000 }]);
    const X = new Session('s10x');
    const Y = new Session('s10y');
    X.send(`begin; ${x.text} select pg_sleep(0.2); commit; select 'DONE';`);
    Y.send(`begin; ${y.text} select pg_sleep(0.2); commit; select 'DONE';`);
    await X.waitFor(/^DONE$/u);
    await Y.waitFor(/^DONE$/u);
    await X.close();
    await Y.close();
    for (const p of [a, b]) {
      const [k, , u] = position(shop, p).split(',');
      assert.deepEqual([k, u], [stock(shop, p), '0']);
    }
  },
);

scenario('concurrent idempotent replay of one sale envelope', async () => {
  const p = newProduct(shop);
  stockUp(shop, p, 5000, 5000);
  const op = id();
  const saleId = id();
  const first = saleCall(shop, p, 1000, { op, saleId });
  // Both sessions submit the byte-identical envelope; its device row is committed first.
  const device = /insert into public\.devices[^;]+;/u;
  sql(first.text.match(device)[0]);
  const same = { ...first, text: first.text.replace(device, '') };
  const [r1, r2] = await heldThenWaiting('s11', same, same);
  assert.equal(r1.code, 'sale_recorded');
  assert.equal(r2.replayed, true);
  assert.equal(
    Number(
      sql(
        `select count(*) from public.inventory_movements where shop_id='${shop.id}' and operation_id='${op}'`,
      ),
    ),
    1,
  );
  assert.equal(entryCount(shop, op), 2); // one movement entry + one sale snapshot
});

scenario(
  'activation waits for an in-flight writer, then counts its stock as declared history',
  async () => {
    const s2 = newShop('activation-after-writer');
    const p = newProduct(s2, 5000);
    const sale = saleCall(s2, p, 1000);
    const A = new Session('s12a');
    const B = new Session('s12b');
    A.send(`begin; ${sale.text} select 'HELD';`);
    await A.waitFor(/^HELD$/u);
    B.send(
      `begin; ${activationSql(s2, [{ productId: p.id, expectedQuantityThousandths: '4000', basis: 'known', valueMinor: '4000', evidence: 'run declaration' }])} commit; select 'DONE';`,
    );
    await untilWaiting(B);
    A.send(`commit; select 'COMMITTED';`);
    await A.waitFor(/^COMMITTED$/u);
    await B.waitFor(/^DONE$/u);
    await A.close();
    await B.close();
    assert.equal(entryCount(s2, sale.op), 0, 'the pre-activation sale is history, not a posting');
    assert.equal(position(s2, p), `4000,${4000n * M},0`);
  },
);

scenario('a writer arriving during activation waits, then is costed', async () => {
  const s3 = newShop('writer-after-activation');
  const p = newProduct(s3, 5000);
  const A = new Session('s13a');
  A.send(
    `begin; ${activationSql(s3, [{ productId: p.id, expectedQuantityThousandths: '5000', basis: 'known', valueMinor: '5000', evidence: 'run declaration' }])} select 'HELD';`,
  );
  await A.waitFor(/^HELD$/u);
  const sale = saleCall(s3, p, 1000);
  const B = new Session('s13b');
  B.send(`begin; ${sale.text} commit; select 'DONE';`);
  await untilWaiting(B);
  A.send(`commit; select 'COMMITTED';`);
  await A.waitFor(/^COMMITTED$/u);
  await B.waitFor(/^DONE$/u);
  await A.close();
  await B.close();
  assert.equal(entry(s3, sale.op, p), `KNOWN,-1000,-1000,0,-${1000n * M}`);
});

scenario('count reconciliation versus sale: serialised on the session, no deadlock', async () => {
  const s4 = newShop('count');
  const p = newProduct(s4, 0);
  activate(s4);
  stockUp(s4, p, 4000, 4000);
  sql(
    `begin; set local role authenticated; ${claims(owner)} select public.begin_shop_closing_v2('${s4.session}',3); commit;`,
  );
  const scope = JSON.parse(
    sql(
      `begin; set local role authenticated; ${claims(worker)} select public.list_count_scope('${s4.id}','${s4.session}')::text; commit;`,
    )
      .split('\n')
      .find((l) => l.startsWith('{')),
  );
  const countId = id();
  const submit = run1(
    writerCall(
      s4,
      'stock_count_submit',
      'stock.count_submit',
      1,
      {
        countId,
        closingAttemptSeq: scope.blindContext.closingAttemptSeq,
        blindContext: scope.blindContext,
        localUnsyncedPhysicalCount: 0,
        lines: scope.products.map((x) => ({
          productId: x.productId,
          unitCode: x.unitCode,
          entryMarker: 'entered',
          countedQuantityThousandths: x.productId === p.id ? '3000' : '0',
        })),
      },
      { actor: worker },
    ),
  );
  assert.equal(submit.code, 'stock_count_recorded');
  const decide = writerCall(s4, 'stock_reconciliation_decide', 'stock.reconciliation_decide', 1, {
    decisionId: id(),
    countId,
    lines: [
      {
        decisionLineId: id(),
        countLineProductId: p.id,
        decision: 'approve',
        seenDifferenceThousandths: '-1000',
        reasonCode: 'count_confirmed',
      },
    ],
  });
  const sale = saleCall(s4, p, 1000, { cash: true });
  const [rd, rs] = await heldThenWaiting('s14', decide, sale);
  assert.equal(rd.code, 'reconciliation_decided');
  assert.equal(
    rs.code,
    'session_not_active',
    'a sale cannot run while the count closes the session',
  );
  assert.equal(entry(s4, decide.op, p), `KNOWN,-1000,-1000,0,-${1000n * M}`);
  assert.equal(entryCount(s4, sale.op), 0);
});

scenario('posting never waits: a non-conforming row lock fails fast with 55P03', async () => {
  const p = newProduct(shop);
  stockUp(shop, p, 1000, 1000);
  const movement = sql(
    `select id from public.inventory_movements where shop_id='${shop.id}' and product_id='${p.id}' limit 1`,
  );
  const A = new Session('s15a');
  const B = new Session('s15b');
  A.send(`begin; select 1 from public.products where id='${p.id}' for share; select 'HELD';`);
  await A.waitFor(/^HELD$/u);
  B.expectError(/could not obtain lock on row/u);
  B.send(`select private.cost_post_movement('${movement}'); select 'END';`);
  await B.waitFor(/could not obtain lock on row/u, 10000);
  await B.waitFor(/^END$/u);
  A.send('rollback;');
  await A.close();
  await B.close();
});

scenario('REPEATABLE READ writers are refused for an activated shop', async () => {
  const p = newProduct(shop);
  stockUp(shop, p, 1000, 1000);
  const s = saleCall(shop, p, 1000);
  const A = new Session('s16a');
  // The refusal aborts the transaction; the writer text's remaining statements then report so.
  A.expectError(/requires READ COMMITTED|current transaction is aborted/u);
  A.send(`begin isolation level repeatable read; ${s.text} rollback; select 'END';`);
  await A.waitFor(/requires READ COMMITTED/u);
  await A.waitFor(/^END$/u);
  await A.close();
  assert.equal(entryCount(shop, s.op), 0);
});

scenario('control: the legacy share-then-update product pattern deadlocks', async () => {
  const p = newProduct(shop);
  const A = new Session('s17a');
  const B = new Session('s17b');
  A.send(`begin; select 1 from public.products where id='${p.id}' for share; select 'S';`);
  B.send(`begin; select 1 from public.products where id='${p.id}' for share; select 'S';`);
  await A.waitFor(/^S$/u);
  await B.waitFor(/^S$/u);
  A.expectError(/deadlock detected/u);
  B.expectError(/deadlock detected/u);
  A.send(`select 1 from public.products where id='${p.id}' for update; rollback; select 'END';`);
  B.send(`select 1 from public.products where id='${p.id}' for update; rollback; select 'END';`);
  await A.waitFor(/^END$/u);
  await B.waitFor(/^END$/u);
  assert.ok(
    [A, B].some((s) => s.lines.some((l) => /deadlock detected/u.test(l))),
    'the control must deadlock',
  );
  await A.close();
  await B.close();
});

// ---- run ---------------------------------------------------------------------------------------
let failed = 0;
const shops = [];
try {
  sql(`insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
    ('${owner}','authenticated','authenticated','${runTag}-owner@example.test','',now(),'{}','{}'),
    ('${worker}','authenticated','authenticated','${runTag}-worker@example.test','',now(),'{}','{}');
  insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by)
    values ('${CONTRACT}','disposable concurrency run ${runTag}','cost-posting-concurrency.run.mjs') on conflict do nothing;`);
  shop = newShop('main');
  assert.match(activate(shop) ?? '', /^[0-9a-f-]{36}$/u);
  for (const [name, fn] of scenarios) {
    try {
      await fn();
      console.log(`ok - ${name}`);
    } catch (error) {
      failed++;
      console.log(
        `not ok - ${name}\n  ${String(error.stack ?? error)
          .split('\n')
          .slice(0, 4)
          .join('\n  ')}`,
      );
      for (const s of [...sessions]) {
        s.proc.kill('SIGKILL');
        sessions.delete(s);
      }
    }
  }
  shops.push(...sql(`select id from public.shops where name like '${runTag} %'`).split('\n'));
} finally {
  for (const s of [...sessions]) s.proc.kill('SIGKILL');
  sql(
    `select pg_terminate_backend(pid) from pg_stat_activity where application_name like '${runTag}-%' and application_name<>'${runTag}-admin'`,
  );
}
await new Promise((r) => setTimeout(r, 500));
const leftover = testBackends();
const divergent =
  sql(`select count(*) from (select m.shop_id,m.product_id,trunc(sum(m.quantity_delta)*1000) stock
  from public.inventory_movements m join private.inventory_costing_activations a on a.shop_id=m.shop_id
  where m.shop_id in (${shops.map((s) => `'${s}'`).join(',')}) group by 1,2) s
  cross join lateral private.cost_position(s.shop_id,s.product_id) p where p.costed_milli+p.uncosted_milli<>s.stock`);
const unposted = sql(
  `select count(*) from (select private.cost_unposted_movements(x::uuid) from unnest(array[${shops.map((s) => `'${s}'`).join(',')}]) x) y`,
);
console.log(
  `leftover_test_backends=${leftover} divergent_positions=${divergent} unposted_movements=${unposted}`,
);
if (leftover !== 0 || divergent !== '0' || unposted !== '0') failed++;
console.log(`${scenarios.length - failed}/${scenarios.length} concurrency scenarios passed`);
process.exit(failed ? 1 : 0);
