# LUNA production backup and recovery

**Status: designed; not operational yet.** Do not treat the production system as meeting its backup RPO until the prerequisites below are complete and a successful backup has been verified.

## Target and limits

- Target RPO: at most 24 hours, with a daily scheduled run and an alert for every missed or failed run.
- Target RTO: one business day, assuming Supabase and Cloudflare accounts remain accessible and the recovery custodians are available.
- Retain at least seven complete daily points. Keep eight days to allow for scheduling and investigation delays.
- Do not run a restore against the production project. Restore into a newly created, isolated Supabase project and verify the application there.
- Supabase Free has no managed daily database backups. Database dumps do not include Storage object bytes; both must be backed up separately. Free-plan operational limits and project pausing remain risks.

## Zero-cost candidate: GitHub Actions artifacts

The existing LUNA repository is public and its GitHub organization is on the Free plan. Its scheduled GitHub Actions workflow can upload encrypted artifacts with an eight-day retention period; standard runners are free for public repositories. The GitHub Free organization allowance is 500 MB for Actions artifact storage, shared with GitHub Packages. GitHub artifacts in a public repository are downloadable by repository readers, so every backup must be encrypted before upload and artifact names/metadata must not identify B3QCO or expose object names. GitHub's allowance and retention are limits, not a durable backup guarantee. The organization’s current used storage is not available through the authenticated billing API, and it must be measured before activation.

At the latest read-only production size check, the database is 26,859,187 bytes and Storage contains zero objects/bytes. Eight uncompressed database points would be about 215 MB before manifests and Storage; `pg_dump` custom format should compress further, but measure actual artifact sizes. Enforce a conservative 400 MB rolling cap and alert before it is reached. Above that cap, the workflow must fail clearly instead of silently dropping a point or using paid overage. Keep at least seven verified daily points. GitHub Actions notifications can report failed runs to named repository watchers; a missed scheduled start needs a daily success receipt and human monitoring because a workflow cannot alert when GitHub never starts it.

Run a `schedule` job on `main` and permit `workflow_dispatch` on `main` only. Do not run on pull requests or arbitrary refs. Use a fresh ephemeral runner, least permissions (`contents: read`, `actions: write` only for artifact upload), and GitHub Actions secrets for the database and Storage export credentials. Export the database with `pg_dump --format=custom --no-owner --no-acl`; download every Storage object while preserving bucket/path; write a UTC manifest with migration head, counts, sizes and SHA-256 hashes; bundle the manifest with the dump and objects; encrypt the complete bundle locally with `age`; then upload ciphertext only with `retention-days: 8`. Keep artifact names and all unencrypted workflow outputs generic and nonidentifying. Never print connection strings, tokens, encryption identities, SQL or object contents. Read the artifact back within the run and compare hashes; age authenticated encryption detects later ciphertext modification during recovery.

The public repository gives every reader access to ciphertext, and the Free artifact quota is small. Strong client-side encryption protects payload confidentiality if the age private identity is kept offline, but public visibility, account compromise, deletion and quota exhaustion remain availability risks. Client authorization is still required before moving B3QCO backup ciphertext to GitHub. No production data has been transferred to GitHub for backup.

There is a further credential issue for Storage. Supabase's generated S3 access keys provide full access to every Storage bucket and bypass RLS; they are not read-only. Supabase's S3 session-token mode does respect RLS, but safely using it for a daily job would require a dedicated Auth identity and a read-only Storage policy. Adding that production identity/policy would change the production security configuration, so it is not part of the current candidate. Until a least-privilege export path is approved and verified, the GitHub artifact option is not ready for production data.

## Alternatives assessed

| Option | Cost and fit | Security/reliability/limits | Decision |
| --- | --- | --- | --- |
| GitHub Actions artifacts in existing public LUNA repository | $0 within the organization’s 500 MB shared Free allowance; eight-day retention is supported. Current DB is about 26.7 MB; current Storage inventory is empty. | Encrypted artifacts are readable by all repository readers. Availability depends on GitHub account and Actions; scheduling can be delayed, artifacts can be deleted, and the quota can be exhausted. Automated Storage export currently has no verified read-only credential. Moderate setup and ongoing quota/success monitoring. | Best existing zero-cost candidate, but requires client authorization for ciphertext transfer plus approved read-only DB and Storage export access. Not operational today. |
| Supabase Storage in the production project | No new service or fee. | Same-provider and same-project failure domain; project loss/deletion or account compromise could remove both live data and “backup”. Does not meet independent offsite recovery. | Reject as the sole backup destination. |
| Local encrypted copy on the operator’s Mac | No new service or fee. | Not reliably offsite or continuously available; theft, disk failure, travel, power/network, or operator unavailability can break RPO/RTO. | May be a second recovery copy, never the only scheduled destination. |
| Cloudflare R2 Standard | Free monthly allowance exists, but account activation requests payment information and overage can be billed. | Strong object-store fit and suitable lifecycle controls, but current client explicitly rejects activation/payment information. | Not authorized; keep disabled. |
| New free cloud-drive/object-store account | Free quotas vary and may depend on a personal account or change over time. | Adds an external processor/account, new custody and recovery dependencies, and a client-data transfer not already approved. | Do not create or connect without client selection and authorization. |

