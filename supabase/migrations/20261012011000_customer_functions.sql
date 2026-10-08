begin;

create function private.customer_key(secret_name text) returns text language plpgsql stable security definer set search_path=''
as $f$ declare k text; begin
 select ds.decrypted_secret into k from vault.decrypted_secrets ds where ds.name=secret_name limit 1;
 if k is null or length(k)<32 then raise exception 'identity service unavailable' using errcode='55000'; end if;
 return k;
end $f$;

create function private.normalize_phone(input_phone text) returns text language plpgsql immutable set search_path=''
as $f$ declare p text:=btrim(input_phone); begin
 if p ~ '^0[0-9]{9}$' then return '+27'||substr(p,2); end if;
 if p ~ '^27[0-9]{9}$' then return '+'||p; end if;
 if p ~ '^[+]27[0-9]{9}$' then return p; end if;
 return null;
end $f$;

create function private.normalize_sa_id(input_id text) returns text language plpgsql stable set search_path=''
as $f$ declare v text; yy integer; mm integer; dd integer; yyyy integer; s integer:=0; i integer; d integer; begin
 if input_id is null then return null; end if;
 v:=btrim(input_id);
 if v !~ '^[0-9]{13}$' then return null; end if;
 yy:=substr(v,1,2)::integer; mm:=substr(v,3,2)::integer; dd:=substr(v,5,2)::integer;
 yyyy:=case when yy <= extract(year from current_date)::integer % 100 then 2000+yy else 1900+yy end;
 begin perform make_date(yyyy,mm,dd); exception when others then return null; end;
 if substr(v,11,1) not in ('0','1') then return null; end if;
 for i in 1..12 loop
   d:=substr(v,i,1)::integer;
   if i%2=0 then d:=d*2; if d>9 then d:=d-9; end if; end if;
   s:=s+d;
 end loop;
 if (10-(s%10))%10 <> substr(v,13,1)::integer then return null; end if;
 return v;
end $f$;

create function private.identity_blind(target_shop uuid, normalized_id text, key_version smallint) returns bytea
language sql stable security definer set search_path=''
as $f$ select extensions.hmac(convert_to(target_shop::text||':'||normalized_id,'UTF8'),convert_to(private.customer_key('identity_blind_v'||key_version::text),'UTF8'),'sha256') $f$;

create function private.identity_encrypt(target_shop uuid,target_customer uuid,normalized_id text,key_version smallint) returns bytea
language sql stable security definer set search_path=''
as $f$ select extensions.pgp_sym_encrypt(jsonb_build_object('shop_id',target_shop,'customer_id',target_customer,'normalized_id',normalized_id)::text,private.customer_key('identity_enc_v'||key_version::text),'cipher-algo=aes256,compress-algo=0') $f$;

create function private.identity_decrypt(target_shop uuid,target_customer uuid,cipher bytea,key_version smallint) returns text
language plpgsql stable security definer set search_path=''
as $f$ declare envelope jsonb; begin
 envelope:=extensions.pgp_sym_decrypt(cipher,private.customer_key('identity_enc_v'||key_version::text))::jsonb;
 if envelope->>'shop_id' is distinct from target_shop::text or envelope->>'customer_id' is distinct from target_customer::text then raise exception 'identity envelope mismatch' using errcode='55000'; end if;
 return envelope->>'normalized_id';
exception when others then raise exception 'identity envelope mismatch' using errcode='55000';
end $f$;

