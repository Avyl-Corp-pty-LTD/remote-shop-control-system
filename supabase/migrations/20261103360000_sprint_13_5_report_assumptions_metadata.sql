begin;

-- Complete the versioned report envelope with machine-readable assumptions.
-- These are response metadata only; canonical metric sources and formulas are
-- unchanged.
do $report_assumptions$
declare spec record; source text; needle text; replacement text;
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
    needle:=$needle$'asOf',p.as_of,'status'$needle$;
    replacement:=$replacement$'asOf',p.as_of,'assumptions',jsonb_build_array($replacement$
      || array_to_string(array(select quote_literal(code) from unnest(spec.assumptions) as codes(code)),',')
      || $replacement$),'status'$replacement$;
    if pg_catalog.strpos(source,needle)=0 then
      -- Earlier additive reader corrections may already have installed the
      -- exact response metadata. Do not rewrite those bodies or fail the
      -- migration when its intended output is already present.
      if pg_catalog.strpos(source,'''assumptions''')>0 then continue; end if;
      raise exception 'report_assumptions_anchor_missing:%',spec.signature using errcode='P0001';
    end if;
    execute pg_catalog.replace(source,needle,replacement);
  end loop;
end
$report_assumptions$;

commit;
