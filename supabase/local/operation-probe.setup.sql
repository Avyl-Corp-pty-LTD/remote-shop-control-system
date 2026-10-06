begin;

insert into public.operation_types(code,min_payload_version,max_payload_version)
values ('system.probe',1,1)
on conflict (code) do nothing;

create or replace function public.submit_system_probe(p_envelope jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare begun jsonb; outcome text; operation_id uuid; shop_id uuid; result_code text; metadata jsonb;
begin
  begun := private.begin_operation(p_envelope,'system.probe');
  if begun->>'kind' <> 'execute' then return begun; end if;
  if p_envelope#>>'{payload,failAfterClaim}' = 'true' then
    raise exception 'probe_injected_failure' using errcode='40001';
  end if;
  operation_id := (p_envelope->>'operationId')::uuid;
  shop_id := (p_envelope->>'shopId')::uuid;
  outcome := coalesce(p_envelope#>>'{payload,outcome}', 'accepted');
  if outcome not in ('accepted','rejected','needs_attention') then outcome := 'accepted'; end if;
  result_code := coalesce(p_envelope#>>'{payload,resultCode}', outcome);
  metadata := coalesce(p_envelope#>'{payload,resultMetadata}', '{}'::jsonb);
  return private.finish_operation(shop_id,operation_id,outcome,result_code,metadata);
end;
$function$;
revoke all on function public.submit_system_probe(jsonb) from public,anon,authenticated;
grant execute on function public.submit_system_probe(jsonb) to authenticated;

commit;
