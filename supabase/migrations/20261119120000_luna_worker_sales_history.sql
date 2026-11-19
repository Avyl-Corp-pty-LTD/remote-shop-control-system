begin;

-- LUNA Worker Past Sales (Track B). A purpose-built, read-only history reader for an active Worker.
--
-- Product decision (2026-11-19): an active Worker may view approved transaction-history fields for
-- every sale recorded at their authorized shop, including sales entered by other Workers. This is
-- read-only visibility. It grants no write, refund, approval or cross-shop authority, and it does
-- not change any existing table, view, policy or grant: sales, sale_lines and sale_payment_view
-- keep their Owner-or-own-actor RLS boundary for every other consumer.
--
-- Output allowlist per row: saleId, reference (the canonical sale id), recordedAt (server time),
-- totalCents (the canonical recorded total, as text), kind (physical | digital | mixed), tenders
-- (cash | card | credit present on the sale, never amounts), lines (product name snapshot,
-- quantity as numeric text, unit code) and changedAfterSale (a later correction or refund event
-- exists; no amounts, states or settlement detail). Never returned: customer identity, actor or
-- Worker identity, device or operation identifiers, cash position, costs, margins or Owner-only
-- refund and amendment detail.
--
-- Credit presence comes from sales.credit_customer_id, which the sale writer sets exactly when a
-- credit portion exists (payments, including credit, must equal the sale total). The customer id
-- itself is never returned.
--
-- Cost: the item filter is a shop-scoped substring scan with no text index. Measured on a disposable
-- database with 200,000 sales and 400,000 lines in one shop, the worst case (an item that matches
-- nothing) took about 0.5 s and an unfiltered page about 60 ms, against the 5 s statement timeout.
-- Add a reviewed trigram index only if a real shop approaches an order of magnitude more history.
-- Known limitation: the asOf watermark is a timestamp, not a commit-visible snapshot, so a sale whose
-- transaction stamped recorded_at before page one but committed after it can appear on a later page.
--
-- Pagination is keyset over (recorded_at desc, id desc) under a fixed asOf watermark. The cursor is
-- a position, not a capability: authorization, shop scope and every filter are re-applied on each
-- call, and a cursor only continues the exact shop and filter set that produced it.

create function public.worker_sales_history_v1(
  p_shop_id uuid,
  p_filters jsonb default '{}'::jsonb,
  p_limit integer default 25,
  p_cursor jsonb default null
) returns jsonb
language plpgsql stable security definer set search_path='' set statement_timeout='5s'
as $function$
declare
  caller uuid:=auth.uid();
  filters jsonb:=coalesce(p_filters,'{}'::jsonb);
  page_size integer:=coalesce(p_limit,25);
  from_date date; to_date date; from_at timestamptz; to_at timestamptz;
  method_filter text; item_filter text; reference_filter text; kind_filter text;
  canonical_filters jsonb; fingerprint text;
  as_of timestamptz; after_at timestamptz; after_id uuid;
  page_rows jsonb; fetched integer; last_row jsonb; next_cursor jsonb:=null;
