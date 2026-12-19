# LUNA V1 — CEO Production Action Sheet

**Client:** B3QCO · **Live app:** `https://app.b3qco.co.za` · **Current state:** no production deployment, hosted migration, Edge Function release, DNS change, plan purchase, or client transaction has been made.

This sheet uses current dashboard labels where verified. Supabase and Cloudflare update their screens, so if a label differs, stop at the same named project and use the equivalent settings page. Never send passwords, API keys, SMTP passwords, Vault values, or recovery codes in a chat or email. Store them in the client’s password manager.

## Decisions required before hosted rehearsal

### 1. Approve a paid rehearsal/production recovery posture

The B3QCO Supabase project is currently Free. Free projects have no automatic database backups and can pause after seven days of inactivity; a commercial financial ledger should not go live in that posture. Pro currently starts at US$25/month for the first project before usage/compute, includes seven days of daily database backups, and does not pause for inactivity. PITR is a separate material charge (currently about US$100/month for seven-day recovery retention). Verify the exact current amount, tax, compute and currency in the billing screen before approving. Supabase docs state database backups do not contain Storage object bytes, so evidence files need separate recovery. [Supabase plan details](https://supabase.com/pricing), [backup scope](https://supabase.com/docs/guides/platform/backups), [Free plan backup FAQ](https://supabase.com/kb/faqs/platform/free-plan-backups).

**Action:** Decide whether to authorize Pro for both the hosted rehearsal and B3QCO production and whether the proposed 24-hour RPO/one-business-day RTO is sufficient without PITR. No plan is upgraded by this sheet. Hosted rehearsal must match the production plan/region to provide representative evidence.

### 2. Approve a separate hosted rehearsal project

1. Open [Supabase Dashboard](https://supabase.com/dashboard) and sign in with the client-owned organization account.
2. Confirm the organization name and enable MFA on the account.
3. If the authorized plan decision is Pro, open **Organization → Billing** and apply the agreed payment method. Confirm the shown monthly base, compute, storage and egress limits before pressing **Upgrade**.
4. From the organization project list choose **New project**. Name it `B3QCO LUNA Rehearsal`; select the same region and plan as the intended production deployment. Create a new strong database password and save it directly into the client password manager. Do not reuse the production password.
5. Create it only after confirming the displayed plan/charges. The project reference appears in its dashboard URL and **Project Settings → General**. Record its reference in the deployment change record as **REHEARSAL**.
6. Confirm it has no client records and remains distinct from the existing B3QCO production project. Give AVYL named project access rather than sharing the owner login.

**Cost/effect:** project/plan/compute charges may apply; creation changes only the new rehearsal project. It does not affect production. Do not create it until the plan cost is approved.

### 3. Identify and safeguard the existing production project

1. Open Supabase Dashboard and select the existing B3QCO production project by organization and project name.
2. Open **Project Settings → General** and copy the project reference into the secure handover record, labelled **PRODUCTION — DO NOT USE FOR REHEARSAL**.
3. In **Project Settings → API**, locate the Project URL and the publishable key (or legacy anon key). These two values are intended for the public browser build; store their locations in the handover record. Never copy the `service_role`/secret key into Cloudflare Pages.
4. Confirm the database password is in the client password manager. If unknown, use the dashboard’s database password reset flow and store the replacement securely; resetting can interrupt direct DB clients, so schedule it and notify operators.
5. Do not run migrations, paste SQL, link the repository, deploy functions, or change Auth settings in production until the rehearsal passes and you receive a specific written release authorization.

**Cost/effect:** inspection is free and read-only. Password reset, if needed, changes the credential and may affect direct database connections; it does not modify business rows.

## CEO dashboard setup after rehearsal approval

### Supabase rehearsal project configuration

1. Select **B3QCO LUNA Rehearsal** and confirm its project reference ends in the value recorded as REHEARSAL.
2. Open **Project Settings → API**. Record the Project URL and publishable/anon key in the local protected deployment worksheet. Those are the values later entered as `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` for rehearsal only.
3. Under **Authentication → URL Configuration**, set the Site URL to `https://app.b3qco.co.za` for final production acceptance; for rehearsal use the authorized rehearsal app URL (or temporary Pages preview URL). Add only that exact `/auth/callback` URL to Redirect URLs.
4. Under **Authentication → Sign In / Providers**, leave public email signup disabled. Enable email authentication and keep email confirmation on. Preserve the repository’s invitation-based first Owner flow.
5. Under **Authentication → Email → SMTP Settings** (or the current SMTP section), enable custom SMTP after the provider is approved. Enter the provider’s host, TLS port, username, password, sender address and sender name from that provider’s secure dashboard. Save the password in the client password manager, not in the Pages variables.
6. Under **Authentication → Email Templates**, update the invitation and magic-link templates using `supabase/templates/confirm-account.html` and `supabase/templates/sign-in-link.html`. Keep Supabase confirmation URL/token placeholders. Send rehearsal emails and test both link and code paths plus password recovery.
7. Under **Edge Functions → Secrets**, set `LUNA_ALLOWED_ORIGIN` to the exact HTTPS URL for the environment being deployed. Supabase supplies its own runtime URL and API credentials. Never enter service-role keys in Pages. Deploy the three functions only when the engineering release step is explicitly authorized: `owner-bootstrap` JWT verification off (internal first-owner authorization stays enforced), `deliver-worker-invitation` on, and `finalize-evidence` on.
8. After migrations, confirm the private `shop-evidence` bucket exists with 8 MiB limit and JPEG, PNG, PDF allowed. Do not change its privacy or policies manually.

### Cloudflare Pages project

1. Open [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create application** → **Pages** → **Connect to Git**.
2. Connect the client-owned GitHub account and select `Avyl-Corp-pty-LTD/remote-shop-control-system`. Grant access to only this repository if GitHub requests repository permissions.
3. Set project name, for example `b3qco-luna`. Set production branch to `main`.
4. In build settings leave **Root directory** blank (this means repository root). Set output directory `apps/web/dist`. Set the build command to `pnpm install --frozen-lockfile && pnpm build`.
5. In **Settings → Variables and Secrets**, add `NODE_VERSION=24`, `PNPM_VERSION=11.21.0`, and `SKIP_DEPENDENCY_INSTALL=1` for both Production and Preview environments. The last setting prevents a separate install that could ignore the lockfile; the build command runs the frozen install explicitly. Confirm the first build log reports Node 24 and pnpm 11.21.0.
6. In **Settings → Variables and Secrets → Production**, set `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `LUNA_PRODUCTION_SUPABASE_URL` to the production URL/key/URL from Supabase. Set `VITE_AVYL_E2E` to `false` or leave it unset. Public URL and publishable/anon key are embedded in the browser build by design; they are not passwords. Do not add database password, SMTP password, Vault values, Supabase secret/service-role key, or any backend credential.
7. Until an isolated rehearsal project is available, disable branch preview deployments in **Settings → Builds & deployments → Branch control**. Once authorized, enable previews only for controlled branches, and set preview variables to the rehearsal URL/key; set `LUNA_PRODUCTION_SUPABASE_URL` to the production URL so the build guard rejects accidental preview-to-production access.
8. First deploy only to the Cloudflare-provided `pages.dev` address for rehearsal. Check the build log for the `apps/web/dist` output and generated `_headers`; verify no `VITE_AVYL_E2E` or private credential is present in build variables or bundle.
9. Attach the production custom domain in **Workers & Pages → project → Custom domains → Set up a custom domain** by entering `app.b3qco.co.za`. The Pages project must be attached before its CNAME is entered. Cloudflare says an external DNS provider can point the subdomain CNAME to `<your-project>.pages.dev`. [Cloudflare build settings](https://developers.cloudflare.com/pages/configuration/build-configuration/), [Pages custom domains](https://developers.cloudflare.com/pages/configuration/custom-domains/), [Pages build image](https://developers.cloudflare.com/pages/configuration/build-image/).

**Cost/effect:** Cloudflare Pages Free may suit initial traffic; confirm account limits. Connecting GitHub allows deployments from branch commits, so keep production deployment controls restricted. Rehearsal deployment is public unless you protect it; use no real client data.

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

After a written authorization for **hosted rehearsal only**, the assigned operator runs commands at the repository root, first confirming the rehearsal project ref on screen:

```sh
pnpm exec supabase --version
node scripts/verify-migration-chain.mjs
pnpm exec supabase login
pnpm exec supabase link --project-ref <REHEARSAL_PROJECT_REF>
```

The operator enters the database password only into a secure local prompt/environment and runs the documented migration-only command against that rehearsal. Never substitute the production project ref in this phase. Do not use `supabase db reset`, `supabase db push`, remote reset, `migration repair`, migration-ledger edits, or `supabase/seed.sql` on hosted projects. Keep the database password out of shell history, process arguments, CI logs, and chat. The CEO should not run database commands unless serving as the trained, named operator.

## First real Owner and client handover

After hosted rehearsal and release approval: deploy the approved release and configure production Auth/functions/SMTP. An authorized installer confirms the intended Owner email with the client and approves it for a limited window through the supported first-Owner authorization function; no open public Owner registration is allowed. The Owner registers through LUNA, creates the first shop, then uses the app to add the catalogue, enter opening stock and opening cash, review the refund window, invite Workers and activate approved costing. The supported new-shop flow provisions closing regimes. Do not insert shops, products, stock, cash, sales or user rows manually.

Before first trading, the client Owner signs off opening balances and membership. Rehearse only with synthetic entries in rehearsal, then keep the production project empty until this real setup. Client-authorized first trading session is the go-live event.

## Acceptance record and handover checklist

On rehearsal only, verify Owner registration/authentication; shop creation; catalogue; opening stock/cash; costing approval/activation; Worker invitation/activation and restrictions; shop session open; cash/card/credit sale; offline sale and sync; receive stock; refunds and return-window enforcement; cash movements; blind stock/cash counts; closing without deposit; safe cancellation/Undo Closing; Owner reporting; cross-shop isolation; Storage evidence; Realtime invalidation; and restoration from backup. Reconcile totals and retain test evidence.

For handover, record the client account owners, named AVYL members, MFA and break-glass custody, project refs/URLs, Pages build and release SHA, SMTP/DNS owners, backup schedule and restore date, support contacts, incident escalation, offline queue instructions, and credential rotation date. Never include private key/password values in the handover report.
