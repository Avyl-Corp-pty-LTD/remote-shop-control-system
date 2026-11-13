begin;
select no_plan();

select ok((select prosecdef and proconfig @> array['search_path=""']
  from pg_proc where oid='public.luna_create_first_owner_shop_v1(text,uuid)'::regprocedure),
  'first shop creation is a SECURITY DEFINER function with an empty search_path');
select ok(not has_function_privilege('anon','public.luna_create_first_owner_shop_v1(text,uuid)','execute')
  and has_function_privilege('authenticated','public.luna_create_first_owner_shop_v1(text,uuid)','execute'),
  'only authenticated users can call shop creation');
select ok(not has_table_privilege('authenticated','private.luna_first_owner_bootstrap','select')
  and not has_table_privilege('anon','private.luna_worker_invitations','select'),
  'bootstrap and invitation rows cannot be read directly');
select ok(has_function_privilege('service_role','public.luna_begin_first_owner_registration_v1(text)','execute')
  and not has_function_privilege('authenticated','public.luna_begin_first_owner_registration_v1(text)','execute'),
  'only the trusted server may start first Owner registration');
select ok(has_function_privilege('service_role','public.luna_first_owner_status_v1()','execute')
  and not has_function_privilege('authenticated','public.luna_first_owner_status_v1()','execute')
  and not has_function_privilege('anon','public.luna_first_owner_status_v1()','execute'),
  'deployment initialization state is readable only by the trusted server');
select ok(has_function_privilege('service_role','public.luna_find_auth_user_v1(text)','execute')
  and not has_function_privilege('authenticated','public.luna_find_auth_user_v1(text)','execute'),
  'Auth identity lookup is restricted to the trusted server');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('94100000-0000-4000-8000-000000000001','authenticated','authenticated','first-owner@example.test','',now(),'{}','{"display_name":"First Owner"}'),
 ('94100000-0000-4000-8000-000000000002','authenticated','authenticated','new-worker@example.test','',now(),'{}','{"display_name":"New Worker"}'),
 ('94100000-0000-4000-8000-000000000003','authenticated','authenticated','wrong-worker@example.test','',now(),'{}','{}');

-- First-Owner bootstrap needs a deployment without shops. CI seeds one unused demo
-- shop; remove unused shops inside this rolled-back transaction.
delete from public.shop_session_counters c
  where not exists(select 1 from public.shop_memberships m where m.shop_id = c.shop_id);
delete from public.shops s
  where not exists(select 1 from public.shop_memberships m where m.shop_id = s.id);
update private.luna_first_owner_bootstrap
  set status = 'uninitialized', owner_email = null, owner_user_id = null, invitation_expires_at = null
  where singleton and status in ('authorized', 'invited', 'disabled');
-- The installer approves the first Owner email (registration suite 541 covers eligibility).

select lives_ok($$select private.luna_authorize_first_owner_v1('First-Owner@example.test')$$,
  'installer approves the first Owner email');

set local role service_role;
select set_config('request.jwt.claim.role','service_role',true);
select set_config('request.jwt.claims','{"role":"service_role","aud":"service_role"}',true);
select is(public.luna_find_auth_user_v1(' FIRST-OWNER@example.test '),'94100000-0000-4000-8000-000000000001'::uuid,
  'trusted server can resolve the invited email to its Auth identity');
select lives_ok($$select public.luna_record_first_owner_attempt_v1('first_owner_registration_delivery_failed')$$,
  'trusted server can record a registration delivery failure');
select is(public.luna_begin_first_owner_registration_v1(' First-Owner@example.test ')->>'outcome','eligible',
  'trusted server starts registration for the approved first Owner email');
select is(public.luna_first_owner_status_v1()->>'status','invited',
  'trusted server reads the pending first Owner setup state');
select lives_ok($$select public.luna_bind_first_owner_auth_user_v1('94100000-0000-4000-8000-000000000001')$$,
  'trusted server binds the invited Owner identity by its email');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','94100000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"94100000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated","email":"first-owner@example.test"}',true);
select ok((public.luna_create_first_owner_shop_v1('  Corner   Shop  ','94100000-0000-4000-8000-000000000111'::uuid)->>'ok')::boolean,
  'the authorized first Owner creates the shop');
select set_config('luna.test.shop_id',(public.luna_create_first_owner_shop_v1('Corner Shop','94100000-0000-4000-8000-000000000111'::uuid)->>'shopId'),true);
select is((public.luna_create_first_owner_shop_v1('Corner Shop','94100000-0000-4000-8000-000000000111'::uuid)->>'replayed')::boolean,true,
  'same request id and shop name replay the same successful creation');
select is((public.luna_owner_setup_readiness_v1(current_setting('luna.test.shop_id')::uuid)->>'activeProducts')::integer,0,
  'Owner readiness reflects an empty catalogue from authoritative records');
