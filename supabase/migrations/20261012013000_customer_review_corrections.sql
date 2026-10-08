begin;

-- The reservation triple is the structural proof that every identity version
-- belongs to a reservation for the same shop, customer, and blind index.
alter table private.customer_identity_reservations
  add constraint customer_identity_reservation_owner_key
  unique (shop_id, customer_id, blind_index);
alter table private.customer_identity_versions
  add constraint customer_identity_version_reservation_fk
  foreign key (shop_id, customer_id, blind_index)
  references private.customer_identity_reservations (shop_id, customer_id, blind_index)
  on delete restrict;

create or replace function private.normalize_sa_id(input_id text) returns text
language plpgsql stable set search_path=''
as $f$
declare v text; yy integer; mm integer; dd integer; yyyy integer; s integer:=0; i integer; d integer; candidate integer; valid_date boolean;
begin
 if input_id is null then return null; end if;
 v:=btrim(input_id);
 if v !~ '^[0-9]{13}$' then return null; end if;
 yy:=substr(v,1,2)::integer; mm:=substr(v,3,2)::integer; dd:=substr(v,5,2)::integer;
 -- Prefer a non-future 20YY date. If that interpretation is invalid or in
 -- the future, use a real, non-future 19YY date. No age/date is persisted.
 candidate:=2000+yy; valid_date:=false;
 begin
   perform make_date(candidate,mm,dd);
   valid_date:=make_date(candidate,mm,dd)<=current_date;
 exception when others then valid_date:=false;
 end;
 if not valid_date then
   candidate:=1900+yy;
   begin
     perform make_date(candidate,mm,dd);
     valid_date:=make_date(candidate,mm,dd)<=current_date;
   exception when others then valid_date:=false;
   end;
 end if;
 if not valid_date or substr(v,11,1) not in ('0','1') then return null; end if;
 for i in 1..12 loop
   d:=substr(v,i,1)::integer;
   if i%2=0 then d:=d*2; if d>9 then d:=d-9; end if; end if;
   s:=s+d;
 end loop;
 if (10-(s%10))%10 <> substr(v,13,1)::integer then return null; end if;
 return v;
end $f$;

create or replace function private.identity_encrypt(target_shop uuid,target_customer uuid,normalized_id text,key_version smallint) returns bytea
language sql volatile security definer set search_path=''
as $f$ select extensions.pgp_sym_encrypt(jsonb_build_object('shop_id',target_shop,'customer_id',target_customer,'normalized_id',normalized_id)::text,private.customer_key('identity_enc_v'||key_version::text),'cipher-algo=aes256,compress-algo=0') $f$;

create or replace function private.customer_reveal_limits()
returns table(actor_allowed_per_hour integer,customer_allowed_per_hour integer,actor_denied_per_hour integer)
language sql immutable set search_path=''
as $f$ select 10,3,20 $f$;

