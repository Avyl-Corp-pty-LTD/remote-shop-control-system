# LUNA Pre–Sprint 6 Environment Repair Report

**Assessment:** CHANGES REQUIRED. The canonical source, persistent backend,
complete migration ledger, Owner/Worker fixtures, and loopback service bindings
are established. Authenticated Owner and Worker navigation and refund readers
work. The complete live sale/refund-exception journey and cash-ledger invariant
have not been verified, and app sign-in/API latency remains sensitive to heavy
resource use by separate running stacks.

This is environment reconciliation only. No product feature was implemented,
no production target was touched, and main was not merged or pushed.

## 1. Shutdown handover and current interpretation

The 2026-11-09 shutdown handover described a repository-owned Supabase stack
with a 156-entry ledger, 53 source migrations missing, and API/database ports
published on all interfaces. It also listed other project-scoped containers,
volumes, and networks. Those details were treated as historical evidence and
rechecked against the current Docker context and live containers.

The old repository-owned database remains untouched and unsuitable as the
canonical backend. It was not migrated, reset, deleted, or reused. Existing
stacks and their volumes were not pruned or stopped.

## 2. Git and worktree state

- Main worktree: `/Users/siyazingcaqithi/Documents/remote-shop-control-system`
- Main HEAD: `4386d8deaaac49f4a9f966201fab0ee2f1ea5f44`
- Main pre-existing changes remain untouched: modified
  `scripts/sprint-13-3-conservation-manifest.test.mjs` and
  `scripts/working-supabase-target.mjs`; untracked
  `docs/evidence/docker-retirement-batch3-20261101/` and the historical
  Sprint 13-3 evidence logs under
  `docs/evidence/sprint-13-3-corrections-2026-10-21/`.
- Preparation worktree: `/Users/siyazingcaqithi/Documents/luna-pre-sprint6-environment-reconciliation`
- Preparation branch: `integration/luna-pre-sprint6-environment-reconciliation`
- Accepted app integration base: `8492d5210d542475c1916ca9c0a5dabed224c1e1`
- No changes were made to other worktrees. Old `/private/tmp` worktrees remain
  present in Git's inventory as prunable metadata; they were not pruned.
- `docs/reference/` was not staged.

All nine cited accepted milestones are ancestors of `8492d521`:

| Commit     | Verified subject                              | In accepted integration |
| ---------- | --------------------------------------------- | ----------------------- |
| `22008489` | Sprint 4B financial performance engine        | Yes                     |
| `1cb3390`  | As-of financial position reader               | Yes                     |
| `0221b4aa` | Sprint 4D Owner Financial Performance         | Yes                     |
| `7e3c1853` | Sprint 4E Owner Financial Position            | Yes                     |
| `95114edc` | Sprint 4 financial-reader reconciliation      | Yes                     |
| `f107ed7e` | Owner shop analytics                          | Yes                     |
| `deb78ab5` | Owner stock redesign                          | Yes                     |
| `534f70c0` | Policy-based cash refund workflows            | Yes                     |
| `8492d521` | Owner/Worker Refund Management UX integration | Yes                     |

The accepted integrated commit is 34 commits ahead of main and 0 behind it.
Earlier accepted changes are already contained; no milestone needs a separate
cherry-pick. The accepted commit sequence preserves migration and audit
provenance.

## 3. Docker, network, services, and ownership

- Docker Desktop is active on the explicit `desktop-linux` context.
- Dedicated LUNA project: `rcss-s14-internal-luna-dev-persistent-20`.
- Dedicated Docker network: `rcss-s14-internal-luna-dev-persistent-20-net`,
  bridge subnet `10.245.0.0/24`, reserved database address `10.245.0.2`.
- The dedicated network has the LUNA project and backend-workdir ownership
  labels. Its attachment inventory is checked against the exact six current
  LUNA container IDs by `scripts/luna-dev-verify.mjs`.
- Persistent named database volume:
  `supabase_db_rcss-s14-internal-luna-dev-persistent-20`.
- PostgreSQL system identifier: `7706421165863301156` (PostgreSQL 17).
- Host publications: Kong/API `127.0.0.1:57331`; PostgreSQL
  `127.0.0.1:57332`. Docker inspection and the identity verifier confirmed
  these are loopback-only. Auth, Realtime, PostgREST, and pg-meta are private
  container ports without host publications.
- GoTrue, PostgREST, and Realtime connect to the database at its reserved
  address. This avoids the observed intermittent Docker embedded-DNS timeout
  from GoTrue. The startup proxy rewrites only owned LUNA service requests,
  applies the private DB credential, and rejects unexpected host publications.
- Startup/shutdown commands pin Docker context to `desktop-linux`. Private
  Supabase CLI logs are scrubbed for passwords, keys, tokens, and database URLs
  before writing; existing private logs under the backend were scrubbed and
  restricted to mode 0600.
