begin;

-- Classify the new closing-regime functions in the refund consumer registry.
--
-- private.assert_refund_consumer_registry() discovers every function that references, directly or by name through
-- another function, a refund relation. The closing-regime capability assertions are registered consumers, so any
-- function that calls them is discovered as well and must be classified or the assertion (and suites 445 and 494)
-- fail with unclassified_refund_consumer. The functions below only call those assertions (or create a shop and call
-- the activation helper); none reads or writes refund data. They are classified like the existing activation
-- endpoint public.enable_closing_regime_activation (custody_reader), the nearest precedent.
--
-- This also covers the two functions added by migration 20261117110000 (applied before this registry check was
-- exercised): luna_create_first_owner_shop_v1 and activate_closing_regime_for_new_shop_v1.

insert into private.refund_consumer_registry(consumer_signature, classification)
select v.sig, 'custody_reader'
from (values
  ('private.activate_closing_regime_for_new_shop_v1(uuid,uuid)'),
  ('public.luna_create_first_owner_shop_v1(text,uuid)'),
  ('private.luna_authorize_first_owner_v1(text,interval)'),
  ('private.luna_closing_readiness_v1()'),
  ('public.luna_deployment_readiness_v1()')
) v(sig)
where to_regprocedure(v.sig) is not null
on conflict (consumer_signature) do nothing;

-- Fail the migration if anything else is still unclassified.
select private.assert_refund_consumer_registry();

commit;