-- Append-only revision retries that exactly match current state are no-op
-- replays. Defaults keep profile-only revisions nullable in generated clients.
create or replace function public.revise_customer(p_shop_id uuid,p_customer_id uuid,p_name text,p_surname text,p_phone text,p_id_number text default null,p_identity_inspected boolean default false)
returns jsonb language plpgsql security definer set search_path=''
as $f$
declare actor uuid:=auth.uid(); phone text; norm_id text; prof public.customer_profile_versions; ident private.customer_identity_versions; next_profile integer; next_ident integer; blind bytea; existing bytea;
begin
 if actor is null or p_shop_id is null or p_customer_id is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
 perform 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role='owner' and m.revoked_at is null for share;
 if not found then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
 perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||p_customer_id::text,0));
 if not exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) then return jsonb_build_object('ok',false,'code','customer_not_found'); end if;
 phone:=private.normalize_phone(p_phone);
 if phone is null or nullif(btrim(p_name),'') is null or nullif(btrim(p_surname),'') is null or length(btrim(p_name))>100 or length(btrim(p_surname))>100 then return jsonb_build_object('ok',false,'code','invalid_customer_profile'); end if;
 select * into prof from public.customer_profile_versions p where p.shop_id=p_shop_id and p.customer_id=p_customer_id order by p.version_no desc limit 1;
 select * into ident from private.customer_identity_versions i where i.shop_id=p_shop_id and i.customer_id=p_customer_id order by i.version_no desc limit 1;
 norm_id:=private.normalize_sa_id(p_id_number);
 if p_id_number is not null and (norm_id is null or p_identity_inspected is distinct from true) then return jsonb_build_object('ok',false,'code','invalid_identity'); end if;
 existing:=ident.blind_index;
 if p_id_number is not null then blind:=private.identity_blind(p_shop_id,norm_id,1::smallint); else blind:=existing; end if;
 if prof.name=btrim(p_name) and prof.surname=btrim(p_surname) and prof.phone_e164=phone and blind=existing then
   return jsonb_build_object('ok',true,'code','revised','customerId',p_customer_id,'profileVersion',prof.version_no,'identityVersion',ident.version_no,'replayed',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||encode(blind,'hex'),1));
 if p_id_number is not null and exists(select 1 from private.customer_identity_reservations r where r.shop_id=p_shop_id and r.blind_index=blind and r.customer_id<>p_customer_id) then return jsonb_build_object('ok',false,'code','customer_already_registered'); end if;
 perform set_config('avyl.customer_write','trusted:'||p_shop_id::text||':'||p_customer_id::text,true);
 next_profile:=prof.version_no+1;
 insert into public.customer_profile_versions(shop_id,customer_id,version_no,name,surname,phone_e164,recorded_by) values(p_shop_id,p_customer_id,next_profile,btrim(p_name),btrim(p_surname),phone,actor);
 next_ident:=ident.version_no;
 if p_id_number is not null and blind is distinct from existing then
   insert into private.customer_identity_reservations(shop_id,blind_index,blind_key_version,customer_id) values(p_shop_id,blind,1,p_customer_id) on conflict(shop_id,blind_index) do nothing;
   if not exists(select 1 from private.customer_identity_reservations r where r.shop_id=p_shop_id and r.blind_index=blind and r.customer_id=p_customer_id) then raise exception 'customer revision invariant failed' using errcode='P0001'; end if;
   next_ident:=ident.version_no+1;
   insert into private.customer_identity_versions(shop_id,customer_id,version_no,id_ciphertext,encryption_key_version,blind_index,blind_key_version,verification_method,verified_by,verified_at,recorded_by)
   values(p_shop_id,p_customer_id,next_ident,private.identity_encrypt(p_shop_id,p_customer_id,norm_id,1::smallint),1,blind,1,'physical_id_inspected',actor,clock_timestamp(),actor);
 end if;
 perform set_config('avyl.customer_write','untrusted',true);
 return jsonb_build_object('ok',true,'code','revised','customerId',p_customer_id,'profileVersion',next_profile,'identityVersion',next_ident,'replayed',false);
end $f$;

