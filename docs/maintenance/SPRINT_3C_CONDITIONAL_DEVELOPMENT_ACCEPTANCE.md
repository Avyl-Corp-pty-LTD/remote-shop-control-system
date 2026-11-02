# LUNA Sprint 3C Conditional Development Acceptance

**Decision:** Approved for conditional development acceptance by the independent review decision recorded for this closeout. This record captures the implementation and evidence state; it is not a production certification.

## Accepted basis and comparative results

- Sprint 3B parent: `0abb461e6f0848b18fe9622b4508e0a2814f3e86`.
- Baseline A (171 migrations): 30/30 applicable suites, 2,284/2,284 assertions passed.
- Candidate B (175 migrations): 30/30 applicable suites, 2,285/2,285 assertions passed.
- Sprint 3C target-only Suite 491: 61/61 assertions passed on B. It was not run on A.
- Suite 476's full deferred assertion tail, including `SET CONSTRAINTS ALL IMMEDIATE`, passed 232/232 on both A and B.
- Independent C1–C7 static fingerprints: baseline `d73656bab2d49a406c1bc67a105a4759c70a056f49e7fb3875869220fec27198`; candidate `cb497c5c203c60459c11b3b73f0fc9c21f4474101b9430571d7015c3d595622a` (69 functions each; manifest intact).
- Operation-policy fingerprint: baseline `344ea612e48656e1028cdd74ebe390bc069526ea01e2c9a153456faeca452367`; candidate `4d1f7fabcbf63aeb86445e1fb38a4a2bd55962cf94cd0b80821150faaeb4540b`, verified by the updated target capability test.

## Accepted financial and compatibility properties

- New writes require an authenticated, current, active same-shop Owner. Worker, anonymous, service-role, cross-shop, revoked Owner and revoked Owner replay paths are denied.
- Expenses are recorded by the canonical operation writer, are immutable and idempotent, and preserve actor and operation provenance. The approved off-session operation uses explicit null session; other session-bound operation types retain strict session UUID requirements.
- Conservation checks prove one expense for an accepted operation, exact cents, and zero till cash movements, stock movements or credit adjustments. Concurrent duplicate requests produced one accepted operation and one exact replay with one expense.
- `owner_expense_register_v1` retains its accepted response contract. `owner_expense_register_v2` adds session-null/off-session provenance and stored accounting business date. Cash reporting uses V3 without assigning expenses to fictional sessions.
- The discriminating historical backfill fixture had session business date `2026-11-01` and server recording date `2026-11-02`; migration 172 stored the session business date and retained the original expense/session/provenance without duplicate financial facts.

## Evidence limitations and remaining merge gates

- Candidate SQL migrations were applied directly and migration ledger rows were recorded with empty `statements` arrays. This is targeted comparative regression evidence from the accepted restored baseline, not fresh canonical Supabase CLI replay certification.
- A supplementary direct full capability assertion was interrupted when the disposable PostgreSQL container's checkpointer received SIGKILL. PostgreSQL recovered and the applicable capability suites passed, but that standalone call is not certified as a pass.
- Before merge, the independent reviewer/release owner must accept or close the replay and supplementary assertion limitations, confirm required UI interaction-test evidence, and complete the project's normal merge security review. SEC-14 remains OPEN and production certification remains outstanding.

**Conditional development acceptance is not production certification.** This acceptance does not authorize merge to main, a release PR, deployment, costing activation, or Sprint 3D. SEC-14 remains OPEN.
