# RCSS Working Database Maintenance Runbook

## Post-migration record — 2026-10-28

The guarded Batch 3 working migration subsequently completed. The working RCSS target was verified as project `remote-shop-control-system`, PostgreSQL system identifier `7699070262237757477`, PostgreSQL 17.11, database `postgres`. The Supabase CLI applied only `20261103420001` and `20261103420002`; the verified ledger is 156 entries, latest `20261103420002`.

This post-migration record supersedes the pre-migration status and 154-entry ledger references below. Those sections preserve the maintenance investigation and execution procedure as recorded before the migration. Do not rerun the one-time migration against the already-updated working database. The local working-target upgrade helper remains pinned to its pre-migration baseline and is not a post-migration identity check.

The migration-time backup, restore, CLI, and reconciliation artifacts remain outside Git in the restricted maintenance evidence directory. The final field reconciliation is recorded separately; the historical `Refund -22` discrepancy remains unresolved and SEC-14 remains open and deferred.

**Pre-migration status, captured 2026-10-28:** disposable gate verified; working execution was blocked pending restore-compatibility resolution and migration-client rehearsal.

**Prepared:** 2026-10-28
**Target:** local Supabase project `remote-shop-control-system`, PostgreSQL 17.11, host port 54332.

## 1. Current assessment

The repository and Supabase configuration describe a local development deployment. The hosted RCSS Development project is not provisioned in [`SUPABASE_ENVIRONMENTS.md`](SUPABASE_ENVIRONMENTS.md). The local web app points to `127.0.0.1:54331`, and its Vite command binds to `127.0.0.1:5173`; no Vite process or listener was present during inspection.

The local Supabase API and database are reachable through Docker-published ports bound to all interfaces: Kong/API 54331 and PostgreSQL 54332. `db.network_restrictions.enabled` is false and its configured CIDRs allow all IPv4 and IPv6 sources. Host firewall behavior and reachability from other devices were not established. Therefore, classify this as **local development configured, external clients possible and unverified**. Do not infer that external Owner/Worker devices are absent.

The working-target guard currently verifies project `remote-shop-control-system`, container ID `463a8e0860600e59199ece52f01bbeba416a39b0f8c8551f9294c6a2965dd17f`, PostgreSQL system identifier `7699070262237757477`, image `postgres:17.11.0.003`, port 54332, and ledger `154 / 20261103420000`. Re-run the guard immediately before any future operation; do not rely on this recorded snapshot.

### Client inventory from read-only inspection

| Class                   | Evidence                                                                                                                                                                                                                                                                                                                       | Operational meaning                                                                                                                                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Confirmed active        | Kong, PostgREST, Auth, Storage, Realtime, Edge Runtime, Studio, pg-meta, Inbucket, analytics, vector, and database containers were running. Database sessions included PostgREST's pooled `authenticator` connection and idle Auth, Storage, and Realtime service connections. A local `pg_net` worker connection was visible. | These are current RCSS service clients. PostgREST is the business API path; internal Supabase services also connect to the database. Database pooling does not identify the human or device behind an API request. |
| Configured but inactive | Vite is configured for loopback and the local Supabase URL is loopback, but no Vite process/listener was found. Repository test and integration commands are manually invoked. No `pg_cron` extension/job table or RCSS/Vite/Supabase launchd job was found.                                                                   | A stopped local Vite process does not rule out a separately installed or cached PWA client.                                                                                                                        |
| Possible external       | Docker publishes API and PostgreSQL on wildcard IPv4/IPv6 addresses; local database network restrictions allow all CIDRs.                                                                                                                                                                                                      | A client on another interface may be able to reach the local stack. Firewall and router state were not inspected or changed.                                                                                       |
| Cannot be verified here | Owner/Worker devices, cached PWAs, active browser tabs on other machines, device-local IndexedDB/Dexie outboxes, and any external direct PostgreSQL client.                                                                                                                                                                    | Obtain a Co-CEO controlled-window acknowledgement and operator/device status before maintenance. No database row can prove an outbox is empty.                                                                     |

