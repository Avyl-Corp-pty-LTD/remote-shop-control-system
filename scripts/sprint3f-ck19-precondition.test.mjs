import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const migration = readFileSync(
  new URL(
    '../supabase/migrations/20261106030000_phase_2_sprint_3a_ck19_capability_alignment.sql',
    import.meta.url,
  ),
  'utf8',
);
const normalizationMigration = readFileSync(
  new URL(
    '../supabase/migrations/20261106210000_phase_2_sprint_3f_ck19_reference_normalization.sql',
    import.meta.url,
  ),
  'utf8',
);

test('Sprint 3A CK19 migration pins the accepted predecessor deparse', () => {
  assert.match(
    migration,
    /\(\(\(note IS NULL\) OR \(\(\(length\(note\) >= 1\) AND \(length\(note\) <= 200\)\) AND \(note !~ ''\[\[:cntrl:\]\]''::text\) AND \(note !~ ''\[0-9\]\{13,\}''::text\)\)\) AND \(authorizing_role = ''owner''::shop_role\)\)/u,
  );
  assert.match(
    migration,
    /actual_columns is distinct from array\['note', 'authorizing_role'\]::text\[\]/u,
  );
  assert.match(migration, /and c\.convalidated/u);
  assert.match(migration, /perform private\.assert_required_check_semantics\(\)/u);
});

test('Sprint 3F normalizes the installed CK19 constraint and checker reference atomically', () => {
  assert.match(normalizationMigration, /begin;[\s\S]*?do \$ck19_reference_normalization\$/u);
  assert.match(
    normalizationMigration,
    /actual_expression is distinct from\s+'\(\(\(note IS NULL\) OR \(\(\(length\(note\) >= 1\) AND \(length\(note\) <= 200\)\) AND \(note !~ ''\[\[:cntrl:\]\]''::text\) AND \(note !~ ''\[0-9\]\{13,\}''::text\)\)\) AND \(authorizing_role = ''owner''::shop_role\)\)'/u,
  );
  assert.match(normalizationMigration, /array\['note', 'authorizing_role'\]::text\[\]/u);
  assert.match(normalizationMigration, /and c\.convalidated/u);
  assert.match(normalizationMigration, /drop constraint shop_session_close_exceptions_ck19/u);
  assert.match(normalizationMigration, /length\(note\) >= 1\s+AND length\(note\) <= 200/u);
  assert.match(
    normalizationMigration,
    /actual_expression is distinct from\s+'\(\(\(note IS NULL\) OR \(\(length\(note\) >= 1\) AND \(length\(note\) <= 200\) AND \(note !~ ''\[\[:cntrl:\]\]''::text\) AND \(note !~ ''\[0-9\]\{13,\}''::text\)\)\) AND \(authorizing_role = ''owner''::shop_role\)\)'/u,
  );
  assert.match(normalizationMigration, /validate constraint shop_session_close_exceptions_ck19/u);
  assert.match(normalizationMigration, /perform private\.assert_required_check_semantics\(\)/u);
  assert.match(normalizationMigration, /commit;/u);
});
