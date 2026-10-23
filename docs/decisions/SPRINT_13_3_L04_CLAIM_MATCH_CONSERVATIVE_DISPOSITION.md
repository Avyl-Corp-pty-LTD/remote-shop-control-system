# Sprint 13.3 L-04 — Conservative claim-match disposition

**Disposition: implement the stricter existing Revision 4 rule; no policy amendment.**

Revision 4 §3.4 states that `unknown` and `integrity` exposure rows are never
verified in v1. Section 4's general `claim_matches_accepted_operation` row
describes proof that the submitted envelope matches an accepted canonical
operation. Read together, that match establishes operation linkage and
acceptance, but it cannot override the explicit §3.4 prohibition or prove an
unknown effect or an integrity-compromised physical event.

Accordingly, an accepted canonical operation match may remain in
`proof_operation_id` as provenance. A claim disposition remains unresolved
when its exposure is `unknown` or `integrity`, and canonical residue prevents
claim-match verification. No device claim, matching hash, Owner review, or
count variance manufactures a physical-event fact. Supported canonical
exposures retain the existing §4 match behavior.

This disposition does not add a verified exposure or change D1–D8. It follows
the narrower explicit prohibition in the frozen design and is enforced by the
13.3k migration plus the state-machine/API regressions. The frozen Revision 4
file is preserved unchanged.