create or replace function public.register_customer(p_shop_id uuid,p_customer_id uuid,p_name text,p_surname text,p_phone text,p_id_number text,p_identity_inspected boolean)
returns jsonb language plpgsql security definer set search_path=''
as $f$
declare actor uuid:=auth.uid(); actor_role public.shop_role; norm_id text; phone text; blind bytea; owner_id uuid; profile public.customer_profile_versions; ident private.customer_identity_versions;
begin
 if actor is null or p_shop_id is null or p_customer_id is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
 if p_identity_inspected is distinct from true then return jsonb_build_object('ok',false,'code','invalid_identity'); end if;
 select m.role into actor_role from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null for share;
 if actor_role is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
 norm_id:=private.normalize_sa_id(p_id_number); phone:=private.normalize_phone(p_phone);
 if norm_id is null then return jsonb_build_object('ok',false,'code','invalid_identity'); end if;
 if phone is null or nullif(btrim(p_name),'') is null or nullif(btrim(p_surname),'') is null or length(btrim(p_name))>100 or length(btrim(p_surname))>100 then return jsonb_build_object('ok',false,'code','invalid_customer_profile'); end if;
 blind:=private.identity_blind(p_shop_id,norm_id,1::smallint);
 perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||p_customer_id::text,0));
 select * into profile from public.customer_profile_versions x where x.shop_id=p_shop_id and x.customer_id=p_customer_id order by version_no desc limit 1;
 if found then
   select * into ident from private.customer_identity_versions i where i.shop_id=p_shop_id and i.customer_id=p_customer_id order by version_no desc limit 1;
   if profile.name=btrim(p_name) and profile.surname=btrim(p_surname) and profile.phone_e164=phone and ident.blind_index=blind then return jsonb_build_object('ok',true,'code','registered','customerId',p_customer_id,'replayed',true); end if;
   return jsonb_build_object('ok',false,'code','customer_id_conflict');
 end if;
 perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||encode(blind,'hex'),1));
 select r.customer_id into owner_id from private.customer_identity_reservations r where r.shop_id=p_shop_id and r.blind_index=blind;
 if owner_id is not null and owner_id<>p_customer_id then return jsonb_build_object('ok',false,'code','customer_already_registered'); end if;
 perform set_config('avyl.customer_write','trusted:'||p_shop_id::text||':'||p_customer_id::text,true);
 insert into public.customers(shop_id,id,created_by) values(p_shop_id,p_customer_id,actor);
 insert into public.customer_profile_versions(shop_id,customer_id,version_no,name,surname,phone_e164,recorded_by) values(p_shop_id,p_customer_id,1,btrim(p_name),btrim(p_surname),phone,actor);
 insert into private.customer_identity_reservations(shop_id,blind_index,blind_key_version,customer_id) values(p_shop_id,blind,1,p_customer_id) on conflict(shop_id,blind_index) do nothing;
 if not exists(select 1 from private.customer_identity_reservations r where r.shop_id=p_shop_id and r.blind_index=blind and r.customer_id=p_customer_id) then raise exception 'customer registration invariant failed' using errcode='P0001'; end if;
 insert into private.customer_identity_versions(shop_id,customer_id,version_no,id_ciphertext,encryption_key_version,blind_index,blind_key_version,verification_method,verified_by,verified_at,recorded_by)
 values(p_shop_id,p_customer_id,1,private.identity_encrypt(p_shop_id,p_customer_id,norm_id,1::smallint),1,blind,1,'physical_id_inspected',actor,clock_timestamp(),actor);
 perform set_config('avyl.customer_write','untrusted',true);
 return jsonb_build_object('ok',true,'code','registered','customerId',p_customer_id,'replayed',false);
end $f$;

create or replace function public.reveal_customer_id_number(p_shop_id uuid,p_customer_id uuid,p_context text)
returns jsonb language plpgsql security definer set search_path=''
as $f$
declare actor uuid:=auth.uid(); actor_role public.shop_role; membership_active boolean:=false; allowed boolean:=false; ident private.customer_identity_versions; revealed text;
 limits record; actor_allowed_count integer; customer_allowed_count integer; actor_denied_count integer; target_exists boolean;
begin
 if actor is null or p_shop_id is null or p_customer_id is null or p_context is null or p_context not in ('repayment','identity_confirmation','owner_review') then
   return jsonb_build_object('allowed',false,'code','not_authorized','idNumber',null);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('customer-reveal:'||actor::text,2));
 select m.role,(m.revoked_at is null) into actor_role,membership_active from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor order by (m.revoked_at is null) desc limit 1 for share;
 -- No target-shop audit write until live membership is proven. A missing shop
 -- and a foreign shop therefore have the same result and leave no target trace.
 if not coalesce(membership_active,false) then return jsonb_build_object('allowed',false,'code','not_authorized','idNumber',null); end if;
 select exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) into target_exists;
 select * into limits from private.customer_reveal_limits();
 select count(*) filter(where a.outcome='allowed'),count(*) filter(where a.outcome='denied')
 into actor_allowed_count,actor_denied_count from private.customer_identity_reveal_audit a
 where a.actor_user_id=actor and a.revealed_at>clock_timestamp()-interval '1 hour';
 select count(*) into customer_allowed_count from private.customer_identity_reveal_audit a
 where a.shop_id=p_shop_id and a.actor_user_id=actor and a.customer_id=p_customer_id and a.revealed_at>clock_timestamp()-interval '1 hour' and a.outcome='allowed';
 if actor_denied_count>=limits.actor_denied_per_hour then
   return jsonb_build_object('allowed',false,'code','not_authorized','idNumber',null);
 end if;
 if actor_role='owner' then allowed:=p_context in ('repayment','identity_confirmation','owner_review');
 elsif actor_role='worker' then allowed:=p_context in ('repayment','identity_confirmation') and exists(select 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.state='active');
 end if;
 allowed:=allowed and target_exists and actor_allowed_count<limits.actor_allowed_per_hour and customer_allowed_count<limits.customer_allowed_per_hour and actor_denied_count<limits.actor_denied_per_hour;
 if allowed then
   select * into ident from private.customer_identity_versions i where i.shop_id=p_shop_id and i.customer_id=p_customer_id order by i.version_no desc limit 1;
   if not found then allowed:=false; end if;
 end if;
 insert into private.customer_identity_reveal_audit(shop_id,customer_id,actor_user_id,actor_role,reveal_context,outcome)
 values(p_shop_id,case when target_exists then p_customer_id else null end,actor,actor_role,p_context,case when allowed then 'allowed' else 'denied' end);
 if not allowed then return jsonb_build_object('allowed',false,'code','not_authorized','idNumber',null); end if;
 revealed:=private.identity_decrypt(p_shop_id,p_customer_id,ident.id_ciphertext,ident.encryption_key_version);
 return jsonb_build_object('allowed',true,'code','revealed','idNumber',revealed);
