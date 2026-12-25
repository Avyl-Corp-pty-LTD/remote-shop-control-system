# LUNA V1 — Client Production Deployment Runbook

**Status:** production database deployment complete; application commissioning is in progress. **Last reviewed:** 2026-12-24. **Client:** B3QCO. **Application origin:** `https://app.b3qco.co.za`.

This runbook preserves the migration-only procedure and records the remaining launch work. The confirmed production project `usglpmgtihjcdchiqusy` has all 245 migrations installed and three Edge Functions active. No step imports `supabase/seed.sql`; do not rerun production migrations or reset production. The current checklist and release evidence are in `LUNA_V1_PRODUCTION_COMMISSIONING_RECORD.md`.

## 1. Release baseline and scope

- Repository: `Avyl-Corp-pty-LTD/remote-shop-control-system`; pnpm workspace root.
- Current candidate branch: `feature/luna-v1-production-readiness`; remote head `176592a646fcd530ecea934a57df0d6e34c9d24c` at the last check. See the commissioning record for current CI and release status.
- Production migration chain: 245 ordered SQL files; final version `20261125100000_luna_worker_undo_closing.sql`. The exact production content manifest and first-104 prefix are recorded in the commissioning record. `node scripts/verify-migration-chain.mjs` confirms the ordered chain.
- Required installed product functions include Stock Simplification, Owner Cash, Worker UX, refunds and return-window controls, Owner Overview, blind stock/cash counts, optional bank deposit, and guarded Undo Closing. Do not remove these when preparing deployment.
- Hosted migration compatibility was verified on B3QCO production and by a clean 245-migration disposable replay. Do not reopen migration engineering without a demonstrated operational defect.

## 2. Architecture and Cloudflare Pages

The browser is a static React/Vite PWA on Cloudflare Pages. It talks directly to Supabase Auth, PostgREST/RPC, Storage and Realtime over HTTPS/WSS. There is no application server. The three existing Edge Functions are `owner-bootstrap`, `deliver-worker-invitation`, and `finalize-evidence`.

No `pg_cron` job, application scheduler, or outbound webhook is defined by the current repository/migration chain. `pg_net` remains a pinned platform prerequisite used by migration capability checks. Production email delivery is the external runtime dependency; Supabase Auth, Edge Runtime, Storage and Realtime are Supabase-managed services.

### Build settings

| Setting              | Value                                          |
| -------------------- | ---------------------------------------------- |
| GitHub repository    | `Avyl-Corp-pty-LTD/remote-shop-control-system` |
| Production branch    | `main`                                         |
| Root directory       | `/` (repository root)                          |
| Node                 | 24.x                                           |
| Package manager      | pnpm 11.21.0 (root `packageManager`)           |
| Disable auto install | `SKIP_DEPENDENCY_INSTALL=1`                    |
| Install              | `pnpm install --frozen-lockfile`               |
| Build                | `pnpm install --frozen-lockfile && pnpm build` |
| Output directory     | `apps/web/dist`                                |

Build-time public variables: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `LUNA_PRODUCTION_SUPABASE_URL`. On `main`, the first and third must identify the same production project. For branch previews, the first must point at an isolated rehearsal project and differ from the production URL. `VITE_AVYL_E2E` must be unset or `false`. The build stops if Pages is missing its branch, uses HTTP, has an invalid key, targets production from a preview, or has the E2E flag enabled.

In Cloudflare's Pages build environment, also set `NODE_VERSION=24`, `PNPM_VERSION=11.21.0`, and `SKIP_DEPENDENCY_INSTALL=1`; check the build log confirms both versions and the frozen install. Pages supports explicit runtime/package-manager version overrides, and its v3 build image does not rely on `engines` to select versions. `SKIP_DEPENDENCY_INSTALL=1` prevents a separate implicit install; the explicit frozen install is the first half of the build command.

Only the publishable key (`sb_publishable_…`) or the legacy `anon` JWT key belongs in `VITE_SUPABASE_ANON_KEY`. The Supabase secret/service-role key, database password, Vault values, SMTP password, and any `SUPABASE_SERVICE_ROLE_KEY` must never be Cloudflare variables. Vite embeds all `VITE_*` variables into browser code.

Set the same Pages build command in Preview settings. Until a separate rehearsal backend exists, disable preview deployments. Never solve a missing preview backend by pointing previews at production.

