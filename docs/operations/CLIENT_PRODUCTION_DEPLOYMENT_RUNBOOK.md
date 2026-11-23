# LUNA — Client Production Deployment Readiness Audit and Runbook

**Status:** audit only. Nothing described here has been executed. No production project, credential, domain or client infrastructure was touched.
**Audit date:** 2026-11-22. **Audited commit:** `origin/main` `ad52d21` (includes the feature chain); see §0.

> Every command below is grounded in a script or document in this repository. Where a fact lives in the Supabase dashboard or a hosting account and cannot be read from the repo, it is marked **VERIFY IN ACCOUNT**.

---

## 0. Integration status (do not assume a branch is deployed)

| Item                         | State on 2026-11-22                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `origin/main`                | `ad52d21` after the integration merge (previously `cf4365f`, 242 migrations).                                                                                                                                                                                                                                                                                                |
| Feature chain                | `luna-system-screens` → `luna-owner-cash-movements` → `luna-worker-refund-experience` → `luna-owner-overview-redesign`: **now merged into `main`**.                                                                                                                                                                                                                          |
| Migration only on that chain | `20261124100000_luna_refund_return_window_options.sql` (refund return window 3/7/10). `main` + chain = **243** migrations at `ad52d21`; the Worker blind-count snapshot fix adds `20261124120000_luna_worker_snapshot_during_blind_count.sql` (below), and the Worker Undo closing change adds `20261125100000_luna_worker_undo_closing.sql`, so the current tip is **245**. |
| Merge into `main`            | **Done:** merge commit `ad52d21` pushed to `origin/main` on 2026-11-22 (243 migrations). The 2026-11-22 audit was written before that push; every other row of this table must be re-checked at release time.                                                                                                                                                                |
| Hosted Supabase for LUNA     | **None.** `docs/operations/SUPABASE_ENVIRONMENTS.md` records no RCSS hosted project; the canonical chain has **never been applied to a hosted project**.                                                                                                                                                                                                                     |
| Deployed web app             | None. The repository has no hosting configuration file (no `vercel.json`, `netlify.toml`, `_redirects`, `_headers`, `wrangler.toml`).                                                                                                                                                                                                                                        |

> **CI and `origin/main` facts** in this document (red since 2026-10-29, suite 10 of 53, commit hashes) are account/CI evidence read at audit time; the repository's workflow definition does not establish run history. Re-read them (`gh run list`) at release.

Release rule: the release commit must be an annotated tag on a commit that is in `origin/main`, whose CI is green (see blocker B1).

---

## 1. Blockers before genuine financial transactions

