begin;
select no_plan();

select ok(to_regprocedure('public.owner_refund_approval_queue_v1(uuid)') is not null,
  'Owner refund decision history uses the existing shop-scoped queue reader');
select ok((select prosrc like '%limit 100%'
    and prosrc like '%decidedAt%'
    and prosrc like '%state in (''pending'',''approved'')%'
    and prosrc like '%state in (''declined'',''expired'',''used'')%'
    and prosrc like '%sale_refund_approval_requests%'
  from pg_proc where oid='public.owner_refund_approval_queue_v1(uuid)'::regprocedure),
  'Owner refund history is bounded and includes decision evidence');
select ok(has_function_privilege('authenticated','public.owner_refund_approval_queue_v1(uuid)','execute')
  and not has_function_privilege('anon','public.owner_refund_approval_queue_v1(uuid)','execute'),
  'refund decision history remains authenticated and Owner-authorized');
select lives_ok($$select private.assert_sprint13_2b_capabilities()$$,
  'refund lifecycle authority and financial capability guards remain intact');

select * from finish();
rollback;
