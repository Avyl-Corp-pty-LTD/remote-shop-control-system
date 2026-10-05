# Remote Shop Control System

The Remote Shop Control System is a single installable web application for a shop worker and remote owner. The authoritative product requirements are in [the V1 Product & Engineering Specification](docs/specs/V1_PRODUCT_ENGINEERING_SPEC.md); engineering direction is in [the V1 Technical Architecture](docs/architecture/V1_TECHNICAL_ARCHITECTURE.md).

**Status:** Sprint 1 foundation. Business features and production environment are not implemented or provisioned.

## Local development

- Node.js 24 and pnpm 11.21.0
- Install dependencies: `pnpm install`
- Start the web app: `pnpm dev`
- Quality checks: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm build`
- Browser smoke: `pnpm exec playwright test`. The Playwright web server builds the current app before starting its preview server; Chromium must be installed with `pnpm exec playwright install chromium` if needed.

## Local Supabase

Run `pnpm supabase:start`, `pnpm supabase:reset`, and `pnpm supabase:test`. This project uses the isolated local port range **54330–54339**; exact active ports are defined in `supabase/config.toml`. No production environment is provisioned.
