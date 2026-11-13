# LUNA Edge Functions

## `owner-bootstrap`

Public first-Owner registration entry point for a freshly installed client-owned deployment. JWT verification is disabled because the Owner has no account yet. It accepts only POSTs from the exact `LUNA_ALLOWED_ORIGIN` with two actions: `status` (is the deployment initialized?) and `register` (`fullName`, `email`; never a password). Eligibility comes only from the database: `luna_begin_first_owner_registration_v1` admits the one address approved by the installer with `private.luna_authorize_first_owner_v1` and applies rate limits. For that address it sends a Supabase Auth invitation (link and code); every other address gets a generic 403 and nothing is created or sent. It uses the service role only inside the function and returns no shop or account details. See `docs/operations/first-run-onboarding.md`.

## `deliver-worker-invitation`

JWT-protected Owner action. It verifies the bearer token with Supabase Auth, checks the active Owner membership through a service-only authorization RPC, and sends a Supabase Auth email invitation. Keep JWT verification enabled. The function never returns the invitation address or secret.

Neither Edge Function accepts user-supplied shop authority. The service-role key must exist only in the Edge Function secret store. Local Supabase Auth captures email in its local inbox; it does not deliver messages externally.
