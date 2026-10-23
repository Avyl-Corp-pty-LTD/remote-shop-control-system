# Sprint 13.3 Revision 4 — C-4 PostgreSQL 17 Provisioning Amendment

**Amendment:** C4-PG17-1 (version 1)  
**Status:** Approved local implementation correction  
**Applies to:** Sprint 13.3 Revision 4, §12.2 C-4 and §12.4.3 steps 1–2  
**Frozen baseline SHA-256:** `46f9d58cdb5f0957e2ac4101b0db800e936a2845095450df99c04ba3c642f9ee`

This amendment records a PostgreSQL 17 role-membership representation discovered by the prescribed rollback-only probe. It does not edit or replace the frozen Revision 4 document. It changes only the C-4 catalog-row predicate and the corresponding step 2 verification. The effective privilege boundary C-1–C-7, dedicated `rcss_resolution` schema, restricted writer context, and zero-effect architecture remain in force.

## Evidence

On the local RCSS Supabase target (`127.0.0.1:54332`, PostgreSQL `17.11`), connected as `postgres` (`rolsuper=false`, `rolcreaterole=true`, `rolbypassrls=true`), the following transaction was run and rolled back. `createrole_self_grant` was empty.

After the Revision 4 `CREATE ROLE` and `GRANT rcss_resolution_writer TO postgres WITH INHERIT FALSE, SET TRUE` statements, `pg_auth_members` contained exactly:

| role                     | member     | grantor          | ADMIN | INHERIT |   SET |
| ------------------------ | ---------- | ---------------- | ----: | ------: | ----: |
| `rcss_resolution_writer` | `postgres` | `supabase_admin` |  true |   false | false |
| `rcss_resolution_writer` | `postgres` | `postgres`       | false |   false |  true |

The first row is the PostgreSQL 16+ CREATEROLE creator grant. A rollback-only `REVOKE` by `postgres` removed only the second row; PostgreSQL rejected a revoke of the `supabase_admin`-granted row. `SET LOCAL createrole_self_grant='set'` did not alter this behavior. A third probe grant to a separate role created a third, distinguishable row and was rolled back.

The effective checks returned `postgres MEMBER=true`, `postgres SET=true`, `postgres USAGE=false`; the writer was not a member of `postgres`, `supabase_admin`, `authenticated`, or `service_role`, and could not SET ROLE to those roles. It had no database CREATE, no `public` CREATE, no `private` schema USAGE, and no callable function in `private` in the pre-13.3b database. The probe created no persistent role, schema, grant, or migration-ledger entry.

## Revised C-4 predicate

For `W = rcss_resolution_writer`, retain the exact role attributes from Revision 4:

`NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT`.

Replace the one-row `memb(W)` requirement with this exact two-row membership set on the approved local PostgreSQL 17 platform:

1. `(roleid=W, member=postgres, grantor=supabase_admin, admin_option=true, inherit_option=false, set_option=false)` — platform-created ADMIN-only membership.
2. `(roleid=W, member=postgres, grantor=postgres, admin_option=false, inherit_option=false, set_option=true)` — explicit SET-only membership from the migration statement.

The complete set of every `pg_auth_members` row where `roleid=W OR member=W` must equal those rows, including grantor and all three option fields. No third row, different grantor, different member, or option variation is allowed. `W` must be a member of no role. No role other than `postgres` may be a member of `W`.

The assertion must also check effective properties rather than infer them from catalog rows:

- `pg_has_role('postgres', W, 'SET')` is true and `pg_has_role('postgres', W, 'USAGE')` is false.
- For every extant role other than `W`, `pg_has_role(W, role, 'SET')` and `pg_has_role(W, role, 'USAGE')` are false. (The `W` self-comparison is excluded.)
- No unapproved role membership, role attribute, ACL, schema right, or object privilege can extend C-1–C-7. The existing exact effective privilege assertions remain mandatory and fail closed.
- The intended execution identity remains `current_user = W` inside W1–W5, with W1–W4 reachable only through their pinned ACL and W5 owner-only. No command may switch identity from inside a SECURITY DEFINER context.

## Security-equivalence decision and ADMIN consequences

This shape is accepted only on the platform identified by the exact grantor and option tuple above. The earlier conceptual one-row contract also gave `postgres` ADMIN, non-INHERIT and SET over `W`; the two actual rows yield those same effective member capabilities while granting no role or object privileges to `W` through inheritance. The platform-created row grants no new capability to `supabase_admin`: it is already a superuser. It is not ignored or treated as harmless.

ADMIN on `W` allows `postgres` to grant or revoke membership in `W` for other roles. That is a real administration capability. It is the same capability the original `admin_option=true` row explicitly required. PostgreSQL's CREATEROLE and migration ownership are trusted provisioning powers; any membership they create outside the two approved rows makes the next boundary assertion fail closed. In particular, a third membership is rejected even if its SET and INHERIT options are false. The writer itself has no CREATEROLE attribute, no ADMIN membership rows, and no SET or inherited-USAGE path to another role. The `supabase_admin`-grantor row does not confer role-switching or inherited privileges on `W`.

Rollback-only behavioral probes must demonstrate that (a) the exact creator-grant shape is accepted, (b) an additional member row, unauthorized member, unexpected SET or INHERIT option, or ADMIN option deviation is rejected, (c) `W` cannot invoke private financial helpers, and (d) a W-owned resolution execution context cannot obtain financial or inventory write authority. Any mismatch in the expected platform grantor or either exact row is a stop condition for migration 13.3b; the assertion must not normalize, delete, or broadly allowlist an unexpected membership.

## Revised migration step 2

Keep the Revision 4 role creation and explicit grant. Immediately assert the exact two-row C-4 membership set and the effective SET/USAGE/role-attribute conditions above. If any assertion fails, abort the migration transaction. Do not attempt to revoke the creator row or change its ADMIN option; a normal CREATEROLE migration role cannot revoke a membership granted by `supabase_admin`.
