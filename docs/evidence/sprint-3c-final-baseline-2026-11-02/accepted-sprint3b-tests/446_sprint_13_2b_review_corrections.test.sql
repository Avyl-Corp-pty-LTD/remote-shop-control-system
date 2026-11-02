begin;
select plan(36);

select lives_ok('select private.assert_sprint13_2b_capabilities()','refund capabilities retain all pinned function checks');
alter table private.sale_refund_authorizations disable trigger sale_refund_authorizations_no_truncate;
select throws_ok('select private.assert_sprint13_2b_capabilities()','P0001','refund_truncate_guards_incomplete',
  'disabled refund TRUNCATE trigger fails closed in capability assertion');
alter table private.sale_refund_authorizations enable trigger sale_refund_authorizations_no_truncate;
select lives_ok('select private.assert_sprint13_2b_capabilities()','re-enabled refund TRUNCATE trigger restores capability assertion');
select ok((select count(*)=11 from pg_catalog.pg_trigger t
  join pg_catalog.pg_class c on c.oid=t.tgrelid join pg_catalog.pg_namespace n on n.oid=c.relnamespace
  where n.nspname='private' and c.relname in ('sale_refund_authorizations','sale_refund_authorization_credit',
    'sale_refund_authorization_legs','sale_refund_authorization_lines','sale_refund_authorization_transitions',
    'sale_refund_attempts','sale_refund_attempt_reports','sale_refund_finalization_phases','sale_refund_completions',
    'sale_refund_payouts','sale_refund_payout_reimbursements')
    and t.tgname=c.relname||'_no_truncate' and t.tgtype=34 and not t.tgisinternal),
  'each refund-owned relation has a statement-level BEFORE TRUNCATE guard');

create temporary table refund_truncate_before(relation_name text primary key,row_count bigint not null) on commit drop;
insert into refund_truncate_before values
  ('sale_refund_authorizations',(select count(*) from private.sale_refund_authorizations)),
  ('sale_refund_authorization_credit',(select count(*) from private.sale_refund_authorization_credit)),
  ('sale_refund_authorization_legs',(select count(*) from private.sale_refund_authorization_legs)),
  ('sale_refund_authorization_lines',(select count(*) from private.sale_refund_authorization_lines)),
  ('sale_refund_authorization_transitions',(select count(*) from private.sale_refund_authorization_transitions)),
  ('sale_refund_attempts',(select count(*) from private.sale_refund_attempts)),
  ('sale_refund_attempt_reports',(select count(*) from private.sale_refund_attempt_reports)),
  ('sale_refund_finalization_phases',(select count(*) from private.sale_refund_finalization_phases)),
  ('sale_refund_completions',(select count(*) from private.sale_refund_completions)),
  ('sale_refund_payouts',(select count(*) from private.sale_refund_payouts)),
  ('sale_refund_payout_reimbursements',(select count(*) from private.sale_refund_payout_reimbursements));

