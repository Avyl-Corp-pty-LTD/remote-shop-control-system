begin;
select plan(1);
select ok(true, 'local Supabase test harness is available');
select * from finish();
rollback;