create function public.register_customer(p_shop_id uuid,p_customer_id uuid,p_name text,p_surname text,p_phone text,p_id_number text,p_identity_inspected boolean)
returns jsonb language plpgsql security definer set search_path=''
as $f$ declare actor uuid:=auth.uid(); actor_role public.shop_role; norm_id text; phone text; blind bytea; owner_id uuid; profile public.customer_profile_versions; begin
 if actor is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
 if p_identity_inspected is distinct from true then return jsonb_build_object('ok',false,'code','invalid_identity'); end if;
 select m.role into actor_role from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null for share;
 if actor_role is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
 norm_id:=private.normalize_sa_id(p_id_number); phone:=private.normalize_phone(p_phone);
 if norm_id is null or phone is null or nullif(btrim(p_name),'') is null or nullif(btrim(p_surname),'') is null then return jsonb_build_object('ok',false,'code','invalid_identity'); end if;
 blind:=private.identity_blind(p_shop_id,norm_id,1::smallint);
 perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||p_customer_id::text,0));
 select * into profile from public.customer_profile_versions x where x.shop_id=p_shop_id and x.customer_id=p_customer_id order by version_no desc limit 1;
 if found then
   if profile.name=btrim(p_name) and profile.surname=btrim(p_surname) and profile.phone_e164=phone and exists(select 1 from private.customer_identity_versions i where i.shop_id=p_shop_id and i.customer_id=p_customer_id and i.blind_index=blind) then return jsonb_build_object('ok',true,'code','registered','customerId',p_customer_id,'replayed',true); end if;
   return jsonb_build_object('ok',false,'code','customer_id_conflict');
 end if;
 perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||encode(blind,'hex'),1));
 select r.customer_id into owner_id from private.customer_identity_reservations r where r.shop_id=p_shop_id and r.blind_index=blind;
 if owner_id is not null and owner_id<>p_customer_id then return jsonb_build_object('ok',false,'code','customer_already_registered'); end if;
 perform set_config('avyl.customer_write','trusted:'||p_shop_id::text||':'||p_customer_id::text,true);
 insert into public.customers(shop_id,id,created_by) values(p_shop_id,p_customer_id,actor);
 insert into public.customer_profile_versions(shop_id,customer_id,version_no,name,surname,phone_e164,recorded_by) values(p_shop_id,p_customer_id,1,btrim(p_name),btrim(p_surname),phone,actor);
 insert into private.customer_identity_reservations(shop_id,blind_index,blind_key_version,customer_id) values(p_shop_id,blind,1,p_customer_id) on conflict(shop_id,blind_index) do nothing;
 if not exists(select 1 from private.customer_identity_reservations r where r.shop_id=p_shop_id and r.blind_index=blind and r.customer_id=p_customer_id) then return jsonb_build_object('ok',false,'code','customer_already_registered'); end if;
 insert into private.customer_identity_versions(shop_id,customer_id,version_no,id_ciphertext,encryption_key_version,blind_index,blind_key_version,verification_method,verified_by,verified_at,recorded_by)
 values(p_shop_id,p_customer_id,1,private.identity_encrypt(p_shop_id,p_customer_id,norm_id,1::smallint),1,blind,1,'physical_id_inspected',actor,clock_timestamp(),actor);
 perform set_config('avyl.customer_write','untrusted',true);
 return jsonb_build_object('ok',true,'code','registered','customerId',p_customer_id,'replayed',false);
end $f$;

create function public.revise_customer(p_shop_id uuid,p_customer_id uuid,p_name text,p_surname text,p_phone text,p_id_number text,p_identity_inspected boolean)
returns jsonb language plpgsql security definer set search_path=''
as $f$ declare actor uuid:=auth.uid(); phone text; norm_id text; prof public.customer_profile_versions; ident private.customer_identity_versions; next_profile integer; next_ident integer; blind bytea; existing bytea; begin
 if actor is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
 perform 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role='owner' and m.revoked_at is null for share;
 if not found then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
 perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||p_customer_id::text,0));
 if not exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) then return jsonb_build_object('ok',false,'code','customer_not_found'); end if;
 phone:=private.normalize_phone(p_phone); if phone is null or nullif(btrim(p_name),'') is null or nullif(btrim(p_surname),'') is null then return jsonb_build_object('ok',false,'code','invalid_profile'); end if;
 select * into prof from public.customer_profile_versions p where p.shop_id=p_shop_id and p.customer_id=p_customer_id order by p.version_no desc limit 1;
 select * into ident from private.customer_identity_versions i where i.shop_id=p_shop_id and i.customer_id=p_customer_id order by i.version_no desc limit 1;
 norm_id:=private.normalize_sa_id(p_id_number);
 if p_id_number is not null and (norm_id is null or p_identity_inspected is distinct from true) then return jsonb_build_object('ok',false,'code','invalid_identity'); end if;
 if p_id_number is not null then blind:=private.identity_blind(p_shop_id,norm_id,1::smallint); else blind:=ident.blind_index; end if;
 existing:=ident.blind_index;
 perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||encode(blind,'hex'),1));
 if p_id_number is not null and exists(select 1 from private.customer_identity_reservations r where r.shop_id=p_shop_id and r.blind_index=blind and r.customer_id<>p_customer_id) then return jsonb_build_object('ok',false,'code','customer_already_registered'); end if;
 perform set_config('avyl.customer_write','trusted:'||p_shop_id::text||':'||p_customer_id::text,true);
 next_profile:=prof.version_no+1;
 insert into public.customer_profile_versions(shop_id,customer_id,version_no,name,surname,phone_e164,recorded_by) values(p_shop_id,p_customer_id,next_profile,btrim(p_name),btrim(p_surname),phone,actor);
 if p_id_number is not null and blind is distinct from existing then
   insert into private.customer_identity_reservations(shop_id,blind_index,blind_key_version,customer_id) values(p_shop_id,blind,1,p_customer_id) on conflict(shop_id,blind_index) do nothing;
   if not exists(select 1 from private.customer_identity_reservations r where r.shop_id=p_shop_id and r.blind_index=blind and r.customer_id=p_customer_id) then return jsonb_build_object('ok',false,'code','customer_already_registered'); end if;
   next_ident:=ident.version_no+1;
   insert into private.customer_identity_versions(shop_id,customer_id,version_no,id_ciphertext,encryption_key_version,blind_index,blind_key_version,verification_method,verified_by,verified_at,recorded_by)
   values(p_shop_id,p_customer_id,next_ident,private.identity_encrypt(p_shop_id,p_customer_id,norm_id,1::smallint),1,blind,1,'physical_id_inspected',actor,clock_timestamp(),actor);
 end if;
 perform set_config('avyl.customer_write','untrusted',true);
 return jsonb_build_object('ok',true,'code','revised','customerId',p_customer_id,'profileVersion',next_profile,'identityVersion',case when blind is distinct from existing then next_ident else ident.version_no end);
