# INC-13.4-1 — Working RCSS database contamination by an E2E smoke test

Status: **contained; records preserved; cleanup NOT executed (requires separate authorisation)**
Recorded: 2026-10-23. All database evidence below was gathered with `default_transaction_read_only=on`.

## 1. What happened

| Item | Value |
|---|---|
| Originating test | `tests/e2e/owner-dashboard.spec.ts` — `real local Supabase Owner Home smoke uses real authentication, membership, and canonical RPCs` (line 2099 before the fix) |
| Invocation | Sprint 13.4 targeted E2E regression run (`node scripts/with-disposable-supabase.mjs pnpm exec playwright test … owner-dashboard.spec.ts …`, desktop-chromium) |
| Actual target | Preserved working RCSS: API `http://127.0.0.1:54331`, DB `127.0.0.1:54332`, PostgreSQL system identifier `7699070262237757477` |
| Intended target | Approved disposable stack: API `54441`, DB `54442`, system identifier `7699717563723075621` |
| Test result | Failed (the browser, built against the disposable API, could not sign in the user created on the working stack) |

## 2. Root cause

The smoke test resolved its credentials with `execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'env'])`
**without `--workdir`**. The Supabase CLI therefore read the repository's default `supabase/config.toml`, i.e. the
preserved working project, and returned its API URL and service-role key. The test never called the Sprint 13.3
isolation guard (`localSupabaseEnvironment` → `requireDisposableSupabase`), so the pinned workdir/project, marker,
ports, Docker labels and live system-identifier checks were bypassed. `playwright.config.ts` itself was guarded (the
app build pointed at the disposable stack), which is why the browser and the test's admin calls disagreed.

## 3. Exact contamination (working RCSS, read-only inspection)

| Table | Identifier | Created (UTC) | Notes |
|---|---|---|---|
| `auth.users` | `0c78137a-cb0b-4e28-81ec-f32ce06de27e` (`owner-ui-d33465f8-fb9d-47d0-b9b3-1e22f91632de@example.test`) | 2026-10-23 09:11:33.074353 | email confirmed; never signed in |
| `auth.identities` | `0521c2e7-2fe1-44fb-9286-13eac3e28676` (provider `email`) | 09:11:33.096163 | created with the user (FK `ON DELETE CASCADE`) |
| `auth.audit_log_entries` | `3283f242-a32f-4a6e-aa28-23b92164a792` (`user_signedup`, actor `service_role`) | 09:11:33.106829 | GoTrue audit row |
| `public.shops` | `94e3a3d3-4c5c-4cac-b68a-e76ef19e57d2` (`Owner UI Smoke Shop`) | 09:11:33.298058 | |
| `public.shop_session_counters` | shop `94e3a3d3…` (ordinals 0/0/0) | — | created by trigger `shops_session_counter` |
| `public.shop_memberships` | `916ba958-75f8-4995-abac-adaf2292e7fc` (owner, not revoked) | 09:11:33.39898 | |
| `public.credit_policies` | shop `94e3a3d3…`, version 1, request `c0e6a8f2-10ee-4d9d-a091-171756e18eea`, default limit 20000, recorded_by the user | 09:11:33.447197 | created by trigger `seed_shop_credit_policy` |

No sessions, refresh tokens, MFA factors or one-time tokens exist for the user. A scan of every UUID column named
`shop_id`, `user_id`, `actor_user_id`, `created_by`, `recorded_by` and similar, across `public`, `private`,
`rcss_resolution`, `storage` and `auth`, found no other row referencing the user, shop or membership. No
migration, reset, update or delete was made. The working stack's user/shop/membership counts (29/15/34) were
unchanged across the corrected smoke run.

## 4. Containment (done)

- `tests/e2e/support/disposable-target.ts`: `requireDisposableE2ETarget()` resolves targets only through
  `localSupabaseEnvironment()` (13.3 model: pinned workdir/project, explicit marker, approved ports, Docker labels,
  live system identifier), then fails closed on working-RCSS ports (54331/54332), non-loopback hosts, AVYL or hosted
  hostnames, and any non-approved API/DB endpoint.
- The smoke test now uses `requireDisposableE2ETarget()`; the `supabase status` call was removed.
- Guard tests: `apps/web/src/test/e2e-disposable-target.test.ts` (8 negative/positive cases). Live negatives: claiming
  the working cluster's identity is refused (`live database identity mismatch`); Playwright without the disposable
  wrapper refuses at configuration load.
- The corrected smoke test passed on the disposable stack; the working database was unchanged.
- The only other write-capable E2E spec (`sprint-11-5-real-worker-close.spec.ts`) already used the 13.3 guard.

## 5. Proposed cleanup — NOT EXECUTED; requires separate authorisation

Integrity guards block a plain delete: `shop_memberships` is append-or-revoke
(`prevent_shop_membership_history_mutation` refuses DELETE), `credit_policies` is immutable
(`private.guard_credit_fact_insert` refuses UPDATE/DELETE; `reject_credit_truncate`), and the FKs from
`shop_memberships` and `credit_policies` to `auth.users`/`shops` are `RESTRICT`.

**Option A — quarantine (recommended; no guard bypass, reversible in effect).**
1. Back up the seven rows (`pg_dump --data-only` filtered, or `COPY (select …) TO` per table) to a dated evidence file.
2. Revoke membership `916ba958…` through the sanctioned revoke path (sets `revoked_at`; allowed by the trigger).
3. Disable the user via the GoTrue admin API (`ban_duration`) so it can never sign in.
Impact: the shop remains as an inert, owner-less record with its counter and default credit policy; no history is
rewritten. Rollback: un-ban the user; a revoked membership is permanent by design (re-grant would be a new row).

**Option B — full removal (only if the records must not exist).** Requires a maintenance transaction as the database
superuser with `session_replication_role = replica` (disables the append-only/immutability triggers) and must be
reviewed as a deliberate guard bypass. Order inside one transaction, after the backup in A.1:
`credit_policies` → `shop_session_counters` → `shop_memberships` → `shops` → `auth.users` (cascades
`auth.identities`); optionally the `auth.audit_log_entries` row. Verify zero references afterwards with the scan in §3.
Rollback: restore the backed-up rows in reverse order under the same replica mode.

Either option must be run against the working stack only after explicit authorisation, with the read-only scan
repeated immediately before execution.