| ID      | Blocker                                                                                                                                                                                                                                                                                                                        | Why it matters                                                                                                           | Resolution                                                                                                                                                                                                             |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **B1**  | **CI has not been green on `main` since 2026-10-29.** The last runs fail at _integration suite 10 of 53_ (`sale-correction-api`), so suites 11–53 (refund lifecycle, credit, stock, cash, owner readers…) have no passing CI record. pgTAP, conservation and unit/typecheck/lint/build steps do pass.                          | These suites are the API-level financial and authorization proof.                                                        | Fix the suite-10 fixture (the refund fixtures used a 30-day window, now invalid; changed to 10 on the feature chain), then require a full green 53/53 run on the release commit. Do not launch on "it passed locally". |
| **B2**  | **Migrations have never run on hosted Supabase.** Several are pinned to platform internals: PostgreSQL 17 major, `pg_net` exactly `0.20.4` in schema `extensions` (migration `20261102160000`), exact function-definition hashes, and finite role timeouts. A different hosted `pg_net` build or version makes the chain fail. | A mid-chain failure on a client project is a rebuild, not a patch.                                                       | Rehearse the entire chain on a **throwaway hosted project of the same plan/region** first (§6, Stage 2). Only then touch the client project.                                                                           |
| **B3**  | **Role timeouts are not in migrations.** `authenticator`, `authenticated`, `service_role` need `statement_timeout = 8s` and `authenticator` `lock_timeout = 8s`; migration `20261107010000` and the first-shop step assert them.                                                                                               | First Owner "create shop" fails otherwise.                                                                               | Apply the four `ALTER ROLE` statements before migrating (§6 Stage 3). `luna_deployment_readiness_v1()` must report `ready: true`.                                                                                      |
| **B4**  | **Customer-identity encryption keys exist only in local `seed.sql`.** Vault secrets `identity_enc_v1` and `identity_blind_v1` are required for customer registration; `seed.sql` must not run in production.                                                                                                                   | Without them customer registration fails; **if the keys are lost, stored customer identities cannot be decrypted.**      | Create both secrets once in production, store an offline sealed copy under client + AVYL custody (§6 Stage 3, §9).                                                                                                     |
| **B5**  | **Branding in the installable app is still the old name.** Manifest `name`: "AVYL Remote Shop Control", `short_name`: "Shop Control", theme `#173b35`. Page title is "LUNA".                                                                                                                                                   | The client's staff install this to their home screen.                                                                    | Set the manifest to the agreed client-facing name/theme in `apps/web/vite.config.ts` and rebuild.                                                                                                                      |
| **B6**  | **No hosting/security-header configuration exists.** `index.html` has inline `<style>`/`<script>`; a CSP must allow them: prefer script **hashes** or externalising the inline script; `'unsafe-inline'` for scripts is a baseline fallback that weakens the CSP and must be recorded as an accepted risk.                     | Wrong cache headers on `sw.js`/`index.html` strand clients on old code (financial UI).                                   | Use the header set in §5.                                                                                                                                                                                              |
| **B7**  | **Backups.** Supabase Free has **no automatic backups and no PITR** (supabase.com/pricing, checked 2026-11-22).                                                                                                                                                                                                                | A financial ledger with no backup is not acceptable.                                                                     | Pro plan minimum for any real money (§11, §16).                                                                                                                                                                        |
| **B8**  | **Open security items.** `SEC-14` (historical `Refund -22` discrepancy on the old working DB) is recorded as open/deferred; a signed-off security review of the final integrated chain does not exist in the repo.                                                                                                             | Not a blocker for a _clean_ project (the discrepancy lives in the old dev database), but the review is a go/no-go input. | Independent review of RLS/grants on the hosted rehearsal project (§9) and record sign-off.                                                                                                                             |
| **B9**  | **Costing contract approval is a manual AVYL step.** Costing (gross profit) cannot activate until a row exists in `private.inventory_costing_release_approvals` for `luna.wac.bounded.v1`.                                                                                                                                     | Without it the Owner's _Activate costing_ is refused; gross profit stays unavailable (the shop still trades).            | Decide per client; if costing is in scope run the approval insert from a maintenance session (§6 Stage 6) and record the reference.                                                                                    |
| **B10** | **Stub-based UI verification only for the Overview** and several branch UIs; Owner Overview was not run against a live Owner login.                                                                                                                                                                                            | UI-only risk.                                                                                                            | Covered by the launch acceptance test (§13) on the rehearsal project.                                                                                                                                                  |

Items B1–B4 and B7 **must** be closed before any real sale is recorded.

---

## 2. Build, output and hosting configuration (items 1, 2, 5)

- Node `>=24 <25`, pnpm `11.21.0` (`package.json` `packageManager`/`engines`).
- Install: `pnpm install --frozen-lockfile`
- Build: `pnpm build` (= `pnpm --filter @avyl/web build` = `tsc --noEmit -p tsconfig.json && vite build`).
- **Output directory: `apps/web/dist`** (2.6 MB; 103 hashed assets). Verified by building on the integration worktree.
- `VITE_AVYL_E2E` must be **unset** for production. When `true` the build writes `dist-e2e` and ships the E2E bridge (`window.__avylE2E`) — never deploy that artifact.
- Build-time (browser) variables are baked into the bundle; changing them needs a rebuild.

### PWA / service worker (vite-plugin-pwa 1.1.0)

- `registerType: 'prompt'`, `skipWaiting: false`, `clientsClaim: false`: a new version installs in the background and the in-app **UpdatePrompt** asks the user to reload. Staff are never force-reloaded mid-sale. Do not change this.
- `navigateFallback: '/index.html'`, a `NavigationRoute` with **no denylist**: every navigation (including `/auth/callback`, `/owner/...`, `/worker/...`) is served `index.html` from the precache. Hosting must also rewrite all non-file paths to `/index.html` for first loads and hard refreshes (deep links).
- Precache: `**/*.{js,css,html,png,svg,webp,woff2}`, cache prefix `avyl-shop-shell-v1`, `cleanupOutdatedCaches: false`. No runtime API caching: **all Supabase calls go to the network**; offline work is queued in IndexedDB (Dexie), not in the service worker.
- Required headers (item B6):

| Path                                                                                | `Cache-Control`                                                                      |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `/sw.js`, `/workbox-*.js`, `/registerSW.js`, `/index.html`, `/manifest.webmanifest` | `no-cache` (revalidate every time). `sw.js` must **never** be `immutable`.           |
| `/assets/*` (content-hashed)                                                        | `public, max-age=31536000, immutable`                                                |
| `/sw.js`                                                                            | also `Service-Worker-Allowed: /` only if hosted under a subpath (not needed at root) |