The build writes `apps/web/dist/_headers` from the emitted HTML and chosen Supabase URL. It hashes the existing inline startup script/style, disallows inline script attributes, permits inline style attributes only because current chart components use React `style` properties, and restricts API/WebSocket connections to the configured project. It adds HSTS, CSP, `nosniff`, referrer and permissions policies, and frame denial. `/sw.js`, Workbox, `registerSW.js`, HTML and manifest revalidate; hashed `/assets/*` are immutable. The Vite PWA uses prompt-based updates, does not skip waiting or claim clients automatically, precaches the application shell, and does not cache API responses. Test first-load and hard-refresh routes `/owner`, `/worker`, and `/auth/callback`. Cloudflare Pages serves the SPA fallback when there is no top-level `404.html`; do not add `_redirects` unless the deployed behavior proves it necessary.

### Custom domain and previews

The existing Pages project is `b3qco-luna`, linked to `Avyl-Corp-pty-LTD/remote-shop-control-system` on `main`. Its production deployment is intentionally disabled while PR #3 acceptance is in progress; preview deployments are disabled and have no Supabase backend variables. After the accepted release is promoted, enable production deployments for `main`, verify the deployed build at `b3qco-luna.pages.dev`, attach `app.b3qco.co.za` in Pages, then add the explicit CNAME `app` to the Pages target shown by Cloudflare. Preserve the existing wildcard and all mail records. Confirm TLS is active, `/` and deep links load, and security/cache headers are present. Cloudflare currently reports no explicit `app` record and no attached custom domain.

## 3. Clean hosted Supabase prerequisites

### Project and platform compatibility

Use only a separate disposable or explicitly authorized rehearsal project for future migration or integration work. Do not create a billable project or upgrade a plan without client approval. The production project reference is `usglpmgtihjcdchiqusy`; never use it for disposable tests or rehearsal provisioning.

The reviewed migration chain targets PostgreSQL 17 and asserts exact capability/function definitions. Required hosted objects include Supabase `auth`, `storage`, `extensions`, and `vault` schemas and the standard `anon`, `authenticated`, `authenticator`, `service_role`, and `postgres` roles. It uses `pgcrypto`, installs pgTAP in `extensions`, and pins the `pg_net` platform contract to version `0.20.4` in `extensions`; Vault is the Supabase Vault service/schema, not a seed file. Realtime publication membership is migration-managed. Do not add broad API grants or weaken RLS to get past a failed assertion.

Before migrating, inspect the rehearsal project's Postgres major, extension schema/version, Vault availability, Data API exposure of `public`, and platform roles. If `pg_net` is absent, mismatched, or its pinned objects differ, stop and send the evidence to engineering. Do not update an extension, patch a function, or bypass a migration assertion to force success.

Run `supabase/operations/hosted-prerequisites.sql` in the rehearsal SQL editor as `postgres`. It is idempotent for the approved role defaults, changes only the four finite timeouts, and fails closed unless PostgreSQL 17, platform schemas/roles, Vault API, and the reviewed `pg_net` shape are present. It does not create extensions, tables, business records, or migration history. Required values: `authenticator.statement_timeout=8s`; `authenticator.lock_timeout=8s`; `authenticated.statement_timeout=8s`; `service_role.statement_timeout=8s`.

### Migration-only installation

1. Verify the target ref, project name, organization, region, plan, empty `public` application schema, and that the project is the rehearsal project. The production project is not a permitted target here.
2. In the repository root, inspect the pinned Supabase CLI (`pnpm exec supabase --version`) and `node scripts/verify-migration-chain.mjs`.
3. Authenticate using `pnpm exec supabase login` (browser/device authorization; never paste an access token into chat or a command line). Link **only the verified rehearsal ref** with `pnpm exec supabase link --project-ref <REHEARSAL_PROJECT_REF>`.
4. If the CLI asks for the rehearsal database password, enter it only in its interactive terminal prompt; do not put it in shell history or a command argument. Run `pnpm exec supabase migration up --linked --include-all`. This applies migrations only. It must not run `db reset`, `db push`, `seed.sql`, remote reset, or migration repair.
5. Verify the ledger has 245 rows and the exact final version from the release branch; record PostgreSQL version, `pg_net` version/schema, and `select public.luna_deployment_readiness_v1();` output. The readiness response must be `ready: true` with all four checks true: closing semantics, sale-correction pins, privilege/RLS boundaries, and finite timeouts.
6. Run type generation check and the hosted acceptance tests against the rehearsal only. Any migration error or mismatch stops this chain; do not manually write `supabase_migrations.schema_migrations`.

The supported clean install is migrations only from an empty hosted project. Local `supabase/config.toml` enables `supabase/seed.sql` on local reset; that file contains an AVYL demo shop and development Vault keys. Hosted `migration up` does not execute it. Do not run the seed against a hosted target.

## 4. Authentication, first Owner and invitations

In Supabase Auth for the exact project:

