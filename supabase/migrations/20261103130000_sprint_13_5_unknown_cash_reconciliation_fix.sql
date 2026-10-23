begin;

-- R2 is UNKNOWN when the canonical opening basis is unavailable; never report a pass without it.
create or replace function public.owner_report_cash_v1(p_shop_id uuid,p_period text,p_anchor_date date default null)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare p record; report_quality text:='COMPLETE'; r2 text:='PASS'; session_rows jsonb; totals jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select * into p from private.owner_report_period_v1(p_shop_id,p_period,p_anchor_date);
  if p.period_status='NO_SESSIONS_IN_PERIOD' then
    return jsonb_build_object('definitionVersion',1,'report','cash','period',jsonb_build_object(
      'kind',p_period,'from',p.from_date,'toExclusive',p.to_date,'status',p.period_status,
      'sessionCount',0,'sessions',p.sessions),'asOf',p.as_of,'status','NO_SESSIONS_IN_PERIOD',
      'quality','UNAVAILABLE','metrics',null,'reconciliation',null);
  end if;
  with chosen as (select (x->>'sessionId')::uuid id from jsonb_array_elements(p.sessions) x),
  sessions as (
    select s.id,s.business_date,s.state,s.opened_at,s.closed_at,b.basis_cents,b.basis_source,
      coalesce(m.movement_net,0) movement_net,
      case when b.basis_cents is null then null else b.basis_cents::numeric+coalesce(m.movement_net,0) end expected,
      m.movement_rows,
      c.count_id,c.counted,c.variance,
      coalesce(d.actual,0) deposits_actual,coalesce(d.expected,0) deposits_expected,
      coalesce(d.variance,0) deposits_variance
    from chosen x join public.shop_sessions s on s.id=x.id and s.shop_id=p_shop_id
    cross join lateral private.cash_session_basis(s.shop_id,s.id) b
    left join lateral (
      select sum(cm.delta_cents::numeric) movement_net,count(*) movement_rows
      from public.cash_movements cm where cm.shop_id=s.shop_id and cm.shop_session_id=s.id
    ) m on true
    left join lateral (
      select cc.id count_id,cc.counted_cents counted,cc.variance_cents variance
      from public.cash_counts cc
      where cc.shop_id=s.shop_id and cc.shop_session_id=s.id
        and not exists(select 1 from public.cash_counts successor where successor.shop_id=cc.shop_id and successor.supersedes_count_id=cc.id)
        and cc.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h
          where h.shop_id=s.shop_id and h.session_id=s.id and h.to_state='closing')
      order by cc.recorded_at desc,cc.id desc limit 1
    ) c on true
    left join lateral (
      select sum(x.amount_cents::numeric) actual,sum(x.expected_deposit_cents::numeric) expected,
        sum(x.variance_cents::numeric) variance from public.bank_deposits x
      where x.shop_id=s.shop_id and x.shop_session_id=s.id
    ) d on true
  ),
  category_totals as (
    select coalesce(jsonb_agg(jsonb_build_object('category',x.category_code,'isOperatingExpense',x.is_operating_expense,
      'amountCents',x.amount::text,'count',x.row_count) order by x.category_code),'[]'::jsonb) value,
      coalesce(sum(x.amount) filter(where x.is_operating_expense),0) operating,
      coalesce((select sum(e.amount_cents::numeric) from public.expenses e join chosen s on s.id=e.shop_session_id
        where e.shop_id=p_shop_id and e.payment_source='till_cash'),0) till_cash,
      coalesce((select sum(e.amount_cents::numeric) from public.expenses e join chosen s on s.id=e.shop_session_id
        where e.shop_id=p_shop_id and e.payment_source='non_till'),0) non_till
    from (select e.category_code,c.is_operating_expense,
      sum(e.amount_cents::numeric) amount,count(*) row_count
      from public.expenses e join public.expense_categories c on c.code=e.category_code
      join chosen s on s.id=e.shop_session_id where e.shop_id=p_shop_id
      group by e.category_code,c.is_operating_expense) x
  ), movement_types as (
    select coalesce(jsonb_agg(jsonb_build_object('movementType',x.movement_type,'deltaCents',x.delta::text,
      'count',x.row_count) order by x.movement_type),'[]'::jsonb) value,
      coalesce(sum(x.delta),0) delta
    from (select movement_type,sum(delta_cents::numeric) delta,count(*) row_count
      from public.cash_movements m join chosen s on s.id=m.shop_session_id
      where m.shop_id=p_shop_id group by movement_type) x
  ), r2_source_check as (
    select exists(
      select 1 from public.expenses e join chosen s on s.id=e.shop_session_id
      left join public.cash_movements m on m.shop_id=e.shop_id and m.expense_id=e.id
      where e.shop_id=p_shop_id and ((e.payment_source='till_cash' and
        (m.id is null or m.movement_type<>'cash_expense' or m.delta_cents<>-e.amount_cents))
        or (e.payment_source='non_till' and m.id is not null))
    ) mismatch
  )
  select (select coalesce(jsonb_agg(jsonb_build_object('sessionId',s.id,'businessDate',s.business_date,
      'state',upper(s.state::text),'openedAt',s.opened_at,'closedAt',s.closed_at,
      'openingCashCents',s.basis_cents::text,'openingBasisSource',s.basis_source,
      'openingBasisKnown',s.basis_cents is not null,'movementNetCents',s.movement_net::text,
      'expectedClosingCashCents',s.expected::text,'countId',s.count_id,
      'countedCashCents',s.counted::text,'cashVarianceCents',s.variance::text,
      'depositActualCents',s.deposits_actual::text,'depositExpectedCents',s.deposits_expected::text,
      'depositVarianceCents',s.deposits_variance::text)
      order by s.business_date,s.opened_at,s.id),'[]'::jsonb) from sessions s),
    jsonb_build_object('movementTypes',mt.value,'expenseCategories',ct.value,
      'operatingExpenseCents',ct.operating::text,'tillCashExpenseCents',ct.till_cash::text,
      'nonTillExpenseCents',ct.non_till::text,
      'depositActualCents',(select coalesce(sum(s.deposits_actual),0)::text from sessions s),
      'depositExpectedCents',(select coalesce(sum(s.deposits_expected),0)::text from sessions s),
      'depositVarianceCents',(select coalesce(sum(s.deposits_variance),0)::text from sessions s)),
    (select case when bool_or(s.basis_cents is null) then 'UNKNOWN' when p.period_status='IN_PROGRESS' then 'INCOMPLETE' else 'GOOD' end from sessions s),
    case when (select mismatch from r2_source_check) then 'MISMATCH'
      when (select bool_or(s.basis_cents is null) from sessions s) then 'UNKNOWN' else 'PASS' end
  into session_rows,totals,report_quality,r2 from category_totals ct cross join movement_types mt;
  if r2='MISMATCH' then report_quality:='NEEDS_ATTENTION';
  elsif report_quality='UNKNOWN' then null;
  end if;
  return jsonb_build_object('definitionVersion',1,'report','cash','period',jsonb_build_object(
    'kind',p_period,'from',p.from_date,'toExclusive',p.to_date,'status',p.period_status,
    'sessionCount',p.session_count,'sessions',p.sessions),'asOf',p.as_of,'status','AVAILABLE',
    'quality',report_quality,'metrics',jsonb_build_object('sessions',session_rows,'totals',totals),
    'reconciliation',jsonb_build_object('R2',r2,
      'expectedClosingEqualsOpeningPlusMovements',r2='PASS'));
end
$function$;
revoke all on function public.owner_report_cash_v1(uuid,text,date) from public,anon,service_role;
grant execute on function public.owner_report_cash_v1(uuid,text,date) to authenticated;
commit;
