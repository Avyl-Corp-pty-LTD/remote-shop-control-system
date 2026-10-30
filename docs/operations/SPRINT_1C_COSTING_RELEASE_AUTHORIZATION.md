# Sprint 1C shop costing release authorization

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

The Owner checkpoint records the Owner's stated device count and sync evidence. LUNA cannot prove that every offline device is connected or has uploaded its local queue. If the Owner cannot account for every known device or complete the operational stock reconciliation, do not activate costing.

PostgreSQL superuser access can bypass application authentication and impersonate application identities inside SQL. Application authentication cannot prevent a database superuser from doing this. Independent shop-specific AVYL release approval, immutable authorization and activation provenance, controlled maintenance access, and operator accountability remain required. Never use a privileged connection to impersonate the Owner or submit an activation.

Worker-created emergency receipts deliberately omit acquisition amounts. These enter costing as UNKNOWN, reduce known financial coverage, and cannot currently be resolved retroactively. The Owner's emergency purchase flow can record a verified cost at creation when the existing server contract supports it. No historical correction mechanism is provided in Sprint 1C.
