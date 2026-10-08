begin;

-- The recreated obligation view accidentally retained service_role's inherited
-- relation capabilities. The application contract grants authenticated read
-- access only; no API role may mutate the view or invoke its maintenance hooks.
revoke all on public.credit_obligation_view from public, anon, service_role;
grant select on public.credit_obligation_view to authenticated;

commit;
