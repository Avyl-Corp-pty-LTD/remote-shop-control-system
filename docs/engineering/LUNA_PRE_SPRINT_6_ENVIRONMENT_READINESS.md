# LUNA Pre–Sprint 6 Environment Readiness Report

**Inspected:** 2026-11-10 (SAST)
**Outcome:** **CHANGES REQUIRED** — the source candidate is identified, but no
compatible, isolated backend is available. The canonical application has not
been started, and LUNA is **not ready for Sprint 6**.

## 1. Shutdown handover

`~/Documents/LUNA_SAFE_SHUTDOWN_HANDOVER_2026-11-09.md` exists and was read.
Its facts were rechecked. Its key stale findings are that Docker had no
containers and that Vite remained on 5173/5175. Docker now has many containers
running; no Vite listener is present on 5173–5176. The five `/private/tmp`
feature worktree directories in the handover are gone, though their Git
metadata entries remain stale/prunable. No prune or repair was run.

## 2. Git and worktrees

- Main worktree: `/Users/siyazingcaqithi/Documents/remote-shop-control-system`
- Main HEAD: `4386d8deaaac49f4a9f966201fab0ee2f1ea5f44`, branch `main`, equal to
  `origin/main` at inspection.
- Dirty tracked files: `scripts/sprint-13-3-conservation-manifest.test.mjs`
  and `scripts/working-supabase-target.mjs`.
- Untracked work: `docs/evidence/docker-retirement-batch3-20261101/` and 17
  historical logs under `docs/evidence/sprint-13-3-corrections-2026-10-21/`.
- Main was not staged, switched, stashed, reset, cleaned, or edited. No file in
  `docs/reference/` was staged.
- Most feature worktrees shown by Git are stale metadata for missing paths.
  A clean preparation worktree was created at
  `/Users/siyazingcaqithi/Documents/luna-pre-sprint6-environment-reconciliation`
  on `integration/luna-pre-sprint6-environment-reconciliation`, based on
  `8492d5210d542475c1916ca9c0a5dabed224c1e1`. The readiness report and restart
  guide are in a documentation-only commit there; app source remains at
  `8492d521`.

## 3. Accepted feature inventory

All named commits were found. Each is an ancestor of the pushed accepted UX
branch `origin/feature/luna-refund-management-ux` at
`8492d5210d542475c1916ca9c0a5dabed224c1e1`:

| Milestone | Commit | Current accepted lineage |
| --- | --- | --- |
| Financial performance engine | `22008489` | Contained |
| Financial position engine | `1cb3390` | Contained |
| Owner Financial Performance UI | `0221b4aa` | Contained |
| Owner Financial Position UI | `7e3c1853` | Contained |
| Financial reader reconciliation | `95114edc` | Contained |
| Owner Analytics | `f107ed7e` | Contained |
| Owner Stock redesign | `deb78ab5` | Contained |
| Policy-based cash refunds | `534f70c0` | Contained |
| Refund Management UX | `8492d521` | Accepted branch HEAD |

The accepted branch tracks its matching origin ref. `main` is an ancestor of
that branch; it is 34 commits behind it. Earlier feature refs without upstreams
point to commits already reachable from the accepted branch. No separate
cherry-picks are needed for these milestones. The accepted commit history
preserves migration and audit provenance.

Commit presence does not imply backend installation: the selected database is
missing 53 of the branch's 209 SQL migrations, and the expected reader RPCs are
absent.

## 4. Docker and services

- Active Docker context: `desktop-linux`, Docker Desktop endpoint
  `~/.docker/run/docker.sock`.
- The context has numerous project-scoped containers, volumes, and networks.
  They were not stopped, pruned, deleted, or changed.
- No Vite process listens on 5173–5176. The ports 54321/54322/54331/54332 and
  54441/54442 are Docker-published by different Supabase projects. Ports
  56541/56542 are loopback-published by the separate S4E project. No refund UX
  proxy listens on 56641/56644/56645; its database stack is stopped.
- Other active stacks include `avyl-digital-labs-os`, `avyl-gen1-demo`,
  `rcss-s14-internal-luna-s4e-20261106`, and the disposable
  `rcss-sprint133-replay-20261021`. Their project labels/workdirs identify
  different projects. None was repurposed.
