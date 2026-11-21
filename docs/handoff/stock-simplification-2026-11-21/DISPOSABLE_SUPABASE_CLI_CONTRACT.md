# Disposable Supabase CLI 2.114.0 container contract

This contract is based on the installed `pnpm exec supabase --version` result
(`2.114.0`), the installed CLI help, and Supabase CLI source at commit
`181bc4a7466559393fbf3bc31b7cfc5e74d81cf2` (tag `v2.114.0`). It describes the
internal disposable profile only. The `verifyInternalTarget` guard remains
unchanged and runs before `db reset`.

## Persistent startup services

| Purpose       | Image requested by CLI                                                                                                  | Entrypoint/command                                                                | Network, mounts and publication                                                                                                  | Bounds and lifetime                                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| PostgreSQL    | `public.ecr.aws/supabase/postgres:17.6.1.158`, rewritten by the proxy to `public.ecr.aws/supabase/postgres:17.11.0.003` | CLI generated `sh -c` entrypoint writes schema/config files, then runs PostgreSQL | Dedicated project network; project-labeled DB volume mounted at `/var/lib/postgresql/data`; only `127.0.0.1:<db-port>` published | 1 GiB memory/swap, 1 CPU, 512 PIDs; persistent for this disposable stack |
| API gateway   | `public.ecr.aws/supabase/kong:2.8.1`                                                                                    | Image default; CLI supplies gateway configuration                                 | Dedicated network; only `127.0.0.1:<api-port>` published; two project-worktree email-template binds                              | 512 MiB, 0.5 CPU, 128 PIDs; persistent                                   |
| Auth API      | `public.ecr.aws/supabase/gotrue:v2.195.0`                                                                               | Image default, CLI environment                                                    | Dedicated network; no host-published port or host/worktree mounts                                                                | 384 MiB, 0.25 CPU, 128 PIDs; persistent                                  |
| PostgREST API | `public.ecr.aws/supabase/postgrest:v16.1`                                                                               | Image default, CLI environment                                                    | Dedicated network; no host-published port or host/worktree mounts                                                                | 384 MiB, 0.25 CPU, 128 PIDs; persistent                                  |

The CLI's `--exclude` values are service image names, not `[config]` section
names. The exact help output lists `storage-api`; the persistent Storage service
is therefore excluded with that value. `[storage].enabled = true` remains in
the private config so the independent one-shot Storage schema job still runs.
The prior value `storage` did not exclude the persistent `storage-api` service.

## One-shot database schema jobs

Supabase CLI 2.114.0 `initSchema15` runs these sequentially when their config
sections are enabled:

| Purpose                       | Exact image and command                                                            | Network/resources                                                                                | Credentials and lifecycle                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Storage schema initialization | `public.ecr.aws/supabase/storage-api:v1.69.0`, `node dist/scripts/migrate-call.js` | Dedicated project network; no mounts or published ports; 384 MiB memory/swap, 0.25 CPU, 128 PIDs | CLI supplies temporary DB URL and service keys in the container environment; runs to completion and is removed |
| Auth schema initialization    | `public.ecr.aws/supabase/gotrue:v2.195.0`, `gotrue migrate`                        | Dedicated project network; no mounts or published ports; 384 MiB memory/swap, 0.25 CPU, 128 PIDs | CLI supplies temporary DB URL and JWT settings in the container environment; runs to completion and is removed |

The proxy accepts only the project-specific canonical helper names, exact images
and commands, no requested helper name, no mounts, no published ports, the
dedicated network, safe ownership labels and fixed resource bounds. It redacts
container environment values from diagnostics.

## Optional pg-delta migration catalog cache

After applying migrations, the CLI may cache a migration catalog when
`[experimental.pgdelta].enabled` or `EXPERIMENTAL_PG_DELTA` is true. In this
CLI version it uses `public.ecr.aws/supabase/edge-runtime:v1.68.4` with a
generated `sh -c` entrypoint that writes the pg-delta script and runs
`edge-runtime start --main-service=.`. The job requests host networking, mounts
the project's working directory at `/workspace`, and mounts the persistent
`supabase_edge_runtime_<project>` Deno cache volume. The CLI supplies database
connection and TLS material in environment and a temporary worktree file. It
has no explicit CPU, memory or PID bounds in the CLI source.

This catalog cache is optional and is not needed to apply migrations, run SQL
tests, or use the local API. The private disposable config disables it, and the
provisioner removes a possible `EXPERIMENTAL_PG_DELTA` environment override.
The Docker proxy does not authorize its host-network operation, worktree mount,
or cache volume. This keeps its restricted network and volume contract intact.

## Ordering and readiness

The provisioner starts only PostgreSQL plus the required API services through
the guarded proxy. It then checks database and API readiness, runs the unchanged
internal target guard, and only afterward enables migrations/seeds in the
private config and invokes the CLI's `db reset` on the same private context.
Database schema initialization creates Storage and Auth platform objects before
repository migrations. Before CLI startup, `supabase/roles.sql` in the private
workdir is generated from the reviewed local platform baseline and contains
only its four finite timeout statements for `authenticator`, `authenticated`,
and `service_role`; this is required by migration preflights and matches the
repository's approved CI disposable setup. It does not change the source config
or migration files. The complete migration ledger and database/API identity
are checked again after reset. No protected database endpoint is used.

### Reset tail and excluded service restarts

CLI 2.114.0's local reset unconditionally requests Docker restarts for the
project's `storage`, `auth`, `realtime`, and `pooler` satellites after recreating
the database. Its pinned source (`apps/cli/src/legacy/shared/db-bootstrap/
restart-services.ts`, tag `v2.114.0`) explicitly treats Docker's “no such
container” response as success for an excluded satellite. This restart is
independent of Supabase's `--exclude` list. In this profile, `auth` exists and is
invocation-tracked; Storage schema setup uses the one-shot helper, and persistent
`storage`, `realtime`, and `pooler` services are intentionally absent. The proxy
therefore returns Docker's 404 response without contacting the Engine, only for
`POST /containers/supabase_{storage|realtime|pooler}_<this-project>/restart`.
All other untracked mutations remain refused.