## Prerequisites before activation

1. Obtain client authorization to store strongly encrypted B3QCO backup artifacts in the existing public LUNA repository’s GitHub Actions artifact store. Do not proceed until this is explicit.
2. Measure GitHub Actions/Packages storage use and confirm enough of the 500 MB Free allowance remains for eight points. Keep storage below a 400 MB working cap. Do not configure paid overage.
3. Establish a least-privilege database backup role and connection URI. Do not use an application Owner credential or Supabase service key for routine database exports. Put the URI directly into protected GitHub Actions secrets; do not send it in chat.
4. Establish a supported read-only Storage export credential. The tested Supabase secret API key did not authorize Storage object reads. Confirm the actual access scope before use; do not put the production application publishable key in backup secrets.
5. Create the age key pair locally. Put only the public recipient in workflow configuration. Keep the private identity outside GitHub in two-custodian recovery custody, with a sealed offline copy; record custody locations without recording the key.
6. Name two alert recipients who can monitor daily success receipts and failures. Restrict the workflow to scheduled/default-main and manually dispatched main runs only.
7. Configure a daily UTC schedule, concurrency lock, timeout, eight-day artifact retention, 400 MB cap and metadata-only logs.

## Daily verification

For every run, verify database archive completion, Storage listing completeness, nonzero/expected object enumeration, manifest hashes, successful encryption, upload and remote read-after-write hash equality. Record the backup UTC timestamp, archive hashes, object count/bytes, workflow run URL and result in the operations log. Alert immediately on nonzero exit, missing run, incomplete enumeration or mismatched hash. Never mark a run successful on upload alone.

## Restore drill and recovery procedure

Run the initial drill and then a quarterly drill in a fresh isolated Supabase project. Two custodians retrieve the offline age identity. Download one selected backup and verify its ciphertext hash against the manifest before decrypting it in a restricted workstation. Restore the database archive into the isolated project, then upload the backed-up objects into matching buckets and paths. Compare database migration head, row-count/invariant checks, bucket/object counts and sampled object hashes with the manifest. Exercise authentication and read-only application flows against the isolated project. Record elapsed time and evidence, then destroy only that disposable project and local plaintext after the drill. Never point the drill at production.

For an actual recovery, open an incident record, freeze writes if the service is still reachable, select the latest verified daily point, obtain both custodians, restore into a new project, verify data and Storage, and switch the application only after an authorized recovery decision. Keep the original project intact until the recovered service is verified. Target completion is within one business day; failure to obtain custodians or Supabase account access can exceed this target.

## Current blockers and residual risks

- R2 is not authorized and must remain disabled.
- GitHub artifact storage is a feasible zero-cost candidate only while the Free allowance has capacity and the client authorizes encrypted backup transfer to the existing public repository. Current quota usage has not been confirmed.
- No dedicated read-only Postgres backup role/URI or supported read-only Storage export credential is configured. Generated Supabase S3 access keys are full-access across all buckets and bypass RLS; do not place those in an automated backup workflow without a separately approved risk decision.
- No age recovery custodians, sealed recovery copies, active scheduled backup workflow, alert recipients or tested isolated restore are recorded.
- Until those items are done and the first complete restore drill passes, the 24-hour RPO and one-business-day RTO are targets only, not demonstrated service levels.
- GitHub artifact quota exhaustion, account compromise, artifact deletion, delayed/missed scheduled runs, public ciphertext visibility, GitHub account lockout and loss of both encryption recovery copies remain residual risks.
- The lowest-cost private object-storage option assessed so far is Cloudflare R2, but activation requires payment information and is rejected by the current no-spend decision. Do not enable it. Standard R2 includes 10 GB-month storage, 1 million Class A requests, 10 million Class B requests and free egress per month; excess usage is billable. As of 2026-12-24, Cloudflare lists Standard storage at $0.015/GB-month for existing subscriptions and $0.0185/GB-month for subscriptions started on or after 2027-01-01.
- Supabase Free does not provide the paid-plan availability or managed backup guarantees. Project pausing, service limits, account lockout, regional outages and loss of both encryption recovery copies remain residual risks.
