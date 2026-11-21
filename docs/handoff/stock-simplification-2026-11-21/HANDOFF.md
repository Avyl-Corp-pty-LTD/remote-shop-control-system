# LUNA Stock Simplification — implementation handoff

Branch: `feature/luna-stock-simplification`, pushed to `origin/feature/luna-stock-simplification`. The current delivery includes `98266a2` (stock workflows) and `edd2f26` (isolated provisioning). Nothing has been merged or deployed.

## Approved scope and legacy payment route

The four workstreams are Add Product before and after costing activation, supplier-free Receive Stock, retirement of Owner Procurement administration, and prospective resolution of unknown cost for eligible stock on hand.

Receive Stock v1 records quantity and acquisition-cost provenance only. It does not record an expense, cash movement, supplier payment, or payable. Workers receive stock without seeing or entering cost; Worker receipts are recorded as unknown cost.

The CEO explicitly directed that the legacy Worker emergency-purchase route remain available because it records legitimate till cash-outs. The existing Owner emergency-purchase panel is retained as a legacy writer during the same transition. Those writers continue to record their original purchase and payment facts; neither route is replaced by Receive Stock. Removing them requires a separately approved accounting replacement. Owner Procurement administration for suppliers and new purchase orders is retired; historical orders remain readable and open orders remain completable through the supported delivery path.

## Implementation

- Add Product uses one Owner-facing form for new products with or without costing activation. Starting quantity and cost declaration preserve known-positive, known-zero and explicitly unknown states.
- Receive Stock supports authorized Owner and Worker actors, preserves exact replay, records immutable receipt/cost provenance and updates Owner Activity. It creates no cash or expense facts.
- The Owner Procurement administration tab is removed from active navigation. Legacy order history, delivery completion, emergency payment writers and historical readers remain available where needed.
- `inventory.cost_resolution` is Owner-only, online-only and available after costing activation. It requires the current authoritative cost position, resolves only remaining unknown units, preserves quantity and historical sale/COGS/cash/revenue/repayment facts, and supplies provenance and actor history.
- A submitted resolution with uncertain transport can be retried from Stock reconciliation using its exact stored envelope. A regression test verifies same identity/payload replay and Owner actor scoping.
- The WS4 source migrations are consolidated into `20261123100000_luna_cost_resolution.sql` as one atomic `BEGIN`/`COMMIT`. A source test prevents reintroducing partial migration commits.

## Verification evidence

Fresh internal disposable stack `rcss-s14-internal-stock-live-r34`: PostgreSQL 17.11, 242/242 source migrations through `20261123100000`, project/network/volume ownership profile verified by the unchanged internal target guard. The API was `127.0.0.1:58786`; the database was `127.0.0.1:58787`. The stack was provisioned only for this feature and stopped after testing; its profile and database volume remain for audit.

- Final migration replay: complete, 242/242; guard passed before financial test execution.
- pgTAP suite 563 on the final atomic migration: 90/90 passed.
- Two-connection concurrency runner on the final migration: passed sale-vs-receipt, resolution-vs-sale, stale-resolution refusal, two exact replays, and historical UNKNOWN sale snapshot preservation.
- Database-backed Playwright `owner-stock-live.spec.ts`: passed on fresh guarded PG 17.11 stack `rcss-s14-internal-stock-live-r33`. It covered pre/post activation Add Product, known/zero/unknown cost, Worker receiving and privacy/isolation, unknown-cost resolution after an earlier sale, historical financial immutability, exact replay after a forced lost request, legacy open-order completion and retired Owner Procurement navigation.
- `pnpm test`: 193 Vitest files passed, 4 standard integration files skipped, 3,692 tests passed and 13 skipped; all 275 Node tests passed. `pnpm typecheck`, `pnpm lint`, and `pnpm build` passed. The full format check still reports three untouched pre-existing documents: the post-activation-costing report and two proposal documents. All changed source, tests, scripts and handoff files pass targeted Prettier.
- Prior broad database regression suites and focused inventory/cost/financial suites passed before the final transaction-boundary-only correction; suite 563 and real concurrency were rerun after that correction.
- Codex final implementation review: **APPROVE**, no remaining blocker or high-severity findings.

## Concurrent Stock Catalogue UX worktree

The worktree `luna-stock-catalogue-ux` still has six uncommitted files and was left untouched. Its section navigation, no-scroll-reset behavior and route layout changes are already present in this feature branch. Its remaining diffs are based on older `OwnerStockPage` structure and are superseded by the current single section-based stock route, so no files were copied or merged from that worktree.

## Delivery status

The branch is pushed and clean. The `luna-stock-catalogue-ux` and Owner Cash worktrees were left untouched. No merge or deployment was performed.
