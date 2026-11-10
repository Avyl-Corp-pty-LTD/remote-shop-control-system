begin;

-- Privacy-scoped workforce facts for the Owner Operations view. Sign-in and recorded
-- operational activity are historical facts; neither is a presence signal.
create function public.owner_operations_workforce_v1(p_shop_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  result jsonb;
  now_at timestamptz := clock_timestamp();
begin
  perform private.require_owner_dashboard(p_shop_id);

  select jsonb_build_object(
    'asOf', now_at,
    'status', 'AVAILABLE',
    'shopId', p_shop_id,
    'workers', coalesce(jsonb_agg(jsonb_build_object(
      'workerUserId', m.user_id,
      'displayName', coalesce(
        nullif(left(btrim(u.raw_user_meta_data->>'display_name'), 80), ''),
        'Worker'
      ),
      'lastSignedInAt', u.last_sign_in_at,
      'latestSession', case when latest_session.id is null then null else jsonb_build_object(
        'sessionId', latest_session.id,
        'state', upper(latest_session.state::text),
        'openedAt', latest_session.opened_at
      ) end,
      'lastActivityAt', latest_activity.received_at
    ) order by m.created_at, m.user_id), '[]'::jsonb)
  ) into result
  from public.shop_memberships m
  join auth.users u on u.id = m.user_id
  left join lateral (
    select s.id, s.state, s.opened_at
    from public.shop_sessions s
    where s.shop_id = p_shop_id and s.opened_by = m.user_id
    order by s.opened_at desc, s.id desc
    limit 1
  ) latest_session on true
  left join lateral (
    select max(o.received_at) as received_at
    from public.operations o
    where o.shop_id = p_shop_id and o.actor_user_id = m.user_id and o.actor_role = 'worker'
  ) latest_activity on true
  where m.shop_id = p_shop_id and m.role = 'worker' and m.revoked_at is null;

  return result;
end
$function$;

revoke all on function public.owner_operations_workforce_v1(uuid) from public, anon, service_role;
grant execute on function public.owner_operations_workforce_v1(uuid) to authenticated;

commit;
