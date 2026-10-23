import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

const local = localSupabaseEnvironment();
const parsed = new URL(local.DB_URL);
assert.ok(
  ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname),
  'evidence compatibility checks require loopback PostgreSQL',
);
assert.equal(parsed.pathname, '/postgres');
const output = execFileSync(
  'psql',
  [
    local.DB_URL,
    '-X',
    '-A',
    '-t',
    '-q',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    String.raw`
select jsonb_build_object(
 'old', (select to_jsonb(k) from private.evidence_kind_registry k where kind_code='operation_resolution_support' and kind_version=1),
 'resolution', (select to_jsonb(k) from private.evidence_kind_registry k where kind_code='operation_resolution_support' and kind_version=2),
 'claim', (select to_jsonb(k) from private.evidence_kind_registry k where kind_code='local_recovery_claim_support' and kind_version=1),
 'binding', pg_get_functiondef('private.evidence_binding_valid(uuid)'::regprocedure),
 'subject', pg_get_functiondef('private.resolve_evidence_subject(text,uuid)'::regprocedure))::text`,
  ],
  { encoding: 'utf8' },
).trim();
const state = JSON.parse(output);
let assertions = 0;
function check(value, message) {
  assertions++;
  assert.ok(value, message);
}
assertions++;
assert.equal(
  state.old.enabled_for_intent,
  false,
  'v1 resolution support remains compatibility-only',
);
check(state.resolution.enabled_for_intent, 'v2 resolution evidence accepts new upload intents');
check(
  state.resolution.canonical_subject_type === 'operation',
  'resolution evidence retains the operation subject contract',
);
check(
  state.resolution.allowed_operation_types.includes('sale.create') &&
    state.resolution.allowed_operation_types.includes('sale.refund.finalize'),
  'v2 supports reviewed operation evidence subjects',
);
check(
  !state.resolution.allowed_operation_types.includes('recovery.claim_submit'),
  'resolution kind does not absorb local claim evidence',
);
check(
  state.claim.enabled_for_intent &&
    state.claim.allowed_operation_types.length === 1 &&
    state.claim.allowed_operation_types[0] === 'recovery.claim_submit',
  'claim evidence is separately versioned and limited to claim submission',
);
check(
  state.binding.includes("when 'operation_resolution_support'") &&
    state.binding.includes('resolution_subject_eligible'),
  'binding validator requires an eligible canonical operation subject',
);
check(
  state.binding.includes("when 'local_recovery_claim_support'") &&
    state.binding.includes('local_recovery_claims'),
  'binding validator anchors claim evidence to a stored canonical claim',
);
check(
  state.subject.includes("when 'local_recovery_claim_support'") &&
    state.subject.includes('submit_operation_id'),
  'subject resolver exposes claim submission provenance for compatibility checks',
);
console.log(
  `Evidence resolution kinds passed (${assertions} assertions; v1 compatibility, v2 operation support, isolated LOCAL_RECOVERY evidence).`,
);
