import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { summarizePgtapSuite } from '../../../scripts/summarize-pgtap-suite.mjs';

const root = resolve('docs/evidence/sprint-3c-final-baseline-2026-11-02');
const suites = [
  '455_sprint_13_3_boundary_mutations.test.sql',
  '140_offline_ingestion.test.sql',
  '430_sprint_13_1_evidence_foundation.test.sql',
  '130_credit_hardening.test.sql',
  '440_sprint_13_2a_credit_foundation.test.sql',
  '444_sprint_13_2a_temporary_registry.test.sql',
  '452_sprint_13_3_resolution_state_machine.test.sql',
  '490_sprint_3a_ck19_capability_proofs.test.sql',
  '70_cash.test.sql',
  '170_worker_expense.test.sql',
  '280_sprint_11_5_close_exception_integrity.test.sql',
  '290_sprint_11_5_check_capability_mutations.test.sql',
  '300_sprint_11_5_nullability_manifest.test.sql',
  '340_sprint_11_5_manifest_completeness.test.sql',
  '350_sprint_11_5_cash_variance_integrity.test.sql',
  '420_sprint_13_0c_sale_correction.test.sql',
  '421_sprint_13_0c_capability_manifest.test.sql',
  '445_sprint_13_2b_refund_lifecycle.test.sql',
  '470_phase_2_costing_foundation.test.sql',
  '471_phase_2_costing_lock_audit.test.sql',
  '472_phase_2_transactional_cost_capture.test.sql',
  '473_phase_2_cost_golden_vectors.test.sql',
  '474_phase_2_sprint_1c_owner_costing.test.sql',
  '475_phase_2_sprint_1d_inventory_valuation.test.sql',
  '476_phase_2_profitability.test.sql',
  '480_phase_2_sprint_3a_financial_readers.test.sql',
  '260_sprint_11_5_capability.test.sql',
  '270_sprint_11_5_attestation.test.sql',
  '310_sprint_11_5_fk_capability_mutations.test.sql',
  '460_sprint_14_owner_customer_credit.test.sql',
];
const databases = [
  ['A', 'luna_s3a_c1c7_clean_s3c_base_20261102'],
  ['B', 'luna_s3a_c1c7_clean_s3c_candidate_20261102'],
];
const results = [];
for (const [label, database] of databases) {
  const selected = label === 'A' ? suites : [...suites, '491_phase_2_sprint_3c_off_session_owner_expenses.test.sql'];
  for (const filename of selected) {
    const suite = filename.split('_')[0];
    const logPath = resolve(root, `db-${label}-suite-${suite}.log`);
    const child = spawnSync('docker', [
      'exec', 'luna-s3c-baseline-pair-pg1711-v2', 'psql', '-X', '-U', 'postgres', '-d', database,
      '-v', 'ON_ERROR_STOP=1', '-f', `/tmp/supabase-tests/${filename}`,
    ], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
    const exitCode = child.status ?? 128;
    await writeFile(logPath, `${child.stdout ?? ''}${child.stderr ?? ''}\nprocess_exit_code=${exitCode}\n`);
    const summary = await summarizePgtapSuite({ suite: `${label}:${suite}`, logPath, exitCode });
    results.push({ ...summary, database, filename, logPath });
    console.log(`${label} ${suite}: ${summary.status} ${summary.assertions}/${summary.plannedAssertions ?? '?'} failed=${summary.failures} exit=${exitCode}`);
  }
  if (label !== 'A') continue;
  const filename = '476_phase_2_profitability_deferred_tail.test.sql';
  const suite = '476-deferred-tail';
  const logPath = resolve(root, `db-${label}-suite-${suite}.log`);
  const child = spawnSync('docker', [
    'exec', 'luna-s3c-baseline-pair-pg1711-v2', 'psql', '-X', '-U', 'postgres', '-d', database,
    '-v', 'ON_ERROR_STOP=1', '-f', `/tmp/supabase-tests/${filename}`,
  ], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
  const exitCode = child.status ?? 128;
  await writeFile(logPath, `${child.stdout ?? ''}${child.stderr ?? ''}\nprocess_exit_code=${exitCode}\n`);
  const summary = await summarizePgtapSuite({ suite: `${label}:${suite}`, logPath, exitCode });
  results.push({ ...summary, database, filename, logPath });
  console.log(`${label} ${suite}: ${summary.status} ${summary.assertions}/${summary.plannedAssertions ?? '?'} failed=${summary.failures} exit=${exitCode} SET_CONSTRAINTS=${(await readFile(logPath,'utf8')).includes('SET CONSTRAINTS ALL IMMEDIATE')}`);
}
await writeFile(resolve(root, 'regression-summary.json'), `${JSON.stringify(results, null, 2)}\n`);
const failures = results.filter((result) => result.status !== 'PASS').length;
console.log(`matrix complete: ${results.length} runs; non-PASS=${failures}`);
process.exitCode = failures === 0 ? 0 : 1;