select throws_ok('truncate table private.sale_refund_authorizations cascade','23514','refund finalisation phases are immutable','privileged truncate of authorizations is rejected by its trigger');
select is((select count(*) from private.sale_refund_authorizations),(select row_count from refund_truncate_before where relation_name='sale_refund_authorizations'),'authorization rows remain unchanged');
select throws_ok('truncate table private.sale_refund_authorization_credit cascade','23514','refund finalisation phases are immutable','privileged truncate of credit bindings is rejected by its trigger');
select is((select count(*) from private.sale_refund_authorization_credit),(select row_count from refund_truncate_before where relation_name='sale_refund_authorization_credit'),'credit binding rows remain unchanged');
select throws_ok('truncate table private.sale_refund_authorization_legs cascade','23514','refund finalisation phases are immutable','privileged truncate of legs is rejected by its trigger');
select is((select count(*) from private.sale_refund_authorization_legs),(select row_count from refund_truncate_before where relation_name='sale_refund_authorization_legs'),'leg rows remain unchanged');
select throws_ok('truncate table private.sale_refund_authorization_lines cascade','23514','refund finalisation phases are immutable','privileged truncate of plan lines is rejected by its trigger');
select is((select count(*) from private.sale_refund_authorization_lines),(select row_count from refund_truncate_before where relation_name='sale_refund_authorization_lines'),'plan line rows remain unchanged');
select throws_ok('truncate table private.sale_refund_authorization_transitions cascade','23514','refund finalisation phases are immutable','privileged truncate of transitions is rejected by its trigger');
select is((select count(*) from private.sale_refund_authorization_transitions),(select row_count from refund_truncate_before where relation_name='sale_refund_authorization_transitions'),'transition rows remain unchanged');
select throws_ok('truncate table private.sale_refund_attempts cascade','23514','refund finalisation phases are immutable','privileged truncate of attempts is rejected by its trigger');
select is((select count(*) from private.sale_refund_attempts),(select row_count from refund_truncate_before where relation_name='sale_refund_attempts'),'attempt rows remain unchanged');
select throws_ok('truncate table private.sale_refund_attempt_reports cascade','23514','refund finalisation phases are immutable','privileged truncate of reports is rejected by its trigger');
select is((select count(*) from private.sale_refund_attempt_reports),(select row_count from refund_truncate_before where relation_name='sale_refund_attempt_reports'),'attempt report rows remain unchanged');
select throws_ok('truncate table private.sale_refund_finalization_phases cascade','23514','refund finalisation phases are immutable','privileged truncate of phases is rejected by its trigger');
select is((select count(*) from private.sale_refund_finalization_phases),(select row_count from refund_truncate_before where relation_name='sale_refund_finalization_phases'),'phase rows remain unchanged');
select throws_ok('truncate table private.sale_refund_completions cascade','23514','refund finalisation phases are immutable','privileged truncate of completions is rejected by its trigger');
select is((select count(*) from private.sale_refund_completions),(select row_count from refund_truncate_before where relation_name='sale_refund_completions'),'completion rows remain unchanged');
select throws_ok('truncate table private.sale_refund_payouts cascade','23514','refund finalisation phases are immutable','privileged truncate of payouts is rejected by its trigger');
select is((select count(*) from private.sale_refund_payouts),(select row_count from refund_truncate_before where relation_name='sale_refund_payouts'),'payout rows remain unchanged');
select throws_ok('truncate table private.sale_refund_payout_reimbursements cascade','23514','refund finalisation phases are immutable','privileged truncate of reimbursements is rejected by its trigger');
select is((select count(*) from private.sale_refund_payout_reimbursements),(select row_count from refund_truncate_before where relation_name='sale_refund_payout_reimbursements'),'reimbursement rows remain unchanged');

select throws_ok('truncate table private.sale_refund_attempt_reports','23514','refund finalisation phases are immutable','report TRUNCATE trigger rejects without CASCADE');
select is((select count(*) from private.sale_refund_attempt_reports),(select row_count from refund_truncate_before where relation_name='sale_refund_attempt_reports'),'direct report truncate leaves rows unchanged');
select throws_ok('truncate table private.sale_refund_authorization_lines','23514','refund finalisation phases are immutable','plan-line TRUNCATE trigger rejects without CASCADE');
select is((select count(*) from private.sale_refund_authorization_lines),(select row_count from refund_truncate_before where relation_name='sale_refund_authorization_lines'),'direct plan-line truncate leaves rows unchanged');
select throws_ok('truncate table private.sale_refund_authorization_transitions','23514','refund finalisation phases are immutable','transition TRUNCATE trigger rejects without CASCADE');
select is((select count(*) from private.sale_refund_authorization_transitions),(select row_count from refund_truncate_before where relation_name='sale_refund_authorization_transitions'),'direct transition truncate leaves rows unchanged');
select throws_ok('truncate table private.sale_refund_finalization_phases','23514','refund finalisation phases are immutable','phase TRUNCATE trigger rejects without CASCADE');
select is((select count(*) from private.sale_refund_finalization_phases),(select row_count from refund_truncate_before where relation_name='sale_refund_finalization_phases'),'direct phase truncate leaves rows unchanged');
select throws_ok('truncate table private.sale_refund_payout_reimbursements','23514','refund finalisation phases are immutable','reimbursement TRUNCATE trigger rejects without CASCADE');
select is((select count(*) from private.sale_refund_payout_reimbursements),(select row_count from refund_truncate_before where relation_name='sale_refund_payout_reimbursements'),'direct reimbursement truncate leaves rows unchanged');

select * from finish();
rollback;
