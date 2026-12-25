# LUNA V1 Production Commissioning Record

**Client:** B3QCO

**Application origin:** `https://app.b3qco.co.za`

**Supabase project:** `shop management system` (`usglpmgtihjcdchiqusy`)

**Updated:** 2026-12-24

This record tracks commissioning facts and release evidence. A database-complete state does not mean the application is commercially live. No first Owner has been authorized and no production business transactions have been created.

## Accepted production database

- Migration ledger: **245/245**, latest `20261125100000` (`luna_worker_undo_closing`).
- Exact migration-content manifest: `a599105dd3a79d45aec99660caee0c0da9587dc00aee680bc44887f0ec499837`.
- First 104 migration contents: preserved; prefix manifest `265b8bda367eada6678f874b0ddebe436f8c9089b7fb9d3bf0e85a4876c2a160`.
- Post-install query confirmed 245 applied, latest version as above, the prefix boundary intact, and writer membership shape valid.
- `public.luna_deployment_readiness_v1()` returned `ready: true`; all four checks passed: closing-regime semantics, sale-correction pins, privilege/RLS boundaries, and finite role timeouts.
- Targeted security suites: **9/9** passed; Suite 453: **27/27** assertions passed; independent security review approved.
- PostgreSQL `170012` (17.12); hosted `pg_net` 0.20.4.
- Production closing gate remains disabled; shop count is zero. No synthetic business data was added.

## Edge Functions

| Function                    | Production state                                      | Verification                                                                                           |
| --------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `owner-bootstrap`           | Active, JWT verification disabled per function config | Exact-origin CORS preflight passed; read-only status returned `available` (no first Owner initialized) |
| `deliver-worker-invitation` | Active, JWT verification enabled                      | Unauthenticated request returned 401                                                                   |
| `finalize-evidence`         | Active, JWT verification enabled                      | Unauthenticated request returned 401                                                                   |

`LUNA_ALLOWED_ORIGIN` is set to the production application origin. Secret values are intentionally not recorded here.

## Commissioning checklist

| Area                                        | Status                       | Evidence or blocker                                                                                                                                                                                                                          |
| ------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Production database installation            | Complete                     | 245/245; readiness and targeted security checks passed                                                                                                                                                                                       |
| Database release record                     | In progress                  | Content manifest recorded; final Git release SHA and CI link pending                                                                                                                                                                         |
| Release branch acceptance and promotion     | In progress                  | Production database release source is `176592a646fcd530ecea934a57df0d6e34c9d24c`. Latest candidate `ed7b45e538b360c7986199a57cf3b5b92b1f85f4` is in draft PR #3. Run 51639822101 failed on an invalid PostgREST test read; 51647840167 then found one remaining obsolete helper reference at lint. Both test-only defects are corrected with no privilege changes. Latest PR CI [51648306180](https://github.com/Avyl-Corp-pty-LTD/remote-shop-control-system/actions/runs/51648306180) is active. |
| Supabase catalog-cache warning              | Resolved                     | Current `supabase migration list --linked` matched all 245 local/remote versions; linked `db push --dry-run` returned `upToDate: true`, with no migrations pending                                                                           |
| Frontend production build                   | Complete                     | `pnpm build` passed; Vite generated the production bundle and PWA service worker                                                                                                                                                             |
| Vault identity keys                         | Present; recovery custody pending | Both named secrets exist in production Vault. Read-only format checks passed (`64` lowercase hex characters; values were not returned or logged). Custodians and sealed recovery copies still need to be recorded. |
| Backup and restore readiness                | Candidate identified; not operational | Free-plan backup runbook is [here](luna-production-backup-recovery.md). R2 is explicitly not authorized. GitHub Actions artifacts in the existing public repo are a $0 candidate only with client authorization for encrypted artifact transfer; the Free organization has a shared 500 MB artifact allowance. Credentials, custody, alerts and isolated restore remain outstanding. |
| Cloudflare Pages and custom domain          | Prepared; not deployed       | Authenticated account inspection confirms project `b3qco-luna` is linked to the intended repository and `main`; production deployments are disabled, previews are disabled, no deployment/domain is present, and no explicit `app` DNS record exists. |
| Auth email, redirects, and DNS mail records | Delivery passed; temporary user removed | Existing Resend SMTP configuration and one controlled invite delivery to `sq.avylcorp@gmail.com` are verified. The single unconfirmed, never-used invite with no LUNA membership was removed; a follow-up query found zero matching Auth users. No first Owner is authorized. Existing Resend DNS records were verified; `_dmarc` remains delegated at the zone apex and monitor-only DMARC is configured under `notify`. |
| Authentication and PWA smoke test           | Pending                      | Requires accepted release deployment, custom-domain attachment and HTTPS. No Owner or business account has been created. |
| Storage and full recovery test              | Pending                      | Storage object bytes have not been exported; the production Storage inventory was previously empty. A non-production restore drill remains required before the RPO/RTO targets can be claimed. |
| First Owner and client onboarding           | Pending client authorization | Do not bootstrap an Owner or enable real trading before client identity and final commercial approval                                                                                                                                        |
| Final commercial go-live                    | Pending                      | CEO approval required after acceptance checks and recovery readiness                                                                                                                                                                         |

## Release identity

- Candidate branch: `feature/luna-v1-production-readiness`.
- Production database release source SHA: `176592a646fcd530ecea934a57df0d6e34c9d24c`.
- Latest pushed candidate SHA: `ed7b45e538b360c7986199a57cf3b5b92b1f85f4` (`feature/luna-v1-production-readiness`, draft PR #3; test-only cash custody handover verification correction; no migration or application files changed).
- Production migration manifest: recorded above.
- **Email test:** passed at `sq.avylcorp@gmail.com`; the temporary unconfirmed invite was removed after verifying it had never signed in and had no membership. A follow-up query confirmed no Auth row remains.
- **Backup storage decision:** R2 is not authorized. Candidate: encrypted GitHub Actions artifacts with eight-day retention on the existing public repository; all readers can fetch artifacts, so encryption must happen before upload. Client authorization for this transfer, Actions quota measurement, credentials and recovery custody are still required. No backup data has been uploaded.
- CI run: [51639822101](https://github.com/Avyl-Corp-pty-LTD/remote-shop-control-system/actions/runs/51639822101). Pages deployment, restore drill and final commercial acceptance remain pending.
