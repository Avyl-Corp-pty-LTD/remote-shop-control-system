# Sprint 12.2 Mutation-Style Self-Review Trace

## Scope and method

This review tested high-value Owner truth and privacy invariants only. Each production mutant was isolated, run against its permanent browser behavior test, and restored from an exact temporary copy. The two additional Home cases and the same-shop Owner identity-switch case remain permanent browser tests.

Original source hashes before mutation:

| File                                          | SHA-256                                                            |
| --------------------------------------------- | ------------------------------------------------------------------ |
| `apps/web/src/routes/owner/OwnerPages.tsx`    | `d18427555696183c9c4042089bbb86e6c93aaa20e3fe86969b1aaabfed522619` |
| `apps/web/src/data/remote/owner-dashboard.ts` | `21d4f1c967b1fc70b4ae0f4f10cd9417b9a088298d835d1a9c15fa062a9d5450` |

## Mutations

| ID       | Invariant and exact regression                                                                                                                                                        | Permanent test and observed failure                                                                                                                                                                          | Restore                                                                            | Result |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ------ |
| M12.2-01 | `OwnerPages.tsx`, `Money`: replace the unknown fallback with `R0.00`.                                                                                                                 | `Cash no opening basis stays unknown instead of zero`; rendered `Expected cash: R0.00`, and the no-zero assertion failed.                                                                                    | Restored `OwnerPages.tsx` from exact temporary copy; original SHA-256 matched.     | Killed |
| M12.2-02 | `OwnerPages.tsx`, Home Attention headline: read `home.attention.actionableCount` while preview remains from `owner_attention_page`. Fixture used Home count 99 and Attention count 2. | `Home Attention headline uses the same canonical page as its preview`; expected visible “2 items need action” was absent.                                                                                    | Restored `OwnerPages.tsx` from exact temporary copy; original SHA-256 matched.     | Killed |
| M12.2-03 | `owner-dashboard.ts`, `acceptOwnerSnapshot`: invert the asOf comparison so an older response is accepted.                                                                             | `an older Home response completing after a newer one cannot replace the displayed facts`; after refresh, `R1.23` was replaced by the older response and the retained-new-value assertion failed.             | Restored `owner-dashboard.ts` from exact temporary copy; original SHA-256 matched. | Killed |
| M12.2-04 | `owner-dashboard.ts`, `ownerQueryKey`: omit auth generation while keeping the mutation compilable.                                                                                    | `same-shop Owner account switch cannot reuse prior-generation Credit or Cash data`; after switching Owner identity at the same shop, `OLD_OWNER_PRIVATE_SENTINEL` remained visible and the assertion failed. | Restored `owner-dashboard.ts` from exact temporary copy; original SHA-256 matched. | Killed |
| M12.2-05 | `OwnerPages.tsx`, Attention pagination: allow pages with changed totals to append without showing the changed-list notice.                                                            | `Attention changed totals refuse the page append and offer refresh`; required “The list changed while loading” notice was absent.                                                                            | Restored `OwnerPages.tsx` from exact temporary copy; original SHA-256 matched.     | Killed |

One initial M12.2-04 attempt omitted the parameter without otherwise using it. TypeScript rejected that variant for an unused parameter before browser behavior ran; it is excluded as an invalid compile-only mutant and is not counted as a kill. The compiling version explicitly consumed the parameter while omitting it from the returned key and was killed by the browser test above.

## Non-mutated behavioral proofs

- **Master-detail:** desktop browser test selects the second row with Enter, checks its pressed state and updated detail, retains focus, and keeps list order. The 768px test verifies inline content and hides the desktop workspace. No mutation required.
- **Cash sign:** separate rendered fixtures assert `SHORT R12.00` for negative variance and `OVER R2.50` for positive variance. Discriminating; no mutation required.
- **Credit privacy:** rendered allowed-field test plus strict-contract rejection fixture containing phone, ID number, ID image, and predictive-score sentinels; the unavailable state renders none. No real identity data used.
- **Persistent storage:** browser test visits Home, Cash, Credit, and Attention, then scans localStorage, sessionStorage, and IndexedDB string values for Owner money, customer, and Attention sentinels. No mutation required.
- **Partial failure:** rendered fixture keeps Sales and Stock available while Cash and Credit are unavailable, asserts module-local failures and no zero, while Attention, System, and Activity remain visible. Whole-Home RPC and strict-parse failure cases also preserve independent reads. These tests would catch Home blanking due to failed module reads.
- **Accessibility:** axe runs on Home, Sales, Attention, Cash, Credit, and populated desktop Attention details. Master-detail keyboard behavior is covered above. Navigation test opens More, closes it with Escape, and checks focus returns to the trigger; native modal dialog semantics provide the modal focus boundary. Responsive navigation is exercised at 320px, 768px, 900px, and desktop widths.

## Summary

- Valid mutants: 5
- Killed: 5
- Survived: 0
- Excluded / invalid: 1 compile-only M12.2-04 variant
- Production fixes made: none; only permanent behavioral tests were strengthened
- Mutant residue: none
