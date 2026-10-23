begin;
select plan(11);

-- Regression: rejected refund lifecycle commands must not become permanent A1
-- attention items when their contracts sanction no physical or financial act.
select is(private.owner_operation_effect_risk(
  '00000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000000', 'sale.refund.authorize'),
  'NO_EXTERNAL_EFFECT','refund authorization is a no-effect operation');
select is(private.owner_operation_effect_risk(
  '00000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000000', 'sale.refund.attempt_report'),
  'NO_EXTERNAL_EFFECT','refund attempt report is a no-effect operation');
select is(private.owner_operation_effect_risk(
  '00000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000000', 'sale.refund.finalize'),
  'NO_EXTERNAL_EFFECT','refund finalization is a no-effect operation');
select is(private.owner_operation_effect_risk(
  '00000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000000', 'sale.refund.cancel'),
  'NO_EXTERNAL_EFFECT','refund cancellation is a no-effect operation');
select is(private.owner_operation_effect_risk(
  '00000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000000', 'sale.refund.attempt_start'),
  'UNKNOWN_EFFECT','refund attempt start stays unknown without its canonical payload');
select is(private.owner_operation_effect_risk(
  '00000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000000', 'resolution.verify'),
  'NO_EXTERNAL_EFFECT','resolution verification records no external effect');
select is(private.owner_operation_effect_risk(
  '00000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000000', 'resolution.acknowledge'),
  'NO_EXTERNAL_EFFECT','resolution acknowledgement records no external effect');
select is(private.owner_operation_effect_risk(
  '00000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000000', 'resolution.withdraw'),
  'NO_EXTERNAL_EFFECT','resolution withdrawal records no external effect');
select is(private.owner_operation_effect_risk(
  '00000000-0000-4000-8000-000000000000', '00000000-0000-4000-8000-000000000000', 'recovery.claim_submit'),
  'NO_EXTERNAL_EFFECT','recovery claim submission records no external effect');
select ok(has_function_privilege('authenticated','private.owner_operation_effect_risk(uuid,uuid,text)','execute') is false,
  'effect-risk helper remains unavailable to authenticated callers');
select ok(has_function_privilege('service_role','private.owner_operation_effect_risk(uuid,uuid,text)','execute') is false,
  'effect-risk helper remains unavailable to service role');

select * from finish();
rollback;