At the point-in-time read-only check, no unexpired Auth session row was present, but pooled PostgREST connections remained and this does not enumerate cached clients or device outboxes. The application stores durable client operations in browser-local storage. Never clear browser storage, reinstall/clear a PWA, or force queued operations to replay as part of maintenance. Preserve each device and its operation identities. Any uncertain in-flight operation must be resolved through the normal same-ID recovery workflow after service restoration.

### Database write paths and principals

1. Web/PWA → Kong on 54331 → PostgREST → authenticated business RPCs. PostgREST uses pooled connections, so the database connection list cannot enumerate each device.
2. Supabase Auth, Storage, Realtime, Edge Runtime, Studio/pg-meta, analytics/vector, and background workers have project-local paths. Stop or otherwise account for those services before claiming that PostgREST is the only writer. The observed database had no `cron.job` or `net.http_request_queue` table, and `pgrst.db_pre_request` was unset; the visible `pg_net` worker connection still requires disposition.
3. PostgreSQL is directly published on 54332. Login roles observed include `authenticator`, `pgbouncer`, `postgres`, `supabase_admin`, `supabase_auth_admin`, `supabase_etl_admin`, `supabase_functions_admin`, `supabase_read_only_user`, `supabase_replication_admin`, and `supabase_storage_admin`. `postgres` can create databases/roles; `supabase_admin` is a login superuser. The local Supabase CLI/runtime can retrieve database credentials; never print `supabase status -o env`, `.env.local`, Docker environment values, JWT secrets, or role password hashes into logs or Git.
4. No `pg_cron` extension or job table was found. No repository/OS scheduled RCSS writer was identified. The `pg_net` worker and active Edge Runtime still need an explicit maintenance disposition; absence of a cron job is not proof that no background code can write.

## 2. Disposable-verified write exclusion

The following gate was exercised only on the guarded RCSS disposable project `rcss-s14-internal-b3-20261028-a92f6d` (PostgreSQL 17.11, system identifier `7701603237850652710`, ledger 156 / `20261103420002`). The working database was never gated or backed up.

### Application ingress

PostgREST's existing pooled `authenticator` connections were gated without restarting PostgREST. A temporary `SECURITY DEFINER` pre-request function, with a fixed `search_path`, checks `current_setting('request.method', true)` and raises SQLSTATE `55000` for mutation methods. It is referenced through the database-specific role setting `ALTER ROLE authenticator IN DATABASE postgres SET pgrst.db_pre_request = 'public.rcss_maintenance_pre_request'`; `NOTIFY pgrst, 'reload config'` applies it to existing pools. The disposable probe returned HTTP 500 for a POST and HTTP 200 for a read, with no probe row written. Resetting the role setting and notifying PostgREST restored normal service. Keep the hook function narrowly scoped, remove public execution, grant only the PostgREST request roles, and remove it after maintenance.

The hook blocks PostgREST write methods; it does not protect SQL sessions that bypass PostgREST. Do not treat it as the whole gate.

Disposable-tested SQL pattern (run with the guarded database operator; substitute a unique maintenance function name and drop it at close):

```sql
CREATE FUNCTION public.rcss_maintenance_pre_request()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF current_setting('request.method', true) IN ('POST', 'PUT', 'PATCH', 'DELETE') THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'maintenance_window_active';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION public.rcss_maintenance_pre_request() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rcss_maintenance_pre_request() TO anon, authenticated, service_role;
ALTER ROLE authenticator IN DATABASE postgres
  SET pgrst.db_pre_request = 'public.rcss_maintenance_pre_request';
NOTIFY pgrst, 'reload config';
```

At close, `ALTER ROLE authenticator IN DATABASE postgres RESET pgrst.db_pre_request; NOTIFY pgrst, 'reload config';` then drop the temporary function. Confirm the role setting is absent and make a controlled disposable write probe before allowing ordinary service; do not create a working financial probe.

### Direct PostgreSQL ingress and sessions

The disposable PostgreSQL `pg_hba.conf` was copied to a mode-0600 host file, then amended before the existing network host rules to allow only a dedicated, random-password `rcss_maintenance_migrator` login from the verified Docker host source `192.168.65.1/32`, followed by `reject` rules for all other IPv4 and IPv6 TCP connections. The existing local Unix-socket rules were preserved. The HBA file parsed with zero errors and `pg_reload_conf()` returned true. A new ordinary TCP login was rejected; the one-connection migration login connected and, after `SET ROLE postgres`, created and dropped a disposable table.

