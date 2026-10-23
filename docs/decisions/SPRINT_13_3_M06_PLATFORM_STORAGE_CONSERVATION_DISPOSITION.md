# Sprint 13.3 M-06 Platform Storage Conservation Disposition

Status: implementation evidence note; Revision 4 remains unchanged.

Revision 4 §12.6 requires an entry for every table or partitioned table in
`public`, `private`, `storage`, and `rcss_resolution`, and §12.10 specifically
classifies `storage.objects` as F with zero allowed delta and `storage.buckets`
as C with zero allowed delta.

The verified local Supabase Storage schema on PostgreSQL 17.11 exposes eight
additional `storage` relations that are absent from the Revision 4 V19
inventory:

- `buckets_analytics`
- `buckets_vectors`
- `iceberg_namespaces`
- `iceberg_tables`
- `migrations`
- `s3_multipart_uploads`
- `s3_multipart_uploads_parts`
- `vector_indexes`

The Sprint 13.3 fixture includes all eight so the §12.6 completeness check
continues to fail closed when the platform schema changes. They are tagged as
platform-managed metadata in the fixture and assigned differential class F
solely to require an exact zero delta before and after each resolution command.
This does not describe them as RCSS canonical business facts, grant the
resolution subsystem access to them, or permit any mutation. The original
Revision 4 classes for `storage.objects` and `storage.buckets` are unchanged.

This is a test-scope completion for the actual platform catalog, not a change
to the D1–D8 policies or conservation allowance. SQL suite 457 and the Node
catalog differential assert the exact supplemental relation inventory and
zero-delta treatment. If a future Supabase version adds or changes a Storage
relation, these checks stop until its scope and treatment are reviewed.
