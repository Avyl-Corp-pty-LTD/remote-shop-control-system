# LUNA local development

**Status: blocked pending a compatible, isolated development backend.** Do not
start the accepted app against the current `remote-shop-control-system` database.

## Intended source and URL

- Source worktree: `/Users/siyazingcaqithi/Documents/luna-pre-sprint6-environment-reconciliation`
- Branch: `integration/luna-pre-sprint6-environment-reconciliation`
- Source commit: `8492d5210d542475c1916ca9c0a5dabed224c1e1`
- Planned app URL: `http://127.0.0.1:5173` (not running or verified yet)
- Backend: none designated. The repository-labelled local database has an
  incompatible migration ledger and is published on all interfaces.

The source commit is the accepted Refund Management UX integration and includes
its accepted financial, analytics, stock, policy-refund, and Owner/Worker UI
ancestors. It keeps Overview, Analytics, Operations, and Performance as the
four Owner Home tabs; Operations is explicitly unfinished.

## Start and stop

Do not start the app until a dedicated development backend has been verified
against the source migration set and has loopback-only network exposure. Once
that condition is met, run from the source worktree:

```sh
pnpm --filter @avyl/web dev -- --host 127.0.0.1 --port 5173
```

Stop only that Vite process with `Ctrl-C` in its owning terminal. Do not stop
Docker projects or kill processes by port when ownership is unclear.

## Read-only state checks

```sh
git status --short
git rev-parse HEAD
git worktree list --porcelain
docker context show
docker ps --format '{{.Names}} {{.Status}} {{.Ports}}'
```

Before database use, verify the project/workdir labels, exact container image,
volume, endpoint binding, PostgreSQL system identifier, server version, and
migration ledger against an approved identity record. Do not rely on port or
container name alone. The existing working-target guard is tied to the main
checkout and its current container pin does not match the live container; it
must refuse actions until its reviewed identity record is reconciled.

## Test environment rules

- Keep disposable Supabase projects separate from normal development data.
- Use only the repository's identity-guarded disposable workflow for database
  tests, and verify its exact project and system identifier first.
- Do not reset, migrate, or seed the current repository database to make the
  app appear ready.
- Never use production data or an unauthorized identity for smoke checks.

## Current limitations

The live `remote-shop-control-system` database has 156 ledger entries through
`20261103420002`; the accepted source has 209 migrations. It is missing 53
migrations, including the accepted financial, analytics, and refund reader
work. Required readers and grants are absent. Its API and database ports are
currently published on all interfaces. No Owner/Worker sign-in or application
smoke test is claimed.
