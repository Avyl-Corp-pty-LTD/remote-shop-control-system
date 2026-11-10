# LUNA local development

**Status: backend and integrated app established; full live refund acceptance
is still required before Sprint 6.** Use this environment for local
development only.

## Canonical application

- URL: <http://127.0.0.1:5173>
- Source worktree: `/Users/siyazingcaqithi/Documents/luna-pre-sprint6-environment-reconciliation`
- Branch: `integration/luna-pre-sprint6-environment-reconciliation`
- Accepted app commit: `8492d5210d542475c1916ca9c0a5dabed224c1e1`
- Backend API: `http://127.0.0.1:57331`
- Backend project: `rcss-s14-internal-luna-dev-persistent-20`
- PostgreSQL system ID: `7706421165863301156`
- Migration ledger: all 209 accepted source migrations, through
  `20261108105000`
- Database host port: `127.0.0.1:57332`

The app's ignored `apps/web/.env.local` targets this backend. Keep it private;
do not copy credentials into tracked files or reports. The development Owner
and Worker are fictional `.test` accounts. Their random passwords are stored
outside Git in
`/Users/siyazingcaqithi/Documents/luna-pre-sprint6-dev-backend/dev-identities.json`
with mode 0600.

## START LUNA

From the source worktree, start and verify the dedicated backend:

```sh
node scripts/luna-dev-loopback.mjs start
```

That command uses the explicit `desktop-linux` Docker context, the private
backend credentials, the dedicated persistent volume/network, loopback-only
API/database publications, and the reserved database address. It then checks
the system ID, exact migration ledger, Owner/Worker password login and
membership, and refund policy readers. Under the current high host load, the
stack started but the integrated verifier timed out; the command exits nonzero
and writes a private diagnostic log. After host contention subsides, run
`VERIFY BACKEND` and rerun `START LUNA`. A failed verification does not stop or
delete the owned database volume.

In a second terminal, start the app:

```sh
pnpm --filter @avyl/web dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Keep the Vite terminal open. If port 5173 is occupied, inspect its listener
and ownership; do not kill it by port alone. The currently running canonical
app is bound to loopback on port 5173.

## VERIFY BACKEND

```sh
node scripts/luna-dev-verify.mjs
```

This refreshes the private identity profile from current container IDs and
checks Docker context, project/workdir labels, dedicated network and volume,
PostgreSQL system ID/version, reserved private DB address, loopback host
bindings, exact source/ledger migration equality, authenticated Owner/Worker
membership, and live refund policy/queue/status RPCs. It fails closed if an
identity or capability does not match.

## VERIFY APP

```sh
curl -fsS http://127.0.0.1:5173/ >/dev/null
```

Sign in with a local `.test` identity and confirm the selected shop. Owner and
Worker sessions share the same backend. Current live checks cover Owner Home,
Owner Refund readers, Worker Home, Worker refund policy/status, and opening
and activating a development shop session. The full exception-to-cash-refund
journey remains unverified; do not treat the development session as completed
sales or payout evidence.

## STOP LUNA

Stop the Vite process with `Ctrl-C` in the terminal that owns it. Stop only
this backend project, retaining its data volume:

```sh
DOCKER_CONTEXT=desktop-linux node_modules/.bin/supabase stop \
  --workdir /Users/siyazingcaqithi/Documents/luna-pre-sprint6-dev-backend \
  --project-id rcss-s14-internal-luna-dev-persistent-20
```

Do not pass `--no-backup` or `--all`. This normal stop retains the persistent
volume. Starting again reuses the same system ID and migrations.

## Data and test rules

- The dedicated LUNA backend is the normal local development target. The old
  repository-owned database remains at 156 migrations, is missing 53 accepted
  migrations, and has non-loopback host publications. Do not connect the app
  to it or migrate it.
- Development policy, membership and sales fixtures must stay in the fictional
  local demo shop. Do not use production accounts or business records.
- Keep disposable database tests separate from this persistent development
  database. Use the identity-guarded test workflow and verify its exact
  project/system identifier before any test write.
- Never reset, migrate, prune, or delete unrelated/shared resources.
- Studio, Mailpit, Storage, Analytics, and Edge Runtime are not part of this
  app's local stack. pg-meta is not used by the app and currently reports
  unhealthy. Realtime is required for live app channels; its health is unstable
  (11 restarts, recent health-check timeouts and port-4000 startup failures).
  `VERIFY BACKEND` requires DB, Kong, Auth, and Realtime all report healthy and
  must fail while Realtime is starting or unhealthy. Browser WebSocket errors
  have been observed during this repair.
- Existing unrelated stacks still have services published on all interfaces.
  Do not alter them as part of LUNA startup. SEC-14 remains open.
- Sign-in and some live readers have timed out under high CPU use by other
  running projects. The backend verifier retries Auth, but conduct the complete
  smoke suite only when host resources are controlled and record any timeout
  as unresolved or contention-related with evidence.

## Check current state

```sh
git status --short
git rev-parse HEAD
git worktree list --porcelain
docker context show
docker ps --format '{{.Names}} {{.Status}} {{.Ports}}'
node scripts/luna-dev-verify.mjs
```

Do not rely on a port, container name, or old container ID alone. The live
identity verifier inspects current container IDs and the actual PostgreSQL
system ID before reporting success.
