import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const moduleContext={window:{}};
runInNewContext(await readFile(new URL('../src/finance-ledger.js',import.meta.url),'utf8'),moduleContext);
const client=moduleContext.window.MPFinanceLedger;
for(const name of ['recurring','analytics'])runInNewContext(
 await readFile(new URL('../src/finance-'+name+'.js',import.meta.url),'utf8'),moduleContext);
const analytics=moduleContext.window.MPAnalytics;
const total=snapshot=>client.balance(snapshot.rows.find(row=>row.id==='finAccounts:common').data,
 snapshot.rows.filter(row=>row.kind==='finTx'&&!row.deleted).map(row=>row.data),snapshot.movements);
const db=new PGlite({extensions:{pgcrypto}});
try {
 await db.exec(`
  create schema auth;
  create role anon;
  create role authenticated;
  create table auth.users(id uuid primary key);
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
  grant usage on schema auth to public;
  create publication supabase_realtime;
  alter default privileges in schema public grant all on tables to authenticated, anon;
 `);
 async function load(path){await db.exec(await readFile(new URL('../'+path,import.meta.url),'utf8'))}
 await load('schema.sql');
 await load('supabase-test-sync.sql');
 const users=['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003'];
 for(const user of users)await db.query('insert into auth.users values ($1)',[user]);
 async function as(index){
  await db.exec('reset role; set role authenticated');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[users[index]]);
 }
 await as(0);
 const {id:house}= (await db.query("select public.create_household('Isolated ledger','A') id")).rows[0];
 const {code}= (await db.query('select public.create_invite($1) code',[house])).rows[0];
 await as(1);
 await db.query("select public.join_household($1,'B')",[code]);
 const write=(...changes)=>db.query('select * from public.mp_sync_items($1,$2)',[house,JSON.stringify(changes)]);
 const read=async()=> (await db.query('select public.mp_finance_snapshot($1) data',[house])).rows[0].data;
 const item=(kind,id,data,options={})=>({id:kind+':'+id,kind,data:{...data,id},private:false,deleted:false,expected:null,...options});
 const common=item('finAccounts','common',{shared:true,init:100000,cur:'UAH'});
 const personal=item('finAccounts','private-card',{shared:false,init:40000,cur:'USD',name:'never exposed'},{private:true});
 const transfer=item('finTx','secret-operation',{type:'transfer',accId:'private-card',accTo:'common',amount:30000,amountTo:25000,fee:100,date:'2026-01-01',note:'never exposed'},{private:true});
 await as(0);
 await write(common,personal,transfer); // Existing, valid pre-migration fixture.
 await db.exec('reset role');
 await load('supabase-stage3-ledger.sql');
 await load('supabase-stage3-ledger.sql');
 await load('supabase-stage32-operations.sql');
 await load('supabase-stage32-operations.sql');
 await load('supabase-stage33-reserves.sql');
 await load('supabase-stage33-reserves.sql');
 await load('supabase-stage34-obligations.sql');
 await load('supabase-stage34-obligations.sql');
 await load('supabase-stage35-recurring.sql');
 await load('supabase-stage35-recurring.sql');
 await load('supabase-stage37-exchange.sql');
 await load('supabase-stage37-exchange.sql');
 await load('supabase-stage38-hardening.sql');
 await load('supabase-stage38-hardening.sql');
 for(const signature of ['is_member(uuid)','is_owner(uuid)','claim_family_task(uuid,text,text)']){
  const {rows:[acl]}=await db.query(`select has_function_privilege('anon',$1,'execute') anon,
   has_function_privilege('authenticated',$1,'execute') authenticated`,['public.'+signature]);
  assert.deepEqual(acl,{anon:false,authenticated:true});
 }
 await as(0);
 assert.equal((await read()).rows.find(row=>row.id===transfer.id).data.amountTo,25000);
 assert.deepEqual((await read()).movements,[]);
 assert.equal(total(await read()),125000);
 await as(1);
 const redacted=await read();
 assert.equal(total(redacted),125000);
 assert.deepEqual(redacted.movements,[{account_id:'common',date:'2026-01-01',delta:'25000'}]);
 const redactTransactions=redacted.rows.filter(row=>row.kind==='finTx'&&!row.deleted).map(row=>row.data);
 const accountReport=analytics.accounts([common.data],redactTransactions,redacted.movements,'2026-01-01','2026-01-01')[0];
 assert.equal(accountReport.after,125000);
 assert.equal(accountReport.incoming,25000);
 assert.equal(accountReport.transfers,0);
 const report=analytics.report(redactTransactions,{from:'2026-01-01',to:'2026-01-01',today:'2026-01-01',currency:'UAH',base:'UAH',rate:()=>null});
 assert.equal(report.metrics.consumer.value,0);
 assert.equal(report.metrics.internal.value,0);
 assert.equal(report.large.length,0);
 assert.ok(!JSON.stringify(redacted).includes('never exposed'));
 assert.ok(!redacted.rows.some(row=>row.id===transfer.id||row.id===personal.id));
 await assert.rejects(db.query('select public.mp_sync_items_v2_internal($1,$2)',[house,'[]']),{code:'42501'});
 await assert.rejects(write({...transfer,expected:1},{...common,expected:1,data:{...common.data,init:1}}),{code:'42501'});
 await assert.rejects(write({...transfer,id:'finTx:foreign-entry',data:{...transfer.data,id:'foreign-entry'}}),{code:'42501'});
 await as(2);
 assert.equal(await read(),null);
 await as(0);
 const edited={...transfer,expected:1,data:{...transfer.data,amountTo:26000}};
 const edit=await write(edited);
 const retry=await write(edited);
 assert.deepEqual(edit.rows,retry.rows);
 await assert.rejects(write({...edited,data:{...edited.data,amountTo:27000}},
  item('finTx','unrelated',{type:'expense',accId:'common',amount:50,date:'2026-01-01'})),{code:'40001'});
 await as(1);
 assert.deepEqual((await read()).movements,[{account_id:'common',date:'2026-01-01',delta:'26000'}]);
 assert.equal(total(await read()),126000);
 assert.ok(!(await read()).rows.some(row=>row.id==='finTx:unrelated'));
 await as(0);
 const cancelled={...edited,expected:2,data:{...edited.data,status:'cancelled'}};
 await write(cancelled);
 await as(1);
 assert.deepEqual((await read()).movements,[]);
 assert.equal(total(await read()),100000);
 await as(0);
 const deleted={...cancelled,expected:3,deleted:true,data:{}};
 const deletedResult=await write(deleted);
 assert.deepEqual((await write(deleted)).rows,deletedResult.rows);
 await as(1);
 assert.deepEqual((await read()).movements,[]);
 await as(0);
 await assert.rejects(write({...common,expected:1,data:{...common.data,init:50}}),{code:'22023'});
 const spend=item('finTx','spend',{type:'expense',date:'2026-01-01',accId:'common',cur:'UAH',amount:50000,splits:[{catId:'food',amount:30000},{catId:'home',amount:20000}]});
 await assert.rejects(write({...spend,data:{...spend.data,splits:[{catId:'food',amount:49999}]}}),{code:'22023'});
 await write(spend);
 const refund=item('finTx','partial-refund',{type:'refund',date:'2026-01-10',accId:'common',cur:'UAH',amount:15000,refundOf:'spend'});
 await write(refund);
 await assert.rejects(write({...spend,expected:1,deleted:true,data:{}}),{code:'22023'});
 await assert.rejects(write({...spend,expected:1,data:{...spend.data,splits:[],amount:14999}}),{code:'22023'});
 await assert.rejects(write({...refund,id:'finTx:excess',data:{...refund.data,id:'excess',amount:40000}}),{code:'22023'});
 await write(item('finTx','service-fee',{type:'fee',date:'2026-01-10',accId:'common',cur:'UAH',amount:100}));
 assert.equal(total(await read()),64900);
 // Independent reserve journal and allocations retain the underlying account balance.
 const bucket=(id,kind)=>({id,kind,status:'active',target:0,restore:true});
 const date='2026-01-10',entry=(id,delta)=>({id,date,legs:[{id:'food',delta}]});
 const commonBook=item('finReserves','common',{accId:'common',scope:'family',cur:'UAH',buckets:{food:bucket('food','envelope')},events:[entry('set',40000)]});
 await write(commonBook);
 assert.equal(total(await read()),64900);
 const personalBook=item('finReserves','private-card',{accId:'private-card',scope:'personal',cur:'USD',buckets:{private:bucket('private','fund')},events:[]},{private:true});
 await write(personalBook);
 await as(1);
 const visibleRows=(await read()).rows;
 assert.ok(visibleRows.some(row=>row.id===commonBook.id));
 assert.ok(!visibleRows.some(row=>row.id===personalBook.id));
 assert.equal((await db.query("select id from public.items where id=$1",[personalBook.id])).rows.length,0);
 await assert.rejects(write({...personalBook,expected:1}),{code:'42501'});
 const expanded={...commonBook,expected:1,data:{...commonBook.data,events:[...commonBook.data.events,entry('more',5000)]}};
 const first=await write(expanded);
 assert.deepEqual((await write(expanded)).rows,first.rows);
 await assert.rejects(write({...expanded,data:{...expanded.data,events:[...commonBook.data.events,entry('stale',1)]}}),{code:'40001'});
 const unrelated=item('finTx','rollback-reserve',{type:'income',date,accId:'common',cur:'UAH',amount:1});
 await assert.rejects(write({...expanded,expected:2,data:{...expanded.data,events:[...expanded.data.events,entry('over',50000)]}},unrelated),{code:'22023'});
 assert.ok(!(await read()).rows.some(row=>row.id===unrelated.id));
 const allocation=item('finTx','allocated',{type:'expense',date,accId:'common',cur:'UAH',amount:15000,reserveParts:[{id:'food',amount:15000}]});
 await write(allocation);
 assert.equal(total(await read()),49900);
 const invalidAllocation=item('finTx','invalid-allocated',{type:'expense',date,accId:'common',cur:'UAH',amount:40000,reserveParts:[{id:'food',amount:40000}]});
 await assert.rejects(write(invalidAllocation),{code:'40001'});
 assert.ok(!(await read()).rows.some(row=>row.id===invalidAllocation.id));
 const reserveRefund=item('finTx','reserve-refund',{type:'refund',date,accId:'common',cur:'UAH',amount:5000,refundOf:'allocated'});
 await write(reserveRefund);
 assert.equal(total(await read()),54900);
 // A 5,000 refund restores 5,000 on the same source. Releasing exactly 35,000 is then possible.
 await write({...expanded,expected:2,data:{...expanded.data,events:[...expanded.data.events,entry('release',-35000)]}});
 assert.equal(total(await read()),54900);
 await as(2);
 assert.equal(await read(),null);
 await as(0);
 const selfA=item('people','member-a',{name:'A',uid:users[0]});
 const accountA=item('finAccounts','cash-a',{name:'private bank A',cur:'UAH',init:500000,shared:false},{private:true});
 const privateDebt=item('finDebts','borrow',{kind:'debt',direction:'owed',scope:'personal',status:'active',opening:0,cur:'UAH',start:date,accId:'cash-a',charges:[]},{private:true});
 const draw=item('finTx','borrow-cash',{type:'debtIn',date,accId:'cash-a',cur:'UAH',amount:300000,principal:300000,interest:0,fee:0,debtId:'borrow',debtRole:'originate'},{private:true});
 await write(selfA,accountA,privateDebt,draw);
 const debtBook=item('finReserves','cash-a',{accId:'cash-a',scope:'personal',cur:'UAH',
  buckets:{credit:bucket('credit','envelope')},events:[{id:'reserve-loan',date,legs:[{id:'credit',delta:300000}]}]},{private:true});
 await write(debtBook);
 const outgoing=item('finTx','debt-repay',{type:'debtOut',date,accId:'cash-a',cur:'UAH',amount:102000,principal:100000,interest:2000,fee:0,debtId:'borrow',debtRole:'repay',reserveParts:[{id:'credit',amount:100000}]},{private:true});
 await write(outgoing);
 await assert.rejects(write({...outgoing,id:'finTx:overpay',data:{...outgoing.data,id:'overpay',principal:200001,amount:202001}}),{code:'40001'});
 const cancelledDebt={...outgoing,expected:1,data:{...outgoing.data,status:'cancelled'}};
 const change=await write(cancelledDebt);
 assert.deepEqual((await write(cancelledDebt)).rows,change.rows);
 assert.equal(client.balance(accountA.data,(await read()).rows.filter(row=>row.kind==='finTx'&&!row.deleted).map(row=>row.data),[]),800000);
 await as(1);
 const selfB=item('people','member-b',{name:'B',uid:users[1]});
 const accountB=item('finAccounts','cash-b',{name:'private bank B',cur:'UAH',init:200000,shared:false},{private:true});
 await write(selfB,accountB);
 assert.equal((await db.query("select id from public.items where id=$1",[privateDebt.id])).rows.length,0);
 assert.ok(!(await read()).rows.some(row=>[accountA.id,privateDebt.id,draw.id].includes(row.id)));
 await as(0);
 const shared=item('finShared','trip',{title:'Shared dinner',cur:'UAH',scope:'family',status:'active',amount:90000,date,payer:'member-a',
  method:'equal',shares:[{id:'member-a',amount:45000},{id:'member-b',amount:45000}],settlements:[]});
 const purchase=item('finTx','dinner',{type:'expense',date,accId:'cash-a',cur:'UAH',amount:90000,note:'private receipt',sharedId:'trip',sharedRole:'original'},{private:true});
 await write(shared,purchase);
 await as(1);
 assert.ok((await read()).rows.some(row=>row.id===shared.id));
 assert.ok(!JSON.stringify(await read()).includes('private receipt'));
 const event={id:'first-compensation',date,person:'member-b',amount:10000,cancelled:false};
 const paidShare={...shared,expected:1,data:{...shared.data,settlements:[event]}};
 const paidCash=item('finTx','settlement-cash',{type:'settlementOut',date,accId:'cash-b',cur:'UAH',amount:10000,sharedId:'trip',settlementId:event.id},{private:true});
 await assert.rejects(write(paidShare),{code:'40001'});
 const settled=await write(paidShare,paidCash);
 assert.deepEqual((await write(paidShare,paidCash)).rows,settled.rows);
 await as(0);
 assert.ok(!(await read()).rows.some(row=>row.id===paidCash.id));
 await as(2);
 assert.equal(await read(),null);
 await as(0);
 const recurringDate='2026-01-10',scheduled=(amount)=>({amount,start:recurringDate,since:recurringDate,day:10,unit:'month',every:1});
 const series=(id,scope,kind,amount,extra={})=>item('finPay',id,{v:35,title:'Recurring '+id,scope,kind,cur:'UAH',start:recurringDate,
  status:'active',rules:[scheduled(amount)],fixed:{},...extra},{private:scope==='personal'});
 const familySeries=series('membership','family','sub',25000,{accId:'common'});
 const privateSeries=series('private-membership','personal','sub',120000,{accId:'cash-a'});
 const savings=series('vacation-saving','personal','saving',20000,{accId:'cash-a',reserveId:'credit',reserveAccountId:'cash-a'});
 await write(familySeries,privateSeries,savings,...['utilities','internet','insurance','rent','income','pay'].map(kind=>
  series('test-'+kind,'personal',kind,1000,{accId:'cash-a'})),
  series('test-transfer','personal','transfer',1000,{accId:'cash-a',toId:'common'}));
 await as(1);
 assert.ok((await read()).rows.some(row=>row.id===familySeries.id));
 assert.ok(!(await read()).rows.some(row=>row.id===privateSeries.id));
 const lock=(record,amount)=>({...record,expected:1,data:{...record.data,fixed:{[recurringDate]:{date:recurringDate,amount}}}});
 const payment=(id,amount)=>item('finTx',id,{type:'expense',date:recurringDate,accId:'common',cur:'UAH',amount,
  seriesId:'membership',seriesKey:recurringDate,seriesTarget:25000,seriesComplete:false,seriesAdopted:false,payId:'membership',payDate:recurringDate});
 const partial=payment('regular-part',10000),completed=payment('regular-final',15000);
 const partialResult=await write(lock(familySeries,25000),partial);
 assert.deepEqual((await write(lock(familySeries,25000),partial)).rows,partialResult.rows);
 await as(0);
 await assert.rejects(write(lock(familySeries,25000),completed),{code:'40001'});
 await write(completed);
 await assert.rejects(write(payment('duplicate-after-full',1)),{code:'40001'});
 const cash=total(await read());
 await write({...completed,expected:1,data:{...completed.data,status:'cancelled',reserveParts:[]}});
 assert.equal(total(await read()),cash+15000);
 const reserveEvent={id:'recurring-vacation',date:recurringDate,legs:[{id:'credit',delta:20000}],seriesId:'vacation-saving',
  seriesKey:recurringDate,seriesTarget:20000,seriesComplete:true};
 const withSavings={...debtBook,expected:1,data:{...debtBook.data,events:[...debtBook.data.events,reserveEvent]}};
 const saved=await write(lock(savings,20000),withSavings);
 assert.deepEqual((await write(lock(savings,20000),withSavings)).rows,saved.rows);
 const extra={...reserveEvent,id:'recurring-vacation-again'};
 await assert.rejects(write({...withSavings,expected:2,data:{...withSavings.data,events:[...withSavings.data.events,extra]}}),{code:'40001'});
 const reverse={id:'undo-recurring-vacation',date:recurringDate,reverses:reserveEvent.id,legs:[{id:'credit',delta:-20000}]};
 await write({...withSavings,expected:2,data:{...withSavings.data,events:[...withSavings.data.events,reverse]}});
 await as(2);
 assert.equal(await read(),null);
 await as(0);
 const store=item('shop','bread',{name:'Bread',list:'bought'});
 const purchaseLink=item('finTx','receipt-for-bread',{type:'expense',date,accId:'cash-a',cur:'UAH',amount:9500,shopIds:['bread']},{private:true});
 await write(store,purchaseLink);
 const bankKey='a'.repeat(64),bankSig='b'.repeat(64),bankId='bank-'+bankKey.slice(0,40);
 const bank=item('finTx',bankId,{type:'expense',date,accId:'common',cur:'UAH',amount:10000,importBatchId:'batch-test',
  importEntries:[{key:bankKey,signature:bankSig}],status:'posted'});
 await write(bank);
 const secretBucket=item('wishLists','secret-wishes',{title:'Private wishes'},{private:true});
 const secretWish=item('wish','secret-gift',{title:'secret gift title',listId:'secret-wishes',secret:true},{private:true});
 await write(secretBucket,secretWish);
 const wishPurchase=item('finTx','wishlist-plan',{type:'expense',date,accId:'cash-a',cur:'UAH',amount:10000,
  wishId:'secret-gift',status:'planned'},{private:true});
 await write(wishPurchase);
 await assert.rejects(write(item('finTx','duplicate-plan',{...wishPurchase.data},{private:true})),{code:'40001'});
 await as(1);
 assert.ok(!(await read()).rows.some(row=>[purchaseLink.id,secretWish.id,wishPurchase.id].includes(row.id)));
 const publicReceipt=item('finTx','duplicate-bread',{type:'expense',date,accId:'common',cur:'UAH',amount:9500,shopIds:['bread']});
 await assert.rejects(write(publicReceipt),{code:'40001'});
 const conflictId='bank-'+'c'.repeat(40);
 await assert.rejects(write(item('finTx',conflictId,{...bank.data,amount:11000})),{code:'40001'});
 await assert.rejects(write({...bank,expected:1,data:{...bank.data,status:'cancelled'}}),{code:'42501'});
 await as(0);
 await write({...bank,expected:1,data:{...bank.data,status:'cancelled'}});
 const commonBefore=total(await read());
 assert.equal(commonBefore,44900);
 const second=item('finAccounts','common-two',{shared:true,init:20000,cur:'UAH'});
 const outward=item('finTx','private-outward',{type:'transfer',date,accId:'common',accTo:'cash-a',
  cur:'UAH',amount:2000,amountTo:2000,note:'private outward comment'},{private:true});
 const sharedMove=item('finTx','public-transfer',{type:'transfer',date,accId:'common',accTo:'common-two',
  cur:'UAH',amount:3000,amountTo:3000});
 await write(second,outward,sharedMove);
 for(const actor of [0,1]){
  await as(actor);
  const snapshot=await read();
  assert.equal(total(snapshot),commonBefore-5000);
  const operations=snapshot.rows.filter(row=>row.kind==='finTx'&&!row.deleted).map(row=>row.data);
  assert.equal(client.balance(second.data,operations,snapshot.movements),23000);
  assert.equal(JSON.stringify(snapshot).includes('private outward comment'),actor===0);
 }
 await as(2);
 assert.equal(await read(),null);
 await db.exec('reset role');
 await load('supabase-stage41-home.sql');
 await load('supabase-stage41-home.sql');
 await as(0);
 const houseCard=item('homeItems','test-home',{homeType:'space',title:'Family home',private:false,author:users[0]});
 const privateCard=item('homeItems','test-secret',{homeType:'item',title:'Private serial number',private:true,author:users[0]},{private:true});
 const roomCard=item('homeItems','test-room',{homeType:'room',title:'Kitchen',spaceId:'test-home',private:false,author:users[0]});
 await write(houseCard,privateCard,roomCard);
 const aliased=item('homeItems','test-invalid',{homeType:'item',title:'Invalid',private:false,txIds:['private-outward']});
 await assert.rejects(write(aliased),{code:'23514'});
 const historyLeak=item('homeItems','test-history',{homeType:'item',title:'Invalid history',private:false,moves:[{placeId:'test-secret'}]});
 await assert.rejects(write(historyLeak),{code:'23514'});
 await as(1);
 const visibleHome=await db.query("select id,data from public.items where kind='homeItems' order by id");
 assert.deepEqual(visibleHome.rows.map(row=>row.id),[houseCard.id,roomCard.id]);
 await write({...roomCard,expected:1,data:{...roomCard.data,title:'Shared edit by B'}});
 const badPrivateRef=item('homeItems','test-private-reference',{homeType:'item',title:'Invalid owner',private:true,author:users[1],parentId:'test-secret'},{private:true});
 await assert.rejects(write(badPrivateRef),{code:'23514'});
 await as(2);
 assert.equal((await db.query("select id from public.items where kind='homeItems'")).rows.length,0);
 await assert.rejects(write(houseCard),{code:'42501'});
 await db.exec('reset role');
 await load('supabase-stage42-chores.sql');
 await load('supabase-stage42-chores.sql');
 await as(0);
 const rule={at:0,spaceId:'test-home',roomIds:['test-room'],person:'member-a',mode:'once',start:date};
 const duty=item('tasks','home-duty',{title:'Clean the kitchen',cat:'home',private:false,chore:{segments:[rule]}});
 await write(duty);
 const mark={status:'done',scheduled:date,completedOn:date,completedAt:date+'T10:00:00Z',completedBy:users[0],who:'member-a'};
 const completedDuty={...duty,expected:1,data:{...duty.data,choreMarks:{0:mark}}};
 const attempted=[await write(completedDuty)];
 assert.deepEqual((await write(completedDuty)).rows,attempted[0].rows);
 await as(1);
 await assert.rejects(write({...completedDuty,data:{...completedDuty.data,choreMarks:{0:{...mark,completedBy:users[1]}}}}),{code:'40001'});
 await assert.rejects(write({...completedDuty,expected:2,data:{...completedDuty.data,choreMarks:{}}}),{code:'23514'});
 const wrongRoom=item('tasks','bad-duty',{...duty.data,chore:{segments:[{...rule,roomIds:['test-secret']}]}});
 await assert.rejects(write(wrongRoom),{code:'23514'});
 const history=(await db.query("select data->'choreMarks' marks from public.items where id=$1",[duty.id])).rows[0].marks;
 assert.deepEqual(history,{0:mark});
 await as(2);
 assert.equal((await db.query('select id from public.items where id=$1',[duty.id])).rows.length,0);
 await db.exec('reset role');
 await load('supabase-stage43-appliances.sql');
 await load('supabase-stage43-appliances.sql');
 await as(0);
 const washer=item('homeItems','washer',{homeType:'item',title:'Family washer',roomId:'test-room',private:false,
  appliance:{serial:'family-test-serial',repairs:[{id:'repair',txIds:[sharedMove.id.split(':')[1]]}]}});
 const personalDevice=item('homeItems','personal-device',{homeType:'item',title:'Personal device',roomId:'test-room',private:true,
  appliance:{serial:'hidden-test-serial',manual:'https://example.test/private'}},{private:true});
 await write(washer,personalDevice);
 const badRepair={...washer,expected:1,data:{...washer.data,appliance:{repairs:[{id:'repair',txIds:['private-outward']}]}}};
 await assert.rejects(write(badRepair),{code:'23514'});
 const badService=item('tasks','leaking-service',{title:'Bad',cat:'home',private:false,chore:{segments:[rule],deviceId:'personal-device'}});
 await assert.rejects(write(badService),{code:'23514'});
 await as(1);
 const access=(await db.query("select id,data from public.items where id in ($1,$2)",[washer.id,personalDevice.id])).rows;
 assert.equal(access.length,1);
 assert.equal(access[0].id,washer.id);
 assert.ok(!JSON.stringify(access).includes('hidden-test-serial'));
 await as(2);
 assert.equal((await db.query("select id from public.items where id in ($1,$2)",[washer.id,personalDevice.id])).rows.length,0);
 await db.exec('reset role');
 await load('supabase-stage44-renovation.sql');
 await load('supabase-stage44-renovation.sql');
 await as(0);
 const publicProject=item('homeItems','project-public',{title:'Family renovation',private:false,spaceId:'test-home',
  renovation:{rooms:['test-room'],stages:[{id:'a'},{id:'b',dependencies:['a']}],currency:'UAH',budget:5000000}});
 const privateProject=item('homeItems','project-private',{title:'Private renovation',private:true,spaceId:'test-home',
  renovation:{rooms:['test-room'],stages:[]}},{private:true});
 await write(publicProject,privateProject);
 const badProject=(renovation)=>({...publicProject,expected:1,data:{...publicProject.data,renovation}});
 await assert.rejects(write(badProject({rooms:['test-room'],stages:[{id:'a',dependencies:['b']},{id:'b',dependencies:['a']}]})),{code:'23514'});
 await assert.rejects(write(badProject({rooms:['test-room'],materials:[{id:'m',txIds:['private-outward']}]})),{code:'23514'});
 await as(1);
 const visibleProjects=(await db.query("select id from public.items where id in ($1,$2)",[publicProject.id,privateProject.id])).rows;
 assert.deepEqual(visibleProjects.map(row=>row.id),[publicProject.id]);
 await as(2);
 assert.equal((await db.query("select id from public.items where id in ($1,$2)",[publicProject.id,privateProject.id])).rows.length,0);
 await db.exec('reset role');
 await load('supabase-stage45-utilities.sql');
 await load('supabase-stage45-utilities.sql');
 await as(0);
 const meter={id:'m',room:'test-room',zones:['day'],readings:[{id:'first',zone:'day',date:'2026-01-01',value:'1250',status:'Записано'}]};
 const light=item('homeItems','test-utilities',{title:'Family bill',spaceId:'test-home',private:false,
  utility:{currency:'UAH',meters:[meter],bills:[{id:'bill',currency:'UAH',allocations:{spend:10000}}]}});
 const secretSupply=item('homeItems','test-private-utilities',{title:'Private electric bill',spaceId:'test-home',private:true,
  utility:{currency:'UAH',account:'utility-secret-number'}},{private:true});
 await write(light,secretSupply);
 const repeated=await write(light,secretSupply);
 assert.equal(repeated.rows.length,2);
 const excessive=item('homeItems','another-bill',{title:'Duplicate allocation',spaceId:'test-home',private:false,
  utility:{currency:'UAH',bills:[{id:'other',currency:'UAH',allocations:{spend:41000}}]}});
 await assert.rejects(write(excessive),{code:'23514'});
 const badReading={...light,expected:1,data:{...light.data,utility:{...light.data.utility,
  meters:[{...meter,readings:[...meter.readings,{...meter.readings[0],id:'duplicate'}]}]}}};
 await assert.rejects(write(badReading),{code:'23514'});
 const rewritten={...light,expected:1,data:{...light.data,utility:{...light.data.utility,
  meters:[{...meter,readings:[{...meter.readings[0],value:'1400'}]}]}}};
 await assert.rejects(write(rewritten),{code:'23514'});
 await as(1);
 const supplies=(await db.query("select id,data from public.items where id in ($1,$2)",[light.id,secretSupply.id])).rows;
 assert.deepEqual(supplies.map(row=>row.id),[light.id]);
 assert.ok(!JSON.stringify(supplies).includes('utility-secret-number'));
 await as(2);
 assert.equal((await db.query("select id from public.items where id in ($1,$2)",[light.id,secretSupply.id])).rows.length,0);
 console.log('Utilities SQL: migration replay, duplicate reading and over-allocation rejection, family and outsider access');
 console.log('Renovation SQL: idempotent migration, cycle rejection, private nested link rejection and family/outsider access');
 console.log('Appliances SQL: migration replay, family visibility, private links rejected and outsider isolation');
 console.log('Chores SQL: migration replay, shared result, duplicate retry, stale competing completion, immutable completion and outsider isolation');
 console.log('Home SQL: idempotent migration, shared edit, owner-only private record, rejected dependent links, outsider denied');
 console.log('PostgreSQL projection: migration/replay, A and B visibility, third-party denial, private-account reference rejection, edit, atomic conflict, cancellation, deletion, protected refunds, splits, fees, reserve funding, idempotency, concurrency revisions, classified obligations, private settlements, recurring payments and savings, exchange uniqueness, and RLS');
} finally { await db.close() }
