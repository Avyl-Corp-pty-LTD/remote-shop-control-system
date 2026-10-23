begin;

-- 0336 added assumptions to the empty-period return branches. This follow-up
-- adds the same metadata to the normal return branch of every reader.
do $report_assumptions_all_states$
declare spec record; source text; pattern text; replacement text;
begin
  for spec in select * from (values
    ('public.owner_report_cash_v1(uuid,text,date)',
      array['SESSION_OPENING_BUSINESS_DATE','PERIOD_SESSIONS_SELECTED_BY_BUSINESS_DATE',
        'CASH_FROM_CANONICAL_MOVEMENTS','MISSING_OPENING_BASIS_REMAINS_UNKNOWN',
        'EXPENSE_CATEGORY_FLAGS_PRESERVED']::text[]),
    ('public.owner_report_procurement_v1(uuid,text,date)',
      array['PURCHASE_DATE_AND_SESSION_DISTINCT','PAYMENT_AND_RECEIPT_SESSIONS_DISTINCT',
        'PURCHASE_VALUE_IS_NOT_PAYMENT','RECEIPT_RECORDED_SEPARATELY']::text[]),
    ('public.owner_report_credit_v1(uuid,text,date)',
      array['CREDIT_ISSUED_BY_CANONICAL_OBLIGATION','REPAYMENTS_BY_ALLOCATION',
        'REFUND_REDUCTIONS_BY_CANONICAL_LEDGER','BALANCE_AS_OF_EVENT_TIME_BOUNDARY']::text[]),
    ('public.owner_report_stock_v1(uuid,text,date)',
      array['QUANTITY_BY_PRODUCT_AND_UNIT','MOVEMENTS_BY_CANONICAL_LEDGER',
        'SOURCE_EFFECT_NOT_COUNTED_TWICE','LEGACY_UNSEQUENCED_HISTORY_REMAINS_UNAVAILABLE']::text[])
  ) as reports(signature, assumptions)
  loop
    source:=pg_catalog.pg_get_functiondef(spec.signature::regprocedure);
    pattern:=$pattern$'asOf',p\.as_of,\s*'status'$pattern$;
    replacement:=$replacement$'asOf',p.as_of,'assumptions',jsonb_build_array($replacement$
      || array_to_string(array(select pg_catalog.quote_literal(code) from unnest(spec.assumptions) as codes(code)),',')
      || $replacement$),'status'$replacement$;
    if pg_catalog.regexp_count(source,pattern)=0 then
      if pg_catalog.strpos(source,'''assumptions''')=0 then
        raise exception 'report_assumptions_normal_return_anchor_missing:%',spec.signature using errcode='P0001';
      end if;
      continue;
    end if;
    execute pg_catalog.regexp_replace(source,pattern,replacement,'g');
  end loop;
end
$report_assumptions_all_states$;

commit;
