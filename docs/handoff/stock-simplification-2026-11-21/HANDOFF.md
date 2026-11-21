# LUNA Stock Simplification — implementation handoff

Branch: `feature/luna-stock-simplification`. Current committed base: `19f7e13`. The changes described below are local until the final feature-branch push; nothing has been merged or deployed.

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

Fresh internal disposable stack `rcss-s14-internal-stock-live-r34`: PostgreSQL 17.11, 242/242 source migrations through `20261123100000`, project/network/volume ownership profile verified by the unchanged internal target guard. The stack was provisioned only for this feature. API and DB ports are in its private profile.

- Final migration replay: complete, 242/242; guard passed before financial test execution.
- pgTAP suite 563 on the final atomic migration: 90/90 passed.
- Two-connection concurrency runner on the final migration: passed sale-vs-receipt, resolution-vs-sale, stale-resolution refusal, two exact replays, and historical UNKNOWN sale snapshot preservation.
- Database-backed Playwright `owner-stock-live.spec.ts`: passed on fresh guarded PG 17.11 stack `rcss-s14-internal-stock-live-r33`. It covered pre/post activation Add Product, known/zero/unknown cost, Worker receiving and privacy/isolation, unknown-cost resolution after an earlier sale, historical financial immutability, exact replay after a forced lost request, legacy open-order completion and retired Owner Procurement navigation.
- Full web and Node test command, typecheck, lint and production build results are recorded in the final delivery report. Full format check has three untouched pre-existing document failures; changed source, test, script and handoff files pass targeted Prettier.
- Prior broad database regression suites and focused inventory/cost/financial suites passed before the final transaction-boundary-only correction; suite 563 and real concurrency were rerun after that correction.

## Concurrent Stock Catalogue UX worktree

The worktree `luna-stock-catalogue-ux` still has six uncommitted files and was left untouched. Its section navigation, no-scroll-reset behavior and route layout changes are already present in this feature branch. Its remaining diffs are based on older `OwnerStockPage` structure and are superseded by the current single section-based stock route, so no files were copied or merged from that worktree.

## Remaining delivery steps

Run the full `pnpm test` once more with the migration-boundary regression included, confirm Codex's final implementation review, inspect the staged diff for secrets/unrelated files, commit the intended stock and provisioning changes, and push only `feature/luna-stock-simplification`. Do not merge or deploy.
