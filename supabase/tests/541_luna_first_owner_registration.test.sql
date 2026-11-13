begin;
select no_plan();

-- First-Owner registration: installer-approved email, server-only eligibility gate,
-- verified-email Owner creation, and closure after initialization.

-- First-Owner bootstrap needs a deployment without shops. CI seeds one unused demo
-- shop; remove unused shops inside this rolled-back transaction.
delete from public.shop_session_counters c
  where not exists(select 1 from public.shop_memberships m where m.shop_id = c.shop_id);
delete from public.shops s
  where not exists(select 1 from public.shop_memberships m where m.shop_id = s.id);
update private.luna_first_owner_bootstrap
  set status = 'uninitialized', owner_email = null, owner_user_id = null, invitation_expires_at = null
  where singleton and status in ('authorized', 'invited', 'disabled');
-- Rate limits count recent registration events; start from none (rolled back at the end).
set local session_replication_role = replica;
delete from private.luna_shop_access_events where event_code like 'first_owner_registration_%';
set local session_replication_role = origin;

-- Privilege surface ---------------------------------------------------------------
select ok(to_regprocedure('public.luna_begin_first_owner_invitation_v1(text,timestamptz)') is null,
  'the token-era invitation reservation no longer exists');
select ok(not has_function_privilege('anon','private.luna_authorize_first_owner_v1(text,interval)','execute')
  and not has_function_privilege('authenticated','private.luna_authorize_first_owner_v1(text,interval)','execute')
  and not has_function_privilege('service_role','private.luna_authorize_first_owner_v1(text,interval)','execute'),
  'only the database owner (installer) can approve the first Owner email');
select ok(has_function_privilege('service_role','public.luna_begin_first_owner_registration_v1(text)','execute')
  and not has_function_privilege('anon','public.luna_begin_first_owner_registration_v1(text)','execute')
  and not has_function_privilege('authenticated','public.luna_begin_first_owner_registration_v1(text)','execute'),
  'the registration gate is callable only by the trusted Edge Function');
select ok(has_function_privilege('authenticated','public.luna_first_owner_setup_state_v1()','execute')
  and not has_function_privilege('anon','public.luna_first_owner_setup_state_v1()','execute'),
  'only signed-in accounts can ask about their own setup state');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc
  where oid = 'public.luna_begin_first_owner_registration_v1(text)'::regprocedure),
  'the registration gate is SECURITY DEFINER with an empty search_path');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('94300000-0000-4000-8000-000000000001','authenticated','authenticated','approved-owner@example.test','',null,'{}','{}'),
 ('94300000-0000-4000-8000-000000000002','authenticated','authenticated','intruder@example.test','',now(),'{}','{}'),
 ('94300000-0000-4000-8000-000000000003','authenticated','authenticated','approved-owner-lookalike@example.test','',now(),'{}','{}');

-- Before approval nobody is eligible ------------------------------------------------
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select is(public.luna_begin_first_owner_registration_v1('approved-owner@example.test')->>'outcome','not_eligible',
  'no email is eligible before the installer approves one (no first-visitor-wins)');
reset role;
select is((select details->>'reason' from private.luna_shop_access_events
  where event_code = 'first_owner_registration_rejected' order by recorded_at desc limit 1),'not_configured',
  'the rejection is audited without storing the attempted email');
select ok(not exists(select 1 from private.luna_shop_access_events
  where event_code = 'first_owner_registration_rejected' and details::text ilike '%example.test%'),
  'rejected attempts never record the submitted address');

-- Installer approval --------------------------------------------------------------
select throws_ok($$select private.luna_authorize_first_owner_v1('not-an-email')$$,'22023','invalid_owner_email',
  'approval rejects a malformed address');
select throws_ok($$select private.luna_authorize_first_owner_v1('approved-owner@example.test', interval '30 days')$$,'22023',
  'invalid_authorization_window', 'approval cannot stay open longer than 14 days');
select is(private.luna_authorize_first_owner_v1(' Approved-Owner@Example.test ', interval '2 days')->>'ownerEmail',
  'approved-owner@example.test', 'installer approves exactly one normalized first Owner email');
