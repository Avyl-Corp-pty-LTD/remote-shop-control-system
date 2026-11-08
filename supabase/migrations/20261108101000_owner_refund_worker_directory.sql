begin;

create or replace function public.owner_refund_policy_v1(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); policy private.shop_refund_policies;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select * into policy from private.shop_refund_policies p
    where p.shop_id=p_shop_id order by p.version_number desc limit 1;
  if policy.shop_id is null then return jsonb_build_object('available',false,'code','policy_not_configured'); end if;
  return jsonb_build_object('available',true,'version',policy.version_number,'effectiveAt',policy.effective_at,
    'returnWindowDays',policy.return_window_days,'workerPerRefundCents',policy.worker_per_refund_cents::text,
    'workerDailyCents',policy.worker_daily_cents::text,'shopDailyCents',policy.shop_daily_cents::text,
    'allowedReasons',policy.allowed_reasons,'allowedConditions',policy.allowed_conditions,'requireReturn',policy.require_return,
    'allowCardFundedCash',policy.allow_card_funded_cash,'ownerApprovalReasons',policy.owner_approval_reasons,
    'blockedReasons',policy.blocked_reasons,'repeatRefundThreshold',policy.repeat_refund_threshold,
    'workers',(select coalesce(jsonb_agg(jsonb_build_object(
       'workerUserId',m.user_id,
       'workerDisplayName',coalesce(nullif(btrim(u.raw_user_meta_data->>'display_name'),''),'Worker '||right(m.user_id::text,4)),
       'perRefundCents',coalesce(a.per_refund_cents,0)::text,
       'dailyCents',coalesce(a.daily_cents,0)::text,
       'enabled',coalesce(a.enabled,false)
     ) order by m.user_id),'[]'::jsonb)
     from public.shop_memberships m
     left join private.shop_refund_worker_authority a on a.shop_id=m.shop_id and a.worker_user_id=m.user_id
     left join auth.users u on u.id=m.user_id
     where m.shop_id=p_shop_id and m.role='worker' and m.revoked_at is null),
    'history',(select coalesce(jsonb_agg(jsonb_build_object('version',h.version_number,'kind',h.change_kind,
       'actorUserId',h.actor_user_id,'subjectUserId',h.subject_user_id,'recordedAt',h.recorded_at,
       'snapshot',h.policy_snapshot) order by h.recorded_at desc),'[]'::jsonb)
       from private.shop_refund_policy_audit h where h.shop_id=p_shop_id));
end
$function$;

commit;
