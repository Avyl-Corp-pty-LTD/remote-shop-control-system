-- Fictional local-only shop record. User accounts and passwords are provisioned separately.
insert into public.shops (id, name)
values ('00000000-0000-4000-8000-000000000001', 'AVYL Local Demo Shop')
on conflict (id) do update set name = excluded.name;

-- Local-only random identity keys. Production key provisioning is external.
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'identity_enc_v1', 'Local customer identity encryption key')
where not exists (select 1 from vault.secrets where name='identity_enc_v1');
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'identity_blind_v1', 'Local customer identity blind-index key')
where not exists (select 1 from vault.secrets where name='identity_blind_v1');
