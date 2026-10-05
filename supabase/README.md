# Local Supabase development

Use `pnpm supabase:start`, `pnpm supabase:reset`, and `pnpm supabase:test` with the pinned project-local CLI. The project uses isolated local ports from 54330–54339. Identity provisioning is local-only: set `DEV_OWNER_PASSWORD` and `DEV_WORKER_PASSWORD` in your shell, then run `pnpm supabase:provision-local`. The script obtains the local service key from the CLI process and refuses non-loopback Supabase URLs. Never use production data or production credentials here.
