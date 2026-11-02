import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const container = 'luna-s3c-baseline-pair-pg1711-v2';
const database = 'luna_s3a_c1c7_clean_s3c_candidate_20261102';
const root = resolve('docs/evidence/sprint-3c-final-baseline-2026-11-02');
function psql(sql) {
  return execFileSync('docker', ['exec','-i',container,'psql','-X','-U','postgres','-d',database,'-At','-v','ON_ERROR_STOP=1'],
    {input:sql,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
}
function psqlAsync(sql) {
  return new Promise((resolvePromise,reject) => {
    const child=spawn('docker',['exec','-i',container,'psql','-X','-U','postgres','-d',database,'-At','-v','ON_ERROR_STOP=1'],{stdio:['pipe','pipe','pipe']});
    let stdout='',stderr='';
    child.stdout.setEncoding('utf8').on('data',chunk=>stdout+=chunk);
    child.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk);
    child.on('error',reject);
    child.on('close',code=>code===0?resolvePromise(stdout.trim()):reject(new Error(`psql exited ${code}: ${stderr}`)));
    child.stdin.end(sql);
  });
}
const userId=randomUUID(),shopId=randomUUID(),membershipId=randomUUID(),deviceId=randomUUID();
const operationId=randomUUID(),expenseId=randomUUID();
const email=`${randomUUID()}@s3c.test`;
psql(`insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
 values ('${userId}','authenticated','authenticated','${email}','',clock_timestamp(),'{}','{}');
 insert into public.shops(id,name) values ('${shopId}','Sprint 3C concurrency fixture');
 insert into public.shop_memberships(id,shop_id,user_id,role) values ('${membershipId}','${shopId}','${userId}','owner');`);
const envelope={envelopeVersion:1,operationId,operationType:'owner.expense.record_off_session',payloadVersion:1,
 shopId,actorId:userId,actorMembershipId:membershipId,deviceId,localSequence:840001,shopSessionId:null,
 clientCreatedAt:new Date().toISOString(),timezone:'Africa/Johannesburg',dependencyIds:[],
 payload:{expenseId,categoryCode:'utilities',description:'Concurrent duplicate fixture',amountCents:'76543',paymentSource:'non_till'}};
const claims=JSON.stringify({sub:userId,role:'authenticated',aud:'authenticated'}).replaceAll("'","''");
const encoded=JSON.stringify(envelope).replaceAll("'","''");
const call=`set role authenticated;
select set_config('request.jwt.claim.sub','${userId}',false);
select set_config('request.jwt.claims','${claims}',false);
select jsonb_build_object('state',r->>'state','replayed',r->>'replayed','operationId',r->>'operationId','businessDate',r->>'businessDate','recordedAt',r->>'recordedAt')
from (select public.owner_record_off_session_expense_v1('${encoded}'::jsonb) r) q;`;
const raw=await Promise.all([psqlAsync(call),psqlAsync(call)]);
const replies=raw.map(text=>JSON.parse(text.split('\n').at(-1)));
assert.ok(replies.every(row=>row.state==='accepted'&&row.operationId===operationId));
assert.deepEqual(replies.map(row=>row.replayed).sort(),['false','true']);
assert.equal(replies[0].businessDate,replies[1].businessDate);
assert.equal(replies[0].recordedAt,replies[1].recordedAt);
const stored=JSON.parse(psql(`select jsonb_build_object(
 'operationCount',(select count(*) from public.operations where shop_id='${shopId}' and operation_id='${operationId}'),
 'expenseCount',(select count(*) from public.expenses where shop_id='${shopId}' and operation_id='${operationId}'),
 'cashMovementCount',(select count(*) from public.cash_movements where shop_id='${shopId}' and operation_id='${operationId}'),
 'stockMovementCount',(select count(*) from public.inventory_movements where shop_id='${shopId}' and operation_id='${operationId}'),
 'creditObligationCount',(select count(*) from public.credit_obligations where shop_id='${shopId}' and operation_id='${operationId}'),
 'creditRepaymentCount',(select count(*) from public.credit_repayments where shop_id='${shopId}' and operation_id='${operationId}'));`));
assert.deepEqual(stored,{operationCount:1,expenseCount:1,cashMovementCount:0,stockMovementCount:0,creditObligationCount:0,creditRepaymentCount:0});
const result={status:'PASS',database,systemIdentifier:'7703535277774598203',responses:replies,stored};
await writeFile(resolve(root,'off-session-concurrency-result.json'),`${JSON.stringify(result,null,2)}\n`);
console.log('PASS: 2 concurrent requests; one accepted operation; one exact replay; 1 expense; 0 cash/stock/credit facts');