- Site URL: `https://app.b3qco.co.za`.
- Allowed redirect URL: `https://app.b3qco.co.za/auth/callback` (exact URL; no broad wildcard).
- Keep public signups disabled. Email provider enabled. Use custom production SMTP, not the low-rate default sender.
- Preserve repository password/OTP policy and LUNA invitation/sign-in email templates in `supabase/templates/`.
- Test password recovery and invitation redirects on rehearsal before production.

Deploy functions to rehearsal only after migration acceptance. `owner-bootstrap` has gateway JWT verification **disabled** because an unregistered first Owner has no JWT; its handler still enforces exact allowed origin, database-approved one-time email, and rate limits. `deliver-worker-invitation` and `finalize-evidence` require gateway JWT verification **enabled**. Keep those settings and internal authorization intact. Supabase injects `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` into Edge Functions. Set `LUNA_ALLOWED_ORIGIN=https://app.b3qco.co.za` as a function secret/config value; code supports comma-separated exact origins, but production should contain only the single live app origin. Never put the service-role key in Pages.

Before the first real Owner registers, an authorized installer verifies that address with the client, then approves exactly that email using the supported `private.luna_authorize_first_owner_v1(email, interval '72 hours')` function in the correct project's SQL editor. The first Owner registers through LUNA; the app creates the first shop/membership through `luna_create_first_owner_shop_v1`. No unrestricted public Owner registration is enabled. Worker invitations are initiated by the Owner in LUNA and sent through the JWT-protected invitation function.

## 5. Vault, Storage and first-shop financial controls

Generate independent 32-byte random `identity_enc_v1` and `identity_blind_v1` values on a trusted operator device with `openssl rand -hex 32`. Before storing, place each in the approved encrypted password manager with two-person access/recovery. Create them once in that project's Vault using `vault.create_secret`; verify only their names in `vault.secrets`, never select/log values. Production keys must not match local seed keys. Loss of either production key is a customer-identity recovery risk.

Migration `20261102050000_sprint_13_1_evidence_foundation.sql` creates a **private** `shop-evidence` Storage bucket: 8 MiB maximum, JPEG/PNG/PDF only, with scoped authenticated insert/read policies and server-side evidence authorization. Confirm bucket privacy, limit, MIME list, and policies after rehearsal migration. Storage object bytes are separate from database backups and require their own backup/export and restore verification.

The first shop is created via the supported Owner onboarding path, which activates the required closing regime for a new shop. Stock-count regime activation, costing, refund policy, cash and stock workflows must be exercised in the application. Do not insert business data by SQL. Costing is inactive until the separate global `luna.wac.bounded.v1` release approval has been formally signed and recorded; after the global approval, the Owner activates costing through the UI. Do not insert the release approval without that signed authorization. Refund return window supports 3/7/10 days and statutory exceptions under the migration policy; configure through the Owner experience. Opening stock and opening cash are entered through the shop workflows before first trading. Optional bank-deposit custody may remain unused; closing without a deposit is supported. Undo Closing follows the guarded app flow and is not a database reset.

## 6. SMTP and deliverability

Use an organization-owned transactional email provider approved by the CEO. Set a sender such as `luna@b3qco.co.za` only after the provider validates domain ownership. In Supabase Auth SMTP settings enter the provider's SMTP host, port (typically 587 with STARTTLS or the provider's explicitly documented TLS port), username, password, and sender address. Store SMTP credentials only in the provider/Supabase dashboard and password manager. Publish the exact SPF and DKIM records the provider gives you; publish a DMARC policy after confirming all legitimate senders. Do not invent DNS values. Send and receive owner invitation, Worker invitation, and password reset emails on rehearsal and check spam/delivery events.

## 7. Backup, restore and incident response

The current B3QCO project is Free and the client has decided not to upgrade or incur additional expenditure. Supabase Free does not provide managed daily backups. The proposed no-paid-service arrangement and its blockers are recorded in [luna-production-backup-recovery.md](luna-production-backup-recovery.md). A database backup does not imply Storage object bytes, Edge Function code/secrets, SMTP settings, Auth templates/redirects, Cloudflare variables, DNS, or Vault key recovery are included.

The requested targets are RPO at most 24 hours and RTO within one business day. They remain unproven until encrypted daily database and Storage exports, off-site retention, alerts, two-custodian Vault recovery, and an isolated restore drill are operational. Do not claim these targets from a runbook alone. Store Vault recovery copies separately from database backup.

Restore drill: restore the chosen database backup to a **new isolated project**, restore evidence objects, restore/verify Vault secrets, reapply role timeouts and platform prerequisites, redeploy the exact Edge Function source and secrets, restore Auth/SMTP/templates/redirects, verify Pages points at the intended restored backend, run readiness and compare sampled sale/cash/stock totals. Record actual RPO/RTO. A restored database without its Vault keys or evidence objects is not a complete recovery.