The HBA lines used in the disposable test were:

```conf
host all rcss_maintenance_migrator 192.168.65.1/32 scram-sha-256
host all all 0.0.0.0/0 reject
host all all ::0/0 reject
```

For any later target, first identify and verify that target's actual client source CIDR from a host connection and substitute it. Keep the prior local-socket rules. Insert the exception/reject lines before broad external host rules; do not change Docker port bindings or host firewall rules. As root inside only the guarded RCSS database container, install the reviewed file with the original owner/mode, then check `(SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL) = 0` as `supabase_admin` and call `SELECT pg_reload_conf()`.

HBA reload does not revoke an already authenticated connection. A pre-existing direct TCP session remained capable of a rolled-back probe write after reload. The gate was considered engaged only after that explicitly identified disposable session was drained with `pg_terminate_backend`; this was a disposable test connection, not a working database session. At working maintenance, first stop RCSS services and obtain the Co-CEO's maintenance authorization for any remaining identified database sessions. Never terminate an unexplained session. If every writer cannot be identified and drained, abort.

### Background services

During the disposable test, Auth, Storage, and pg-meta were stopped; Realtime, Edge Runtime, Studio, analytics, vector, and pooler were already stopped in that disposable stack. Restart attempts under the HBA reject rules could not reconnect, so those three services were stopped again until gate removal. Kong and PostgREST remained available; the pre-request hook blocked writes. The `net.http_request_queue` table existed and had zero rows. A `pg_cron` scheduler backend was visible, but this database had no `pg_cron` extension or `cron.job` table. The `pg_net` worker remained idle. On a future working window, inspect every database and background service; stop scheduled/external writers or prove their job queues empty. Any unexplained job, queued request, or active writer is an abort condition.

### Gate sequence and recovery

1. Run the full working-target guard and record the identity. Ask the Co-CEO to confirm a bounded local-only outage, or identify and coordinate every shared/remote operator and device. Operators must stop new actions and report queued or uncertain operation identities. Keep browser storage and device-local outboxes intact; do not replay operations during the outage.
2. Stop the local Vite entrypoint if running. Preserve the original HBA file and role configuration in a new mode-0700 directory outside Git. Create the one-connection migration identity using a randomly generated credential kept in mode-0600 files. Do not print credentials or role hashes.
3. Install the PostgREST pre-request hook and reload configuration. Confirm an authenticated mutation request is rejected and a read still works. Stop only the exact RCSS Auth, Storage, Realtime, Edge Runtime, Studio, pg-meta, analytics/vector, pooler, and other writer services that are running. Keep the RCSS database, Kong, and PostgREST running only if the read path is needed.
4. Install the narrow migration-role HBA exception followed by IPv4/IPv6 reject rules, validate `pg_hba_file_rules`, and reload configuration. Verify the source address from a connection opened during the window; do not copy the disposable `192.168.65.1/32` value without rechecking. Test that a new ordinary TCP connection is rejected and the guarded migration identity connects. Drain already authenticated direct database sessions only after the operator has confirmed their disposition. Do not use a connection count of zero as the sole evidence.
5. Inspect `pg_stat_activity`, active/prepared transactions, locks, `pg_cron` jobs in every connectable database, `net.http_request_queue`, logical/background workers, container states, and OS jobs. Proceed only with no active or unknown writer, no prepared transaction, and no queued asynchronous work that could mutate financial state. Preserve the allowed migration path and local database socket path.
6. Take the backup and baseline described in section 3. Run the guarded migration only through a migration client proven to honor the dedicated identity and `SET ROLE postgres`; this Supabase CLI client compatibility is **not yet verified**. Do not substitute a superuser connection or weaken a migration's grants to make the CLI work.
7. On success, reconcile all baselines before reopening service. Restore the exact original HBA file and reload it; reset the database-specific `pgrst.db_pre_request` setting and notify PostgREST; drop the temporary function and migration role; restart only the RCSS service containers that were running before the window. Verify API, Auth, read-only Owner/Worker access, database identity, and operation counts.
8. If any gate step fails, keep RCSS writers stopped, restore the exact saved HBA and PostgREST setting, verify HBA parse status, restart only the saved RCSS service set, and confirm health. Do not migrate. If service recovery fails, keep the database closed to clients and escalate with the preserved logs and backups.