reset role;
select is((select count(*)::integer from public.shop_memberships where role='owner' and user_id='94100000-0000-4000-8000-000000000001'),1,
  'shop creation adds exactly one Owner membership');
select is((select count(*)::integer from public.cash_opening_floats),0,
  'shop creation invents no opening cash float');
select is((select count(*)::integer from public.products),0,
  'shop creation invents no catalogue products');
set local role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','94100000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"94100000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated","email":"first-owner@example.test"}',true);
select throws_ok($$select public.luna_owner_create_worker_invitation_v1(gen_random_uuid(),'new-worker@example.test')$$,'42501','not_authorized',
  'a request without an active Owner membership cannot invite Workers');
reset role;

-- Reuse the newly bootstrapped shop so this fixture keeps the application's
-- one-active-shop-per-user startup invariant. Add a separate unowned shop only
-- for the cross-tenant denial assertion.
select set_config('luna.test.shop_id',(select shop_id::text from private.luna_first_owner_bootstrap where singleton),true);
insert into public.shops(id,name) values ('94200000-0000-4000-8000-000000000001','Other Shop');

set local role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','94100000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"94100000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated","email":"first-owner@example.test"}',true);
select is(public.luna_owner_create_worker_invitation_v1(current_setting('luna.test.shop_id')::uuid,' New-Worker@example.test ')->>'deliveryStatus','existing_account',
  'Owner invitation identifies an existing account without pretending email was sent');
select ok((public.luna_owner_worker_directory_v1(current_setting('luna.test.shop_id')::uuid)->'invitations'->0 ? 'invitationId'),
  'Owner can read the pending invitation identity and status');
reset role;
select set_config('luna.test.invitation_id',(select id::text from private.luna_worker_invitations where shop_id=current_setting('luna.test.shop_id')::uuid),true);

set local role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','94100000-0000-4000-8000-000000000003',true);
select set_config('request.jwt.claims','{"sub":"94100000-0000-4000-8000-000000000003","role":"authenticated","aud":"authenticated","email":"wrong-worker@example.test"}',true);
select throws_ok($$select public.luna_worker_redeem_invitation_v1(current_setting('luna.test.invitation_id')::uuid)$$,'P0002','invitation_not_found',
  'a different verified email cannot redeem a Worker invitation');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','94100000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"94100000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated","email":"new-worker@example.test"}',true);
select is(jsonb_array_length(public.luna_worker_pending_invitations_v1()->'invitations'),1,
  'Worker sees only invitations addressed to the confirmed account');
select ok((public.luna_worker_redeem_invitation_v1(current_setting('luna.test.invitation_id')::uuid)->>'ok')::boolean,
  'matching confirmed Worker redeems the invitation');
select ok((public.luna_worker_redeem_invitation_v1(current_setting('luna.test.invitation_id')::uuid)->>'replayed')::boolean,
  'Worker invitation redemption replays without creating a second membership');
select is((select count(*)::integer from public.shop_memberships where shop_id=current_setting('luna.test.shop_id')::uuid and user_id='94100000-0000-4000-8000-000000000002' and revoked_at is null),1,
  'redemption creates exactly one active Worker membership');
select set_config('request.jwt.claim.sub','94100000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"94100000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated","email":"new-worker@example.test"}',true);
select throws_ok($$select public.luna_owner_create_worker_invitation_v1(current_setting('luna.test.shop_id')::uuid,'another-worker@example.test')$$,'42501','not_authorized',
  'Worker cannot invite another account');
select throws_ok($$select public.luna_owner_setup_readiness_v1(current_setting('luna.test.shop_id')::uuid)$$,'42501','not_authorized',
  'Worker cannot read Owner setup information');
reset role;

-- A matching user can be invited after the address is changed only through a new audited invitation.
set local role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','94100000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"94100000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated","email":"first-owner@example.test"}',true);
select lives_ok($$select public.luna_owner_cancel_worker_invitation_v1(current_setting('luna.test.invitation_id')::uuid)$$,
  'cancelling an already redeemed invitation is an idempotent no-op');
select lives_ok($$select public.luna_owner_revoke_worker_v1(current_setting('luna.test.shop_id')::uuid,(select id from public.shop_memberships where shop_id=current_setting('luna.test.shop_id')::uuid and user_id='94100000-0000-4000-8000-000000000002'))$$,
  'Owner can revoke an active Worker membership');
select is((select count(*)::integer from public.shop_memberships where shop_id=current_setting('luna.test.shop_id')::uuid and user_id='94100000-0000-4000-8000-000000000002' and revoked_at is not null),1,
  'revocation preserves the historical membership row');
select throws_ok($$select public.luna_owner_revoke_worker_v1('94200000-0000-4000-8000-000000000001',(select id from public.shop_memberships where shop_id=current_setting('luna.test.shop_id')::uuid and user_id='94100000-0000-4000-8000-000000000002'))$$,'42501','not_authorized',
  'Owner cannot revoke access in another shop');
reset role;

select * from finish();
rollback;
