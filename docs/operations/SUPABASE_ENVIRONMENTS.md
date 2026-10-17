# Supabase Environment Registry

Project refs are the authoritative deployment identity. Display names alone are not sufficient to select a target.

| Application                 | Environment                   | Supabase project                                         | Project ref            | Region                 | Migration lineage              | Status                                                                                    |
| --------------------------- | ----------------------------- | -------------------------------------------------------- | ---------------------- | ---------------------- | ------------------------------ | ----------------------------------------------------------------------------------------- |
| AVYL Gen-1 / NEXUS          | Hosted Development            | AVYL Development (Hosted Development Supabase)           | `cdddagpaqasvsegzhiyj` | `eu-west-1`            | Gen-1 / NEXUS                  | Preserve; **not an RCSS target**                                                          |
| Historical AVYL Development | Hosted Development (inactive) | AVYL Development                                         | `pouvpdygatwkqyiujgpo` | `eu-west-1`            | Unverified historical lineage  | Inactive; preserve; **not an approved RCSS target**                                       |
| Remote Shop Control System  | Hosted Development            | AVYL Remote Shop Control — Development (not provisioned) | Not yet provisioned    | `eu-west-1` (intended) | Canonical RCSS migration chain | Deferred due current budget; no project is approved or available as an RCSS hosted target |

## RCSS hosted verification debt

Local Sprint 12 implementation and review passed. Hosted Realtime verification is deferred until a dedicated RCSS Hosted Development project is available within an approved budget. This is a pre-launch verification gate, not an unresolved local implementation defect.

Before launch, deploy the canonical RCSS migration chain to an isolated hosted environment and verify publication membership and authorization: an active same-shop member receives the bounded `shop_session_visibility_signals` event; cross-shop, revoked/inactive, and anonymous users receive none. Canonical RPC reads remain the business truth; Realtime is an invalidation signal only.

The `cdddagpaqasvsegzhiyj` and `pouvpdygatwkqyiujgpo` projects must remain untouched and must not be used for RCSS deployment.

## Deployment controls

- Verify the full project ref, project name, organization, region, and non-production designation before deployment.
- Confirm the target has no unexpected application schema or valuable pre-existing data and has the expected migration history before applying migrations.
- Apply only the canonical RCSS migration chain. Do not copy another application's migration metadata or repair history to simulate schema changes.
- Keep credentials, database passwords, Vault values, and service-role keys out of this registry and source control.