end $f$;

create function public.reveal_customer_id_number(p_shop_id uuid,p_customer_id uuid,p_context text)
returns jsonb language plpgsql security definer set search_path=''
as $f$ declare actor uuid:=auth.uid(); actor_role public.shop_role; membership_active boolean:=false; allowed boolean:=false; ident private.customer_identity_versions; revealed text; count_hour integer; begin
 if actor is null then return jsonb_build_object('allowed',false,'code','not_authorized','idNumber',null); end if;
 perform pg_advisory_xact_lock(hashtextextended('customer-reveal:'||actor::text,2));
 if p_context not in ('repayment','identity_confirmation','owner_review') then p_context:='owner_review'; end if;
 select m.role,(m.revoked_at is null) into actor_role,membership_active from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor order by (m.revoked_at is null) desc limit 1 for share;
 if membership_active and actor_role='owner' then allowed:=p_context in ('repayment','identity_confirmation','owner_review');
 elsif membership_active and actor_role='worker' then allowed:=p_context in ('repayment','identity_confirmation') and exists(select 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.state='active');
 end if;
 if not exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) then allowed:=false; end if;
 select count(*) into count_hour from private.customer_identity_reveal_audit a where a.shop_id=p_shop_id and a.actor_user_id=actor and a.revealed_at>clock_timestamp()-interval '1 hour' and a.outcome='allowed';
 if count_hour>=10 then allowed:=false; end if;
 if (select count(*) from private.customer_identity_reveal_audit a where a.shop_id=p_shop_id and a.actor_user_id=actor and a.customer_id=p_customer_id and a.revealed_at>clock_timestamp()-interval '1 hour' and a.outcome='allowed')>=3 then allowed:=false; end if;
 if allowed then
   select * into ident from private.customer_identity_versions i where i.shop_id=p_shop_id and i.customer_id=p_customer_id order by i.version_no desc limit 1;
   if not found then allowed:=false; end if;
 end if;
 insert into private.customer_identity_reveal_audit(shop_id,customer_id,actor_user_id,actor_role,reveal_context,outcome) values(p_shop_id,case when exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) then p_customer_id else null end,actor,coalesce(actor_role,'worker'::public.shop_role),p_context,case when allowed then 'allowed' else 'denied' end);
 if not allowed then return jsonb_build_object('allowed',false,'code','not_authorized','idNumber',null); end if;
 revealed:=private.identity_decrypt(p_shop_id,p_customer_id,ident.id_ciphertext,ident.encryption_key_version);
 return jsonb_build_object('allowed',true,'code','revealed','idNumber',revealed);
end $f$;

create view public.customer_directory with (security_invoker=true) as
 select c.shop_id,c.id as customer_id,p.name,p.surname,p.phone_e164,true as identity_verified,i.verified_at
 from public.customers c join lateral(select * from public.customer_profile_versions p0 where p0.shop_id=c.shop_id and p0.customer_id=c.id order by p0.version_no desc limit 1)p on true
 join lateral(select * from private.customer_identity_versions i0 where i0.shop_id=c.shop_id and i0.customer_id=c.id order by i0.version_no desc limit 1)i on true;
create view public.customer_identity_reveal_audit_view with (security_invoker=true) as
 select shop_id,customer_id,actor_user_id,actor_role,revealed_at,reveal_context,outcome from private.customer_identity_reveal_audit;

revoke all on function private.customer_key(text),private.normalize_phone(text),private.normalize_sa_id(text),private.identity_blind(uuid,text,smallint),private.identity_encrypt(uuid,uuid,text,smallint),private.identity_decrypt(uuid,uuid,bytea,smallint) from public,anon,authenticated;
revoke all on function public.register_customer(uuid,uuid,text,text,text,text,boolean),public.revise_customer(uuid,uuid,text,text,text,text,boolean),public.reveal_customer_id_number(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.register_customer(uuid,uuid,text,text,text,text,boolean),public.revise_customer(uuid,uuid,text,text,text,text,boolean),public.reveal_customer_id_number(uuid,uuid,text) to authenticated;
revoke all on public.customer_directory,public.customer_identity_reveal_audit_view from public,anon,authenticated;
grant select on public.customer_directory to authenticated;
grant select on public.customer_identity_reveal_audit_view to authenticated;
grant usage on schema private to postgres,authenticated;
grant select,insert on private.customer_identity_versions,private.customer_identity_reservations,private.customer_identity_reveal_audit to postgres;
grant select on public.customers,public.customer_profile_versions to postgres;

commit;
