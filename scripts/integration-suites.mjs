// Single source of truth for the dedicated local-Supabase integration suites.
// Order is significant and sequential: the suites mutate one shared local database.
// `migration-stop-paths` resets and rebuilds the database, so it must stay last; it restores the
// canonical migration chain plus seed (no provisioned identities, no test fault functions).
export const INTEGRATION_SUITES = Object.freeze([
  'identity-api',
  'session-api',
  'catalogue-api',
  'operation-api',
  'sales-api',
  'inventory-api',
  'cash-api',
  'cash-concurrency',
  'customer-concurrency',
  'customer-logs',
  'credit-concurrency',
  'sale-credit-concurrency',
  'credit-recovery-api',
  'sale-credit-lock-mutation',
  'repayment-api',
  'credit-read-api',
  'credit-hardening-api',
  'credit-faults',
  'credit-hardening-concurrency',
  'credit-hardening-races',
  'credit-read-concurrency',
  'repayment-concurrency',
  'repayment-lock-mutation',
  'repayment-fifo-mutation',
  'offline-ingestion-api',
  'offline-ingestion-concurrency',
  'offline-sync-transport',
  'pull-rebase',
  'expense-policy-parity',
  'worker-expense-api',
  'sprint-11-5-activation-race',
  'migration-stop-paths',
]);

export const DATABASE_REBUILDING_SUITE = 'migration-stop-paths';
