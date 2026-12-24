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
| Release branch acceptance and promotion     | In progress                  | Production database release source is `176592a646fcd530ecea934a57df0d6e34c9d24c`. Follow-up test/docs commit `decf093` is pushed to draft PR #3; the focused suite passed on a fresh guarded 245/245 replay, and current full CI is running. |
| Supabase catalog-cache warning              | Resolved                     | Current `supabase migration list --linked` matched all 245 local/remote versions; linked `db push --dry-run` returned `upToDate: true`, with no migrations pending                                                                           |
| Frontend production build                   | Complete                     | `pnpm build` passed; Vite generated the production bundle and PWA service worker                                                                                                                                                             |
| Vault identity keys                         | Blocked                      | Production Vault has no `identity_enc_v1` or `identity_blind_v1`; client-controlled recovery custody must be established before initialization                                                                                               |
| Backup and restore readiness                | Blocked                      | Project is on Free; paid backup posture and a restore drill are not established. Do not upgrade or create a billable project without client approval                                                                                         |
| Cloudflare Pages and custom domain          | Blocked                      | `app.b3qco.co.za` resolves to Cloudflare A records, but HTTPS timed out from this workstation and Pages project/domain configuration cannot be inspected without Cloudflare dashboard access                                                 |
| Auth email, redirects, and DNS mail records | Blocked                      | SMTP provider/sender and verified SPF/DKIM/DMARC records remain outstanding. Last successful DNS check returned no MX, root SPF TXT, or `_dmarc` TXT; the latest workstation DNS query timed out.                                            |
| Authentication and PWA smoke test           | Pending                      | Requires a deployed Pages build and active custom-domain TLS                                                                                                                                                                                 |
| Storage and full recovery test              | Pending                      | Database backup alone does not cover Storage bytes, Edge Function source/settings, or Vault recovery                                                                                                                                         |
| First Owner and client onboarding           | Pending client authorization | Do not bootstrap an Owner or enable real trading before client identity and final commercial approval                                                                                                                                        |
| Final commercial go-live                    | Pending                      | CEO approval required after acceptance checks and recovery readiness                                                                                                                                                                         |

## Release identity

- Candidate branch: `feature/luna-v1-production-readiness`.
- Production database release source SHA: `176592a646fcd530ecea934a57df0d6e34c9d24c`.
- Follow-up test and commissioning documentation commit: `decf093596235bcbdaac93440c84b4659b1b14c3` (`feature/luna-v1-production-readiness`, draft PR #3; no migration or application files changed).
- Production migration manifest: recorded above.
- CI, PR, Pages build, restore drill, and commercial acceptance links: to be added as each is completed.