- Current services: PostgreSQL, Kong, Auth, Realtime, PostgREST, and pg-meta.
  Studio, Mailpit, Storage, Analytics, and Edge Runtime are disabled/excluded;
  the accepted app has no Supabase Storage or Edge Function call sites. pg-meta
  reports unhealthy but is not used by the app. Realtime is enabled for the
  app's live channels; its health has been unstable. An inspection showed
  `starting` with 11 restarts and no OOM kill, while health logs showed
  2-second check timeouts and temporary failure to listen on port 4000. The
  later standalone verifier observed it healthy, but the restart history and
  earlier browser WebSocket errors still need a stable acceptance run.
- This dedicated bridge is not Docker's `Internal=true` network mode. It has no
  shared LUNA/RCSS container attachments, and database/API host ports are
  loopback-published. SEC-14 remains open. Existing unrelated projects still
  publish several services on all interfaces; those are separate remediation
  items and were not changed.

## 4. Migration ledger and backend compatibility

The preparation branch's canonical migration directory contains 209 uniquely
versioned SQL files in sorted order, from `20261005000000` through
`20261108105000`. The new LUNA-owned database ledger contains exactly the same
209 versions in the same order. A normal stop/start retained the named volume,
system identifier, and complete ledger. The unsafe 156-migration repository
database was not migrated.

Catalog verification found the following actual public functions, all owned
by `postgres`, `SECURITY DEFINER`, and executable by `authenticated`:

| Capability                        | Verified signature                                     |
| --------------------------------- | ------------------------------------------------------ |
| Financial Performance             | `owner_financial_performance_v1(uuid,date,date)`       |
| Financial Position                | `owner_financial_position_v1(uuid,date)`               |
| Analytics                         | `owner_shop_analytics_v1(uuid,date,date,text)`         |
| Owner refund policy               | `owner_refund_policy_v1(uuid)`                         |
| Owner exception queue             | `owner_refund_approval_queue_v1(uuid)`                 |
| Worker refund policy              | `worker_refund_policy_v1(uuid)`                        |
| Worker request status             | `worker_refund_request_status_v1(uuid)`                |
| Owner policy write                | `owner_set_refund_policy_v2(...)`                      |
| Owner delegation                  | `owner_set_refund_worker_authority_v1(...)`            |
| Owner exception decision          | `owner_decide_refund_approval_v1(uuid,uuid,text,text)` |
| Worker/Owner refund authorization | `sale_refund_authorize(jsonb)`                         |
| Owner stock summary               | `owner_stock_summary(uuid)`                            |
| Worker snapshot                   | `worker_sync_snapshot_v3(uuid,uuid[],uuid[],uuid[])`   |

The database has 110 RLS-enabled tables across `public` and `private`. The
identity verifier additionally signs in as Owner and Worker, confirms each
token can read exactly one active membership with its expected role, and calls
the refund policy and status RPCs as those authenticated users. A live Owner
call saved the development shop policy and delegated Worker authority; a live
Owner-authorized API call returned `worker_refund_authority_saved`, and the
Worker policy reader returned `delegated=true` with the configured R10/refund
and R20/day limits. No security checks were weakened.

The database is seeded only with the fictional local shop and local Vault
identity keys. Owner and Worker fixture accounts are confirmed `.test`
identities. Their random credentials are held outside Git in
`/Users/siyazingcaqithi/Documents/luna-pre-sprint6-dev-backend/dev-identities.json`
with mode 0600. Backend credentials and Supabase config are also outside Git
with mode 0600. Local credentials were rotated after appearing in diagnostic
output; no credential is included in this report.

## 5. Canonical application and live results

- Canonical URL: <http://127.0.0.1:5173>
- Source worktree: `/Users/siyazingcaqithi/Documents/luna-pre-sprint6-environment-reconciliation`
- Source branch: `integration/luna-pre-sprint6-environment-reconciliation`
- Accepted app feature commit: `8492d5210d542475c1916ca9c0a5dabed224c1e1`
- Frontend backend config: ignored `apps/web/.env.local`, pointing to
  `http://127.0.0.1:57331`; the app and live backend anon-key identity were
  matched during verification.
- Vite is bound to `127.0.0.1:5173`; the app returned HTTP 200 and the expected
  LUNA title. No unrelated process was killed to reclaim the port.

Browser checks used local Playwright with installed Chrome because the CUA
browser host was unavailable. Owner sign-in and shop selection succeeded and
the Overview shell rendered. Owner navigation to Analytics, Performance,
Financial Position, Stock, and Refunds rendered. Live Owner overview RPCs
returned 200; Refund Overview's policy, exception queue, execution-task and
activity readers returned 200. The financial-position route rendered its
Owner view. The complete live financial/analytics/stock route RPC sweep did
not finish under the current resource contention; function existence and
authenticated grants are confirmed, but those live-reader results remain
unverified here.

Worker sign-in and shop selection succeeded. Worker Home and Refunds rendered;
`worker_refund_policy_v1`, `worker_refund_request_status_v1`, and
`refund_execution_tasks` returned 200. The page displayed the Owner policy,
Worker limits, no submitted requests, and correctly required an active shop
session before refund execution. A Worker-authenticated live journey opened a
shop session and started trading; both `open_shop_session` and
`activate_shop_session` returned 200.

