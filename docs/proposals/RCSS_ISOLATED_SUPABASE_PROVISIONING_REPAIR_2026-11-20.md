# Isolated Supabase Provisioning Repair Proposal

**Status:** Proposed for review; no infrastructure changes implemented
**Date:** 2026-11-20
**Scope:** Reusable, isolated local Supabase stacks for SQL, API, and browser-backed financial tests.

## Decision requested

Approve a repair that replaces the stale template-clone path with a fresh, project-scoped Supabase CLI stack, and makes its profile satisfy the existing `verifyInternalTarget()` contract before any test command can run. The provisioner will use only newly allocated project resources, current repository migrations, and synthetic local seed data. It will fail closed on resource pressure, endpoint exposure, profile mismatch, or incomplete migrations.

This proposal does not authorize running the provisioner now. Current Docker/host measurements do not establish enough safe capacity for another stack; no Docker resource was started, stopped, reset, deleted, or changed during this investigation.

## Findings from source and live inspection

### The current provisioner is stale and incomplete

[`scripts/provision-internal-disposable.mjs`](../../scripts/provision-internal-disposable.mjs) pins a specific PG 17.11 container, workdir, system identifier, and 156-migration baseline at lines 7–11 and 48–68. It refuses unless that existing template is running (lines 67–68). It then creates a fresh network, volume, and database container only (lines 85–160); it does not launch Kong/PostgREST/Auth or expose an API endpoint.

It creates the database volume with only `rcss.internal.project` (line 111), while [`scripts/internal-disposable-target.mjs`](../../scripts/internal-disposable-target.mjs) requires `databaseVolume` in the profile (lines 8–19) and the inspected volume to carry both `com.docker.compose.project` and `com.supabase.cli.project` matching the profile project (lines 285–306). The provisioner’s generated profile does not include `databaseVolume`, API identity, published ports, or the platform profile fields required for an API-bearing target. It therefore cannot pass the current guard as written.

### Existing full-stack patterns provide the supported base

[`scripts/cost-posting-verification.run.mjs`](../../scripts/cost-posting-verification.run.mjs) already creates a fresh random Supabase project and workdir, finds a new port block, copies current migrations/tests/seed/config, uses the pinned repository CLI, starts real Supabase services, explicitly drains pending migrations, checks project labels and PostgreSQL identity/version, and can tear down only its random project. It demonstrates the basic new-stack lifecycle, but it does not produce an `internal-target.json`, its port check is a host-socket preflight rather than an identity guarantee, and it does not enforce the current loopback/network/resource profile.

[`scripts/luna-dev-loopback.mjs`](../../scripts/luna-dev-loopback.mjs) and [`scripts/luna-dev-verify.mjs`](../../scripts/luna-dev-verify.mjs) demonstrate the stricter network path already accepted by the repository: pass a dedicated bridge to `supabase start --network-id`; pin the API and database publications to `127.0.0.1`; keep only those two host ports; check exact network membership and labels; inspect the database volume and its two ownership labels; compare the complete ordered migration ledger to source; save a private profile; and call the internal target guard. These scripts are LUNA-specific and must not be pointed at the persistent LUNA project for this task.

Other existing paths have narrower contracts. [`scripts/ci-disposable-supabase.mjs`](../../scripts/ci-disposable-supabase.mjs) explicitly refuses outside GitHub Actions and provisions only its fixed ephemeral CI project. [`scripts/disposable-supabase-lifecycle.mjs`](../../scripts/disposable-supabase-lifecycle.mjs), [`scripts/with-disposable-supabase.mjs`](../../scripts/with-disposable-supabase.mjs), and [`scripts/disposable-supabase-identity.mjs`](../../scripts/disposable-supabase-identity.mjs) are pinned to the older `rcss-sprint133-replay-20261021` target; they must not be repurposed by changing caller environment variables. `scripts/local-supabase-env.mjs` already supports an explicitly supplied internal profile, but it cannot provision one.

