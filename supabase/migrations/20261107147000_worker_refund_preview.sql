begin;

-- Derive the Worker preview from the accepted canonical SQL projection so the
-- browser does not reproduce eligibility arithmetic. The RPC exposes the same
-- sale-level information already permitted to an Owner, but only for a current
-- same-shop Worker with an active session.
do $worker_preview$
declare source text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure);
  source:=replace(source,
    'CREATE OR REPLACE FUNCTION public.owner_sale_refund_preview_v1(p_shop_id uuid, p_sale_id uuid, p_plan jsonb DEFAULT NULL::jsonb)',
    'CREATE OR REPLACE FUNCTION public.worker_sale_refund_preview_v1(p_shop_id uuid, p_sale_id uuid, p_plan jsonb DEFAULT NULL::jsonb)');
  source:=replace(source,
    '  perform private.require_owner_dashboard(p_shop_id);',
    '  if auth.uid() is null or not exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=auth.uid() and m.role=''worker'' and m.revoked_at is null)
    or not exists(select 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.state=''active'') then
    return jsonb_build_object(''contractVersion'',1,''asOf'',statement_timestamp(),''saleId'',null,''saleReference'',null,
      ''revision'',''0'',''eligible'',false,''denialReasonCode'',''not_authorized'',''maximumRefundCents'',''0'',
      ''potentialAfterReservationReleaseCents'',''0'',''lines'',''[]''::jsonb,
      ''tenders'',jsonb_build_object(''cashCents'',''0'',''cardCents'',''0'',''creditCents'',''0''),
      ''creditConstraints'',jsonb_build_object(''obligationExists'',false,''remainingAfterRefundReservationsCents'',''0'',
        ''reservedReductionCents'',''0'',''cardReimbursementCapacityCents'',''0'',''policyCode'',''debt_first_remainder_reimbursement''),
      ''authorizationHistory'',''[]''::jsonb,''existingAuthorization'',null,
      ''planPreview'',case when p_plan is null then null else jsonb_build_object(''eligible'',false,''denialReasonCode'',''not_authorized'',''refundAmountCents'',''0'',''expectedRevision'',null) end);
  end if;');
  if position('worker_sale_refund_preview_v1' in source)=0 or position('m.role=''worker''' in source)=0
    or position('s.state=''active''' in source)=0 then raise exception 'worker_refund_preview_patch_incomplete'; end if;
  execute source;
end
$worker_preview$;

alter function public.worker_sale_refund_preview_v1(uuid,uuid,jsonb) owner to postgres;
revoke all on function public.worker_sale_refund_preview_v1(uuid,uuid,jsonb) from public,anon,service_role;
grant execute on function public.worker_sale_refund_preview_v1(uuid,uuid,jsonb) to authenticated;
insert into private.refund_consumer_registry(consumer_signature,classification)
values ('public.worker_sale_refund_preview_v1(uuid,uuid,jsonb)','financial_reader')
on conflict(consumer_signature) do update set classification=excluded.classification;

select private.assert_refund_consumer_registry();
commit;