Incident: stop affected trading devices from making new online changes if financial integrity is uncertain; preserve device queues and browser storage; capture UTC/South Africa time, project ref, release SHA, error IDs and screenshots without exposing credentials/customer identity; contact the named client owner and AVYL on-call; do not clear site data, reset a database, replay a queue, or run corrective SQL until an incident lead approves a recovery plan. Reconcile every queued offline operation against server status before resubmitting. Escalate suspected credential exposure by rotating the affected credential in its owning service and reviewing access logs.

## 8. Release, acceptance and rollback

Before release, require remote `main` freshness, green current CI for the release SHA, verified 245-migration clean hosted rehearsal, passing test evidence, independent review, security/secret scan of the built bundle, successful PWA install/update check, SMTP/Storage/Realtime checks, and completed restore drill. No historical CI statement in an older audit is evidence of current CI.

Run the production acceptance checklist in `docs/operations/LUNA_V1_CEO_PRODUCTION_ACTION_SHEET.md` on rehearsal using synthetic data only. Production acceptance contains only the real Owner/shop setup, verified without synthetic sales or financial records. The first real session is the client-authorized go-live event.

Web rollback: Cloudflare Pages can redeploy the previous verified artifact after confirming its API compatibility with the current database. Database rollback is **not** an automatic reverse migration. Do not downgrade the app across an incompatible schema; prefer a forward fix. If data damage is suspected, freeze writes and restore to a new project, validate, then move the app/config through an approved incident plan. Never reset production or restore over the only live project as an improvised rollback.

Offline operations: the app stores queued work in IndexedDB, not service-worker API cache. Do not clear browser data, uninstall, or switch account/device while pending work remains. Before publishing an update during trading, announce the window, confirm no unresolved sync queues, keep the previous artifact available, and verify a rehearsal device can update and sync. Service-worker updates use the existing prompt and waiting-worker protection; do not change this behavior without acceptance tests.

## 9. Account ownership and maintenance

Client owns the domain, Cloudflare account/Pages project, Supabase organization/project, SMTP provider, and backup destination. Give AVYL named least-privilege members; require MFA and store break-glass recovery with two custodians. Never share a master login. Handover records include project refs, URLs, key _locations_ (not values), release SHA, plan/billing owner, DNS record owner, SMTP sender, backup schedule/restore evidence, escalation contacts, and credential rotation date.

Monthly: verify billing/usage, backups and error logs, auth delivery, storage capacity, outstanding offline queues reported by the client, and account access. Quarterly and after a major release: repeat restore drill, access review, and rehearsal migration/acceptance. Rotate credentials after staff changes or suspected exposure. Keep the previous app artifact and migration report.

## 10. Environment inventory (names only)

| Variable/secret                                                  | Location                                  | Value policy                                         |
| ---------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------- |
| `VITE_SUPABASE_URL`                                              | Cloudflare Pages build env                | Public HTTPS URL for the target project              |
| `VITE_SUPABASE_ANON_KEY`                                         | Cloudflare Pages build env                | `sb_publishable_…` or legacy anon key only           |
| `LUNA_PRODUCTION_SUPABASE_URL`                                   | Cloudflare Pages build env                | Public HTTPS production URL; preview guard reference |
| `VITE_AVYL_E2E`                                                  | Never enabled on Pages                    | unset/false                                          |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase-injected Edge Function env       | Never copy into browser env                          |
| `LUNA_ALLOWED_ORIGIN`                                            | Supabase Edge Function secrets/config     | Exact HTTPS app origin                               |
| SMTP host/port/user/password/sender                              | Supabase Auth SMTP settings               | Provider credentials; protected                      |
| `SUPABASE_DB_PASSWORD`                                           | Short-lived local operator environment    | Prompted locally; never command argument/log/chat    |
| `identity_enc_v1`, `identity_blind_v1`                           | Supabase Vault + separate sealed recovery | Never Git/log/report                                 |

## 11. Verification record template

Record the release branch/SHA; remote `main` SHA; migration count/head; PostgreSQL and `pg_net` versions; readiness JSON; Cloudflare build SHA and bundle scan; test/CI links and failures; independent reviewer verdict; SMTP, function, Storage, Realtime, PWA and restore-drill evidence; CEO decisions (plan, RPO/RTO, costing release); outstanding blocker owner and date. The database installation is complete. Commercial activation remains blocked until the remaining production security, recovery, identity and client acceptance checks in the commissioning record are complete.