The existing guard has most of the proposed new-stack contract. For a platform target it requires an explicit API container, a distinct non-internal bridge, host-publication checks, exact DB and API containers, full network membership, PG 17 identity, and the database volume labels. With `requireLoopbackBindings=true`, it also requires explicit network options and per-container memory/CPU limits whose sum fits the declared profile budget. It currently accepts any PostgreSQL 17 patch and trusts the profile's DB image value; the repair must strengthen those checks to the approved PG 17.11 image and live `server_version_num=170011`. The target verifier currently compares migration count/head; the repair must make it compare the full ordered ledger. Its tests already cover allowed DB+Kong endpoints, rejected extra/public ports, and profile isolation in [`scripts/internal-disposable-target.test.mjs`](../../scripts/internal-disposable-target.test.mjs).

The repository Supabase config declares PostgreSQL major 17, migrations enabled, and a local synthetic seed in [`supabase/config.toml`](../../supabase/config.toml) and [`supabase/seed.sql`](../../supabase/seed.sql). The repository pins Supabase CLI 2.113.0 in `package.json`. At investigation time, `supabase/migrations` contains 228 uniquely versioned files, ending at `20261120120000`; the provisioner must calculate these from source on every run rather than pinning today’s count.

### Exit 137 is not established as OOM

Read-only `docker inspect` of `supabase_db_rcss-s14-internal-final-b3-drill-2026102` reported `ExitCode=137`, `OOMKilled=false`, `Error=""`, `RestartCount=0`, and `FinishedAt=2026-11-11T18:02:02Z`. Its last recorded health probes succeeded shortly before termination. A bounded Docker event query around that stop time returned no events. The template workdir is recorded on its Docker labels, but its `internal-target.json` (which the provisioner reads as its template identity proof) is absent. No matching historical exit-cause record for this template was found in the repository evidence, and the available macOS unified log query returned no matching Docker/OOM event.

Exit 137 is consistent with SIGKILL, but these records do not identify who sent it or why. The available evidence does **not** prove memory pressure caused the stop. Current resource measurements also cannot establish the historical cause.

The current Docker engine reports a 4,108,636,064-byte memory allocation (about 3.83 GiB), 46 active containers, and `docker stats` reports about 2.39 GiB of combined container memory use. A read-only macOS snapshot reports about 35% system-wide free memory, roughly 53–61 MiB immediately free pages across two samples, and 4.22 GiB of 5.00 GiB swap in use. Docker’s combined container values can include shared/cache effects and are not a direct free-memory measure; the host free percentage also means the immediately-free page count alone overstates pressure. These measurements show resource contention/uncertainty and do not establish available headroom for another stack. They are sufficient to require an admission check before provisioning, but not to attribute the Nov 11 exit.

## Proposed design

### 1. One supported fresh-stack path

Refactor `scripts/provision-internal-disposable.mjs` into the entry point for a complete disposable stack. Keep its project-prefix/workdir containment and collision checks, but remove the dependency on the stopped template and its fixed database identifier/baseline. Use the same pinned Supabase CLI path as the repository and the fresh-stack flow in `cost-posting-verification.run.mjs`.

For each run, generate an ID such as `rcss-s14-internal-luna-cash-<UTC timestamp>-<random suffix>` and a new child workdir under `/private/tmp/rcss-s14-internal/`. Check that the ID, workdir, expected container names, network, named volumes, and selected ports do not already exist. Never adopt a pre-existing project or try a different project when any collision occurs.

Copy the current `supabase/` tree (including the complete migrations, SQL test sources, `seed.sql`, and platform baseline) into the isolated workdir, rewrite only the copied config’s project ID and service ports, and preserve `db.major_version = 17`. Use the repository-pinned CLI (2.113.0) and the PG 17.11 image identity recorded in `scripts/working-supabase-target.mjs`: `public.ecr.aws/supabase/postgres:17.11.0.003`, digest `sha256:7374d196da7e301512cc5329e18040e0f7bb856287b323777cdadecccbc6c7e4`, live `server_version_num=170011`. The existing guard currently checks only the PostgreSQL 17 major and compares the live image with the profile value, so it would accept a consistently profiled 17.6 image. Strengthen the platform-target guard to require this exact image tag, digest, and server version; reject any different patch/image.

### 2. Dedicated network, ports, and resource envelope

