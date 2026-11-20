# First-run shop setup

This procedure is for a fresh, client-owned LUNA deployment. An AVYL/deployment operator approves the first Owner's email; the Owner then registers through a normal sign-up page. Public sign-up stays disabled: an unapproved visitor cannot create an account, an Owner or a shop.

## How first-Owner registration works

The Owner sees an ordinary sign-up page: **Welcome to LUNA — Create your account** (full name, email, password, confirm password). There is no setup code. Eligibility is enforced on the server:

1. The installer approves exactly one Owner email in the database (below). Until then nobody can register; there is no first-visitor-wins.
2. The browser sends only the name and email to the `owner-bootstrap` Edge Function. The function asks `luna_begin_first_owner_registration_v1` (service role only) whether that email is the approved one. Other addresses get a generic "can't create an account with this email" message; no Auth account is created and no email is sent.
3. For the approved email the function sends a Supabase Auth invitation email (link plus one-time code). The password never leaves the browser before the email is verified: after the Owner enters the code (or opens the link), the browser sets the password from the verified session. A password typed by anyone else before verification can never become the Owner's password.
4. `luna_create_first_owner_shop_v1` (unchanged) creates the shop and the Owner membership in one transaction, only for the verified account whose email matches the approved address. Bootstrap then becomes `completed` and cannot be reopened.

Abuse limits (database-enforced, audited without storing attempted addresses): at most 30 rejected attempts per 15 minutes in total; at most 6 verification emails per hour to the approved address; a repeat request within one minute of a sent email is refused so it cannot rotate the code just sent. Supabase Auth's own email rate limits also apply.

## Before installation

1. Deploy the database migrations to the new production project through the reviewed release process. Do not run the local-only `supabase/seed.sql` in production; it creates the fictional AVYL demo shop.
2. Configure the production Auth email provider and sender (custom SMTP; Supabase's built-in sender allows only a few emails per hour). Set the email OTP expiry (for example 1 hour) and a minimum resend interval of 60 seconds.
3. In Auth → Email templates, set **Invite user** to subject "Confirm your email for LUNA" with the body from `supabase/templates/confirm-account.html`, and **Magic link** to subject "Your LUNA sign-in link" with `supabase/templates/sign-in-link.html`. Both include `{{ .ConfirmationURL }}` and `{{ .Token }}`. If the token is missing, Owners can still verify with the link.
4. Add `https://<the-client-luna-domain>/auth/callback` (and the matching origin) to Supabase Auth's allowed redirect URLs. Do not allow broad wildcard domains. Keep public sign-ups disabled in Auth settings.
5. Deploy the `owner-bootstrap` Edge Function with JWT verification disabled for this one public entry point. Keep `deliver-worker-invitation` JWT verification enabled.
6. Set `LUNA_ALLOWED_ORIGIN` to the exact HTTPS application origin (or a comma-separated list of exact origins, for example the app and a staging copy). Nothing else is accepted in production. Then run `node scripts/check-owner-bootstrap-origin.mjs <app origin>` with the project's `SUPABASE_URL` and `SUPABASE_ANON_KEY`: it must print three PASS lines before go-live. In local development no setting is needed: when the project's API address is a local one, any `http://localhost:PORT` or `http://127.0.0.1:PORT` origin is accepted, and a hosted project can never be in that mode. Configure `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` only in the Edge Function secret store. The old `LUNA_FIRST_OWNER_BOOTSTRAP_TOKEN` and `LUNA_FIRST_OWNER_BOOTSTRAP_EXPIRES_AT` secrets are no longer used; remove them.

## Approve the first Owner's email

Confirm the client Owner's email address over a verified channel, then run this once in the Supabase SQL editor (it runs as the database owner; API keys cannot call it):

```sql
select private.luna_authorize_first_owner_v1('owner@client.example', interval '72 hours');
```

The approval can last from 1 hour to 14 days. Running it again before a shop exists replaces the approved address (any account created for the old address gets no access) or, for the same address, extends the window. Tell the Owner to open the LUNA site and create their account with that email. Once the shop exists, the function refuses to run.

If the window expires before the Owner creates the shop, they see "Setup has expired"; approve the same email again. If the Owner closes the browser after verifying, they sign in with their email and password and continue straight to shop setup. If they never set a password, they can create their account again with the same email to receive a sign-in link, or use "Forgot your password?".

## Worker invitations

The Owner manages Workers under **Account → Settings → Workers** (`/owner/settings/workers`; the older `/owner/workers` address redirects there). A new email address receives a secure Supabase Auth invitation. The Worker follows it on the LUNA domain, creates a password, and accepts the pending shop membership. An address already attached to a LUNA account receives a one-time sign-in link and can accept the pending invitation after verifying the email. If delivery fails, the Owner can retry or direct the signed-in Worker to `/worker/invitations`.

Cancel a pending invitation before replacing it. Membership creation, cancellation, and revocation are server-authorized and audited. Revocation blocks future authenticated operations; already recorded offline work may still arrive through LUNA's existing revoked-actor reconciliation path and remains attributable for Owner review.

## Shop name

The Owner can rename the shop under **Account → Settings → Shop name**. The change goes through `public.luna_owner_rename_shop_v1` (migration `20261113120000_luna_owner_shop_name.sql`), which only an active Owner of that shop can use. It changes `public.shops.name` only: the shop id, memberships, sessions, ledgers and history are untouched. A save based on a name that has since changed is refused and the current name is shown, and each rename writes a `shop_name_changed` access event with the previous and new names. Worker devices show the new name after their next online startup.

## First trading setup

After first Owner creation, the Owner can open the dashboard immediately. The dashboard setup summary reads current catalogue, price, opening-stock, opening-float, and active-Worker records. It is guidance, not a replacement for the canonical session and operation preconditions. The Owner must enter actual shop data through the existing Catalogue, Stock, Cash, and session workflows. Do not insert opening balances directly with SQL.

## Operational prerequisites and limitations

- First-run setup, invitation delivery, invitation acceptance, and access changes require a working internet connection.
- `LUNA_ALLOWED_ORIGIN` and Supabase's allowed redirect list must match exactly. Supabase invitation email templates and SMTP configuration are deployment responsibilities.
- The local seed shop intentionally disables first-Owner bootstrap. For acceptance testing, use a disposable, unseeded local Supabase project.
- This setup flow does not support multi-currency configuration, business-hour configuration, owner profile capture, or bulk data import. The first release uses the existing South African business-date conventions and shop schema.
- An Owner should confirm opening catalogue, stock, and cash facts with the client before the first real trading day. Keep the client's signed-off source records as the opening evidence.
