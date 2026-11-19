begin;

-- Legacy cash carry-forward at the closing-regime cutover (CEO decisions D1, D2 and I7).
--
-- Problem (reproduced on a disposable database): once a shop with history is activated into the closing
-- regime, private.cash_session_basis only accepts count_regime = 2 or grandfathered counts as anchors, so the
-- verified legacy counts are ignored and the basis silently reverts to opening float + movements. Example:
-- legacy basis R95.00 (last verified count) became R100.00 (float), shifting expected cash by the sum of the
-- shop's historical variances.
--
-- Design: at activation, record an immutable POINTER to the one existing legacy count that the legacy engine
-- itself would have used (the latest closed session's final-attempt, non-superseded count_regime = 1 count),
-- and let cash_session_basis treat that count as an eligible anchor. No balance, float, movement or count is
-- created or changed; a later regime-2 count automatically takes over because anchors are ordered by session.
--
-- Already-activated shops are NOT backfilled: doing so would retroactively change bases that were already
-- shown. Shops with no legacy count record nothing. Unknown session order records nothing.
--
-- Platform guards: two capability checks pin a SHA-256 of private.cash_session_basis. This migration re-pins
-- them to the exact reviewed definition, and refuses to continue unless the rewritten function hashes to that
-- reviewed value. The guards are not weakened.

create table if not exists public.cash_regime_cutover_anchors (
  shop_id uuid primary key references public.shops(id) on delete restrict,
  anchor_count_id uuid not null,
  anchor_session_id uuid not null,
  anchor_counted_cents bigint not null check (anchor_counted_cents >= 0),
  evidence_class text not null default 'legacy_regime_1' check (evidence_class = 'legacy_regime_1'),
  selected_by uuid not null references auth.users(id) on delete restrict,
  selected_at timestamptz not null default clock_timestamp(),
  foreign key (shop_id, anchor_count_id) references public.cash_counts(shop_id, id) on delete restrict,
  foreign key (anchor_session_id, shop_id) references public.shop_sessions(id, shop_id) on delete restrict
);
alter table public.cash_regime_cutover_anchors enable row level security;
alter table public.cash_regime_cutover_anchors force row level security;
revoke all on public.cash_regime_cutover_anchors from public, anon, authenticated, service_role;

create or replace function private.guard_cash_cutover_anchor() returns trigger
language plpgsql security definer set search_path = '' as $function$
begin
  if tg_op <> 'INSERT' or current_setting('avyl.cash_cutover_write', true) is distinct from 'trusted' then
    raise exception 'cash cutover anchors are immutable and written only at activation' using errcode = '42501';
  end if;
  if not exists(select 1 from public.cash_counts c where c.id = new.anchor_count_id and c.shop_id = new.shop_id
      and c.shop_session_id = new.anchor_session_id and c.count_regime = 1 and c.counted_cents = new.anchor_counted_cents) then
    raise exception 'cash cutover anchor must match an existing legacy count' using errcode = '23514';
  end if;
  return new;
end $function$;
revoke all on function private.guard_cash_cutover_anchor() from public, anon, authenticated, service_role;

drop trigger if exists cash_cutover_anchor_guard on public.cash_regime_cutover_anchors;
create trigger cash_cutover_anchor_guard before insert or update or delete on public.cash_regime_cutover_anchors
  for each row execute function private.guard_cash_cutover_anchor();
drop trigger if exists cash_cutover_anchor_no_truncate on public.cash_regime_cutover_anchors;
create trigger cash_cutover_anchor_no_truncate before truncate on public.cash_regime_cutover_anchors
  for each statement execute function private.reject_closing_regime_mutation();

-- The count the legacy engine would have used as the next session's basis (see the ordering note inside).
create or replace function private.select_legacy_cash_anchor_v1(p_shop_id uuid)
returns table(anchor_count_id uuid, anchor_session_id uuid, counted_cents bigint)
language sql stable security definer set search_path = '' as $function$
  -- Ordering is the LEGACY engine's (opened_at, id), so the chosen count is exactly the one cash_session_basis_legacy
  -- used. The regime engine orders sessions by session_ordinal instead; the two agree for every healthy shop. If any
  -- two closed sessions disagree the order is not reliable and nothing is anchored (the regime engine then applies its
  -- own rules: float chain, or an explicit none).
  select c.id, c.shop_session_id, c.counted_cents
  from public.cash_counts c
  join public.shop_sessions s on s.shop_id = c.shop_id and s.id = c.shop_session_id
  where c.shop_id = p_shop_id and c.count_regime = 1 and s.state = 'closed'
    and private.closing_attempt_status(c.shop_id, c.shop_session_id, c.closing_attempt_seq) = 'closed'
    and c.closing_attempt_seq = (select max(h.seq) from public.shop_session_state_history h
        where h.shop_id = c.shop_id and h.session_id = c.shop_session_id and h.to_state = 'closing')
    and not exists(select 1 from public.cash_counts n where n.shop_id = c.shop_id and n.supersedes_count_id = c.id)
    -- A closed session of unknown order holding cash facts could sit between the anchor and the next session.
    and not exists(select 1 from public.shop_sessions u where u.shop_id = p_shop_id and u.state = 'closed' and u.session_ordinal is null
      and (exists(select 1 from public.cash_counts k where k.shop_id = u.shop_id and k.shop_session_id = u.id)
        or exists(select 1 from public.cash_movements m where m.shop_id = u.shop_id and m.shop_session_id = u.id)))
    -- The legacy engine ranks candidate sessions by opened_at alone in one of its branches, so two closed sessions that
    -- share an opened_at make the ranking ambiguous: nothing is anchored.
    and not exists(select 1 from public.shop_sessions a join public.shop_sessions b
        on b.shop_id = a.shop_id and a.id <> b.id and a.opened_at = b.opened_at
      where a.shop_id = p_shop_id and a.state = 'closed' and b.state = 'closed')
    -- Every closed session must STRICTLY precede the session that is not closed at activation (the boundary) by opened_at
    -- (the legacy fallback branch compares opened_at alone, so a tie is ambiguous) and by ordinal, so the anchor is a count
    -- the legacy engine would also have considered for that session.
    and not exists(select 1 from public.shop_sessions n join public.shop_sessions u on u.shop_id = n.shop_id and u.state = 'closed'
      where n.shop_id = p_shop_id and n.state <> 'closed'
        and (u.opened_at >= n.opened_at or u.session_ordinal > n.session_ordinal))
    -- Idle shop (no session open at activation): the next session opens later than now, so every closed session must
    -- have opened before now; a future-dated session could rank after it and the legacy engine would exclude its count.
    and not exists(select 1 from public.shop_sessions u where u.shop_id = p_shop_id and u.state = 'closed' and u.opened_at >= clock_timestamp())
    -- Ordinal order and legacy order must agree across the shop's closed sessions.
    and not exists(select 1 from public.shop_sessions a join public.shop_sessions b
        on b.shop_id = a.shop_id and a.session_ordinal < b.session_ordinal and (a.opened_at, a.id) > (b.opened_at, b.id)
      where a.shop_id = p_shop_id and a.state = 'closed' and b.state = 'closed')
  order by s.opened_at desc, s.id desc, c.recorded_at desc, c.id desc
  limit 1
$function$;
revoke all on function private.select_legacy_cash_anchor_v1(uuid) from public, anon, authenticated, service_role;

create or replace function private.record_cash_cutover_anchor_v1(p_shop_id uuid, p_activated_by uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare a record;
begin
  if exists(select 1 from public.cash_regime_cutover_anchors z where z.shop_id = p_shop_id) then
    return jsonb_build_object('anchored', true, 'replayed', true);
  end if;
  select * into a from private.select_legacy_cash_anchor_v1(p_shop_id);
  if not found then return jsonb_build_object('anchored', false, 'reason', 'no_legacy_count'); end if;
  perform set_config('avyl.cash_cutover_write', 'trusted', true);
  insert into public.cash_regime_cutover_anchors(shop_id, anchor_count_id, anchor_session_id, anchor_counted_cents, selected_by)
  values (p_shop_id, a.anchor_count_id, a.anchor_session_id, a.counted_cents, p_activated_by);
  perform set_config('avyl.cash_cutover_write', '', true);
  return jsonb_build_object('anchored', true, 'replayed', false, 'anchorCountId', a.anchor_count_id);
end $function$;
revoke all on function private.record_cash_cutover_anchor_v1(uuid, uuid) from public, anon, authenticated, service_role;

-- Owner-facing provenance (CEO decision I7). Reads only the immutable anchor and existing evidence; it never
-- alters or invents a value, and says when a later regime-2 count has taken over.
create or replace function public.owner_cash_cutover_provenance_v1(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare a public.cash_regime_cutover_anchors; ses public.shop_sessions; successor uuid; successor_date date;
begin
  perform private.require_cash_owner(p_shop_id);
  select z.* into a from public.cash_regime_cutover_anchors z where z.shop_id = p_shop_id;
  if not found then return jsonb_build_object('contractVersion', 1, 'asOf', clock_timestamp(), 'status', 'AVAILABLE', 'anchored', false); end if;
  select s.* into ses from public.shop_sessions s where s.id = a.anchor_session_id and s.shop_id = p_shop_id;
  select c.shop_session_id into successor
  from public.cash_counts c
  join public.shop_sessions cs on cs.shop_id = c.shop_id and cs.id = c.shop_session_id
  where c.shop_id = p_shop_id and cs.state = 'closed' and cs.session_ordinal > ses.session_ordinal
    and private.closing_attempt_status(c.shop_id, c.shop_session_id, c.closing_attempt_seq) = 'closed'
    and (c.count_regime = 2 or private.attempt_regime_grandfathered(c.shop_id, c.shop_session_id, c.closing_attempt_seq))
    and not exists(select 1 from public.cash_counts n where n.shop_id = c.shop_id and n.supersedes_count_id = c.id)
  order by cs.session_ordinal limit 1;
  if successor is not null then
    select s.business_date into successor_date from public.shop_sessions s where s.id = successor and s.shop_id = p_shop_id;
  end if;
  return jsonb_build_object('contractVersion', 1, 'asOf', clock_timestamp(), 'status', 'AVAILABLE', 'anchored', true, 'evidenceClass', a.evidence_class, 'anchorCountId', a.anchor_count_id,
    'anchorSessionId', a.anchor_session_id, 'anchorBusinessDate', ses.business_date,
    'countedCents', a.anchor_counted_cents::text, 'selectedAt', a.selected_at, 'supersededBySessionId', successor, 'supersededBySessionBusinessDate', successor_date);
end $function$;
revoke all on function public.owner_cash_cutover_provenance_v1(uuid) from public, anon;
grant execute on function public.owner_cash_cutover_provenance_v1(uuid) to authenticated;

do $cutover_rewrite$
declare
  s text; r text; n integer; marker text; elig text; ext text; src text; digest_after text;
  -- SHA-256 of private.cash_session_basis before and after this reviewed rewrite.
  old_digest constant text := 'f7556ac8a905f0d1439d1d172a92b73e00129d02388b284b65837944efa45dd4';
  new_digest constant text := '9efdd6b45aaa4ac079b735128711270166f82c00d07cb922da666c17abf265a9';
begin
  -- 1. Record the anchor in the same transaction as every activation.
  s := pg_catalog.pg_get_functiondef('public.activate_stock_count_regime(uuid,uuid)'::regprocedure);
  if pg_catalog.strpos(s, 'record_cash_cutover_anchor_v1') = 0 then
    marker := E'  perform set_config(''avyl.closing_regime_activation'','''',true);\n';
    n := (pg_catalog.length(s) - pg_catalog.length(pg_catalog.replace(s, marker, ''))) / pg_catalog.length(marker);
    if n <> 1 then raise exception 'activate_stock_count_regime anchor: expected 1, found %', n using errcode = 'P0001'; end if;
    execute pg_catalog.replace(s, marker, marker || E'  perform private.record_cash_cutover_anchor_v1(p_shop_id, p_activated_by);\n');
  end if;

  -- 2. Accept the recorded anchor as an eligible cash-basis anchor.
  s := pg_catalog.pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure);
  if pg_catalog.strpos(s, 'cash_regime_cutover_anchors') = 0 then
    if encode(extensions.digest(s, 'sha256'), 'hex') <> old_digest then
      raise exception 'cash_session_basis is not the reviewed definition (digest mismatch)' using errcode = 'P0001';
    end if;
    elig := '(c.count_regime=2 or private.attempt_regime_grandfathered(c.shop_id,c.shop_session_id,c.closing_attempt_seq))';
    ext := '(c.count_regime=2 or private.attempt_regime_grandfathered(c.shop_id,c.shop_session_id,c.closing_attempt_seq)'
      || ' or exists(select 1 from public.cash_regime_cutover_anchors z where z.shop_id=c.shop_id and z.anchor_count_id=c.id))';
    n := (pg_catalog.length(s) - pg_catalog.length(pg_catalog.replace(s, elig, ''))) / pg_catalog.length(elig);
    if n <> 2 then raise exception 'cash_session_basis eligibility anchors: expected 2, found %', n using errcode = 'P0001'; end if;
    execute pg_catalog.replace(s, elig, ext);
  end if;
  digest_after := encode(extensions.digest(pg_catalog.pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure), 'sha256'), 'hex');
  if digest_after <> new_digest then
    raise exception 'rewritten cash_session_basis does not match the reviewed digest' using errcode = 'P0001';
  end if;

  -- 3. Re-pin both capability guards to the reviewed digest. Each must currently hold exactly the old pin
  --    (or already the new one, which makes this migration repeatable).
  for src in select unnest(array['private.assert_closing_regime_capabilities_sprint13pre()', 'private.assert_sprint13c_capabilities()']) loop
    s := pg_catalog.pg_get_functiondef(src::regprocedure);
    if pg_catalog.strpos(s, new_digest) > 0 then continue; end if;
    n := (pg_catalog.length(s) - pg_catalog.length(pg_catalog.replace(s, old_digest, ''))) / 64;
    if n <> 1 then raise exception '% pin: expected exactly one old pin, found %', src, n using errcode = 'P0001'; end if;
    execute pg_catalog.replace(s, old_digest, new_digest);
  end loop;
end $cutover_rewrite$;

commit;