Allocate an unused address block and a new bridge network for the generated project. Compare the candidate subnet against inspected existing Docker networks before creation and refuse any overlap. The network must have `Internal=false` because the API and database need host endpoints, but must set the accepted bridge options `com.docker.network.bridge.host_binding_ipv4=127.0.0.1`, IPv4 enabled, and IPv6 disabled. Label that newly created network with its actual unique `rcss.internal.project` and exact workdir. Pass that network via `supabase start --network-id`; do not attach it to any other project.

Reserve a unique API/DB host-port pair (plus only the CLI-required shadow/auxiliary ports if they are actually bound). Use the existing Docker API proxy pattern from `luna-dev-loopback.mjs` to pin service creates to loopback, and reject a create request that publishes any unexpected service or port. The final target profile and guard must confirm actual container `HostConfig.PortBindings`, not trust the allocator’s preflight. If loopback binding cannot be proven, abort before tests; do not accept Docker Desktop’s blank/all-interface binding for financial runs.

Use a compact financial-test service profile: PostgreSQL, Kong/API, Auth, and PostgREST; enable additional services only when a selected test declares them as dependencies. Disable Studio, analytics, realtime, edge runtime, Storage, and mail UI by default for this narrow cash stack. Keep the profile extensible for later suites, with each newly enabled service explicitly inventoried and budgeted. The Docker API proxy must apply the declared `Memory` and `NanoCpus` limits as the project’s containers are created and reject unknown project services; the verifier must then compare actual settings with the profile.

Require per-container memory and CPU ceilings before startup and verify the actual `HostConfig.Memory` and `NanoCpus` values against the profile. As a proposed initial hard cap, set aggregate stack memory (`B`) to at most 1.5 GiB and aggregate CPU to at most 2 cores; store per-service limits in a versioned policy, not caller arguments. On the first approved run, capture peak per-container working sets and require the profile to have at least 30% headroom over the measured peak while staying within that hard cap. If measured peak plus margin exceeds the cap, stop and request a reviewed budget change; never auto-increase limits. Do not treat the target guard’s small unit-test fixture limits as operational sizing. Do not raise Docker Desktop’s allocation. Use a fail-closed preflight with these admission bounds: (a) `DockerMemTotal - sum(current docker stats container working sets) >= B + max(768 MiB, 30% of B)`; (b) macOS `memory_pressure` reports at least 20% system-wide free; and (c) available swap is at least `max(512 MiB, 30% of B)`. Capture these values no more than 15 seconds before first project creation and again before DB start; refuse if any metric is unavailable or stale. Re-sample during startup and stop only the new project if it exceeds its own limits; never stop or pause unrelated containers. These thresholds are configurable only through a reviewed versioned policy, not caller input. Given the proposed 1.5 GiB cap and current measurements, this gate must refuse a run now: the conservative Docker allocation remainder is approximately 1.43 GiB before the reserve. Capture preflight inputs, before/after stats, macOS memory pressure/swap, and startup duration as evidence.

### 3. Complete profile from live facts, then guard before use

Generate the profile from inspected new resources, never from requested values alone. Include:

- project ID, canonical new workdir, database name and random system identifier;
- exact Docker network name/ID, options, `Internal=false`, subnet and attachment IDs;
- database volume name and inspected `com.docker.compose.project` / `com.supabase.cli.project` labels;
- full running container inventory, full IDs, image tags and image digests, per-container resource limits, and actual published ports;
- DB container/hostname and Kong/API container; database/API endpoints;
- PostgreSQL server version and installed required extensions;
- complete ordered source migration version list and SHA-256, plus live ordered ledger, count, and head;
- repository CLI version/digest, seed identity, and profile schema version.

Write `internal-target.json` with mode 0600. Invoke `validateInternalProfile()` and `verifyInternalTarget()` immediately after writing it and again from every test wrapper. Strengthen `verifyInternalTarget()` to compare the complete live ordered migration ledger with current repository source, and apply the PG 17.11 platform-image/version requirement above. Keep every existing identity, network, volume, binding, and resource check. If current Supabase CLI native network labels cannot satisfy its required new-project/workdir network ownership labels, adapt the new-stack creation to supply those truthful labels at network creation; do not accept weaker labels and do not copy a protected project’s labels or identity.