Also set: `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera/microphone/geolocation off), `frame-ancestors 'none'`. Baseline CSP: `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https://<project-ref>.supabase.co wss://<project-ref>.supabase.co; manifest-src 'self'; worker-src 'self'; base-uri 'self'; form-action 'self'`. Tighten the inline allowances with hashes if desired; test the offline start-up after any CSP change.

---

## 3. Recommended hosting architecture and DNS (items 4, 15)

- **Web app:** one static host with edge CDN, HTTPS and rewrite + header support (Cloudflare Pages, Netlify or Vercel all fit). Recommend a **client-owned** account with AVYL as invited admin (§17). Build in CI, deploy the `apps/web/dist` artifact; no server runtime is needed.
- **Backend:** a Supabase project owned by the client's organization (AVYL as admin member), Pro plan, region closest to the client (South Africa → `eu-west-1`/`eu-central-1` are the nearest published Supabase regions; confirm at project creation).
- **Domains (recommended split):**
  - `luna.<client-domain>` → static host (the app origin; this exact origin goes in `LUNA_ALLOWED_ORIGIN` and Auth redirect URLs).
  - Optional later: `api.luna.<client-domain>` → Supabase **custom domain** (paid add-on) so browsers never see `*.supabase.co`. Not required for launch; if added later, every `VITE_SUPABASE_URL`, redirect URL and CSP `connect-src` must change together (rebuild).
- **DNS steps (final domain, item 15):**
  1. Client adds the host's verification record (TXT/CNAME) in their DNS zone.
  2. Add `CNAME luna → <host-provided target>` (or A/AAAA as instructed). Keep TTL 300 s during cutover.
  3. Wait for host-issued TLS; confirm `https://luna.<client-domain>/` loads and `/owner` deep-links (hard refresh) return the app, not 404.
  4. In Supabase Auth set **Site URL** = `https://luna.<client-domain>` and add `https://luna.<client-domain>/auth/callback` to _Redirect URLs_ (exact, no wildcards).
  5. Set Edge Function secret `LUNA_ALLOWED_ORIGIN=https://luna.<client-domain>`.
  6. Verify the origin restriction by hand (no check script exists in the repository): from a browser console on `https://luna.<client-domain>` the `owner-bootstrap` call succeeds, and the same call with `curl -H 'Origin: https://evil.example'` is refused. Record both results.
  7. Email deliverability: SPF + DKIM (+ DMARC) for the sender domain used by Auth SMTP (§8).

---

## 4. Environment variables (item 3)

**Browser-safe (build-time, public by design):**

| Variable                 | Value                                                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `VITE_SUPABASE_URL`      | `https://<project-ref>.supabase.co`                                                                                 |
| `VITE_SUPABASE_ANON_KEY` | the project's **anon (publishable)** key. Safe in the browser _only because_ RLS/grants are the authority — see §9. |

These are the **only** `import.meta.env` values the app reads (plus the E2E flag, which must stay off).

**Secrets (never in the web bundle, never in Git):**

| Secret                                                     | Where it lives                                                                                       | Used by                                                                                                                                                                                                                                   |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SUPABASE_SERVICE_ROLE_KEY`                                | Supabase Edge Function secret store only                                                             | `owner-bootstrap`, `deliver-worker-invitation`, `finalize-evidence`                                                                                                                                                                       |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`                        | Edge Function secrets (auto-provided on hosted Supabase; set explicitly for the origin-check script) | Edge Functions                                                                                                                                                                                                                            |
| `LUNA_ALLOWED_ORIGIN`                                      | Edge Function secret (not secret in value, but configuration)                                        | `owner-bootstrap` (**one exact origin per function deployment**: the function parses a single URL and compares one origin; a comma-separated list is not supported — rehearsal and production are separate projects with their own value) |
| Database password / direct connection string               | Password vault, maintenance operators only                                                           | `supabase migration up --db-url`, backups                                                                                                                                                                                                 |
| SMTP credentials                                           | Supabase Auth SMTP settings                                                                          | invitations, sign-in links                                                                                                                                                                                                                |
| Identity vault keys `identity_enc_v1`, `identity_blind_v1` | Supabase Vault (+ sealed offline copy)                                                               | customer registration                                                                                                                                                                                                                     |
| Hosting/DNS/Supabase account credentials                   | Client + AVYL password manager                                                                       | administration                                                                                                                                                                                                                            |

