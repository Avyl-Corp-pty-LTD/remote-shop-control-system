# LUNA stock simplification — handoff to Codex (2026-11-21)

Worktree: `~/Documents/rcss-post-activation-costing`  Branch: `feature/luna-stock-simplification`  HEAD `385af49` (local only, not pushed, not merged, not deployed).
Base: `ea9a5f2` (on `feature/luna-cost-aware-opening-stock` lineage). Do not touch `docs/reference/`, the CEO preview (DB 57932), or other agents' worktrees (`luna-stock-catalogue-ux` has uncommitted edits to OwnerPages / OwnerProcurementPanel / OwnerStockPage / tests / global.css: expect merge conflicts).

Directive being delivered: "FINAL END-TO-END IMPLEMENTATION DIRECTIVE" — WS1 unified Add Product, WS2 Receive Stock, WS3 retire Procurement from the interface, WS4 Resolve unknown stock cost. Final deliverable: a 9-point source-grounded report (implementation & migrations; Owner/Worker UX; historical procurement compatibility proof; stock & costing invariants; independent reviews; SQL/web/browser results; commit hashes & branch state; outstanding limitations; merge-readiness).

## 1. Status

| WS | State | Commit(s) | Evidence |
|---|---|---|---|
| 1 Add Product (before/after activation) | Done, Codex-reviewed, findings fixed | 24ce566, 4d56727 | pgTAP 559 (74), 561 (46); vitest AddProductPanel/add-product-client |
| 2 Receive Stock `inventory.stock_receive v1` | Done, Codex-reviewed, finding fixed | a067a7a, b7a659f | pgTAP 562 (84); vitest ReceiveStockPanel |
| 3 Retire Procurement | Done, committed; Codex review = CHANGES REQUIRED (2 findings OPEN, see 2.1) | 8821cd7 | regression suites 60,170,180,200,210,472,476,562,457 green |
| 4 Resolve unknown stock cost | DATABASE done + committed; UI/client NOT started; Codex review NOT run | 385af49 | pgTAP 563 (67), 130 (32), 457 (16) |

Migrations added (forward-only, in order): `20261122100000` opening declaration before activation; `110000` stock receive; `120000` guard fix; `130000` writer registration; `140000` movement insert fix; `150000` movement guard; `160000` cost policy + fingerprint pin; `170000` procurement retirement (`private.procurement_policy.new_orders_allowed=false`); `20261123100000` cost resolution. Consider squashing 100000–160000 before merge.

## 2. What must be done

### 2.1 Fix Workstream 3 Codex findings
1. **MAJOR — decision needed from CEO.** Worker emergency purchase page was deleted; `/worker/emergency` redirects to `/worker/receive`. Receive Stock records NO payment, so a Worker cannot record till cash paid for an emergency purchase. Options: (a) accept removal (cost ≠ payment by directive; Owner records a cash movement/expense separately); (b) add an optional payment block to `inventory.stock_receive` (new payload version or v2) — needs its own accounting review (till-cash basis, cash movement, expense, refunds, reconciliation). Do not decide silently; ask the CEO. Existing emergency writers (`purchase_record_emergency`) are untouched in the database.
2. **MINOR.** `OwnerProcurementPanel` in `legacyOnly` mode still renders a link to `procurement=emergency`, which falls back to overview. Remove/redirect (file `apps/web/src/routes/owner/OwnerProcurementPanel.tsx`; add test).

### 2.2 Workstream 4 UI + client (contract: `docs/proposals/LUNA_RESOLVE_UNKNOWN_STOCK_COST_PROPOSAL_2026-11-20.md`)
DB surface already exists:
- Writer `public.inventory_cost_resolve(jsonb)` op `inventory.cost_resolution` v1. Payload: `{resolutionId, productId, expectedPosition{entryCount, costedThousandths, uncostedThousandths, valueSubminor}, resolveQuantityThousandths, totalCostCents, basis: known|known_zero, evidence}` — all numerics are decimal STRINGS. Known needs cents 1..99999999999; known_zero needs "0". Refusal codes: `invalid_payload, not_authorized, costing_not_active, product_not_found, product_not_physical, position_changed, exceeds_unknown_stock, entity_id_conflict, cost_position_inconsistent`, session codes via `inventory_session_status('opening')`. Success code `cost_resolved`.
- Reader `public.owner_unknown_cost_stock_v1(shop)` → `{definitionVersion, costingActive, products[{productId,name,unitCode,unitMaxDecimals,onHandThousandths,costedThousandths,uncostedThousandths,valueSubminor,entryCount}], recentResolutions[…]}`.
To build (mirror how `submitStockReceive` was added): `features/inventory/inventory-client.ts` (op union + submit function with attempt layer `runInventoryAttempt`), `inventory-transport.ts` (RPC map + allow-list), `data/local/database.ts` unions, `database.types.ts` (`inventory_cost_resolve`, `owner_unknown_cost_stock_v1`), `packages/sync-contracts/src/index.ts` (payload schema + registry `'inventory.cost_resolution': 1..1` + test), label maps (`worker-presentation.ts`, `InventoryRecoveryPanel.tsx`), a `ResolveUnknownCostPanel.tsx` in Owner Stock (Costing section is the natural home) + test + `useQuery` reader wiring. UX: list products with unknown units, quantity (default all unknown, bounded), Total paid (rand→cents) or "It was free (R0.00)" with required reason, note/evidence, plain language ("Resolve unknown stock cost"), stale refusal copy "Stock changed; refresh and check again", never claim history is re-costed (sold units stay unknown). Online-only; Owner only. Keep LUNA visual style (`styles/luna-owner-stock-flows.css`).