- The main repo `.env.local` names `http://127.0.0.1:54331`; this is not proof
  of source/backend compatibility. Secret values were not displayed.

## 5. Database identity and compatibility

| Database candidate | Verified identity | Ownership and status |
| --- | --- | --- |
| `supabase_db_remote-shop-control-system` | Container `b200ba66a4aa…` when rechecked after independent review; PostgreSQL 17.11 (`170011`); system ID `7699070262237757477`; volume `supabase_db_remote-shop-control-system` | Labels identify this repository. The system ID matches the repository's pinned target, but the live container ID differs from both the committed pin and the dirty main-worktree pin. Container ID is time-sensitive and has already changed during this inspection. Ledger is behind accepted source. DB port 54332 and API 54331 bind all interfaces. Not safe/capable as canonical target. |
| `supabase_db_rcss-s14-internal-luna-s4e-20261106` | Container `5d3a2f680a22…`; PostgreSQL 17.6; system ID `7705074590826975270`; named S4E volume | Separate disposable/review workdir; DB/API ports loopback-only. Not a permanent development database. |
| `supabase_db_rcss-sprint133-replay-20261021` | Container `b020ba099766…`; PostgreSQL 17.6; system ID `7705470404993220646`; named replay volume | Disposable replay fixture; not normal development data. |

The owned project database answered a read-only identity query as
`postgres|7699070262237757477|170011`, but its migration ledger has 156 rows,
latest `20261103420002`. Source commit `8492d521` contains 209 migrations;
53 migrations from `20261103430000` through `20261108105000` are absent. The
absence includes Financial Performance, Financial Position, Analytics,
policy-based refund execution, and refund UX readers.

Catalog inspection found none of these expected public readers:
`owner_financial_performance_v1`, `owner_financial_position_v1`,
`owner_shop_analytics_v1`, `owner_refund_policy_v1`,
`owner_refund_approval_queue_v1`, `worker_refund_policy_v1`, or
`worker_refund_request_status_v1`. Therefore their required authenticated
grants and real behavior are not present. No migrations or writes were run.

The database identity guard also pins a different live container ID, and this
target is exposed on all interfaces. The committed guard expects 154 migrations
through `20261103420000`, which also differs from the live ledger at 156 through
`20261103420002`. The current identity guard must not be bypassed or weakened.
The stopped refund UX test DB and the active replay DB are disposable test
infrastructure, not suitable canonical business stores.

## 6. Canonical application and smoke checks

Candidate source: branch `integration/luna-pre-sprint6-environment-reconciliation`,
worktree listed above, HEAD `8492d5210d542475c1916ca9c0a5dabed224c1e1`.
That accepted source contains the Owner Overview shell, Analytics, Performance,
Stock, Refund Management, Worker refunds, and existing sales operations. Its
Owner Home retains Overview, Analytics, Operations, and Performance tabs;
Operations is explicitly unfinished.

No canonical URL is active. `http://127.0.0.1:5173` is reserved as the intended
loopback URL only after backend compatibility is established. The app was not
started because its configured local project database is incompatible and
non-loopback-published. Login, shop selection, Owner/Worker navigation,
financial/analytics/stock readers, refund policy and exception queue, worker
refund eligibility/status, and refund RPC behavior remain **unverified**.
No development identity was used and no production data was used.

## 7. Regression evidence

The handover reports 89 failures in a contended full-suite Refund UX run. No
source-matched rerun with a verified isolated target was available, so these
failures are unresolved; there is no evidence here to label them pre-existing
or confirmed regressions. Environment failures are distinct: database ledger
mismatch, missing RPCs, and stale identity pin are confirmed blockers. No
large suite or database test was launched against a shared or stale fixture.
After lockfile-pinned dependency installation in this isolated worktree,
focused mocked tests passed: 9 files, 120 tests covering Owner navigation,
financial pages, analytics, Owner/Worker refund UI, sales client, and session
reader behavior; four more files passed 23 mocked auth/refund-reader and refund
client tests, for 13 files and 143 tests total. The web build and TypeScript
check also passed. Vite emitted its existing large-chunk warning (737.52 kB
main JS before gzip). These checks do not verify live authentication or
database RPCs.

