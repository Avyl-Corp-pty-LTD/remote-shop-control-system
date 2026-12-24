# LUNA V1 — CEO Production Action Sheet

**Client:** B3QCO · **Target app:** `https://app.b3qco.co.za` · **Production project:** `usglpmgtihjcdchiqusy` · **Current state:** database installed at 245/245 and three Edge Functions active. Pages, production SMTP, Vault identity keys, backup recovery, first Owner authorization, and commercial activation remain incomplete. No production business transactions have been created.

This sheet uses current dashboard labels where verified. Supabase and Cloudflare update their screens, so if a label differs, stop at the same named project and use the equivalent settings page. Never send passwords, API keys, SMTP passwords, Vault values, or recovery codes in a chat or email. Store them in the client’s password manager.

## Decisions required before commercial activation

### 1. Approve a production recovery posture

The B3QCO project is currently on Free and has no automated backup/restore readiness. Review the current plan, database backup and point-in-time recovery options in the billing dashboard before approving any spend. Database backups do not contain Storage object bytes, so evidence files need separate recovery. [Supabase plan details](https://supabase.com/pricing), [backup scope](https://supabase.com/docs/guides/platform/backups), [Free plan backup FAQ](https://supabase.com/kb/faqs/platform/free-plan-backups).

**Action:** Confirm the current plan and recovery price in the billing dashboard, then approve a plan and RPO/RTO before any paid upgrade. No plan is upgraded by this sheet. Database backups do not include Storage object bytes; Vault recovery must also be arranged.

### 2. Preserve production project access

The production reference is confirmed as `usglpmgtihjcdchiqusy`. Keep access through named client and AVYL accounts with MFA; do not share the organization owner login. The 245-migration ledger and deployed Edge Functions are recorded in `LUNA_V1_PRODUCTION_COMMISSIONING_RECORD.md`. Do not rerun migrations, apply local seeds, reset production, or change database credentials as part of commissioning.

## Remaining production dashboard setup

### Supabase production Auth and Vault settings

3. Under **Authentication → Sign In / Providers**, leave public email signup disabled. Enable email authentication and keep email confirmation on. Preserve the invitation-based first Owner flow.
4. Under **Authentication → Email → SMTP Settings** (or the current SMTP section), enable custom SMTP after the provider and sender are approved. Enter values from that provider’s secure dashboard and save credentials in the client password manager, not in Pages variables.
5. Under **Authentication → Email Templates**, use `supabase/templates/confirm-account.html` and `supabase/templates/sign-in-link.html`. Keep Supabase confirmation URL/token placeholders. Test invitation, sign-in link and password recovery after SMTP is configured.
6. Under **Edge Functions → Secrets**, verify `LUNA_ALLOWED_ORIGIN` is the exact production HTTPS origin. The three functions are already active: `owner-bootstrap` has JWT verification off with internal first-Owner authorization enforced; `deliver-worker-invitation` and `finalize-evidence` have JWT verification on. Do not redeploy them without a demonstrated operational defect.
7. The private `shop-evidence` bucket is installed with an 8 MiB limit and JPEG, PNG, PDF allowed. Do not change its privacy or policies manually.

### Cloudflare Pages project

1. Open [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create application** → **Pages** → **Connect to Git**.
2. Connect the client-owned GitHub account and select `Avyl-Corp-pty-LTD/remote-shop-control-system`. Grant access to only this repository if GitHub requests repository permissions.
3. Set project name, for example `b3qco-luna`. Set production branch to `main`.
4. In build settings leave **Root directory** blank (this means repository root). Set output directory `apps/web/dist`. Set the build command to `pnpm install --frozen-lockfile && pnpm build`.
5. In **Settings → Variables and Secrets**, add `NODE_VERSION=24`, `PNPM_VERSION=11.21.0`, and `SKIP_DEPENDENCY_INSTALL=1` for both Production and Preview environments. The last setting prevents a separate install that could ignore the lockfile; the build command runs the frozen install explicitly. Confirm the first build log reports Node 24 and pnpm 11.21.0.
6. In **Settings → Variables and Secrets → Production**, set `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `LUNA_PRODUCTION_SUPABASE_URL` to the production URL/key/URL from Supabase. Set `VITE_AVYL_E2E` to `false` or leave it unset. Public URL and publishable/anon key are embedded in the browser build by design; they are not passwords. Do not add database password, SMTP password, Vault values, Supabase secret/service-role key, or any backend credential.
7. Keep branch preview deployments disabled in **Settings → Builds & deployments → Branch control** until an isolated preview backend is explicitly authorized. Do not point a preview build at production.
8. Verify the production build uses `apps/web/dist` and contains the generated `_headers`; verify `VITE_AVYL_E2E` is unset/false and no private credential is present in build variables or bundle. Check the build on the `pages.dev` address before attaching the custom domain; no business transactions or first-Owner creation are part of this check.
9. Attach the production custom domain in **Workers & Pages → project → Custom domains → Set up a custom domain** by entering `app.b3qco.co.za`. The Pages project must be attached before its CNAME is entered. Cloudflare says an external DNS provider can point the subdomain CNAME to `<your-project>.pages.dev`. [Cloudflare build settings](https://developers.cloudflare.com/pages/configuration/build-configuration/), [Pages custom domains](https://developers.cloudflare.com/pages/configuration/custom-domains/), [Pages build image](https://developers.cloudflare.com/pages/configuration/build-image/).

**Cost/effect:** Confirm account limits before deployment. Connecting GitHub allows deployments from branch commits, so keep production deployment controls restricted. A `pages.dev` preview may be public; use no client data.

### SMTP provider and DNS authentication

1. Select a transactional email provider supported by SMTP (for example Resend, AWS SES, Postmark, SendGrid or Brevo) and create the account under client ownership. Compare cost/quotas and confirm sender-domain verification requirements before signup.
2. In that provider’s dashboard open its domain authentication/setup page, enter the chosen sender domain (prefer a dedicated auth subdomain such as `auth.b3qco.co.za`), and copy the exact SPF/DKIM records it generates.
3. Give those records to the authorized DNS editor (Namhost if its DNS service is retained, or Cloudflare only after nameserver activation). Do not guess record content. SPF should be consolidated if the domain already sends email; never publish multiple SPF TXT records. Start DMARC in monitoring mode, then tighten after all legitimate senders are confirmed.
4. Complete provider domain verification. Create a dedicated sender address with the client’s mail provider. Use the SMTP host, port, username and password supplied by the provider in Supabase Auth SMTP settings. Choose the provider’s recommended TLS mode (commonly port 587 with STARTTLS).
5. Send test invitation, Worker invitation and password-reset email to controlled addresses. Confirm the links open the right environment, pass no credentials in URLs other than the standard one-time verification token, and reach the inbox.

**Cost/effect:** provider fees vary by volume and plan. DNS changes affect sender-domain authentication only; do not change nameservers as part of SMTP setup.

### DNS and Namhost

1. Wait for the existing Namhost support ticket about Cloudflare nameserver validation. No one should change nameservers while it is unresolved.
2. If Namhost confirms delegated DNS can remain there, first attach `app.b3qco.co.za` to Cloudflare Pages. Then ask Namhost to create exactly the Pages-provided `CNAME` record for host `app`, target `<project>.pages.dev`, preserving other records. Ask whether proxying is supported; follow Cloudflare's instructions for a subdomain on external DNS.
3. If nameserver delegation is later approved, confirm the full DNS zone is present in Cloudflare before replacing nameservers with `kim.ns.cloudflare.com` and `tony.ns.cloudflare.com`. The CEO/authorized domain owner must approve and make that change.
4. Confirm Cloudflare Pages shows the custom domain active and HTTPS certificate active. Verify `https://app.b3qco.co.za`, `/owner`, `/worker`, and `/auth/callback` in a private browser window.

**Cost/effect:** DNS edits are usually included with registrar/domain service and Cloudflare Free, but may affect every service on the domain if nameservers are changed. The CNAME is narrower and affects only the `app` host.

## Operator-only secure terminal actions

Production migrations are complete. Do not link or migrate production again. After the client confirms the encrypted password manager and two recovery custodians, the assigned operator generates the two production Vault values on a trusted device, stores recovery copies in that approved manager, and creates `identity_enc_v1` and `identity_blind_v1` in project `usglpmgtihjcdchiqusy`. Verify secret names only; never print, paste into chat, or record values. Do not reuse local seed values.

Never use `supabase db reset`, `supabase db push`, remote reset, `migration repair`, migration-ledger edits, or `supabase/seed.sql` on production. Keep the database password and Vault values out of shell history, process arguments, CI logs, and chat. The CEO should not run database commands unless serving as the trained, named operator.

## First real Owner and client handover

After the approved Pages release, Auth redirects and email delivery are verified, and recovery arrangements are ready, the client supplies the intended first Owner identity. An authorized installer confirms that address with the client and approves it for a limited window through the supported first-Owner authorization function; no open public Owner registration is allowed. The Owner registers through LUNA, creates the first shop, then uses the app to add the catalogue, enter opening stock and opening cash, review the refund window, invite Workers and activate approved costing. The supported new-shop flow provisions closing regimes. Do not insert shops, products, stock, cash, sales or user rows manually.

Before first trading, the client Owner signs off opening balances and membership. Do not create synthetic production business entries. Real trading remains disabled until the client gives final commercial go-live approval.

## Acceptance record and handover checklist

Before go-live, verify production authentication and exact redirects, invite and recovery email delivery, the deployed PWA/custom domain, empty Owner bootstrap status, private Storage policies, backup/Storage/Vault recovery, release SHA and database manifest. Do not create synthetic production business transactions. Complete cash, stock, sales, offline sync and refunds through the client's real onboarding only after final approval.

For handover, record the client account owners, named AVYL members, MFA and break-glass custody, project refs/URLs, Pages build and release SHA, SMTP/DNS owners, backup schedule and restore date, support contacts, incident escalation, offline queue instructions, and credential rotation date. Never include private key/password values in the handover report.
