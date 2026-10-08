import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
requireLocalUrl(env.API_URL);
const dbUrl = env.DB_URL;
const deadlocks = () =>
  Number(
    execFileSync(
      'psql',
      [
        dbUrl,
        '-X',
        '-A',
        '-t',
        '-q',
        '-c',
        'select deadlocks from pg_stat_database where datname=current_database()',
      ],
      { encoding: 'utf8' },
    ).trim(),
  );
const deadlocksBefore = deadlocks();

// Deduplication audit: existing permanent forced-overlap proofs already cover
// sale-vs-repayment (repayment suite), repayment-vs-customer-limit and
// repayment-vs-legacy (repayment suite), sale-vs-limit/legacy (sale-credit
// suite), and identity revision/reveal plus shop-scoped blind-index races
// (customer suite). This runner repeats those unchanged proofs twice.
// Sprint 9.7's additional required orders still need permanent coverage:
// membership revocation, shop policy vs sale, sale vs profile revision,
// different-customer session/advisory distinction, and cash/repayment overlap.
const suites = [
  'scripts/repayment-concurrency.test.mjs',
  'scripts/sale-credit-concurrency.test.mjs',
  'scripts/customer-concurrency.test.mjs',
];
for (let run = 1; run <= 2; run += 1) {
  console.log(`Credit hardening concurrency suite run ${run}/2`);
  for (const suite of suites) execFileSync('node', [suite], { stdio: 'inherit' });
  execFileSync('node', ['scripts/credit-hardening-races.test.mjs'], { stdio: 'inherit' });
}
const deadlockDelta = deadlocks() - deadlocksBefore;
assert.equal(
  deadlockDelta,
  0,
  `hardening concurrency run set has zero deadlock delta (observed ${deadlockDelta})`,
);
console.log(
  `Hardening concurrency runs passed twice; aggregate measured deadlock delta=${deadlockDelta}.`,
);