end $f$;

-- Sprint 8 safe-reader pattern: invoker views call narrowly scoped definer
-- readers which bind the actor, role, and requested shop before returning rows.
create function private.read_customer_directory(target_shop uuid)
returns table(shop_id uuid,customer_id uuid,name text,surname text,phone_e164 text,identity_verified boolean,verified_at timestamptz)
language sql stable security definer set search_path=''
as $f$
 select c.shop_id,c.id,p.name,p.surname,p.phone_e164,true,i.verified_at
 from public.customers c
 join lateral(select p0.* from public.customer_profile_versions p0 where p0.shop_id=c.shop_id and p0.customer_id=c.id order by p0.version_no desc limit 1)p on true
 join lateral(select i0.verified_at from private.customer_identity_versions i0 where i0.shop_id=c.shop_id and i0.customer_id=c.id order by i0.version_no desc limit 1)i on true
 where (target_shop is null or c.shop_id=target_shop) and private.is_active_shop_member(c.shop_id)
$f$;
create function private.read_customer_identity_reveal_audit(target_shop uuid)
returns table(shop_id uuid,customer_id uuid,actor_user_id uuid,actor_role public.shop_role,revealed_at timestamptz,reveal_context text,outcome text)
language sql stable security definer set search_path=''
as $f$
 select a.shop_id,a.customer_id,a.actor_user_id,a.actor_role,a.revealed_at,a.reveal_context,a.outcome
 from private.customer_identity_reveal_audit a
 where (target_shop is null or a.shop_id=target_shop) and exists(select 1 from public.shop_memberships m where m.shop_id=a.shop_id and m.user_id=auth.uid() and m.role='owner' and m.revoked_at is null)
$f$;
drop view public.customer_directory;
create view public.customer_directory with (security_invoker=true) as select (r).* from private.read_customer_directory(null::uuid) r;
drop view public.customer_identity_reveal_audit_view;
create view public.customer_identity_reveal_audit_view with (security_invoker=true) as select (r).* from private.read_customer_identity_reveal_audit(null::uuid) r;

revoke all on function private.reject_customer_mutation(),private.reject_customer_truncate(),private.guard_customer_insert(),private.guard_customer_profile_insert(),private.guard_identity_insert() from public,anon,authenticated;
revoke all on function private.customer_reveal_limits(),private.read_customer_directory(uuid),private.read_customer_identity_reveal_audit(uuid) from public,anon,authenticated;
grant execute on function private.read_customer_directory(uuid),private.read_customer_identity_reveal_audit(uuid) to authenticated;
revoke all on function public.register_customer(uuid,uuid,text,text,text,text,boolean),public.revise_customer(uuid,uuid,text,text,text,text,boolean),public.reveal_customer_id_number(uuid,uuid,text) from public,anon;
grant execute on function public.register_customer(uuid,uuid,text,text,text,text,boolean),public.revise_customer(uuid,uuid,text,text,text,text,boolean),public.reveal_customer_id_number(uuid,uuid,text) to authenticated;
revoke all on public.customer_directory,public.customer_identity_reveal_audit_view from public,anon;
grant select on public.customer_directory,public.customer_identity_reveal_audit_view to authenticated;

commit;
