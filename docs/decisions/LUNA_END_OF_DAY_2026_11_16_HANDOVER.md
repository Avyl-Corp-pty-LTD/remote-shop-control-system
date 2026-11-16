# LUNA end-of-day handover — 16 November 2026

## Checkpoint

- Canonical branch: `main`. Feature work was fast-forwarded from `feature/luna-first-run-onboarding-worker-admin`.
- Integrated code HEAD at push: `a9f6eb3` (4 commits on top of `fd17885`).
  - `07e215a` Worker refund external reference
  - `5914aa3` Shop Activity daily history
  - `0aa0bbd` Shop Cash, Reports, Refunds and Attention workspace modules (including the mounted rejected Worker expense list)
  - `a9f6eb3` wiring: routes, navigation, shared styles, e2e specs
- Frontend only. No migration or backend file changed today.
- Verified on this exact tree: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, vitest (3366 passed, 13 skipped), 208 node script tests, `pnpm build`.
- Independent Codex review of `fd17885..a9f6eb3`: approved on the second pass. The first pass flagged short (8-character) record references in Owner screens. Evidence showed the custody panel previously rendered full ids and these references are shop-owner-only and match the accepted Activity pattern.

## CI

- Last completed `main` CI run (`fd17885`) failed only in "Run every dedicated integration suite" (database-side `sale-correction-api` baseline). Unit tests, lint, typecheck and pgTAP passed.
- The run for `a9f6eb3` was still in progress when this was written. Check with `gh run list --branch main --limit 3`.

## Databases and migrations

- Repository migrations: 214 (latest `20261113120000_luna_owner_shop_name`).
- CEO preview stack (DB port 57932) and onboarding disposable stack (57432): 214 applied, in step with the repository.
- Canonical dev backend (57331) was not running and was not checked. Start it only from its canonical worktree with `node scripts/luna-dev-loopback.mjs start`.
- Nothing was applied or reset today.

## Not integrated (kept deliberately)

- `feature/luna-stock-catalogue-ux` (worktree `luna-stock-catalogue-ux`): earlier Stock UX attempt, superseded by the current Stock page. Its uncommitted changes are preserved in `refs/backup/eod-20261116/stock-catalogue-ux` and a patch in the backup folder.
- All older sprint branches and worktrees are untouched.
- `docs/evidence/` untracked logs in the main worktree are historical diagnostics, intentionally not committed (tarball in the backup folder).
- `docs/reference/` is gitignored and was never staged.

## Backups (local, not on GitHub)

- Git refs (shared by all worktrees): `refs/backup/eod-20261116/feature-onboarding-worktree` (full pre-commit snapshot, identical to `a9f6eb3`) and `refs/backup/eod-20261116/stock-catalogue-ux`.
- Folder `~/Documents/luna-eod-backups-20261116` (mode 0700): tarballs and patches of the dirty worktrees, and a `pg_dump -Fc` of the CEO preview database. The dump holds synthetic shops and the CEO test account; keep it private.

## Local services left running (not stopped)

- Vite dev server on `127.0.0.1:5199` (from the onboarding worktree).
- Docker Desktop stacks, including the CEO preview (API 57931, DB 57932), onboarding disposable (DB 57432), and others. Database data lives in Docker volumes and survives a Mac restart.

## Restarting safely

1. Start Docker Desktop and wait for it. Some stacks' containers may have been stopped earlier because of VM load (realtime containers). Start only what you need with `docker start`.
2. `cd ~/Documents/remote-shop-control-system && git fetch origin && git status -sb` (should read `main...origin/main`).
3. Dev server: `cd apps/web && npx vite --host 127.0.0.1 --port 5199 --strictPort`. Use the env file for the stack you are targeting; the main worktree's `.env.local` targets a deprecated database.
4. First verification: `pnpm typecheck && pnpm exec vitest run --maxWorkers=3`. Full default concurrency can cause load timeouts.

## Suggested next tasks

- Confirm CI for `a9f6eb3` and the later docs commit; fix the `sale-correction-api` integration suite baseline.
- CEO acceptance of Shop Attention, Cash, Reports and Refunds on the preview.
- The e2e failures outside Attention noted earlier (Credit Customers heading, Cash stubs, Activity wording) need updating to the new pages.
- Decide whether to retire the superseded `luna-stock-catalogue-ux` branch.
