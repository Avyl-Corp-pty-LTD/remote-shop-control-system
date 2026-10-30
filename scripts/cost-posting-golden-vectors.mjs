// Phase 2 / Sprint 1 / Batch 1B golden vectors for the bounded cost-posting arithmetic.
//
// The expected outputs are computed by the domain engine (packages/domain costing-postings.ts)
// and written both as a JSON fixture (checked again by the domain unit tests) and as the pgTAP
// suite 473, which runs the SAME vectors through private.cost_plan_*. Both passing proves the
// domain and the database post identical integers.
//
// Usage: node scripts/cost-posting-golden-vectors.mjs [--check]
//   --check regenerates in memory and fails if either committed file is stale.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const domain = await import(join(repo, 'packages/domain/src/costing-postings.ts'));
const jsonPath = join(repo, 'supabase/tests/fixtures/cost-posting-golden-vectors.json');
const sqlPath = join(repo, 'supabase/tests/473_phase_2_cost_golden_vectors.test.sql');

const MAXQ = '999999999999';
const MAXV = '99999999999999999';

const issue = [
  ['tie-half-even-down', ['1', '5', '0', '1'], 'value 5/2 rounds to the even 2'],
  ['tie-half-even-up', ['1', '7', '0', '1'], 'value 7/2 rounds to the even 4'],
  ['tie-quantity-split', ['1000', '1000000', '1000', '1']],
  ['tie-quantity-split-odd', ['3000', '9', '1000', '2']],
  ['complete-known', ['29000', '28000000000', '0', '29000']],
  ['complete-mixed', ['5000', '5000000000', '5000', '10000']],
  ['wac-sale', ['29000', '28000000000', '0', '12000']],
  ['mixed-pro-rata', ['5000', '5000000000', '5000', '3000']],
  ['mixed-skewed', ['1', '999', '999999', '3']],
  ['wholly-unknown', ['0', '0', '7000', '2500']],
  ['zero-cost-known', ['4000', '0', '0', '1000']],
  ['repeating-third', ['3000', '1000000000', '0', '1000']],
  ['max-bounds', [MAXQ, MAXV, '0', '1']],
  ['max-bounds-complete', [MAXQ, MAXV, '0', MAXQ]],
];
const issueErrors = [
  ['shortfall', ['1000', '100', '0', '1001'], 'NEGATIVE_STOCK_REJECTED'],
  ['empty-pool', ['0', '0', '0', '1'], 'NEGATIVE_STOCK_REJECTED'],
  ['value-over-bound', ['1', '100000000000000000', '0', '1'], 'OUT_OF_BOUNDS'],
  ['quantity-over-bound', ['1000000000000', '1', '0', '1'], 'OUT_OF_BOUNDS'],
  ['pool-total-over-bound', [MAXQ, '1', '1', '1'], 'OUT_OF_BOUNDS'],
  ['value-without-costed-quantity', ['0', '5', '10', '1'], 'OUT_OF_BOUNDS'],
  ['zero-issue', ['10', '10', '0', '0'], 'OUT_OF_BOUNDS'],
  ['negative-input', ['-1', '10', '0', '1'], 'OUT_OF_BOUNDS'],
  ['fractional-input', ['1.5', '10', '0', '1'], 'OUT_OF_BOUNDS'],
];
const share = [
  ['receipt-third-1', ['3000', '3000', '1000000000', '0', '1000']],
  ['receipt-third-2', ['3000', '3000', '1000000000', '1000', '1000']],
  ['receipt-third-3', ['3000', '3000', '1000000000', '2000', '1000']],
  ['receipt-partial-7-of-20', ['20000', '20000', '19001000000', '0', '7000']],
  ['restore-wac-5-of-12', ['12000', '12000', '11586206897', '0', '5000']],
  ['restore-wac-rest', ['12000', '12000', '11586206897', '5000', '7000']],
  ['restore-partial-snapshot', ['3000', '1500', '1500000000', '0', '1000']],
  ['restore-unknown-snapshot', ['2000', '0', '0', '0', '2000']],
  ['restore-tie', ['2000', '2000', '5', '0', '1000']],
];
const shareErrors = [
  ['over-restore', ['12000', '12000', '11586206897', '5000', '7001'], 'SHARE_EXCEEDS_SOURCE'],
  ['over-receipt', ['3000', '3000', '1000000000', '3000', '1'], 'SHARE_EXCEEDS_SOURCE'],
  ['costed-above-source', ['1000', '1001', '1', '0', '1'], 'OUT_OF_BOUNDS'],
];
const output = [
  ['single-known', ['3000', '1500000000', '0', '6000']],
  ['single-unknown', ['0', '0', '3000', '6000']],
  ['single-partial', ['1500', '1500000000', '1500', '6000']],
  ['partial-split-tie', ['1000', '10', '1000', '3']],
];
const outputErrors = [
  ['all-lost', ['0', '0', '0', '1000'], 'CONVERSION_NET_INPUT_ZERO'],
  ['unrepresentable', ['1', '10', '999999', '1'], 'CONVERSION_COVERAGE_UNREPRESENTABLE'],
];

