-- Fictional local-only shop record. User accounts and passwords are provisioned separately.
insert into public.shops (id, name)
values ('00000000-0000-4000-8000-000000000001', 'AVYL Local Demo Shop')
on conflict (id) do update set name = excluded.name;
