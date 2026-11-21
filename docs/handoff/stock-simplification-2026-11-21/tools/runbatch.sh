#!/bin/bash
C=supabase_db_rcss-s14-internal-luna-wux-20261119
SP=$1; shift
: > $SP/batch-summary.txt
for t in "$@"; do
  docker exec -e PGOPTIONS='-c statement_timeout=300000 -c lock_timeout=60000' -w /tmp/pgtests $C psql -U postgres -X -q -f $t.test.sql > $SP/b-$t.out 2>&1
  echo "$t: pass=$(grep -cE '^ *ok [0-9]+ ' $SP/b-$t.out) fail=$(grep -cE '^ *not ok [0-9]+' $SP/b-$t.out) errors=$(grep -c 'ERROR:' $SP/b-$t.out)" >> $SP/batch-summary.txt
done
echo "BATCH DONE" >> $SP/batch-summary.txt