Obsolete: `LUNA_FIRST_OWNER_BOOTSTRAP_TOKEN` and `LUNA_FIRST_OWNER_BOOTSTRAP_EXPIRES_AT` — remove if present.
`service_role` must never appear in a `VITE_*` variable. Before release, search the built bundle for the **actual service-role key value** (and the database password), not for the word `service_role` — an encoded key would not match the word: `grep -RF "$SERVICE_ROLE_KEY" apps/web/dist` (key read from the password manager into the shell, never typed inline) must be empty, and the build job must be shown never to receive that variable.

---

## 5. Supabase configuration (items 6, 8)

- PostgreSQL **17** (the migrations assert major 17).
- Auth (`supabase/config.toml` is local-only; mirror these in the dashboard): public sign-ups **disabled**; email provider on, **custom SMTP** required (built-in sender allows only a few emails/hour); OTP expiry 3600 s; minimum resend interval 60 s; minimum password length 10; JWT expiry 3600 s; `site_url`/redirect as in §3; invitation template = `supabase/templates/confirm-account.html` (subject "Confirm your email for LUNA"), magic-link template = `supabase/templates/sign-in-link.html` (subject "Your LUNA sign-in link"). SMS/external providers/MFA off.
- Edge Functions (Deno): `supabase functions deploy owner-bootstrap --no-verify-jwt`, `deliver-worker-invitation`, `finalize-evidence` (JWT verification **on** for the latter two). Secrets as §4.
- Storage: no buckets are used by the application (`[storage]` is enabled only so platform schema jobs run). No storage rules to configure.
- Realtime: one bounded invalidation signal (`shop_session_visibility_signals`); business truth stays in RPC reads. Hosted verification of publication membership and authorization is a **recorded pre-launch gate** in `SUPABASE_ENVIRONMENTS.md` — run it (§13, test R).
- Extensions the chain needs: `pgcrypto`, `pgtap` (migration `20261005000000`; pgTAP may be dropped from production after verification only if no later migration depends on it — keep until the rehearsal confirms), `pg_net 0.20.4`, Vault.

### Migration chain (item 6)

- **245 files** in `supabase/migrations/` at the current tip (243 at `ad52d21`), from `20261005000000_enable_pgtap.sql` to `20261125100000_luna_worker_undo_closing.sql`. Lexical = chronological order is the only supported order.
- Hard predecessor checks (will raise if the ledger is wrong): `20261107010000` requires the exact ledger head `20261106220000` before applying; `20261102160000/170000` require the reviewed `pg_net` shape; capability manifests (`assert_*capabilities`) pin function bodies.
- **Never** copy another project's migration metadata, `repair` history, or hand-insert ledger rows (`SUPABASE_ENVIRONMENTS.md`, CEO preview memory).
- Apply with the pinned CLI (`pnpm exec supabase`, 2.114.0 in this repo): `pnpm exec supabase migration up --include-all` against a **linked** project with the password in `SUPABASE_DB_PASSWORD` (see Stage 4). The `--db-url` form was used only on the local CEO preview stack; do not put a hosted password in `--db-url`. `--include-all` is required when the ledger head is ahead of any missing version.
- **Outstanding / unmerged migrations at audit time:** `20261124100000` (return window) and `20261124120000` (Worker snapshot during a blind count: during a blind stock count `worker_sync_snapshot_v2` returns the Worker snapshot with empty stock fields instead of failing, so the Worker is not locked out; no Expected quantity is disclosed; Owners unchanged; pgTAP 564) and `20261125100000` (Worker **Undo closing**: `worker_undo_closing_v1` / `worker_closing_status_v1` reuse the existing guarded closing → active transition for a Worker or Owner, only while the live attempt has no stock count, cash count, non-cancelled custody request or bank deposit, and no unresolved operation; a closed session is never reopened; pgTAP 565). It tightens the policy setter (3/7/10, NULL rejected), moves the voluntary-window rule to the sale's `recorded_at` in `Africa/Johannesburg` calendar days, exempts statutory reasons, and adds `worker_refund_return_window_v1`. It does not rewrite old policy rows. **Financial/security content:** refund policy only; reviewed by Codex (no findings) and tested (pgTAP 498, 99/99).
- Seed data: **do not run `supabase/seed.sql`** (demo shop + local vault keys). Seed is `[db.seed]`-driven locally only; `supabase migration up` does not run it.

### Version prerequisites

PostgreSQL 17.x; Supabase CLI 2.114.0 (`pnpm exec`); Node 24; pnpm 11.21.0; `supabase/postgres` image tag used for all disposable proofs: 17.11.0.003 (hosted minor versions may differ — rehearse, B2).

---

## 6. Staged deployment runbook (items 12, 14, 15)