The gate recovery was verified on the disposable: the original HBA file was restored byte-for-byte by SHA-256, the PostgREST setting was unset, temporary role/function/table were absent, HBA parse errors were zero, and REST/Auth health returned HTTP 200. The approved migration-role test used `psql` plus `SET ROLE postgres`; the actual Supabase CLI connection string has not been proven. Therefore the procedure is **not ready for working execution review**.

**Disruption scope:** all RCSS API mutations and new ordinary database TCP connections are denied. Owner/Worker reads can remain available only through the already pooled PostgREST path. Auth, Storage, Realtime, Edge Runtime, Studio, pg-meta, analytics/vector, and other running writer services are unavailable during the window. Local Unix-socket superuser access and the dedicated migration path remain available. Other Docker projects are not stopped or changed.

## 3. Backup and isolated restore procedure

The working Postgres container provides `pg_dump`, `pg_restore`, and `pg_dumpall` version 17.11. Use those binaries (or another PostgreSQL 17.11 client set) to avoid client/server major-version drift. Do not create a backup until the exclusive maintenance window above is established; the separate globals and database dumps must describe the same quiescent state.

1. Re-run `verifyWorkingTarget()` with explicit `working-rcss`, project, and database confirmations. Confirm the exact container/image/system identifier/version/port/ledger and that the backup destination is outside the Git worktree.
2. Create a new `/private/tmp/rcss-working-maintenance-<UTC timestamp>/` directory with mode `0700`; place files with mode `0600`. Never reuse the missing Batch 2 directory or overwrite a prior artifact. Keep the backup, globals dump, restricted baseline manifest, restore logs, and SHA-256 manifest together.
3. From the verified PostgreSQL 17.11 container, stream a custom-format full database archive and a separate globals archive to the restricted host directory. Use a privileged database role through the container's local socket; do not put a password in command arguments or output. Do not use `--no-acl`/`--no-owner`. The globals archive contains sensitive role password hashes and must remain restricted.
4. Validate both files are nonempty; record `shasum -a 256`; run `pg_restore --list` using the PostgreSQL 17.11 tool; verify the TOC contains schema, data, ACL/default-ACL entries, and large objects where present. Failure or a missing ACL section stops the procedure.
5. Capture a restricted, read-only baseline: exact migration ledger; schema/object inventory; role attributes and memberships (never password hashes in the manifest); row counts and deterministic fingerprints for customers, customer credit decisions/limits, credit obligations/repayments/allocations, sales/lines/payments, cash movements/counts, inventory movements, sessions, operations, audit/activity records, and relevant registry tables. Record the exact identities of the 13 known non-accepted operations and the historical `Refund` product/price row with value `-22`. Do not infer identities from a count; if the approved identity list is unavailable, stop and request it from the evidence owner.
6. Restore to a separately guarded RCSS disposable PostgreSQL 17.11/Supabase target and a fresh uniquely named temporary database. Verify its project, network, container IDs, volume, system identifier, port bindings, and migration baseline before restore. Use `scripts/restore-internal-disposable-backup.mjs` only after its empty-profile precondition and full role manifest match the target. It rejects an existing restore database and uses a single-transaction `pg_restore`. A maintenance-state profile may list only the database and still-running Kong/PostgREST containers, but it must be derived from the actual network membership and pass `verifyInternalTarget()` without relaxing any identity check.
7. Do not feed `pg_dumpall --globals-only` blindly into a Supabase cluster: it emits `CREATE ROLE` for every source role and collides with the destination's bootstrap/platform roles. Reconcile the captured role manifest against the disposable platform baseline, create/alter only the required RCSS roles and memberships, then restore the database archive and compare permissions and fingerprints. PostgreSQL 17 documentation explicitly warns about these existing-role conflicts: [pg_dumpall](https://www.postgresql.org/docs/17/app-pg-dumpall.html). Custom archives are restored with `pg_restore`; use `--single-transaction`/`--exit-on-error` where compatible with the helper: [pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html).
8. Confirm the restored DB has the expected pre-migration 154-entry ledger and latest version, no missing/extra role memberships or ACLs, and matching business-data fingerprints including the 13 operation identities and the `Refund -22` row. On any mismatch, preserve both archive and disposable evidence and stop. Never restore the archive to the working database.
9. Drop only the uniquely named temporary restore database after a successful comparison, using the target-identity guard and an exact database-name check. Preserve the backup artifacts under the agreed retention policy; do not clean protected evidence.

