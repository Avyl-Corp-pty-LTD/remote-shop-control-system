# Remote Shop Control System

The Remote Shop Control System is a single installable web application for a shop worker and remote owner. The authoritative product requirements are in [the V1 Product & Engineering Specification](docs/specs/V1_PRODUCT_ENGINEERING_SPEC.md); engineering direction is in [the V1 Technical Architecture](docs/architecture/V1_TECHNICAL_ARCHITECTURE.md).

**Status:** Sprint 6 core sales engine. Sales are a development foundation only; inventory and payment allocation are not implemented, so `sale.create` is not a production checkout flow. No production environment is provisioned.

## Local development

- Node.js 24 and pnpm 11.21.0
- Install dependencies: `pnpm install`
- Start the web app: `pnpm dev`
- Quality checks: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm build`
- Browser smoke: `pnpm exec playwright test`. The Playwright web server builds the current app before starting its preview server; Chromium must be installed with `pnpm exec playwright install chromium` if needed.

## Local Supabase

Run `pnpm supabase:start`, `pnpm supabase:reset`, and `pnpm supabase:test`. The database test command installs the typed `system.probe` RPC only into the isolated local database before pgTAP runs; production migrations contain neither this operation type nor the probe. After provisioning fictional local identities, run `pnpm supabase:test:identity-api`, `pnpm supabase:test:session-api`, `pnpm supabase:test:catalogue-api`, `pnpm supabase:test:operation-api`, and `pnpm supabase:test:sales-api` to exercise authorization and operation idempotency through the local API, including concurrent writes. Sales API tests create synthetic users and a synthetic shop, use real local Auth and PostgREST, and can be rerun without resetting the database. This project uses the isolated local port range **54330–54339**; exact active ports are defined in `supabase/config.toml`. No production environment is provisioned.

### Fictional local identity accounts

After resetting the local database, set temporary, local-only passwords in your shell and run `pnpm supabase:provision-local`. It creates `owner@example.test` and `worker@example.test` for the seeded fictional shop. The script reads the privileged key from `supabase status` only for the local loopback API and refuses non-local URLs. Passwords are never included in SQL seeds or committed files. The browser only reads `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`; never put a service key in a `VITE_*` variable.

Set `VITE_SUPABASE_URL=http://127.0.0.1:54331` and the local anon key for `pnpm dev`. The redirect allow-list uses the Vite origin `http://127.0.0.1:5173`.
