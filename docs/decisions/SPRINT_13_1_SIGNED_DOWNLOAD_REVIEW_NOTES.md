# Sprint 13.1 Signed Download Review Notes

This implementation note records a narrow Storage authorization correction. It does not change the frozen Evidence Foundation design.

## Local Storage v1.68.10 operation names

The installed provider source defines the direct authenticated object GET operation as `storage.object.get_authenticated`, the standard list operation as `storage.object.list`, and signed single/multi issuance as `storage.object.sign` and `storage.object.sign_many`. The implementation's authenticated SELECT policy allows only GET and list after the evidence reader predicate succeeds. It does not allow signed URL or object-info/HEAD operations, which this application does not use for evidence retrieval.

Provider source references:

- [v1.68.10 operation names](https://github.com/supabase/storage/blob/v1.68.10/src/http/routes/operations.ts)
- [authenticated object GET route](https://github.com/supabase/storage/blob/v1.68.10/src/http/routes/object/getObject.ts)
- [object list route](https://github.com/supabase/storage/blob/v1.68.10/src/http/routes/object/listObjects.ts)
- [single signed URL route](https://github.com/supabase/storage/blob/v1.68.10/src/http/routes/object/getSignedURL.ts)
- [multi signed URL route](https://github.com/supabase/storage/blob/v1.68.10/src/http/routes/object/getSignedURLs.ts)

## Hosted activation gate

Before production activation, behaviorally verify that an authorized Owner and an authorized Worker-uploader can each read by direct authenticated GET; the required list route works with row filtering; single and multi signed-download issuance return no URL or token; revoked membership and REVOKED evidence deny direct GET; and no signed URL issued under the old policy remains within its previous token lifetime. Also complete the existing hosted Storage credential and alternate-ingress inventory.

## Rollout of the operation restriction

A signed URL minted before the operation restriction may remain usable until its configured expiry. A fresh RCSS deployment has no historical Sprint 13.1 signed URLs. For any rollout from an environment where unrestricted evidence signed-download URLs existed, wait out the configured maximum token lifetime or invalidate those capabilities before declaring immediate revocation guarantees active.

## Local Storage configuration attribution

The local `supabase/config.toml` changes are Sprint 13.1 evidence-gate configuration, not Sprint 13.2A: `[storage.s3_protocol] enabled = false` (the S3-compatible evidence path stays closed locally, per the 13.1 activation gate) and `[functions.finalize-evidence] verify_jwt = true`. Sprint 13.2A does not change either setting.

## Capability fingerprint upgrades

Critical constraint and policy fingerprints use the installed PostgreSQL `pg_get_constraintdef()` / normalized catalog output. A PostgreSQL major-version upgrade may change that output without changing equivalent semantics. Treat any fingerprint mismatch as a failed activation; review the canonical definition and intentionally re-baseline it during the upgrade. Do not weaken the assertion to avoid a false negative.
