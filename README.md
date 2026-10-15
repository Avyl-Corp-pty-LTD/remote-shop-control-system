# Remote Shop Control System

The Remote Shop Control System is a single installable web application for a shop worker and remote owner. The authoritative product requirements are in [the V1 Product & Engineering Specification](docs/specs/V1_PRODUCT_ENGINEERING_SPEC.md); engineering direction is in [the V1 Technical Architecture](docs/architecture/V1_TECHNICAL_ARCHITECTURE.md).

**Status:** Sprint 8 cash/expense/banking foundation. Inventory and cash are recorded as immutable ledgers with exact money and explicit reconciliation anchors. No Worker cash UI, bank integration, evidence upload, or production environment is implemented.

## Local development

- Node.js 24 and pnpm 11.21.0
- Install dependencies: `pnpm install`
- Start the web app: `pnpm dev`
- Quality checks: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm build`
- Browser smoke: `pnpm exec playwright test`. The Playwright web server builds the current app before starting its preview server; Chromium must be installed with `pnpm exec playwright install chromium` if needed.

## Local Supabase

Run `pnpm supabase:start`, `pnpm supabase:reset`, and `pnpm supabase:test`. Local-only operation, sales, and inventory fault fixtures are installed by their API test commands; production migrations contain none of these fixtures. After provisioning fictional local identities, run `pnpm supabase:test:identity-api`, `pnpm supabase:test:session-api`, `pnpm supabase:test:catalogue-api`, `pnpm supabase:test:operation-api`, `pnpm supabase:test:sales-api`, and `pnpm supabase:test:inventory-api`. These tests use real local Auth and PostgREST with synthetic shops, users, and products. The inventory API test can be rerun without resetting the database. This project uses the isolated local port range **54330–54339**; exact active ports are defined in `supabase/config.toml`. No production environment is provisioned.

### Inventory foundation and launch sequencing

Stock is derived from immutable movements: opening balances, receipts, conversion outputs, sales, conversion inputs, and write-offs. Negative expected stock is retained as recorded and is never fabricated or clamped. This sprint adds the database foundation only; there is no inventory UI, valuation, or offline synchronization yet.

For launch setup, configure the catalogue and suppliers, create the first shop session, keep it OPEN, record opening stock, activate the session, and then begin trading. A product can receive an opening balance only before its first inventory movement.

### Fictional local identity accounts

After resetting the local database, export temporary, local-only passwords as `DEV_OWNER_PASSWORD` and `DEV_WORKER_PASSWORD`. `pnpm supabase:provision-local` creates `owner@example.test` and `worker@example.test` for the seeded fictional shop. `pnpm supabase:test:identity-api` runs that provisioning step before the identity API suite, so keep both variables exported when invoking it. Run `pnpm supabase:test:cash-api` for local cash API coverage. Fault fixtures are installed only by local API test commands and are absent after reset. The provisioning script reads the privileged key from `supabase status` only for the local loopback API and refuses non-local URLs. Passwords are never included in SQL seeds or committed files. The browser only reads `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`; never put a service key in a `VITE_*` variable.

Set `VITE_SUPABASE_URL=http://127.0.0.1:54331` and the local anon key for `pnpm dev`. The redirect allow-list uses the Vite origin `http://127.0.0.1:5173`.