// Long-running chain: a deterministic sequence of receipts and issues on one position. Every
// step is a vector, and the final position must equal the running sums exactly.
function chain() {
  let seed = 0x1b2c3d4en;
  const next = (mod) => {
    seed = (seed * 6364136223846793005n + 1442695040888963407n) & 0xffffffffffffffffn;
    return Number((seed >> 33n) % BigInt(mod));
  };
  let k = 0n;
  let v = 0n;
  let u = 0n;
  const steps = [];
  for (let i = 0; i < 200; i++) {
    const total = k + u;
    if (total === 0n || next(3) === 0) {
      const q = BigInt(1 + next(25000));
      if (next(4) === 0) {
        u += q;
        steps.push({ kind: 'unknown_receipt', quantityMilli: String(q) });
      } else {
        const cost = BigInt(next(5_000_000)) * 1_000_000n;
        k += q;
        v += cost;
        steps.push({
          kind: 'known_receipt',
          quantityMilli: String(q),
          valueSubminor: String(cost),
        });
      }
    } else {
      const q = BigInt(1 + next(Number(total < 30000n ? total : 30000n)));
      const plan = domain.planBoundedIssue(String(k), String(v), String(u), String(q));
      steps.push({
        kind: 'issue',
        position: [String(k), String(v), String(u)],
        quantityMilli: String(q),
        expected: plan,
      });
      k -= BigInt(plan.costedMilli);
      v -= BigInt(plan.valueSubminor);
      u -= BigInt(plan.uncostedMilli);
    }
  }
  return {
    steps,
    final: { costedMilli: String(k), valueSubminor: String(v), uncostedMilli: String(u) },
  };
}

function attempt(fn, args) {
  try {
    return { ok: fn(...args) };
  } catch (error) {
    if (error instanceof domain.CostPostingError)
      return { error: error.code, sqlState: error.sqlState };
    throw error;
  }
}

const vectors = {
  contractVersion: domain.COST_POSTING_CONTRACT_VERSION,
  issue: issue.map(([id, args, note]) => ({
    id,
    args,
    note,
    expected: domain.planBoundedIssue(...args),
  })),
  issueErrors: issueErrors.map(([id, args, code]) => {
    const r = attempt(domain.planBoundedIssue, args);
    if (r.error !== code)
      throw new Error(`issue error vector ${id}: expected ${code}, got ${JSON.stringify(r)}`);
    return { id, args, error: code, sqlState: r.sqlState };
  }),
  cumulativeShare: share.map(([id, args]) => ({
    id,
    args,
    expected: domain.planCumulativeShare(...args),
  })),
  cumulativeShareErrors: shareErrors.map(([id, args, code]) => {
    const r = attempt(domain.planCumulativeShare, args);
    if (r.error !== code)
      throw new Error(`share error vector ${id}: expected ${code}, got ${JSON.stringify(r)}`);
    return { id, args, error: code, sqlState: r.sqlState };
  }),
  conversionOutput: output.map(([id, args]) => ({
    id,
    args,
    expected: domain.planConversionOutput(...args),
  })),
  conversionOutputErrors: outputErrors.map(([id, args, code]) => {
    const r = attempt(domain.planConversionOutput, args);
    if (r.error !== code)
      throw new Error(`output error vector ${id}: expected ${code}, got ${JSON.stringify(r)}`);
    return { id, args, error: code, sqlState: r.sqlState };
  }),
  chain: chain(),
};

const q = (s) => `'${String(s).replaceAll("'", "''")}'`;
const num = (s) => `${q(s)}::numeric`;
const issueRow = (e) =>
  `(${e.costedMilli},${e.uncostedMilli},${e.valueSubminor},${e.splitResidual.numerator},${e.splitResidual.denominator},${e.valueResidual.numerator},${e.valueResidual.denominator})`;
