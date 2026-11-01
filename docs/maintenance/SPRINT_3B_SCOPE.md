# Sprint 3B Scope and Verification Notes

Sprint 3B adds the Cash v2 quality correction and the Owner operating-expense workflow through the existing canonical `expense.record` architecture. It does not add a parallel financial writer, change Cash v1 or R2 semantics, or enable offline expense entry.

Owner expenses support the approved operating categories and the CC22 exception for same-shop Owner non-till expenses while a session is CLOSING. Till-cash custody restrictions and Worker v2 ACTIVE-only behavior remain in force.

**Receipt attachments deferred to a separately reviewed phase.** Sprint 3B contains no expense-receipt tables, RPCs, storage bucket, Edge functions, application contracts, UI controls, or migration changes for attachments.

Certification must use a verified disposable database rebuilt from the preserved Sprint 3A baseline. The prior 174-migration test database contains the removed receipt experiment and is not evidence for this revised source chain. SEC-14 remains open.