All stages: use a change ticket; two people (executor + reviewer); no stage starts until the previous one's exit check is recorded.

### Stage 0 — Freeze and release candidate

1. Confirm integration: `git fetch origin && git log --oneline origin/main -5`; the chain (§0) must be in `origin/main`.
2. CI green on the release commit **including all 53 integration suites** (B1): `gh run list --branch main --limit 3`.
3. Tag: `git tag -a luna-prod-<yyyymmdd>-1 <sha> -m "client launch candidate" && git push origin luna-prod-<yyyymmdd>-1`.
4. Build an artifact from the tag: `pnpm install --frozen-lockfile && VITE_SUPABASE_URL=... VITE_SUPABASE_ANON_KEY=... pnpm build`; store `apps/web/dist` + SHA-256 manifest.

### Stage 1 — Accounts and ownership (item 17)

Client organization owns: Supabase org/project, hosting account, DNS zone, SMTP/email domain. AVYL is invited as admin with named individuals. Record owners, break-glass holder and 2FA on every account in the handover sheet (§17).

### Stage 2 — Hosted rehearsal project (item B2)

Create a throwaway Supabase project (same region/plan as production). Run Stages 3–6 there with fake data, then the full acceptance test (§13). Capture: `select version();`, `select extversion from pg_extension where extname='pg_net';`, the `luna_deployment_readiness_v1()` output, and the migration ledger count (245). Keep it until launch; then delete.

### Stage 3 — Production project preparation (before any migration)

Run in the SQL editor as `postgres`:

```sql
alter role authenticator set statement_timeout='8s';
alter role authenticator set lock_timeout='8s';
alter role authenticated set statement_timeout='8s';
alter role service_role set statement_timeout='8s';
```

Create the identity vault keys **once**. Generate each value **outside** the database so it can be sealed offline _before_ it is stored (a key generated inside SQL cannot be read back to seal):

```bash
# on an operator machine, not in shared logs; seal each value offline (two custodians) first
openssl rand -hex 32   # identity_enc_v1
openssl rand -hex 32   # identity_blind_v1
```

Then, in the SQL editor, paste each sealed value (from the password manager) once:

```sql
select vault.create_secret('<identity_enc_v1 value>','identity_enc_v1','Customer identity encryption key');
select vault.create_secret('<identity_blind_v1 value>','identity_blind_v1','Customer identity blind-index key');
```

Verify by name only (never select the value): `select name from vault.secrets where name in ('identity_enc_v1','identity_blind_v1');` must return **2 rows**. `luna_deployment_readiness_v1()` does **not** check these secrets, so this verification is a separate **launch-gate item** (§9) and must also pass on the rehearsal project with the rehearsal's own keys.
Record the `pg_net` version in `extensions` (B2). `0.20.4` is the rehearsed baseline; the migrations pin the object definitions, not an explicit `extversion`, so a different version is not proven to fail — it is **unrehearsed**. If it differs, stop, rehearse that version and escalate to AVYL engineering before migrating.

### Stage 4 — Migrate