const lines = [
  '-- GENERATED by scripts/cost-posting-golden-vectors.mjs from the domain engine. Do not edit.',
  '-- Phase 2 / Sprint 1 / Batch 1B: the database planning functions reproduce every domain vector.',
  'begin;',
  'select no_plan();',
  '',
  `select is(private.cost_contract_version(),${q(vectors.contractVersion)},'database and domain share the contract version');`,
];
for (const t of vectors.issue) {
  lines.push(
    `select is((select row(issue_costed,issue_uncosted,issue_value,split_residual_numerator,split_residual_denominator,value_residual_numerator,value_residual_denominator)::text from private.cost_plan_issue(${t.args.map(num).join(',')})),${q(issueRow(t.expected))},${q(`issue ${t.id}`)});`,
  );
}
for (const t of vectors.issueErrors) {
  lines.push(
    `select throws_ok($$select private.cost_plan_issue(${t.args.map(num).join(',')})$$,${q(t.sqlState)},null,${q(`issue ${t.id} fails with ${t.error}`)});`,
  );
}
for (const t of vectors.cumulativeShare) {
  const e = t.expected;
  lines.push(
    `select is((select row(share_costed,share_uncosted,share_value,value_residual_numerator,value_residual_denominator)::text from private.cost_plan_cumulative_share(${t.args.map(num).join(',')})),${q(`(${e.costedMilli},${e.uncostedMilli},${e.valueSubminor},${e.cumulativeValueResidual.numerator},${e.cumulativeValueResidual.denominator})`)},${q(`cumulative share ${t.id}`)});`,
  );
}
for (const t of vectors.cumulativeShareErrors) {
  lines.push(
    `select throws_ok($$select private.cost_plan_cumulative_share(${t.args.map(num).join(',')})$$,${q(t.sqlState)},null,${q(`cumulative share ${t.id} fails with ${t.error}`)});`,
  );
}
for (const t of vectors.conversionOutput) {
  const e = t.expected;
  lines.push(
    `select is((select row(output_costed,output_uncosted,output_value,split_residual_numerator,split_residual_denominator)::text from private.cost_plan_conversion_output(${t.args.map(num).join(',')})),${q(`(${e.costedMilli},${e.uncostedMilli},${e.valueSubminor},${e.splitResidual.numerator},${e.splitResidual.denominator})`)},${q(`conversion output ${t.id}`)});`,
  );
}
for (const t of vectors.conversionOutputErrors) {
  lines.push(
    `select throws_ok($$select private.cost_plan_conversion_output(${t.args.map(num).join(',')})$$,${q(t.sqlState)},null,${q(`conversion output ${t.id} fails with ${t.error}`)});`,
  );
}
const issues = vectors.chain.steps.filter((s) => s.kind === 'issue');
lines.push(
  'create temporary table chain_issue(step integer primary key,k numeric,v numeric,u numeric,q numeric,expected text) on commit drop;',
  `insert into chain_issue values\n${issues
    .map(
      (s, i) =>
        `  (${i + 1},${s.position[0]},${s.position[1]},${s.position[2]},${s.quantityMilli},${q(issueRow(s.expected))})`,
    )
    .join(',\n')};`,
  `select is((select count(*)::integer from chain_issue c cross join lateral private.cost_plan_issue(c.k,c.v,c.u,c.q) p
  where row(p.issue_costed,p.issue_uncosted,p.issue_value,p.split_residual_numerator,p.split_residual_denominator,p.value_residual_numerator,p.value_residual_denominator)::text<>c.expected),0,
  ${q(`long chain: all ${issues.length} issues of a 200-step receipt/issue chain match the domain`)});`,
  '',
  'select * from finish();',
  'rollback;',
  '',
);
const sql = lines.join('\n');
const prettier = await import('prettier');
const json = await prettier.format(JSON.stringify(vectors), {
  ...(await prettier.resolveConfig(jsonPath)),
  filepath: jsonPath,
});

if (process.argv.includes('--check')) {
  const stale = [];
  if (readFileSync(jsonPath, 'utf8') !== json) stale.push(jsonPath);
  if (readFileSync(sqlPath, 'utf8') !== sql) stale.push(sqlPath);
  if (stale.length) {
    console.error(`golden vectors are stale: ${stale.join(', ')}`);
    process.exit(1);
  }
  console.log(
    `golden vectors current: ${issues.length} chain issues, ${vectors.issue.length + vectors.cumulativeShare.length + vectors.conversionOutput.length} value vectors`,
  );
} else {
  writeFileSync(jsonPath, json);
  writeFileSync(sqlPath, sql);
  console.log(`wrote ${jsonPath} and ${sqlPath}`);
}
