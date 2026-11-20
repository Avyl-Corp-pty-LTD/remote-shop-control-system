# Sprint 1C shop costing release authorization

> **Update 17 November 2026 (migration `20261117100000_luna_costing_automatic_shop_release`).** Per-shop authorization is now automatic. The only AVYL gate is the **global** contract approval (`private.inventory_costing_release_approvals`), issued by a privileged maintenance session once per calculation contract version. Once it exists, an Owner's own activation request mints the per-shop authorization inside the same transaction that consumes it (reference `automatic:global-release:<contract>`, authority `LUNA automatic release (global contract approval)`). Every other activation safeguard is unchanged: Owner-only operation, an open or active session, no other active or closing session, no pending operations, no unreconciled stock count, declaration preflight, per-shop advisory lock, single use, and irreversibility. A manually issued authorization is still honoured first and the manual procedure below remains valid for exceptional cases. A shop that has already activated is refused with `shop_authorization_missing_expired_or_consumed`.
>
> To revert to manual per-shop authorization, a new migration must restore the refusal in `private.cost_activate_shop` and the availability test in `public.inventory_costing_status_v1`.

This is an operator procedure for a future release. It does not authorize a shop, approve the global costing contract, or permit activation during development. Sprint 1C implementation and test environments must not issue a release authorization.

## Preconditions

1. Verify the global release approval for the exact contract `luna.wac.bounded.v1` through the separately approved release process.
2. Verify the shop identifier, the approved activation window, and that no activation row already exists.
3. Verify the person issuing the release is an AVYL privileged release authority. Record the approval reference from the controlled approval record.
4. Confirm the migration and application version have passed independent engineering review and were deployed under the production change process.

## Issue one shop authorization

Run the following as a direct trusted PostgreSQL maintenance session. Do not connect as `service_role`, an Owner, or a Worker. `authorized_by` is the AVYL authority identity and `approval_reference` is the shop-specific approval reference.

```sql
select private.issue_inventory_costing_shop_authorization(
  p_shop_id := '<verified-shop-uuid>'::uuid,
  p_contract := 'luna.wac.bounded.v1',
  p_reference := '<shop-specific-approval-reference>',
  p_authority := '<verified-avyl-authority-identity>'
);
```

The authorization expires no later than seven days after issue and is consumed only by a successful Owner-authenticated activation. Failed activation preflight does not create an activation row or consume an authorization. A consumed authorization cannot be reused. Issue another only through a new independently approved release decision.

## Verify provenance

Read the private authorization and consumption records using the privileged maintenance connection. Confirm the shop, contract, reference, authority, expiry and, after activation, the consumed activation, Owner operation, session and actor. Do not edit or delete these rows. Keep the approval record under the existing AVYL release evidence policy.

## Limits

> **Update 20 November 2026 (migration `20261120120000`).** The Owner device checkpoint (device count, explanation, 30-minute window) is no longer part of activation, and there is no checkpoint step to apply. The Owner's deliberate Activate costing action is the decision, recorded in the immutable activation and provenance rows. LUNA still cannot prove that every offline device has uploaded its local queue: work saved only on a disconnected device reaches LUNA later and is then costed once at the server inventory-movement boundary. If an Owner knows a device holds unsent work, advise them to let it sync before activating, and do not activate until operational stock reconciliation is complete.

PostgreSQL superuser access can bypass application authentication and impersonate application identities inside SQL. Application authentication cannot prevent a database superuser from doing this. Independent shop-specific AVYL release approval, immutable authorization and activation provenance, controlled maintenance access, and operator accountability remain required. Never use a privileged connection to impersonate the Owner or submit an activation.

Worker-created emergency receipts deliberately omit acquisition amounts. These enter costing as UNKNOWN, reduce known financial coverage, and cannot currently be resolved retroactively. The Owner's emergency purchase flow can record a verified cost at creation when the existing server contract supports it. No historical correction mechanism is provided in Sprint 1C.