1. Verify target identity: full project ref, project name, organization, region, "empty / no application schema" (`SUPABASE_ENVIRONMENTS.md` deployment controls).
2. Backup point (Pro): trigger a manual backup / note PITR timestamp.
3. Apply with a credential-safe invocation: never put the password in a command-line argument (it lands in shell history and process listings). Link the project and pass the password through the environment: `pnpm exec supabase link --project-ref <ref>`, then `read -rs SUPABASE_DB_PASSWORD && export SUPABASE_DB_PASSWORD` (typed or pasted from the password manager) and `pnpm exec supabase migration up --linked --include-all`. This exact hosted invocation has **not** been proven with the pinned CLI (the repo's operations registry records that no hosted project exists and the CLI path is unproven); it is therefore a **mandatory step of the hosted rehearsal (Stage 2)**, and production is not migrated until the full 245-migration chain has succeeded once on the rehearsal project with this same command.
4. Verify: `select count(*), max(version) from supabase_migrations.schema_migrations;` → `245 | 20261125100000` (re-read the count and head from the tag you deploy).
5. Readiness: `select public.luna_deployment_readiness_v1();` (service role) → `"ready": true` with all four checks `ok`.
6. Regenerate and diff types: `pnpm supabase:types:check` equivalent against the rehearsal project; `apps/web/src/data/remote/database.types.ts` must match.

### Stage 5 — Edge Functions, Auth, email

`supabase functions deploy owner-bootstrap --no-verify-jwt --project-ref <ref>`; deploy the other two with JWT on; set secrets (§4); configure Auth + SMTP + templates (§5); run the origin check script (§3 step 6).

### Stage 6 — Costing gate (only if in scope for this client)

From a maintenance session (not service_role, not an Owner): insert the global approval for `luna.wac.bounded.v1` into `private.inventory_costing_release_approvals(calculation_contract_version, approval_reference, approved_by)` with the signed approval reference. Record it in the change ticket. Do nothing else; the Owner then activates costing in the app.

### Stage 7 — Deploy the web app

Upload the Stage-0 artifact, apply the headers (§2), attach the domain and TLS (§3), verify `https://luna.<client-domain>/`, a hard refresh on `/owner`, `/worker`, `/auth/callback`, and that `sw.js` returns `Cache-Control: no-cache`.

### Stage 8 — First Owner (no test data)

Confirm the Owner's email over a verified channel, then in the SQL editor:

```sql
select private.luna_authorize_first_owner_v1('owner@client.example', interval '72 hours');
```

The result includes `readiness`; it must be ready. The Owner opens the site, creates the account with that exact email, verifies by emailed code/link, sets a password, and the shop is created by `luna_create_first_owner_shop_v1` (new-shop closing regime activates automatically). **No SQL inserts of shops, products, stock or cash.** The Owner then enters real data through the app: Catalogue → opening stock (Stock) → opening cash (**Cash → Movements**; the Overview no longer hosts the form) → Workers (Settings → Workers). **Stop here. Do not open the first trading session and do not make a sale.** Opening the first session is the go-live act and belongs to Stage 9 after sign-off. The application has no technical production trading gate, so this is a procedural control: the change ticket records who is allowed to authorise the first session, and nobody else does.

### Stage 9 — Launch gate, sign-off, then go live

All of the following are **prerequisites to the first sale** and are recorded in the change ticket: (1) the full acceptance test (§13) passed on the rehearsal project; (2) the production security probes of §9 passed against **production** (anon refused, wrong-shop and Owner-RPC probes using a throw-away _rehearsal_ shop where data is needed, bundle secret scan); (3) the vault-key names verified on production (Stage 3) and the sealed copies confirmed; (4) the backup/restore drill recorded (§11); (5) independent reviewer sign-off; (6) the client's named authoriser gives explicit written go-live approval. Only then does the Owner open the first shop session with the client present.

### Rollback / safe release procedure (item 14)

- **Web app:** keep the previous deployment; roll back by re-promoting it. The service worker updates only when the user accepts the prompt (`registerType: 'prompt'`, `clientsClaim` off), so at any time some installed devices run an **older** build, and the database is forward-only. Do **not** assume old clients keep working: they do only if the migration was backward-compatible. Therefore every post-launch migration must either (a) be backward-compatible with the previous app build for a stated window, or (b) be preceded by a tested minimum-client-version gate plus an update/drain procedure (every device confirmed on the new build, no unsynced work, before the incompatible change). A bad web release is stopped by rolling the host back _and_ shipping a corrected build. Never delete `sw.js` or serve it from long-lived cache.
- **Database:** migrations are forward-only and several are irreversible by design (costing activation, ledgers). There is no "down" migration. Recovery = restore from backup/PITR to a new project and re-point (§11). Therefore migrate **only after** the rehearsal passed, **never** during trading hours, and never with Workers mid-sale.
- **Edge Functions/Auth config:** redeploy the previous function version; Auth settings are reversible in the dashboard (record the old values first).
- Any production schema change after launch: new migration → rehearsal project → client approval → maintenance window (no active session) → backup point → apply → readiness check.

---

## 7. First real shop without test data (item 12)

Production never runs `seed.sql`; the database starts with zero shops. The only creation path is the approved-email first-Owner flow above (public sign-up disabled, one approved address, database-enforced abuse limits). Before declaring "clean": `select count(*) from public.shops;` → exactly 1 after the Owner finishes; `select count(*) from public.sales;` → 0 before the first real sale. Any acceptance-test transactions must run on the **rehearsal** project, not in the client's shop. If a smoke test on production is unavoidable, use a separate, clearly named test shop approved by the client — not available in this release because the first-Owner flow admits a single shop per deployment.

## 8. Runtime dependencies (item 8)

Supabase Auth (+custom SMTP, templates, redirect list), PostgREST RPC surface, Edge Functions (3), Vault, `pg_net`, Realtime (one signal), no Storage buckets, no third-party APIs from the browser. Offline queue = IndexedDB (Dexie) per device; no service-worker data caching.

## 9. RLS, grants, authorization and security status (item 9)

Evidence in repo (all run on disposable PG 17 stacks, **not yet on a hosted project**):

- pgTAP suites, e.g. `453_sprint_13_3_effective_privilege_boundary`, `210_worker_raw_read_privacy`, `00_identity`, conservation manifest (142 tables), capability assertions; CI pgTAP step is green.
- API-level matrices (Owner / Worker / revoked / wrong-shop / anon) for every reader family — **53 suites, 9 of 53 seen green on main's latest CI** (B1).
- `SECURITY DEFINER` readers/writers use fixed empty `search_path`; private schema functions are revoked from `public/anon/authenticated/service_role`; service role only inside Edge Functions.
- Known limits: PostgreSQL superuser/maintenance access can bypass application authentication; keep maintenance credentials with named operators. `SEC-14` is open on the retired working DB only.

**Launch gate:** on the rehearsal project run (a) `select * from pg_policies where schemaname='public'` and confirm RLS enabled on every `public` table (`select relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and relkind='r' and not relrowsecurity;` → expected empty or documented), (b) an `anon` key probe: every table/RPC refused, (c) Owner A cannot read Shop B (create a second throw-away shop **on the rehearsal project only**), (d) Worker cannot call Owner RPCs, (e) `service_role` key absent from the bundle. (f) the two Vault secret names exist (Stage 3). Record the independent reviewer's sign-off.

## 10. Production onboarding and administration (item 10)

Owner: first-Owner flow (§6 Stage 8). Workers: Owner → Settings → Workers sends a Supabase invitation (`deliver-worker-invitation`); the Worker follows the link on the client domain, sets a password, accepts the pending membership; revocation is immediate for new operations, with revoked-actor reconciliation for already-saved offline work. Shop rename: Settings → Shop name. Operator tasks AVYL keeps: first-Owner approval, costing approval (if used), migrations, key custody, support access. Hand each Worker the install instructions (open the domain → "Add to Home screen").

## 11. Backup, restore, monitoring, incident recovery (item 11)

- **Backups:** Supabase **Pro** daily backups (7 days) at minimum; strongly recommend the PITR add-on for a financial ledger (supabase.com/pricing, 2026-11-22). The recovery path is the provider-supported one: **restore to a new project** from a Pro backup or PITR (supabase.com/docs/guides/platform/backups and `.../clone-project`). A restore to a new project does **not** carry everything: re-create by hand the extensions (`pg_net` version, Vault), Edge Functions and their secrets, Auth settings/SMTP/templates, Realtime settings, role timeouts (B3) and the Vault keys (B4), then re-point the app. Logical dumps (`pg_dump` / `pg_dumpall --globals-only`, PostgreSQL 17 client tools, `0700` directory, `0600` files, SHA-256 manifest, off-platform client-owned storage) are a **supplement only**: the repo's maintenance runbook procedure is written for a local Docker database and its recorded restore rehearsal failed, so it is not evidence that a hosted logical dump restores. Do not rely on any backup method until a restore with that exact method has been rehearsed and recorded.
- **Restore drill (do before launch, on the rehearsal project, using the exact method chosen above):** restore the latest backup into a new project, perform the manual reconfiguration list above, run Stage 4 verification and `luna_deployment_readiness_v1()`, and reconcile a sample of cash/sales totals against the source. Record the time taken (RTO) and data age (RPO).
- **Vault keys:** a database restore does not help if the identity keys are lost — keep the sealed offline copies (B4).
- **Monitoring:** Supabase dashboard (DB CPU/disk/connections, Auth logs, Edge Function logs); uptime check on `https://luna.<client-domain>/` and `/sw.js`; alert on disk >80%, Auth email failures, Edge Function 5xx. In-app: Owner **System** card and Operations → Workforce show device check-ins; unresolved operations surface in **Attention**. The app does **not** ship an error-reporting backend (no Sentry/etc. is configured): add one deliberately if required.
- **Incident playbook:** (1) stop new sales (Owner closes/holds the session), (2) preserve logs, (3) take a backup before any fix, (4) fix forward with a rehearsed migration, (5) never edit ledger rows by hand, (6) record in the incident log and brief the Owner. Offline devices keep queuing; they reconcile through the existing operation-resolution/attention flow.

## 12. Free project suitability (item 16)

**Recommendation: do not use a Supabase Free project for a real client, even as a pilot; create a clean Pro project.** Reasons, all grounded: (1) Free has no automatic backups or PITR and community-only support (pricing page); (2) Free projects pause after a week of inactivity — a quiet week would take the shop's backend offline while Workers still hold unsent work; (3) 500 MB database; (4) the migrations have never run on hosted infrastructure, so the project that receives them should be one whose contents can be reset — and any project that has ever received test data is not a clean financial ledger (the first-Owner flow assumes an empty database and cannot be re-run). **VERIFY IN ACCOUNT:** which plan/region the existing project is on, whether it contains any non-AVYL data, and whether its ref is one of the protected projects in `SUPABASE_ENVIRONMENTS.md` (`cdddagpaqasvsegzhiyj`, `pouvpdygatwkqyiujgpo` — **never use these**). A Free project is acceptable only for the Stage-2 rehearsal.

## 13. Launch acceptance test (item 13)

Run on the rehearsal project (full), then a reduced smoke on production with the client present using real opening data and then voiding nothing (real sales only). Pass = every row ticked and no unexplained Attention items.

| #   | Area                  | Steps                                                                                                          | Pass criterion                                                                    |
| --- | --------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| A   | Owner onboarding      | Approve email → register → verify → create shop                                                                | One shop; no sample data; readiness `ready:true`                                  |
| B   | Catalogue             | Add 3 products (physical, fixed price; digital)                                                                | Visible to Worker after sync                                                      |
| C   | Stock                 | Opening stock; Receive stock                                                                                   | Quantities exact; Owner Activity shows receipt                                    |
| D   | Cash                  | Record opening cash R0.00 and non-zero (separate shops on rehearsal)                                           | R0.00 treated as established; non-zero expected till correct                      |
| E   | Worker                | Invite → accept → sign in on phone; install PWA                                                                | Worker sees only Worker surface                                                   |
| F   | Sales                 | Open session → start trading → cash, card and credit sales                                                     | Gross, payment mix, cash expected till all reconcile; last confirmed sale updates |
| G   | Credit                | Register customer (needs vault keys), credit sale, repayment                                                   | Outstanding balance exact; credit not counted as cash                             |
| H   | Refunds               | Policy set (return window 3/7/10), Worker refund within policy, outside-window request, Owner approval, payout | Pending ≠ payout; till outflow once; window message correct                       |
| I   | Expenses/Cash         | Expense, deposit, cash count with a deliberate difference                                                      | Variance shown, needs review                                                      |
| J   | Closing               | Worker counts cash + stock and closes                                                                          | Owner sees Worker-led progress; close result consistent                           |
| K   | Offline               | Airplane mode: record sales/expense; cold start offline; reconnect                                             | Nothing lost or duplicated; statuses truthful; replay idempotent                  |
| L   | Cross-device          | Same Worker on two devices; stale update prompt                                                                | No double processing; update prompt appears, no forced reload                     |
| M   | Security              | Anon/wrong-shop/revoked-user probes (§9)                                                                       | All refused                                                                       |
| N   | PWA                   | Hard refresh on deep links, `sw.js` headers, offline shell                                                     | As §2                                                                             |
| O   | Backup                | Restore drill                                                                                                  | RTO/RPO recorded                                                                  |
| P   | Branding              | Install name/icon/theme                                                                                        | Client branding (B5)                                                              |
| Q   | Costing (if in scope) | Approval, Owner activate, sale, gross profit                                                                   | Costed vs unknown shown, never invented                                           |
| R   | Realtime              | Hosted publication/authorization check                                                                         | Only same-shop active members receive the signal                                  |

## 14. Handover (item 17)

Deliver to the client: ownership of Supabase org/project, hosting, DNS, SMTP; a named Owner administrator; two AVYL named admins; break-glass credentials in the client's vault; the sealed vault-key copies; this runbook; backup schedule and last restore-drill result; contact/escalation path; the acceptance-test record. AVYL holds the right to perform maintenance only through a ticket approved by the client.

## 15. Independent review (Codex)

Codex reviewed this runbook read-only (migrations, financial integrity, secrets, backups, offline PWA) and returned CHANGES REQUIRED with eight findings. Seven were applied: trading can no longer start before the launch gate (Stages 8–9); Vault keys are generated and sealed outside the database and verified by name; the database password no longer goes in a command-line argument (linked project + `SUPABASE_DB_PASSWORD`, proven in the hosted rehearsal); backups use the provider restore-to-new-project path with the manual reconfiguration list and a mandatory restore drill; rollback no longer claims old clients keep working; `LUNA_ALLOWED_ORIGIN` is one exact origin and the absent check script was replaced by a manual check; the bundle scan, CSP, `pg_net` and CI-evidence statements were corrected. **One finding was rejected as factually wrong:** it claimed the repo pins Supabase CLI 2.113.0, but `package.json` and `pnpm-lock.yaml` both pin 2.114.0. This runbook has **not** been re-reviewed by Codex after those edits and no hosted rehearsal has been run, so it must not be treated as proven until both are done.