`scripts/local-supabase-env.mjs` already accepts this explicit internal profile, calls the live guard, validates the API/DB URLs, and returns credentials to the child process. Extend only where needed to require the profile schema/version and exact endpoint bindings. Keep generated DB password, JWT secret, anon/service keys, and test identities in mode-0600 ignored files or child-process environment; never print status output, raw CLI output, database URLs, or keys. Reuse the redaction pattern in `luna-dev-loopback.mjs` for private logs.

### 4. Apply current migrations and synthetic data safely

Start PostgreSQL alone first with the pinned CLI’s `supabase db start --network-id <new-network>`. Before starting migrations, inspect and verify the new DB container/image/version, new project labels, network/volume ownership, unpublished API state, and empty business/migration state with a bootstrap-only verifier. Then run `supabase start --network-id <same-new-network>` and, only with that exact workdir/project, run `supabase db reset --local`. This intentional reset is limited to the newly created, uniquely identified project and applies the complete migrations followed by configured `supabase/seed.sql`; no existing stack is a valid candidate. Re-run the full target guard and exact-ledger check after reset. Apply the repository platform baseline only after the full live guard passes. The seed creates the fictional shop and Vault keys, not Auth users. Next generate random Owner/Worker passwords, save them in an ignored mode-0600 identity file, and call `scripts/provision-local-identities.mjs` with the verified `RCSS_INTERNAL_TEST_PROFILE`, `RCSS_TEST_WORKDIR`, `DEV_OWNER_PASSWORD`, and `DEV_WORKER_PASSWORD` set only in the child environment. That script creates the synthetic `.test` Auth users and shop memberships through the guarded local API. Keep API credentials private and pass them only to the child test process. Do not clone production, CEO preview, hosted development, WUX, or any existing volume.

Read the full ordered migration ledger from PostgreSQL and compare each entry with the current ordered `supabase/migrations/*.sql` source list. Require exact list equality, not only matching count/head. Check configured-required extensions against the repo’s platform baseline/migrations. Re-run the target guard and API health checks after migration and seed, before any SQL/API/browser test runs.

### 5. Reusable lifecycle and test wiring

Add explicit `provision`, `verify`, and `stop` actions for internal disposable projects. `stop` must require the exact profile path/workdir/project ID, rerun the full guard, and constrain cleanup to IDs listed in that verified profile. It must refuse if any attached container/resource is absent from the profile or any resource label differs. Avoid broad `docker compose down`, wildcard name filters, pruning, or cleanup by a caller-supplied prefix alone.

Add a wrapper mode to `scripts/with-disposable-supabase.mjs` that selects either the existing fixed shared disposable contract or an explicit `RCSS_INTERNAL_TEST_PROFILE`; preserve the existing default and fail closed if both modes are partially configured. The wrapper re-verifies before child spawn and injects API/DB URLs and keys only into that child environment. The existing integration-suite manifest and target tests should include internal-stack target-mode coverage so each approved suite remains guard-protected.

The stack is reusable during a bounded verification session and disposable by exact-profile teardown. If retained across runs for debugging, it remains private and must never be treated as an approved target after source migrations/config change; verification must recompute the source migration manifest each time.

## Files and contracts expected to change after approval