select is((select status from private.luna_first_owner_bootstrap where singleton),'authorized',
  'approval opens registration without creating an account');

-- Registration gate ------------------------------------------------------------------
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select is(public.luna_begin_first_owner_registration_v1('intruder@example.test')->>'outcome','not_eligible',
  'an unapproved email cannot start first-Owner registration');
select is(public.luna_begin_first_owner_registration_v1('approved-owner-lookalike@example.test')->>'outcome','not_eligible',
  'a lookalike address is not eligible');
select is(public.luna_begin_first_owner_registration_v1(' APPROVED-OWNER@example.test ')->>'outcome','eligible',
  'the approved address is eligible regardless of case and spacing');
select is(public.luna_begin_first_owner_registration_v1('approved-owner@example.test')->>'outcome','recently_sent',
  'a duplicate request within a minute does not send (and rotate) a second code');
select throws_ok($$select public.luna_bind_first_owner_auth_user_v1('94300000-0000-4000-8000-000000000002')$$,'42501',
  'bootstrap_identity_mismatch', 'the server cannot bind an Auth user whose email differs from the approved one');
select lives_ok($$select public.luna_bind_first_owner_auth_user_v1('94300000-0000-4000-8000-000000000001')$$,
  'the server binds the Auth user created for the approved email');
reset role;
select is((select status from private.luna_first_owner_bootstrap where singleton),'invited',
  'an eligible registration moves bootstrap to the verification stage');

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"94300000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.luna_begin_first_owner_registration_v1('intruder@example.test')$$,'42501',null,
  'a signed-in user cannot call the registration gate directly');
reset role;

-- Age the accepted send past the duplicate window (audit rows are otherwise immutable).
set local session_replication_role = replica;
update private.luna_shop_access_events set recorded_at = recorded_at - interval '2 minutes'
  where event_code = 'first_owner_registration_started';
set local session_replication_role = origin;

-- A failed delivery can be retried immediately -------------------------------------
insert into private.luna_shop_access_events(event_code) values ('first_owner_registration_started');
insert into private.luna_shop_access_events(event_code, recorded_at)
  values ('first_owner_registration_delivery_failed', clock_timestamp() + interval '1 millisecond');
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select is(public.luna_begin_first_owner_registration_v1('approved-owner@example.test')->>'outcome','eligible',
  'after a failed delivery the Owner can retry straight away');
reset role;
set local session_replication_role = replica;
update private.luna_shop_access_events set recorded_at = recorded_at - interval '2 minutes'
  where event_code in ('first_owner_registration_started', 'first_owner_registration_delivery_failed');
set local session_replication_role = origin;

-- Rate limits ----------------------------------------------------------------------
insert into private.luna_shop_access_events(event_code, details)
select 'first_owner_registration_rejected', '{"reason":"test_fill"}'::jsonb from generate_series(1, 30);
select set_config('luna.test.rejections_before', (select count(*)::text from private.luna_shop_access_events
  where event_code = 'first_owner_registration_rejected'), true);
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select is(public.luna_begin_first_owner_registration_v1('flood@example.test')->>'outcome','rate_limited',
  'unapproved attempts are rate limited after 30 in 15 minutes');
select is(public.luna_begin_first_owner_registration_v1('approved-owner@example.test')->>'outcome','eligible',
  'noise from other addresses cannot lock out the approved Owner');
reset role;
select is((select count(*)::integer from private.luna_shop_access_events where event_code = 'first_owner_registration_rejected'),
  current_setting('luna.test.rejections_before')::integer,
  'rate-limited attempts are not recorded, which bounds audit growth');
set local session_replication_role = replica;
update private.luna_shop_access_events set recorded_at = recorded_at - interval '2 minutes'
  where event_code = 'first_owner_registration_started' and recorded_at > clock_timestamp() - interval '1 minute';
set local session_replication_role = origin;
insert into private.luna_shop_access_events(event_code, recorded_at)
select 'first_owner_registration_started', clock_timestamp() - interval '5 minutes' from generate_series(1, 6);
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select is(public.luna_begin_first_owner_registration_v1('approved-owner@example.test')->>'outcome','rate_limited',
  'verification emails to the approved address are capped per hour');