After (and only after) the future maintenance window is approved and the guard passes, the backup capture commands are:

```sh
umask 077
DB_CONTAINER='supabase_db_remote-shop-control-system'
BACKUP_DIR="$(mktemp -d /private/tmp/rcss-working-maintenance.XXXXXX)"
chmod 700 "$BACKUP_DIR"
docker exec "$DB_CONTAINER" pg_dump -U supabase_admin -Fc -d postgres > "$BACKUP_DIR/postgres.dump"
docker exec "$DB_CONTAINER" pg_dumpall -U supabase_admin --globals-only > "$BACKUP_DIR/globals.sql"
chmod 600 "$BACKUP_DIR/postgres.dump" "$BACKUP_DIR/globals.sql"
test -s "$BACKUP_DIR/postgres.dump" && test -s "$BACKUP_DIR/globals.sql"
docker cp "$BACKUP_DIR/postgres.dump" "$DB_CONTAINER:/tmp/rcss-maintenance-source.dump"
docker exec "$DB_CONTAINER" pg_restore --list /tmp/rcss-maintenance-source.dump > "$BACKUP_DIR/restore-toc.txt"
chmod 600 "$BACKUP_DIR/restore-toc.txt"
shasum -a 256 "$BACKUP_DIR/postgres.dump" "$BACKUP_DIR/globals.sql" > "$BACKUP_DIR/SHA256SUMS"
chmod 600 "$BACKUP_DIR/SHA256SUMS"
```

Before running, replace `DB_CONTAINER` only with the container ID/name returned by the successful current guard. If any command fails, preserve the partial restricted directory for investigation and do not migrate. Do not put the status environment file, raw row data, or secrets in the evidence manifest.

### Restore rehearsal result and blocker

The corrected blank-profile method was verified on `rcss-s14-internal-b3-20261028-a92f6d`: a separate `template0` database with no migration ledger passed `verifyInternalTarget()` when the profile accurately described the maintenance-state Docker network. PostgreSQL 17.11 `pg_dump` created a 3,986,173-byte custom archive and `pg_dumpall --globals-only` created an 8,292-byte role/global archive. Both were mode `0600` under `/private/tmp/rcss-maintenance-drill-0bUdXF/backup/`; `pg_restore --list` succeeded and included ACL and default-ACL entries. SHA-256 values are in that private directory's `SHA256SUMS`.

The guarded restore helper then failed on the source data when PostgreSQL attempted to add `cash_movements_shop_id_operation_id_shop_session_id_actor__fkey`. Forensic queries found two orphaned `cash_movements` rows. Their exact composite identities are preserved in the mode-0600 file `/private/tmp/rcss-maintenance-drill-0bUdXF/source-fk-candidates.json`; this runbook intentionally avoids printing customer/shop/actor identifiers. For each row, there is no `operations` row with that `operation_id` anywhere in the source, no exact composite match, and no row with the referenced `sale_payment_id`. Both are `cash_sale`/`in` rows with amount `9223372036854775807` cents.

The cause is demonstrated by the current integration test fixture at `scripts/cash-api.test.mjs` around lines 4136–4156. It sets `session_replication_role = replica`, inserts an unrelated-shop “poison” cash row with a random operation ID and payment ID but creates neither canonical parent row, and commits it. Both source rows have the fixture's distinctive shape and max-bigint amount, consistent with two committed executions; no per-run test log was retained to bind each timestamp to a specific invocation. The fixture has no cleanup. This is test-created historical financial residue, not a restore ordering defect. Migration `20261008010000_operation_foundation.sql` creates the canonical operations table, `20261009010000_sales_foundation.sql` adds the four-column operation identity key, and `20261011010000_cash_foundation.sql` creates both the operation and sale-payment composite FKs. No later migration drops these FKs. Neither referenced `operation_id` exists in the source operations table, and neither `sale_payment_id` exists in `sale_payments`; each row therefore violates both parent relationships. The custom archive includes data sections for `operations` and `cash_movements`; restore reaches post-data constraint creation, where PostgreSQL first rejects the operation FK. Since `pg_restore` uses `--exit-on-error --single-transaction`, the failure log proves the first error only; do not infer that this is the only FK that would fail after that point. The restore did not complete.