Required verification after a compatible backend exists: auth/membership and
Owner/Worker routing; sales and cash/session lifecycle; financial readers;
analytics; stock; cash-only refunds; policy readers; exception workflows; then
the accepted branch's targeted tests and full suite in an uncontended,
identity-guarded disposable environment.

## 8. Integration plan to main

A. **Current main HEAD:** `4386d8deaaac49f4a9f966201fab0ee2f1ea5f44`.

B. **Dirty main:** two modified scripts and the untracked evidence directory
   plus 17 historical logs listed in §2. They remain untouched.

C. **Accepted feature HEAD:** `8492d5210d542475c1916ca9c0a5dabed224c1e1`,
   with all milestone commits in §3.

D. **Shared ancestry:** `main` is the merge base and an ancestor of the
   accepted branch. The accepted branch is 34 commits ahead, 0 behind.

E. **Missing accepted changes:** none from the nine named commits in the
   accepted source history. `main` itself does not yet contain the 34 accepted
   commits.

F. **Migration ordering:** the source has 209 ordered migrations. Reconstruct
   or back up a verified isolated development target, then apply only missing
   migrations in canonical filename/version order from `20261103430000`
   onward. Validate migration guards, ledger, RPC catalog, grants, and role
   checks after each migration set. Do not migrate the current DB blindly.

G. **Likely Git conflicts:** the committed trees can fast-forward with no
   merge conflict. Replaying the dirty local patch later may conflict in
   `scripts/sprint-13-3-conservation-manifest.test.mjs`, which is also changed
   on the accepted branch. The dirty `working-supabase-target.mjs` pin must be
   reconciled with the actual container identity. Evidence logs may overlap
   existing tracked evidence; preserve and compare them by path.

H. **Tests:** run focused Owner/Worker, reader, sales/session, stock, and
   refund tests first against an identity-guarded disposable reconstruction;
   then run the full suite without contention and record failures by class.
   Keep SEC-14 restrictions and loopback/network isolation.

I. **Proposed integration branch:** `integration/luna-pre-sprint6-environment-reconciliation`
   in the preparation worktree. It has a documentation-only commit on top of
   accepted app source commit `8492d521`.

J. **Safest eventual main update:** first preserve the dirty main work outside
   `main`: after review, create a preservation branch at `4386d8d` in the
   existing main worktree so its current changes follow that branch. Commit
   only explicitly selected code changes and intended evidence there, never
   `docs/reference/`; keep the evidence separate from app integration. Once
   that preservation branch is committed and the worktree is clean, switch
   back to `main`, then fast-forward it to this proposed integration branch
   with `--ff-only`. This retains the accepted feature history plus the two
   reviewed readiness docs. Cherry-pick the reviewed preservation commit onto
   the new main tip, resolve/review the manifest-test overlap, and rerun
   focused tests. If main advances, re-audit ancestry before any update. Do not
   stage or merge anything during this assignment.

## 10. Independent review verdict

An independent read-only reviewer confirmed the main/remote state, 34-commit
ancestry, nine accepted milestone ancestors, dirty main files, stale worktree
paths, Docker context, missing RPCs, migration gap, and absence of Vite
listeners. The reviewer agreed **CHANGES REQUIRED** is supported. They flagged
the changing Docker container ID (refreshed above) and recommended explicitly
cherry-picking the reviewed preservation commit after the future fast-forward;
both points are reflected here. No independent review found a reason to
weaken the database or Git safety gates.

## 9. Restart guide and remaining blockers

The concise guide is [luna-local-development.md](../development/luna-local-development.md).
It documents the candidate source, planned URL, safe Vite command, Ctrl-C
shutdown, read-only checks, and database/test identity rules.

Remaining blockers are a compatible and isolated persistent development
backend, installed/matching accepted migrations and RPC grants, an authorized
Owner and Worker development identity, app startup, and all live smoke checks.
No Docker resource, database, migration, or main-worktree change was made.