begin
  -- Authorization first, identically for every page: an authenticated caller with a current,
  -- unrevoked Worker membership in exactly this shop.
  if caller is null or p_shop_id is null or not exists(
      select 1 from public.shop_memberships m
      where m.shop_id=p_shop_id and m.user_id=caller and m.role='worker' and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode='42501';
  end if;

  if page_size<1 or page_size>50 then
    raise exception 'invalid_limit' using errcode='22023';
  end if;

  -- Shape checks run one at a time: SQL does not promise to short-circuit OR, and the key
  -- functions below must never see a non-object.
  if jsonb_typeof(filters)<>'object' then
    raise exception 'invalid_filter' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_object_keys(filters) k
      where k not in ('fromDate','toDate','method','item','reference','kind'))
    or exists(select 1 from jsonb_each(filters) e where jsonb_typeof(e.value) not in ('string','null')) then
    raise exception 'invalid_filter' using errcode='22023';
  end if;

  if nullif(filters->>'fromDate','') is not null then
    if (filters->>'fromDate')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'invalid_filter' using errcode='22023';
    end if;
    begin from_date:=(filters->>'fromDate')::date;
    exception when others then raise exception 'invalid_filter' using errcode='22023';
    end;
  end if;
  if nullif(filters->>'toDate','') is not null then
    if (filters->>'toDate')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'invalid_filter' using errcode='22023';
    end if;
    begin to_date:=(filters->>'toDate')::date;
    exception when others then raise exception 'invalid_filter' using errcode='22023';
    end;
  end if;
  if from_date<'2000-01-01'::date or from_date>'2100-01-01'::date
    or to_date<'2000-01-01'::date or to_date>'2100-01-01'::date then
    raise exception 'invalid_filter' using errcode='22023';
  end if;
  if from_date is not null and to_date is not null and from_date>to_date then
    raise exception 'invalid_filter' using errcode='22023';
  end if;
  -- Dates are shop calendar days (Africa/Johannesburg, the repository's business timezone); the
  -- upper day is inclusive.
  if from_date is not null then from_at:=from_date::timestamp at time zone 'Africa/Johannesburg'; end if;
  if to_date is not null then to_at:=(to_date+1)::timestamp at time zone 'Africa/Johannesburg'; end if;

  method_filter:=nullif(filters->>'method','');
  if method_filter is not null and method_filter not in ('cash','card','credit') then
    raise exception 'invalid_filter' using errcode='22023';
  end if;
  kind_filter:=nullif(filters->>'kind','');
  if kind_filter is not null and kind_filter not in ('physical','digital') then
    raise exception 'invalid_filter' using errcode='22023';
  end if;
  item_filter:=nullif(lower(btrim(filters->>'item')),'');
  if item_filter is not null and length(item_filter)>60 then
    raise exception 'invalid_filter' using errcode='22023';
  end if;
  reference_filter:=nullif(lower(btrim(filters->>'reference')),'');
  if reference_filter is not null and reference_filter!~'^[0-9a-f-]{4,36}$' then
    raise exception 'invalid_filter' using errcode='22023';
  end if;

  canonical_filters:=jsonb_build_object('fromDate',from_date,'toDate',to_date,'method',method_filter,
    'item',item_filter,'reference',reference_filter,'kind',kind_filter);
  fingerprint:=md5(p_shop_id::text||'|'||canonical_filters::text);

  if p_cursor is null then
    as_of:=statement_timestamp();
  else
    if jsonb_typeof(p_cursor)<>'object' then
      raise exception 'invalid_cursor' using errcode='22023';
    end if;
    if (select array_agg(k order by k) from jsonb_object_keys(p_cursor) k)
        is distinct from array['asOf','fingerprint','recordedAt','saleId','v']
      or p_cursor->'v' is distinct from '1'::jsonb
      or jsonb_typeof(p_cursor->'asOf')<>'string' or jsonb_typeof(p_cursor->'recordedAt')<>'string'
      or jsonb_typeof(p_cursor->'saleId')<>'string' or jsonb_typeof(p_cursor->'fingerprint')<>'string' then
      raise exception 'invalid_cursor' using errcode='22023';
    end if;
    begin
      as_of:=(p_cursor->>'asOf')::timestamptz;
      after_at:=(p_cursor->>'recordedAt')::timestamptz;
      after_id:=(p_cursor->>'saleId')::uuid;
    exception when others then raise exception 'invalid_cursor' using errcode='22023';
    end;
    if as_of>statement_timestamp() or after_at>as_of then
      raise exception 'invalid_cursor' using errcode='22023';
    end if;
    if p_cursor->>'fingerprint'<>fingerprint then
      raise exception 'cursor_filter_mismatch' using errcode='22023';
    end if;
  end if;

  with candidates as (
    select s.id,s.recorded_at,s.total_cents,s.credit_customer_id is not null has_credit
    from public.sales s
    where s.shop_id=p_shop_id
      and s.recorded_at<=as_of
      and (after_at is null or (s.recorded_at,s.id)<(after_at,after_id))
      and (from_at is null or s.recorded_at>=from_at)
      and (to_at is null or s.recorded_at<to_at)
      and (reference_filter is null or left(s.id::text,length(reference_filter))=reference_filter)
      and (method_filter is null
        or (method_filter='credit' and s.credit_customer_id is not null)
        or (method_filter in ('cash','card') and exists(select 1 from public.sale_payments x
          where x.shop_id=p_shop_id and x.sale_id=s.id and x.method=method_filter)))
      and (item_filter is null or exists(select 1 from public.sale_lines l
          where l.shop_id=p_shop_id and l.sale_id=s.id and position(item_filter in lower(l.product_name))>0))
      and (kind_filter is null or exists(select 1 from public.sale_lines l
          where l.shop_id=p_shop_id and l.sale_id=s.id
            and l.product_kind=(case kind_filter when 'physical' then 'physical' else 'digital_service' end)::public.product_kind))
    order by s.recorded_at desc,s.id desc
    limit page_size+1
  ), numbered as (
    select c.*,row_number() over(order by c.recorded_at desc,c.id desc) n from candidates c
  )
  select count(*)::integer,
    coalesce(jsonb_agg(jsonb_build_object(
      'saleId',p.id,
      'reference',p.id::text,
      'recordedAt',p.recorded_at,
      'totalCents',p.total_cents::text,
      'kind',(select case when bool_and(l.product_kind='digital_service') then 'digital'
          when bool_or(l.product_kind='digital_service') then 'mixed' else 'physical' end
        from public.sale_lines l where l.shop_id=p_shop_id and l.sale_id=p.id),
      'tenders',to_jsonb(array_remove(array[
        case when exists(select 1 from public.sale_payments x
          where x.shop_id=p_shop_id and x.sale_id=p.id and x.method='cash') then 'cash' end,
        case when exists(select 1 from public.sale_payments x
          where x.shop_id=p_shop_id and x.sale_id=p.id and x.method='card') then 'card' end,
        case when p.has_credit then 'credit' end],null)),
      'lines',(select coalesce(jsonb_agg(jsonb_build_object('name',l.product_name,
          'quantity',l.quantity::text,'unitCode',l.unit_code) order by l.line_number),'[]'::jsonb)
        from public.sale_lines l where l.shop_id=p_shop_id and l.sale_id=p.id),
      'changedAfterSale',exists(select 1 from public.sale_amendments a
        where a.shop_id=p_shop_id and a.sale_id=p.id)
    ) order by p.recorded_at desc,p.id desc) filter(where p.n<=page_size),'[]'::jsonb)
  into fetched,page_rows
  from numbered p;

  if fetched>page_size then
    last_row:=page_rows->(page_size-1);
    next_cursor:=jsonb_build_object('v',1,'asOf',as_of,'recordedAt',last_row->'recordedAt',
      'saleId',last_row->'saleId','fingerprint',fingerprint);
  end if;

  return jsonb_build_object('contractVersion',1,'asOf',as_of,'filters',canonical_filters,
    'rows',page_rows,'hasMore',fetched>page_size,'nextCursor',next_cursor);
end
$function$;

alter function public.worker_sales_history_v1(uuid,jsonb,integer,jsonb) owner to postgres;
revoke all on function public.worker_sales_history_v1(uuid,jsonb,integer,jsonb) from public,anon,service_role;
grant execute on function public.worker_sales_history_v1(uuid,jsonb,integer,jsonb) to authenticated;

commit;
