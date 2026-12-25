import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const resolutionSchema = read(
  '../supabase/migrations/20261102110000_sprint_13_3b_resolution_schema.sql',
);
const capabilities = read('../supabase/migrations/20261102160000_sprint_13_3g_capabilities.sql');
const boundaryCorrection = read(
  '../supabase/migrations/20261102180000_sprint_13_3i_final_review_corrections.sql',
);
const migrationRunner = read('./sprint4b-migration-rehearsal.run.mjs');

test('C4 remains pinned to the approved PostgreSQL 17 two-row membership graph', () => {
  const start = resolutionSchema.indexOf('create function rcss_resolution.writer_membership_shape');
  const end = resolutionSchema.indexOf('$function$;', start);
  assert.notEqual(start, -1);
  const predicate = resolutionSchema.slice(start, end);
  assert.match(
    predicate,
    /select target_writer, 'postgres'::regrole::oid, 'supabase_admin'::regrole::oid, true, false, false/u,
  );
  assert.match(
    predicate,
    /select target_writer, 'postgres'::regrole::oid, 'postgres'::regrole::oid, false, false, true/u,
  );
  assert.match(predicate, /\(select count\(\*\)=2 from actual\)/u);
  assert.match(predicate, /except all select \* from expected/u);
  assert.match(predicate, /pg_has_role\('postgres',target_writer,'SET'\)/u);
  assert.match(predicate, /not pg_catalog\.pg_has_role\('postgres',target_writer,'USAGE'\)/u);
  assert.match(predicate, /not exists\(select 1 from pg_catalog\.pg_roles r/u);
});

test('recorded cluster role graph cannot satisfy C4: one combined row is not the required two rows', () => {
  // Transcribed only from the accepted read-only role-graph snapshot. Its query
  // enumerates all pg_auth_members rows but does not include grantor, so this
  // regression relies on the independently observed row count, not a guessed
  // grantor value.
  const recordedRows = [
    {
      member: 'postgres',
      granted: 'rcss_resolution_writer',
      admin: true,
      inherit: false,
      set: true,
    },
  ];
  const recordedRole = { name: 'rcss_resolution_writer', inherit: true };
  const expectedRole = { name: 'rcss_resolution_writer', inherit: false };
  const expectedRows = [
    {
      member: 'postgres',
      granted: 'rcss_resolution_writer',
      admin: true,
      inherit: false,
      set: false,
    },
    {
      member: 'postgres',
      granted: 'rcss_resolution_writer',
      admin: false,
      inherit: false,
      set: true,
    },
  ];

  assert.equal(recordedRows.length, 1);
  assert.equal(expectedRows.length, 2);
  assert.notDeepEqual(recordedRole, expectedRole);
  assert.notEqual(recordedRows.length, expectedRows.length);
  assert.notDeepEqual(recordedRows, expectedRows);
});

test('C1 and writer-graph failure labels cascade from the C4 boundary check', () => {
  const boundaryStart = boundaryCorrection.indexOf(
    'create or replace function rcss_resolution.resolution_boundary_intact()',
  );
  const boundaryEnd = boundaryCorrection.indexOf('$function$;', boundaryStart);
  const boundary = boundaryCorrection.slice(boundaryStart, boundaryEnd);
  const c4Check = boundary.indexOf(
    'if not rcss_resolution.writer_membership_shape(w) then return false; end if;',
  );
  const objectPrivilegeChecks = boundary.indexOf(
    "if exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace\n       where c.oid>=16384 and left(n.nspname,8)<>'pg_temp_'",
  );
  assert.ok(c4Check >= 0);
  assert.ok(objectPrivilegeChecks > c4Check);
  assert.match(boundary, /has_table_privilege\(w,c\.oid,'MAINTAIN'\)/u);
  assert.match(
    boundary,
    /has_table_privilege\(w,c\.oid,'MAINTAIN'\)[\s\S]*?not \(n\.nspname='net' and c\.relname in \('http_request_queue','_http_response'\)\)/u,
  );

  const writerAssertion = capabilities.slice(
    capabilities.indexOf(
      'create or replace function rcss_resolution.assert_writer_privilege_graph()',
    ),
    capabilities.indexOf(
      '$function$;',
      capabilities.indexOf(
        'create or replace function rcss_resolution.assert_writer_privilege_graph()',
      ),
    ),
  );
  assert.match(writerAssertion, /if not rcss_resolution\.resolution_boundary_intact\(\) then/u);

  const mainAssertion = capabilities.slice(
    capabilities.indexOf('create function private.assert_sprint13_3_capabilities()'),
    capabilities.indexOf(
      '$function$;',
      capabilities.indexOf('create function private.assert_sprint13_3_capabilities()'),
    ),
  );
  assert.match(mainAssertion, /C1-C7 effective privilege graph/u);
  assert.match(mainAssertion, /C4 membership graph/u);
  assert.match(
    mainAssertion,
    /exception when others then\s+bad:=array_append\(bad,'C1-C7 writer privilege graph'\)/u,
  );
});

test('capability assertions retain SECURITY DEFINER and pinned empty search paths', () => {
  const mainAssertion = capabilities.slice(
    capabilities.indexOf('create function private.assert_sprint13_3_capabilities()'),
    capabilities.indexOf(
      '$function$;',
      capabilities.indexOf('create function private.assert_sprint13_3_capabilities()'),
    ),
  );
  const closingAssertion = capabilities.slice(
    capabilities.indexOf('create function private.assert_closing_regime_capabilities()'),
    capabilities.indexOf(
      '$function$;',
      capabilities.indexOf('create function private.assert_closing_regime_capabilities()'),
    ),
  );
  assert.match(mainAssertion, /language plpgsql security definer set search_path=''/iu);
  assert.match(closingAssertion, /language plpgsql security definer set search_path=''/iu);
  assert.match(migrationRunner, /SELECT private\.assert_closing_regime_capabilities\(\);/u);
});