### 2.3 Reviews and tests
- Codex review of WS4 SQL (`20261123100000_luna_cost_resolution.sql`, suite 563) then WS4 web. Focus: lock order (session → product FOR UPDATE → shared cost gate → fresh `cost_position` read), entryCount ABA protection, reader inclusion of `cost_resolution` exactly once (`cost_position`, `cost_report_positions`, `owner_financial_position_v1`; profitability keeps `inventory_movement` filter), fingerprint repins, no historical COGS change.
- Real two-connection concurrency test (sale vs receipt, and resolution vs sale) — only structural lock-order proofs exist today. Needs committed fixtures + cleanup in the disposable DB.
- Covered-sales after resolution: suite 563 does not assert the Financial Performance covered measure (open day is NOT_APPLICABLE by contract); add a closed-day check or rely on suite 560 and state it.
- Playwright/e2e: update specs (`owner-stock`, sprint4d, sprint5 etc.) for the removed Procurement tab / new Receive stock / Add product; cannot run in this environment (flag, do not claim).
- Web: full `pnpm exec vitest run --project web`, `pnpm -r typecheck`, lint, prettier, `pnpm --filter @avyl/web build`. Last known: ~1538 web tests passing; failures seen were load timeouts (App.test, costing golden) and are environmental.
- SQL full regression list: 50,60,70,130,140,170,180,190,195,200,210,220,250,420,440,444,445,451,454,455,457,470–476,481,490,491,549,551,552,554–557,559–563. Pre-existing/unrelated failures: 215 (needs `system.probe`), 496 (identity service unavailable).
- Optionally rerun after any new migration: C1–C7 boundary repin via `tools/buildmig.py`; suite 130 SECURITY DEFINER manifest; conservation manifest (`scripts/fixtures/sprint-13-3-conservation-manifest.json` + `supabase/tests/fixtures/…inc`) for new tables.

### 2.4 Delivery
`git push origin feature/luna-stock-simplification` (authorized earlier; no merge, no deploy), then write the 9-point report. Include limitations: Worker cost entry disabled by design (Worker lines forced unknown, `worker_cost_not_permitted`); payment not implemented in `stock_receive v1`; Playwright unrun; migration chain squash; catalogue-ux conflicts; D4/WS4 UI status; pre-existing failing suites.

## 3. How to work here

- Disposable DB container `supabase_db_rcss-s14-internal-luna-wux-20261119` (DB 57832, API/Kong 57831, ledger at `20261123100000`). It is STOPPED; `docker start $(docker ps -a --format '{{.Names}}' | grep rcss-s14-internal-luna-wux-20261119)` brings it back. Apply migrations only with `pnpm exec supabase migration up --workdir <worktree> --db-url "postgresql://postgres:postgres@127.0.0.1:57832/postgres?sslmode=disable"`.
- Demo data in it (disposable only): shop "Zizipho's shop" `d3a00000-0000-4000-8000-000000000001`; `owner@luna.test` / `worker@luna.test`, password `Luna12345abc`; a DEMO-ONLY row in `private.inventory_costing_release_approvals` (needed or "Costing has not been released yet").
- Dev server: `cd apps/web && pnpm exec vite --host 127.0.0.1 --port 5183 --strictPort` (`apps/web/.env.local` points at 57831). Currently stopped.
- pgTAP: copy `supabase/tests/.` to `/tmp/pgtests` inside the db container, then `tools/runbatch.sh <outdir> <suite names…>` (edit its container name/paths; in zsh expand lists with `${=list}`). Suite helper prelude: `tools/prelude559.sql`. Suites are single rolled-back transactions; `pg_temp` helpers; temp tables created as postgres need `grant all … to authenticated` before use under `set local role authenticated`.
- Migration builder: `tools/buildmig.py BODY OUT PREV_VERSION PREV_NAME TAG` dry-runs a body, computes the C1–C7 hash (needs `tools/hash_q.sql` at `/tmp/hash_q.sql`), appends the repin block. Patch shared functions via exactly-once anchors on `pg_get_functiondef`, fail closed.
- Writers that insert `inventory_movements` must be registered in `private.inventory_cost_registered_writers` (14-digit `reviewed_in`) or activation yields `WRITER_CONTRACT_INCOMPLETE`. WS4 inserts no movement, so none is needed.
- Codex: `codex exec -s read-only "<prompt>" < /dev/null` (stdin must be /dev/null).
- Rules: stage explicit paths only; end commits with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`; never edit applied migrations; don't bypass guards — report blockers.
