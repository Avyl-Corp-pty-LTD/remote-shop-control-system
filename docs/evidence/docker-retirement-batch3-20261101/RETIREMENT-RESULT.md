# Docker Retirement Batch 3 — Final Historical Verification Consolidation

Date: 2026-11-01 (Africa/Johannesburg)

## Result

No Batch 3 resources were retired. The preserved retirement inventory and per-project discard approvals were not present in the workspace or in the targeted `/private/tmp/rcss-s14-internal` records. Candidate volumes contain historical database or service data, and no read-only database content review established that each contains only approved disposable fixtures. Deleting those volumes would therefore fail the assignment's data-loss and approval checks.

No candidate database was started, stopped, or modified. No container or volume was removed. No image, network, cache, Docker Desktop process, or Docker.raw file was changed.

## Evidence retained

- Docker identity, status, labels, and mounts for 38 candidate containers: `docker-project-snapshot.json`.
- Timestamped Docker logs for the candidates: `container-logs/`.
- Available project identity and migration/rehearsal metadata copied from `/private/tmp`: `identity-metadata/`.
- All 45 exported evidence files verified against `SHA256SUMS.txt`.
- Loopback proof identity is confirmed from its Docker project label and mounts. Its unique proof bundle was not found among the targeted retained files; completeness is unverified, so it is explicitly not approved for retirement.
- Candidate exit failures remain recorded in the logs. Nonzero exits include B3 r6 (137/255), R4 (137/255), Batch 3 verification (137/255/1), Batch 3 r2 migrator (137), rehearsal A database (2), rehearsal B database (255), Restore B3 Final database (137), and Loopback services (137/255/143). These are not certified successes.

## Retirement decisions

| Candidate | Identity and observed state | Decision |
|---|---|---|
| B3 r6 `rcss-s14-internal-b3-20261028-r6-9f82a1` | 6 stopped containers; DB and storage volumes attached. Metadata records zero migrations. | Skip. No durable approval or read-only content review establishes disposable data or completed/superseded purpose. |
| R4 `rcss-s14-internal-r4` | 7 stopped containers; DB and storage volumes attached. Metadata records zero migrations. | Skip. Purpose completion and database contents are not established. |
| Batch 3 verification `rcss-s14-internal-luna-batch3-dbver-2026` | 7 stopped containers; DB, storage, and edge-runtime volumes attached; logs include nonzero exits. | Skip. Preserve incomplete/failing run; no discard approval or fixture-only determination. |
| Batch 3 r2 `rcss-s14-internal-luna-batch3-dbver-20261028-r2` | Stopped DB and migrator; dedicated DB volume. Rehearsal metadata records zero migrations. | Skip. Rehearsal completion and data disposition are not established. |
| Batch 3 r3 / verification R4 variants | Project directories and some service volumes exist; no complete exact container-to-project evidence bundle was found for every variant. | Skip uncertain variants. |
| Rehearsal A and B | Stopped databases; A exited 2 and B exited 255 (B migrator exited 0). Dedicated volumes remain. | Skip. Preserve failure/incomplete records; data disposition is unknown. |
| Restore B3 Final | Stopped DB; dedicated volume; restore identity metadata exists. | Skip. Restore proof and unique database contents are not fully retained outside temporary storage. |
| Loopback proof `rcss-s14-loopback-proof-20261026` | 12 stopped service containers; database, storage, and edge-runtime volumes. | Skip. Unique proof evidence completeness could not be verified, as required. |

## Storage and protected environments

- Checkpoint and live counts at preflight: 78 containers, 51 named volumes. Counts remain 78 and 51.
- Host free capacity: initial `df -h` rounded to 16 GiB available; latest exact `df -k /` reports 16,263,360 KiB available. Evidence files were written between readings, and no cleanup occurred, so this is not reported as recovered space.
- Docker.raw latest measurement: 245,106,737,152 logical bytes; 33,942,421,504 allocated bytes. No Docker resource mutations occurred, so there is no measured Docker.raw recovery.
- Remaining Docker footprint from `docker system df`: images 24.07 GB; containers 977.3 MB; local volumes 5.845 GB; build cache 0 B. These are current totals, not recoverable-space estimates.
- Protected PostgreSQL endpoints accepted connections: main development (`remote-shop-control-system`), AVYL Digital Labs OS, Sprint 2 baseline database, Sprint 2 profitability database, Sprint 1C verified source, and Sprint 13.3 replay. No protected environment was changed.
- SEC-14 remains open.

## Remaining cleanup opportunity

Provide or locate the preserved Batch 3 retirement inventory, explicit per-project data-discard decisions, and the complete unique Loopback proof bundle. Then re-evaluate exact project identities, database contents, dependencies, and volume references before any removal. No global cleanup is indicated by this run.