| File                                                           | Proposed change                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/provision-internal-disposable.mjs`                    | Replace template clone with fresh, unique full-stack provisioning, collision/resource gates, random credentials, exact profile creation and guard verification.                                                                                                                                                              |
| `scripts/internal-disposable-target.mjs`                       | No security relaxation. Require the repository-pinned PG 17.11 tag/digest and `server_version_num=170011` for platform profiles; compare the exact ordered live migration versions with current source; retain project/workdir, exact IDs, labels, network attachments, endpoints, ports, resource limits and volume checks. |
| `scripts/internal-disposable-target.test.mjs`                  | Add complete Supabase API+DB profile fixtures and negative cases for missing volume, wrong volume labels, wrong API, changed ports, extra container/network member, resource overflow, PG 17.6, partial/reordered migration ledger, and foreign project/workdir.                                                             |
| `scripts/local-supabase-env.mjs`                               | Preserve existing live identity verification; add only explicit profile-version/URL/binding consistency needed for the new profile.                                                                                                                                                                                          |
| `scripts/with-disposable-supabase.mjs`                         | Add the explicit internal-profile mode without changing the shared-target default. Verify again before child execution and avoid printing credentials.                                                                                                                                                                       |
| `scripts/luna-dev-loopback.mjs` or a small shared helper       | Extract parameterized loopback binding/resource-proxy support; do not invoke it for or alter the persistent LUNA backend.                                                                                                                                                                                                    |
| `package.json`, integration-suite manifest/guard tests         | Add guarded provision/verify/stop entry points and register relevant contract tests.                                                                                                                                                                                                                                         |
| `docs/operations/RCSS_INTERNAL_DISPOSABLE_SUPABASE_RUNBOOK.md` | Document target selection, resource preflight, secrets handling, migration/seed verification, approved commands, and teardown refusal conditions.                                                                                                                                                                            |

No Owner Cash migration or frontend files belong in this infrastructure repair.

## Tests required before infrastructure acceptance

1. **Static/contract tests:** profile shape validation, deterministic source migration manifest, unique ID/workdir/port allocation, collision refusal, secret/log redaction, resource-budget arithmetic, cleanup allowlist behavior, and mocked admission cases above/below each threshold, including missing/stale metrics.
2. **Guard tests:** exact new Supabase network/container/volume labels and IDs accepted; wrong project/workdir, wrong API or DB port, all-interface/IPv6/public bindings, unexpected published services, missing/foreign volume, stale image tag/digest, PG 17.6, network membership drift, excessive resource limits, and incomplete/reordered ledger all refused.
3. **Disposable SQL acceptance:** on a new approved stack only, verify PG 17.11 and extensions, exact 228-source ledger (recomputed at run time), synthetic seed, test-target guard, and that a test transaction leaves no committed financial rows. Exercise normal teardown and cleanup refusal when a deliberately mocked unprofiled resource appears.
4. **API/browser acceptance:** authenticate a synthetic `.test` Owner through local Auth; fetch an Owner RPC through the local API; run the cash-movement browser flow against that exact API; assert the browser and Node clients report the same project/workdir/system ID and endpoint ports as the profile.
5. **Non-interference acceptance:** snapshot active container/network/volume IDs before and after; require that all pre-existing IDs and states are unchanged. The provisioner must fail before Docker create/start if resource admission fails.

No test in this proposal has been run against Docker. Current machine pressure is an acceptance refusal condition until it clears through ordinary operator activity; the workflow must not reclaim resources by stopping another agent’s stack.

## Acceptance criteria

- A new random project/workdir/network/volume/port set is used; collision or partial prior state causes refusal.
- The full-stack profile passes `verifyInternalTarget()` with every existing identity check preserved, plus exact PG 17.11 and ordered-ledger checks, project/volume labels, network membership, loopback bindings, and declared resource limits.
- Only DB and API endpoints are host-published, on loopback; Auth/PostgREST remain private behind the project network.
- PG 17.11 is verified by image and live server version; required extensions/platform baseline are present.
- The live ordered migration ledger exactly matches the current source chain and synthetic seed is verified.
- Test wrappers require the profile and rerun the same guard; credentials never appear in stdout/stderr or committed files.
- The test suite can authenticate and call an Owner API from the new stack, and the browser run is bound to that same profile.
- Teardown operates only on the exact verified profile; a before/after inventory proves no pre-existing Docker resource changed.
- Resource admission refuses when host/Docker headroom is insufficient. No Docker Desktop memory setting is changed.

## Non-goals and safety boundaries

- No Owner Cash financial implementation, migration, or financial test execution.
- No use or modification of WUX, PG 17.6, CEO preview, hosted development, production, or a persistent LUNA project.
- No Docker Desktop memory changes, resource reclamation, global cleanup, database clone, manual migration-ledger edit, guard bypass, or protected-environment label impersonation.
- No merge, deployment, or push as part of the proposal review.

## Review record

- Independent Codex review: **APPROVE** for proceeding to implementation review. The review required explicit PG 17.11 verification, measurable resource admission gates, and a documented seed/Auth identity sequence; those are included above.
- This approval covers the design only. Provisioning, Docker acceptance, and Owner Cash implementation remain pending and unimplemented.
