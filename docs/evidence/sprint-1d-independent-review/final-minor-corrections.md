# Sprint 1D final minor corrections

## Owner copy

- Partial/unknown stock now states that unknown acquisition cost remains unknown until that stock is depleted and that new known-cost receipts do not resolve it retroactively.
- Summary and product-table labels use “Known cost value”.
- Retail exclusion copy uses one conjunction and the focused Owner Stock view test asserts the exact rendered sentence.

## Reader failure policy

- Normal cost integrity failures suppress invalid cost totals while the independently validated retail result remains available; Suite 472 assertion 223 exercises this path.
- An unexpected, unclassified SQL exception still returns both valuations as UNAVAILABLE. This preserves fail-closed behavior. Selectively retaining retail from that catch-all is a non-blocking release follow-up until bounded fault-injection can establish safety under the single-snapshot contract and prove genuine retail failures stay visible.
- No migration source or database behavior changed for this correction; migration SHA-256 remains `8547b8e5997a5e7273564ec49584c9aaefcb0073ca3ade8288718f56c26e9d02`.

## Focused verification

- `pnpm exec vitest run apps/web/src/routes/owner/OwnerDashboardViews.test.tsx`: 5 passed.
- `pnpm typecheck`: passed across the workspace.
- Focused ESLint on `OwnerPages.tsx` and `OwnerDashboardViews.test.tsx`: passed.
- Prettier check on the changed UI, decision record, and verification record: passed.
- `git diff --check`: passed.
- Previously accepted SQL suites 130/472/475 and real SQL-to-Zod bridge remain valid because no SQL or contract behavior changed.
