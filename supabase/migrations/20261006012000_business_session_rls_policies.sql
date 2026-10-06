begin;
create policy shop_sessions_select_active_members on public.shop_sessions
  for select to authenticated using ((select private.is_active_shop_member(shop_id)));
create policy shop_session_history_select_active_members on public.shop_session_state_history
  for select to authenticated using ((select private.is_active_shop_member(shop_id)));
grant select on public.shop_sessions, public.shop_session_state_history to authenticated;
commit;