The source constraint reports validated, nondeferrable, and enabled constraint triggers. RLS is enabled on both tables; authenticated users have SELECT policy only, and authenticated/service roles have no direct INSERT privilege. Working RCSS passed the identity guard and the same exact composite anti-join returned zero rows. No working rows were changed.

The failed restore log remains at `/private/tmp/rcss-s14-internal/luna-b3-dbver-20261028-a92f6d/rcss_mg_restore_one-restore-failure.log`. Do not disable triggers, omit the FK, rewrite the source rows, fabricate operations/payments, or call this a verified restore. The failed restore did not edit source business tables; the helper reconciled the disposable cluster's `rcss_resolution_writer` and `supabase_realtime_admin` role settings to values already present in the captured globals archive. The globals archive was not replayed.

No historical-row repair is authorized. A data repair would change the cash ledger; creating canonical operation/payment rows would fabricate financial history. The open decision is whether to authorize a separate, audited disposal/cleanup of these two test-only financial rows on a disposable target and prevent future test runs from committing them. Working RCSS currently has no such rows. The actual Supabase CLI migration path remains unverified: the approved provisioner failed closed because its configured template is PostgreSQL `17.6.1.158`, and a separate R4 profile failed the existing project-identity guard. Do not bypass either check. Use a valid isolated PostgreSQL 17.11 target with a verified 154-entry baseline before CLI verification.

## 4. Device/outbox checklist for the Co-CEO

Before authorizing a future window, the Co-CEO must confirm:

- This is a local-only development system, or list all shared/remote operators and devices that can reach ports 54331/54332.
- Every known operator has stopped new writes for the window and acknowledged the pause.
- Each device remains intact; no browser storage, Dexie database, PWA cache, or durable operation journal will be cleared.
- Any queued or uncertain operation IDs/counts are recorded through the normal application workflow if available. They remain queued; no forced replay or duplicate operation is permitted.
- The maintenance contact and stop/resume times are known. If any device or external client cannot be identified/controlled, defer maintenance.

## 5. Current state and decision

- Working database: the read-only working-target guard still reports PostgreSQL system identifier `7699070262237757477`, port 54332, and ledger `154 / 20261103420000`. No working database write gate, backup, restore, migration, session termination, or live-data test was performed.
- Disposable gate: PostgREST mutation denial, HBA rejection of new ordinary TCP clients, migration-role TCP access, direct-session drain behavior, gate restoration, and API/Auth recovery were demonstrated. HBA hash restored; hook, probe objects, and migration role removed; queue remains empty; source ledger stayed at `156 / 20261103420002`.
- Disposable backup: custom archive and separate globals archive were created and integrity-listed with PostgreSQL 17.11 tools. Full restore failed on two orphaned `cash_movements` references, so schema/role/data reconciliation and the harmless migration stage did not pass. The archive and failure log are preserved under `/private/tmp`; no financial rows were edited.
- Device/local outboxes remain unverified. No browser storage was cleared and no operation was replayed. Protected evidence and existing Batch 3 source changes were preserved. No commit or push was made.

**Decision: not ready for working migration authorization.** The restore inconsistency must be resolved without weakening financial constraints, and the actual Supabase CLI migration path must be proven through the restricted identity on a clean guarded disposable restore. The Co-CEO must confirm the maintenance window and coordinate all known operators/devices, including queued and uncertain operations. The exact approved identities for the 13 non-accepted operations and `Refund -22` preservation fingerprints must also be available before working backup reconciliation.

`SEC-14-LOCAL-SUPABASE-EXPOSURE` remains **OPEN — DEFERRED, NOT WAIVED**.