Sign-in and some RPCs intermittently exceeded their request deadlines while
other pre-existing Realtime containers were consuming substantial CPU. The
verifier retries transient Auth failures and passed, but app sign-in is not
yet demonstrated stable under this host load. No other project or agent was
stopped to reduce contention.

## 6. Refund acceptance and cash conservation

The local Owner policy and Worker delegation are active, and Owner/Worker
policy, queue, and status readers are callable. The local Worker currently has
an active development session. No sale-backed exception request was created;
therefore the following complete journey remains unverified:

`Worker request → Owner review → Owner decision → Worker resubmission →
canonical authorization → cash attempt → reported outcome → finalization`.

No refund attempt, cash payout, settlement proof, or completed refund was
fabricated. The expected single cash outflow for a completed cash refund was
not exercised and is not claimed. The missing live sales/refund transaction
and ledger proof is a Sprint 6 readiness blocker. Close or otherwise reconcile
the current local demo session before using that shop for another test.

## 7. Regression evidence

- New loopback, credential-rewrite, and log-redaction unit checks: 4 passed.
- A single-worker focused UI suite passed: 7 files, 83 mocked tests covering
  auth/membership, Financial Position, Analytics, Stock, session lifecycle,
  Owner refund, and Worker refund components.
- The prior preparation audit recorded 143 focused mocked tests and a web
  build passing. Those are not live-backend acceptance results.
- The prior Refund UX full-suite run reported 89 failures while contended.
  Its source-matched failing test list and isolated rerun are not available in
  this repair evidence. Those failures remain **unresolved**; they are not
  classified as pre-existing regressions or environment failures.
- During this repair, separate running stacks reached roughly 55–80% CPU in
  Realtime containers, and a long live reader call timed out. This is confirmed
  resource contention. We did not rerun a large suite or stop those stacks.
- The final idempotent `luna-dev-loopback.mjs start` path started/retained the
  owned stack but its integrated live verifier timed out under that load. A
  later standalone verifier passed after Realtime recovered to healthy.
  The wrapper fails closed with a private diagnostic log when live verification
  cannot complete; this startup result remains a limitation rather than a
  readiness claim.
- Realtime is app-critical. It currently reports healthy, but its 11 restarts,
  recent health-check failures, and browser WebSocket errors leave stable live
  subscription behavior unproven. The verifier now requires DB, Kong, Auth,
  and Realtime health before reporting success; it refuses a `starting` or
  `unhealthy` Realtime container.
- No confirmed code regression was found in the changes made here. The full
  cash/session, sales, financial-reader, analytics, stock, exception, and
  refund-conservation regression set is still outstanding.

## 8. Integration-to-main plan

A. Main remains at `4386d8deaaac49f4a9f966201fab0ee2f1ea5f44` with its two
modified scripts and untracked evidence preserved in place.

B. The accepted integration base is `8492d521`; all nine named milestone
commits are already in its ancestry. Do not cherry-pick them again.

C. Finish review and commit only the preparation changes on
`integration/luna-pre-sprint6-environment-reconciliation`. This report does
not merge or push them.

D. Before eventual main integration, first preserve main's dirty state on a
separate preservation branch or an independently verified patch/archive.
Include both modified scripts and every untracked evidence path; never stage
`docs/reference/`. Review the preservation commit separately.

E. Once main's pre-existing changes are captured and the main worktree is
clean, fast-forward main to the accepted integration branch with
`git merge --ff-only`. Reapply the reviewed preservation commit after the
fast-forward, resolving the known overlap in
`scripts/sprint-13-3-conservation-manifest.test.mjs` and reconciling the
stale database pin in `scripts/working-supabase-target.mjs` against the
then-current identity. Do not overwrite either main change.

F. Before any eventual merge, rerun focused auth/membership, financial and
analytics readers, stock, sales/session, and refund lifecycle tests in an
uncontended disposable target; then investigate and report each of the 89
earlier failures by test and cause. Preserve migration and audit commit
history. Recheck main ancestry if main advances.

## 9. Restart and verification

See [luna-local-development.md](../development/luna-local-development.md) for
the exact commands. Backend start validates Docker context, project/network/
volume ownership, the reserved DB address, loopback bindings, PostgreSQL
system ID, all 209 migrations, Owner/Worker password login and membership,
and the delegated refund readers before reporting success.

## 10. Independent review and disposition

An independent reviewer was asked to review Git preservation, database and
Docker ownership, migration/RPC compatibility, the canonical app, refund
conservation evidence, and restart safety. Its final verdict is recorded in
the delivery report; it does not replace the incomplete live cash-refund
acceptance above.

**Disposition: CHANGES REQUIRED.** Do not start Sprint 6 until the full live
Owner/Worker feature sweep is stable under controlled host resources and the
exception-to-finalization journey proves exactly one cash outflow.
