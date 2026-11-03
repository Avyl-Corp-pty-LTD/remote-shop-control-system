begin;
select no_plan();

select lives_ok($$select private.assert_sprint13_2a_capabilities()$$,
  'CK19 and the repinned attention reader capability pass');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,
  'operation policy and closing capability graph pass');
select ok(rcss_resolution.resolution_boundary_intact(),
  'C1-C7 boundary remains intact');

select is(encode(extensions.digest(pg_get_functiondef('public.owner_attention_page(uuid,integer,jsonb)'::regprocedure),'sha256'),'hex'),
  '0e5edb408862e1d69c601f4266f5576adb5cbabc4040ab6d6ddbe53f65e4bbad',
  'attention reader matches the reviewed R-1/L-1 successor fingerprint');
select is(encode(extensions.digest(pg_get_functiondef('public.owner_activity_page(uuid,integer,jsonb)'::regprocedure),'sha256'),'hex'),
  'c57345bf8f2e2e0da34b68df88d94cebb7c017cce3714ac072f63592e8baafcf',
  'Activity page reader matches the reviewed custody event successor');
select is(encode(extensions.digest(pg_get_functiondef('public.owner_activity_feed_v2(uuid,integer,jsonb,text,uuid,timestamptz,timestamptz)'::regprocedure),'sha256'),'hex'),
  '397405560e818e78c8fea95dc8f036067f61f70f377427e0fa390d0a65db0c9c',
  'Activity feed v2 reader matches the reviewed custody event successor');
select is(encode(extensions.digest(pg_get_functiondef('public.owner_cash_summary_v2(uuid)'::regprocedure),'sha256'),'hex'),
  '8f80776ff8568a2a48c1e981773e0b3b8e114c234a7c4e3147be6354c410bdfa',
  'cash summary v2 matches the positive custody provenance successor');

select ok(position('and not (d.custody_request_id is not null and exists' in pg_get_functiondef('public.owner_attention_page(uuid,integer,jsonb)'::regprocedure))>0,
  'legacy W1 calculation excludes only deposit rows with linked handover provenance');
select ok(position('d.variance_cents::numeric<>0' in pg_get_functiondef('public.owner_attention_page(uuid,integer,jsonb)'::regprocedure))>0
  and position('s.state<>''closed''' in pg_get_functiondef('public.owner_attention_page(uuid,integer,jsonb)'::regprocedure))>0,
  'genuine non-closed deposit variance remains eligible for W1');
select ok(position('all_items as (select item from custody_items' in pg_get_functiondef('public.owner_attention_page(uuid,integer,jsonb)'::regprocedure))>0
  and position('custody_outstanding' in pg_get_functiondef('public.owner_attention_page(uuid,integer,jsonb)'::regprocedure))>0,
  'unreviewed validated custody remains visible as a separate W8 attention item');
select ok(position('cash.custody_handed_over' in pg_get_functiondef('public.owner_activity_page(uuid,integer,jsonb)'::regprocedure))>0
  and position('deposit.recorded' in pg_get_functiondef('public.owner_activity_page(uuid,integer,jsonb)'::regprocedure))>0,
  'Activity page distinguishes custody handover from historical bank deposit');
select ok(position('cash.custody_handed_over' in pg_get_functiondef('public.owner_activity_feed_v2(uuid,integer,jsonb,text,uuid,timestamptz,timestamptz)'::regprocedure))>0
  and position('amountCents' in pg_get_functiondef('public.owner_activity_feed_v2(uuid,integer,jsonb,text,uuid,timestamptz,timestamptz)'::regprocedure))>0
  and position('actorUserId' in pg_get_functiondef('public.owner_activity_feed_v2(uuid,integer,jsonb,text,uuid,timestamptz,timestamptz)'::regprocedure))>0,
  'Activity feed distinguishes custody and preserves exact amount and actor identity');
select ok(position('d.custody_request_id is not null' in pg_get_functiondef('public.owner_cash_summary_v2(uuid)'::regprocedure))>0
  and position('r.amount_cents=d.amount_cents' in pg_get_functiondef('public.owner_cash_summary_v2(uuid)'::regprocedure))>0
  and position('d.custody_request_id is null' in pg_get_functiondef('public.owner_cash_summary_v2(uuid)'::regprocedure))>0,
  'only request-linked, exact-amount handovers count as custody; historical deposits remain separate');
select ok(position('''settlementConfirmedCents'',''0''' in pg_get_functiondef('public.owner_report_cash_v5(uuid,text,date)'::regprocedure))>0,
  'cash V5 keeps bank settlement explicitly unconfirmed');

select * from finish();
rollback;
