#!/bin/bash
# $1 = shop prefix (e.g. 568). Races on committed data in the disposable stack.
P=$1; D=supabase_db_rcss-s14-internal-closeundo-20261124-r3
O=${P}00000-0000-4000-8000-000000000001; W=${P}00000-0000-4000-8000-000000000002
mkpre() { echo "create function pg_temp.act(actor uuid) returns void language sql as \$f\$ select set_config('request.jwt.claim.sub',actor::text,false); select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,false); \$f\$; set role authenticated; select pg_temp.act('$1');"; }
flt() { grep -v -E '^(CREATE FUNCTION|SET)$|^[[:space:]]*$|^[0-9a-f-]{36}$|^[{]"sub"'; }
qw() { docker exec -i $D psql -U postgres -tA -c "$(mkpre $W)" -c "$1" 2>&1 | flt; }
qo() { docker exec -i $D psql -U postgres -tA -c "$(mkpre $O)" -c "$1" 2>&1 | flt; }
sid() { echo "$P$1""0000-0000-4000-8000-000000000001"; }
sess() { echo "$P$1""4000-0000-4000-8000-000000000001"; }
ctx() { docker exec -i $D psql -U postgres -tA -c "$(mkpre $W)" -c "select public.get_cash_count_context('$(sid $1)','$(sess $1)')" 2>&1 | grep -E '^[{]"(sessionId|blind|contextId|closing)' | head -1; }
count_sql() { # shop n, op suffix
  local C; C=$(ctx $1)
  echo "select public.cash_count(jsonb_build_object('envelopeVersion',1,'operationId','${P}80000-0000-4000-8000-0000000000$2','operationType','cash.count','payloadVersion',2,'shopId','$(sid $1)','actorId','$W','actorMembershipId','$P$1""1000-0000-4000-8000-000000000002','deviceId','$P$1""3000-0000-4000-8000-000000000001','localSequence',1,'shopSessionId','$(sess $1)','clientCreatedAt','2026-10-13T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',jsonb_build_object('countId','${P}90000-0000-4000-8000-0000000000$2','countedCents','0','blindContext','$C'::jsonb,'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))))->>'code'"
}
exclose() { echo "select public.close_shop_session_with_exception('$(sess $1)',3,'${P}80000-0000-4000-8000-0000000000$2','device_or_system_failure',null,array['cash_count_missing','stock_count_missing'])::text"; }
state() { docker exec $D psql -U postgres -tA -c "select 'session='||state from public.shop_sessions where id='$(sess $1)'"; }
now() { python3 -c 'import time;print(time.time())'; }
el() { python3 -c "import sys;print(round($2-$1,1))"; }

echo "### A: undo holds the lock; a cash count arrives meanwhile (shop 1)"
SQLA=$(count_sql 1 a1)
( qw "begin; select 'undo='||((public.worker_undo_closing_v1('$(sess 1)',3))->>'result'); select pg_sleep(4); commit;" > $S/a1.out ) &
sleep 1.2; t=$(now); qw "select 'count='||coalesce(($SQLA),'?')" > $S/a2.out; t2=$(now); wait
cat $S/a1.out $S/a2.out | grep -E "undo=|count=|ERROR"; echo "the count waited ~$(el $t $t2)s"
state 1; docker exec $D psql -U postgres -tA -c "select 'cash_counts='||count(*) from public.cash_counts where shop_id='$(sid 1)'" -c "select 'op='||state||'/'||result_code from public.operations where shop_id='$(sid 1)' and operation_type='cash.count'"

echo "### B: a cash count holds the lock; undo arrives meanwhile (shop 2)"
SQLB=$(count_sql 2 b2)
( qw "begin; select 'count='||coalesce(($SQLB),'?'); select pg_sleep(4); commit;" > $S/b1.out ) &
sleep 1.2; t=$(now); qw "select public.worker_undo_closing_v1('$(sess 2)',3)::text" > $S/b2.out; t2=$(now); wait
cat $S/b1.out $S/b2.out | grep -E "count=|result|ERROR"; echo "the undo waited ~$(el $t $t2)s"
state 2; docker exec $D psql -U postgres -tA -c "select 'cash_counts='||count(*) from public.cash_counts where shop_id='$(sid 2)'"

echo "### C: undo holds the lock; closing arrives meanwhile (shop 3)"
( qw "begin; select 'undo='||((public.worker_undo_closing_v1('$(sess 3)',3))->>'result'); select pg_sleep(4); commit;" > $S/c1.out ) &
sleep 1.2; t=$(now); qo "$(exclose 3 c3)" > $S/c2.out; t2=$(now); wait
cat $S/c1.out $S/c2.out | grep -E "undo=|state|ERROR" | cut -c1-120; echo "the close waited ~$(el $t $t2)s"; state 3

echo "### D: closing holds the lock; undo arrives meanwhile (shop 4)"
( qo "begin; $(exclose 4 d4); select pg_sleep(4); commit;" > $S/d1.out ) &
sleep 1.2; t=$(now); qw "select public.worker_undo_closing_v1('$(sess 4)',3)::text" > $S/d2.out; t2=$(now); wait
cat $S/d1.out $S/d2.out | grep -E "state|ERROR" | cut -c1-120; echo "the undo waited ~$(el $t $t2)s"; state 4

echo "### E: two simultaneous undos (shop 5)"
( qw "select 'one='||((public.worker_undo_closing_v1('$(sess 5)',3))->>'result')" > $S/e1.out ) &
( qw "select 'two='||((public.worker_undo_closing_v1('$(sess 5)',3))->>'result')" > $S/e2.out ) &
wait
cat $S/e1.out $S/e2.out | grep -E "=|ERROR"; state 5
docker exec $D psql -U postgres -tA -c "select 'closing_to_active_rows='||count(*) from public.shop_session_state_history where session_id='$(sess 5)' and from_state='closing' and to_state='active'"
