begin;
select plan(26);

select has_table('public','stock_count_regime_activations','count regime activation table exists');
select has_table('public','stock_counts','count headers exist');
select has_table('public','stock_count_lines','count lines exist');
select has_table('public','stock_count_scope_exclusions','scope evaluations are persisted');
select has_table('public','stock_reconciliation_decisions','Owner decision headers exist');
select has_table('public','stock_reconciliation_decision_lines','Owner decision lines exist');
select has_column('public','stock_counts','closing_attempt_seq','count is bound to a closing attempt');
select has_column('public','stock_counts','closing_history_id','count is bound to the closing history identity');
select has_column('public','stock_counts','shop_count_ordinal','count ordering is server persisted');
select has_column('public','stock_counts','visibility_generation','count stores the visibility fence');
select has_column('public','stock_counts','blind_context_id','count stores the blind context provenance');
select has_column('public','stock_count_lines','difference','difference is a generated database value');
select has_column('public','stock_count_lines','is_decidable','zero difference has database decidability state');
select has_column('public','stock_count_lines','entry_marker','blank and explicit zero are distinct');
select has_column('public','inventory_movements','reconciliation_line_id','adjustment movement references its decision line');
select ok((select relrowsecurity from pg_class where oid='public.stock_counts'::regclass),'count headers enable RLS');
select ok((select relrowsecurity from pg_class where oid='public.stock_count_lines'::regclass),'count lines enable RLS');
select ok((select relrowsecurity from pg_class where oid='public.stock_count_scope_exclusions'::regclass),'scope evaluations enable RLS');
select ok(not has_table_privilege('authenticated','public.stock_counts','insert'),'authenticated cannot insert count headers directly');
select ok(not has_table_privilege('authenticated','public.stock_count_lines','insert'),'authenticated cannot insert count lines directly');
select ok(not has_table_privilege('authenticated','public.stock_reconciliation_decision_lines','insert'),'authenticated cannot insert decision lines directly');
select ok((select is_generated='ALWAYS' from information_schema.columns where table_schema='public' and table_name='stock_count_lines' and column_name='difference'),'difference is generated rather than a writable client field');
select ok(exists(select 1 from pg_constraint where conrelid='public.inventory_movements'::regclass and conname='inventory_movements_reconciliation_source_check'),'count adjustment source shape is constrained');
select ok(not exists(select 1 from pg_publication where pubname='supabase_realtime') or exists(
  select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='shop_session_visibility_signals'
),'session changes publish safe invalidation signals for connected visibility readers');
select ok(not exists(select 1 from information_schema.columns where table_schema='public' and table_name='shop_session_visibility_signals' and column_name in ('opened_by','closed_by','actor_user_id')),'published visibility signal omits actor identity');
select ok(not has_table_privilege('authenticated','public.shop_session_visibility_signals','insert') and not has_table_privilege('authenticated','public.shop_session_visibility_signals','update'),'clients cannot write visibility signals');

select * from finish();
rollback;
