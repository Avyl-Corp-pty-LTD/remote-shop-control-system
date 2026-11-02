# CK19 Restore-Stability Defect

**Status:** Open pre-merge/release defect
**First recorded:** 2026-11-02
**Sprint 3D implementation:** Out of scope

## Observed issue

The CK19 capability checker compares the constraint's exact deparsed definition text. A logical database dump/restore normalizes that definition, so the restored copy's text differs even though the accepted Sprint 3C environment passed the CK19 capability checks. Seven assertions failed in the restored Sprint 3D test copy across Suites 421, 480, and 490. The accepted Sprint 3C environment passed CK19, and Sprint 3D did not introduce the CK19 weakness.

The raw TAP logs are preserved unchanged in the external Sprint 3D evidence directory. The failures describe restore stability in the cloned test target, not a failure on the accepted Sprint 3C baseline.

## Required future proof

Before closing this defect, demonstrate all of the following:

1. Apply the canonical migration chain to a migration-built database.
2. Logically dump and restore an equivalent database.
3. Verify equivalent CK19 semantics in both databases despite any normalized textual representation.
4. Show the capability checker passes on both the migration-built and restored databases.
5. Show closing-regime activation succeeds after restore.

Do not change or weaken the CK19 capability checker or migration inside Sprint 3D acceptance. Keep this issue as a separate pre-merge/release gate. SEC-14 remains OPEN.