reset role;

-- Owner authority requires a verified email -----------------------------------------
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"94300000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated","email":"approved-owner@example.test"}',true);
select is(public.luna_first_owner_setup_state_v1()->>'state','none',
  'an unverified approved account is not offered shop setup');
select throws_ok($$select public.luna_create_first_owner_shop_v1('Owner Shop','94300000-0000-4000-8000-000000000101')$$,'42501',
  'bootstrap_identity_mismatch', 'an unverified email cannot create the first shop');
reset role;
update auth.users set email_confirmed_at = now() where id = '94300000-0000-4000-8000-000000000001';

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"94300000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated","email":"approved-owner@example.test","app_metadata":{"role":"owner"}}',true);
select is(public.luna_first_owner_setup_state_v1()->>'state','none',
  'another verified account is never offered shop setup, even with forged JWT email and role claims');
select throws_ok($$select public.luna_create_first_owner_shop_v1('Intruder Shop','94300000-0000-4000-8000-000000000102')$$,'42501',
  'bootstrap_identity_mismatch', 'another verified account cannot create the first shop');
select throws_ok($$insert into public.shop_memberships(shop_id,user_id,role) values (gen_random_uuid(),'94300000-0000-4000-8000-000000000002','owner')$$,
  null, null, 'an account cannot grant itself an Owner membership directly');
reset role;

-- Expired approval closes the window -------------------------------------------------
update private.luna_first_owner_bootstrap set invitation_expires_at = clock_timestamp() - interval '1 minute' where singleton;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"94300000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is(public.luna_first_owner_setup_state_v1()->>'state','expired',
  'the approved Owner learns their setup window has expired');
select throws_ok($$select public.luna_create_first_owner_shop_v1('Owner Shop','94300000-0000-4000-8000-000000000101')$$,'42501',
  'bootstrap_unavailable', 'an expired approval cannot create the first shop');
reset role;
select lives_ok($$select private.luna_authorize_first_owner_v1('approved-owner@example.test', interval '1 day')$$,
  'the installer can reopen an expired approval before any shop exists');
select is((select owner_user_id from private.luna_first_owner_bootstrap where singleton),'94300000-0000-4000-8000-000000000001'::uuid,
  're-approving the same email keeps its verified identity binding');

-- The approved, verified Owner creates the shop once --------------------------------
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"94300000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is(public.luna_first_owner_setup_state_v1()->>'state','create_shop',
  'the verified approved Owner is offered shop setup');
select ok((public.luna_create_first_owner_shop_v1('Owner Shop','94300000-0000-4000-8000-000000000101')->>'ok')::boolean,
  'the verified approved Owner creates the first shop');
select is((public.luna_create_first_owner_shop_v1('Owner Shop','94300000-0000-4000-8000-000000000101')->>'replayed')::boolean,true,
  'a duplicate submission replays the same shop');
select throws_ok($$select public.luna_create_first_owner_shop_v1('Second Shop','94300000-0000-4000-8000-000000000103')$$,'55000',
  'bootstrap_closed', 'a second shop cannot be created with a new request id');
select is(public.luna_first_owner_setup_state_v1()->>'state','none',
  'setup is no longer offered once the shop exists');
reset role;
select is((select count(*)::integer from public.shop_memberships where role = 'owner'),1,
  'exactly one Owner membership exists after first-Owner registration');

-- Initialized deployment stays closed -------------------------------------------------
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select is(public.luna_begin_first_owner_registration_v1('approved-owner@example.test')->>'outcome','closed',
  'registration is closed after initialization, even for the original email');
select is(public.luna_first_owner_status_v1()->>'status','completed',
  'the bootstrap authorization is permanently consumed');
reset role;
select throws_ok($$select private.luna_authorize_first_owner_v1('new-owner@example.test')$$,'55000','bootstrap_closed',
  'first-Owner registration cannot be reopened after initialization');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"94300000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.luna_create_first_owner_shop_v1('Owner Shop','94300000-0000-4000-8000-000000000101')$$,'55000',
  'bootstrap_closed', 'replaying the Owner request id from another account is rejected');
reset role;

select * from finish();
rollback;
