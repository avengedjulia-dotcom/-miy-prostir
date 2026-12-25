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
 await assert.rejects(load('supabase-stage56-shopping-final.sql'),/Install protected shopping links first/);
 await db.exec('rollback');
 await assert.rejects(load('supabase-stage56-shopping-links.sql'),/Install shopping access first/);
 await db.exec('rollback');
 await load('schema.sql');
 await load('supabase-test-sync.sql');
 const users=['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004'];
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
 await db.exec(`reset role;
  create role service_role;
  create schema storage;
  create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
  create table storage.objects(bucket_id text,name text,primary key(bucket_id,name));
  alter table storage.objects enable row level security;
  grant usage on schema storage to anon,authenticated;
  grant select,insert on storage.objects to anon,authenticated;
  create policy broad_other_policy on storage.objects for select to public using(true);
  create policy broad_upload_policy on storage.objects for insert to public with check(true);
 `);
 await load('supabase-stage46-documents.sql');
 await load('supabase-stage46-documents.sql');
 await as(0);
 const startFile=async(shared,docId)=> (await db.query(
  "select * from public.mp_document_begin($1,$2,$3,'Test file',10,'application/pdf',$4,$5)",
  [house,docId,shared,'a'.repeat(64),[]])).rows[0];
 const sharedDoc=await startFile(true,'00000000-0000-4000-8000-000000001001');
 const privateDoc=await startFile(false,'00000000-0000-4000-8000-000000001002');
 await db.query("insert into storage.objects values ('mp-home-documents',$1),('mp-home-documents',$2)",[sharedDoc.object_path,privateDoc.object_path]);
 assert.equal((await db.query("select name from storage.objects where name=$1",[sharedDoc.object_path])).rows.length,0);
 await assert.rejects(db.query("select public.mp_document_finalize($1,10,'application/pdf',$2)",[sharedDoc.id,sharedDoc.sha256]),{code:'42501'});
 await as(1);
 await assert.rejects(db.query("insert into storage.objects values ('mp-home-documents',$1)",[sharedDoc.object_path+'/known']),{code:'42501'});
 await db.exec('reset role; set role service_role');
 for(const doc of [sharedDoc,privateDoc])await db.query("select public.mp_document_finalize($1,10,'application/pdf',$2)",[doc.id,doc.sha256]);
 await as(1);
 const documents=(await db.query("select id from public.mp_document_files where id in ($1,$2)",[sharedDoc.id,privateDoc.id])).rows;
 assert.deepEqual(documents.map(row=>row.id),[sharedDoc.id]);
 const objects=(await db.query("select name from storage.objects where name in ($1,$2)",[sharedDoc.object_path,privateDoc.object_path])).rows;
 assert.deepEqual(objects.map(row=>row.name),[sharedDoc.object_path]);
 await as(2);
 assert.equal((await db.query('select id from public.mp_document_files')).rows.length,0);
 assert.equal((await db.query('select name from storage.objects')).rows.length,0);
 await db.exec('reset role; set role anon');
 assert.equal((await db.query('select name from storage.objects')).rows.length,0);
 await db.exec('reset role');
 await load('supabase-stage47-pets.sql');
 await load('supabase-stage47-pets.sql');
 await as(0);
 const buddy=item('homeItems','pet-buddy',{title:'Test dog',private:false,pet:{status:'Активний'}});
 const secretPet=item('homeItems','pet-personal',{title:'Private test dog',private:true,pet:{status:'Активний'}},{private:true});
 const plan={at:0,start:date,mode:'daily',every:1,unit:'day',times:['08:30','20:30'],days:[]};
 const rx=item('tasks','pet-rx',{title:'Test medicine',cat:'home',private:false,chore:{petId:'pet-buddy',segments:[plan],
  med:{rx:'pet-rx',unit:'tablet',draft:false,slots:[{time:'08:30',dose:'1/4'},{time:'20:30',dose:'1/2'}]}}});
 await write(buddy,secretPet,rx);
 const dose={status:'done',scheduled:date,time:'08:30',dose:'1/4',doseUnit:'tablet',rxVersion:'pet-rx',
  completedOn:date,completedAt:date+'T08:32:00Z',completedBy:users[0]};
 const doneRx={...rx,expected:1,data:{...rx.data,choreMarks:{0:dose}}};
 const accepted=await write(doneRx);
 assert.deepEqual((await write(doneRx)).rows,accepted.rows);
 await as(1);
 assert.equal((await db.query("select data->'choreMarks'->'0'->>'completedBy' author from public.items where id=$1",[rx.id])).rows[0].author,users[0]);
 assert.equal((await db.query('select id from public.items where id=$1',[secretPet.id])).rows.length,0);
 await assert.rejects(write({...doneRx,data:{...doneRx.data,choreMarks:{0:{...dose,completedBy:users[1]}}}}),{code:'40001'});
 await assert.rejects(write({...doneRx,expected:2,data:{...doneRx.data,choreMarks:{0:dose,1:{...dose,completedBy:users[1]}}}}),{code:'23514'});
 await as(2);
 assert.equal((await db.query('select id from public.items where id in ($1,$2)',[buddy.id,rx.id])).rows.length,0);
 console.log('Pets SQL: role isolation, shared author, stale revision, repeated acknowledgement and logical dose uniqueness');
 await db.exec('reset role');
 await load('supabase-stage48-plants.sql');
 await load('supabase-stage48-plants.sql');
 await as(0);
 const fern=item('homeItems','test-fern',{title:'Test fern',private:false,plant:{status:'Активна',supplies:[{id:'soil',unit:'l',quantity:'5'}]}});
 const hiddenFern=item('homeItems','private-fern',{title:'Private fern',private:true,plant:{status:'Активна'}},{private:true});
 const fernCare=item('tasks','fern-water',{title:'Water fern',cat:'home',private:false,chore:{plantId:'test-fern',segments:[{...plan,category:'Полив',times:[]}]}});
 await write(fern,hiddenFern,fernCare);
 const watered={status:'done',scheduled:date,time:'',completedOn:date,completedAt:date+'T09:00:00Z',completedBy:users[0],
  use:{id:'soil',amount:'1.5',unit:'l'}};
 const markFern={...fernCare,expected:1,data:{...fernCare.data,choreMarks:{0:watered}}};
 await assert.rejects(write({...markFern,data:{...markFern.data,choreMarks:{0:{...watered,use:{id:'soil',amount:'1',unit:'ml'}}}}}),{code:'23514'});
 const firstWater=await write(markFern);
 assert.deepEqual((await write(markFern)).rows,firstWater.rows);
 await as(1);
 assert.equal((await db.query("select data->'choreMarks'->'0'->>'completedBy' author from public.items where id=$1",[fernCare.id])).rows[0].author,users[0]);
 assert.equal((await db.query('select id from public.items where id=$1',[hiddenFern.id])).rows.length,0);
 await assert.rejects(write({...markFern,data:{...markFern.data,choreMarks:{0:{...watered,completedBy:users[1]}}}}),{code:'40001'});
 await assert.rejects(write(item('tasks','wrong-fern',{title:'Private link',private:false,chore:{plantId:'private-fern',segments:[plan]}})),{code:'23514'});
 await as(2);
 assert.equal((await db.query('select id from public.items where id in ($1,$2)',[fern.id,fernCare.id])).rows.length,0);
 console.log('Plants SQL: migration replay, shared author, private scope, stale revision and incompatible stock units');
 await db.exec('reset role');
 await load('supabase-stage51-inventory.sql');
 await load('supabase-stage51-inventory.sql');
 await as(0);
 const receipt={id:'receipt',lot:'a',kind:'receive',qty:'500000000',date,actor:users[0],meta:{}};
 const rice=item('homeItems','rice',{title:'Test stock',private:false,inventory:{unit:'г',moves:[receipt]}});
 const personalStock=item('homeItems','personal-rice',{title:'Private test stock',private:true,inventory:{unit:'г',moves:[]}},{private:true});
 await write(rice,personalStock);
 const used={id:'used',lot:'a',kind:'use',qty:'400000000',date,actor:users[0]};
 const afterUse={...rice,expected:1,data:{...rice.data,inventory:{unit:'г',moves:[receipt,used]}}};
 const acceptedUse=await write(afterUse);
 assert.deepEqual((await write(afterUse)).rows,acceptedUse.rows);
 await as(1);
 assert.equal((await db.query('select id from public.items where id=$1',[rice.id])).rows.length,1);
 assert.equal((await db.query('select id from public.items where id=$1',[personalStock.id])).rows.length,0);
 const competing={...used,id:'competing',actor:users[1]};
 await assert.rejects(write({...afterUse,data:{...rice.data,inventory:{unit:'г',moves:[receipt,competing]}}}),{code:'40001'});
 await assert.rejects(write({...afterUse,expected:2,data:{...rice.data,inventory:{unit:'г',moves:[receipt,used,competing]}}}),{code:'23514'});
 await assert.rejects(write({...afterUse,expected:2,data:{...rice.data,inventory:{unit:'г',moves:[receipt]}}}),{code:'23514'});
 await assert.rejects(write(item('homeItems','linked-private-stock',{title:'Private cross-link denial',private:false,
  inventory:{unit:'г',links:['personal-rice'],moves:[]}})),{code:'23514'});
 await as(2);
 assert.equal((await db.query('select id from public.items where id in ($1,$2)',[rice.id,personalStock.id])).rows.length,0);
 console.log('Inventory SQL: migration replay, append-only journal, retry, stale and overdrawn second writes, visibility and link rejection');
 await db.exec('reset role');
 await load('supabase-stage52-food.sql');
 await load('supabase-stage52-food.sql');
 await as(0);
 const milkReceipt={id:'receipt',lot:'milk-sealed',kind:'receive',qty:'750000000',date,actor:users[0],
  meta:{expiry:'2027-01-01',food:{state:'sealed',mark:'best'}}};
 const milk=item('homeItems','food-milk',{title:'Fixture milk',private:false,inventory:{group:'food',unit:'мл',moves:[milkReceipt]}});
 const personalFood=item('homeItems','food-personal',{title:'Personal fixture food',private:true,inventory:{group:'food',unit:'г',moves:[]}},{private:true});
 await write(milk,personalFood);
 const openedMilk={id:'open/0',lot:'milk-sealed',to:'open/0',kind:'foodSplit',foodAction:'open',qty:'250000000',date,actor:users[0],
  meta:{place:'',food:{state:'open',mark:'best',opened:date,openUntil:date}}};
 const updateMilk=(moves,expected)=>({...milk,expected,data:{...milk.data,inventory:{...milk.data.inventory,moves}}});
 const opened=updateMilk([milkReceipt,openedMilk],1);
 const milkAccepted=await write(opened);
 assert.deepEqual((await write(opened)).rows,milkAccepted.rows);
 await assert.rejects(write(updateMilk([milkReceipt,openedMilk,{...openedMilk,id:'other',to:'other',qty:'600000000'}],2)),{code:'23514'});
 await assert.rejects(write(updateMilk([milkReceipt,openedMilk,{...openedMilk,id:'rewrite',to:'rewrite',meta:{food:{state:'open',mark:'use'}}}],2)),{code:'23514'});
 const corrected={id:'review',kind:'foodUpdate',foodAction:'review',lot:'open/0',qty:'0',date,actor:users[0],
  meta:{food:{...openedMilk.meta.food,reviewUntil:date}}};
 await write(updateMilk([milkReceipt,openedMilk,corrected],2));
 await as(1);
 await assert.rejects(write(updateMilk([milkReceipt,{...openedMilk,id:'competing',to:'competing',actor:users[1]}],1)),{code:'40001'});
 assert.equal((await db.query('select id from public.items where id=$1',[milk.id])).rows.length,1);
 assert.equal((await db.query('select id from public.items where id=$1',[personalFood.id])).rows.length,0);
 await assert.rejects(write(item('events','private-food-calendar',{title:'forbidden',foodStockId:'food-personal',foodLotId:'missing'})),{code:'23514'});
 await as(2);
 assert.equal((await db.query('select id from public.items where id in ($1,$2)',[milk.id,personalFood.id])).rows.length,0);
 console.log('Food SQL: replay, immutable label provenance, split balance and duplicate, signed quantities, private calendar link and household isolation');
 await db.exec('reset role');
 await load('supabase-stage53-recipes.sql');
 await load('supabase-stage53-recipes.sql');
 await as(0);
 const recipeFixture=item('recipes','test-recipe',{title:'Test recipe',book:{version:1,ingredients:[{productId:'food-milk'}],steps:[]}});
 const privateRecipeFixture=item('recipes','private-recipe',{title:'Private recipe',private:true,book:{version:1,ingredients:[{productId:'food-personal'}],steps:[]}},{private:true});
 await write(recipeFixture,privateRecipeFixture);
 await assert.rejects(write({...recipeFixture,expected:1,data:{...recipeFixture.data,book:{...recipeFixture.data.book,description:'overwrite'}}}),{code:'23514'});
 const updatedFixture={...recipeFixture,expected:1,data:{...recipeFixture.data,book:{...recipeFixture.data.book,version:2,versions:[recipeFixture.data.book]}}};
 await write(updatedFixture);
 await assert.rejects(write(item('menu','private-menu-leak',{title:'Wrong scope',recipeId:'private-recipe'})),{code:'23514'});

 await assert.rejects(write(item('recipes','leak-recipe',{title:'Wrong scope',book:{version:1,ingredients:[{productId:'food-personal'}],steps:[]}})),{code:'23514'});
 await as(1);
 assert.equal((await db.query('select id from public.items where id=$1',[recipeFixture.id])).rows.length,1);
 assert.equal((await db.query('select id from public.items where id=$1',[privateRecipeFixture.id])).rows.length,0);
 await as(0);
 const session=item('homeItems','test-session',{title:'Cook',private:true,cook:{recipeId:'test-recipe',snapshot:{version:1},completedAt:1,
  activity:[{productId:'food-milk',id:'test-session:input:0',lot:'milk-sealed',qty:'280000000'}]}},{private:true});
 const debit={id:'test-session:input:0',lot:'milk-sealed',kind:'use',qty:'280000000',date,actor:users[0],source:'cooking',event:'test-session'};
 const batch=updateMilk([milkReceipt,openedMilk,corrected,debit],3);
 await assert.rejects(write(session),{code:'23514'});
 await assert.rejects(write(batch),{code:'23514'});
 const acceptedCook=await write(session,batch);
 assert.deepEqual((await write(session,batch)).rows.sort((a,b)=>a.id.localeCompare(b.id)),acceptedCook.rows.sort((a,b)=>a.id.localeCompare(b.id)));
 await assert.rejects(write({...session,expected:1,data:{...session.data,cook:{...session.data.cook,note:'Changed history'}}}),{code:'23514'});
 await as(1);
 assert.equal((await db.query('select id from public.items where id=$1',[session.id])).rows.length,0);
 await assert.rejects(write({...batch,data:{...batch.data,title:'Conflict'}}),{code:'40001'});
 await as(2);
 assert.equal((await db.query('select id from public.items where id in ($1,$2)',[recipeFixture.id,session.id])).rows.length,0);
 console.log('Recipes SQL: migration replay, visibility, private-link denial, atomic session and movement, duplicate delivery and immutable history');
 await db.exec('reset role');
 await load('supabase-stage55-meal-plans.sql');
 await load('supabase-stage55-meal-plans.sql');
 await as(0);
 const menuTest=item('menu','menu-test',{date,meal:'dinner',recipeId:'test-recipe',mealPlan:{servings:3,status:'planned'}});
 const secretMenu=item('menu','menu-private',{private:true,date,meal:'snack',recipeId:'private-recipe',mealPlan:{servings:1,status:'planned'}},{private:true});
 const openingMeal={id:'opening',lot:'flour-lot',kind:'receive',qty:'400000000',date,actor:users[0],meta:{expiry:'2027-01-01'}};
 const mealStock=item('homeItems','meal-stock',{title:'Meal stock',inventory:{group:'food',unit:'г',moves:[openingMeal]}});
 await write(menuTest,secretMenu,mealStock);
 const holdMeal={id:'menu-hold',lot:'flour-lot',kind:'reserve',qty:'300000000',date,actor:users[0],source:'meal-plan',event:'menu-test',need:'one'};
 const updateMealStock=(moves,expected)=>({...mealStock,expected,data:{...mealStock.data,inventory:{...mealStock.data.inventory,moves}}});
 const heldMeal=updateMealStock([openingMeal,holdMeal],1);
 const acceptedMeal=await write(heldMeal);
 assert.deepEqual((await write(heldMeal)).rows,acceptedMeal.rows);
 await assert.rejects(write(updateMealStock([openingMeal,holdMeal,{...holdMeal,id:'duplicate',qty:'100000000'}],2)),{code:'23514'});
 await as(1);
 assert.equal((await db.query('select id from public.items where id=$1',[menuTest.id])).rows.length,1);
 assert.equal((await db.query('select id from public.items where id=$1',[secretMenu.id])).rows.length,0);
 await assert.rejects(write(updateMealStock([openingMeal,holdMeal,{...holdMeal,id:'race',qty:'100000000',actor:users[1]}],1)),{code:'40001'});
 await assert.rejects(write(updateMealStock([openingMeal,holdMeal,{...holdMeal,id:'too-much',qty:'110000000',actor:users[1]}],2)),{code:'23514'});
 await as(0);
 const cancelledMenu={...menuTest,expected:1,data:{...menuTest.data,mealPlan:{...menuTest.data.mealPlan,status:'cancelled'}}};
 await assert.rejects(write(cancelledMenu),{code:'23514'});
 const releaseMeal={id:'menu-release',lot:'flour-lot',reserve:'menu-hold',kind:'release',qty:'300000000',date,actor:users[0],source:'meal-plan',event:'menu-test'};
 await write(cancelledMenu,updateMealStock([openingMeal,holdMeal,releaseMeal],2));
 await assert.rejects(write(item('tasks','meal-task-leak',{title:'Forbidden prep',mealPlanId:'menu-private'})),{code:'23514'});
 await as(2);
 assert.equal((await db.query('select id from public.items where id in ($1,$2)',[menuTest.id,secretMenu.id])).rows.length,0);
 console.log('Meal SQL: migration replay, A/B/C isolation, link scope, stable duplicate rejection, revision conflicts, overreservation and atomic cancel/release');
 await db.exec('reset role');
 await load('supabase-stage56-shopping.sql');
 await load('supabase-stage56-shopping.sql');
 await as(0);
 const shoppingReceipt={currency:'UAH',total:900,lines:[{id:'receipt-a',net:300},{id:'receipt-b',net:600}]};
 const receiptA=item('shop','receipt-a',{list:'bought',shoppingReceiptId:'receipt-a',shoppingReceipt,shoppingEvents:[{id:'original'}]});
 const receiptB=item('shop','receipt-b',{list:'bought',shoppingReceiptId:'receipt-a'});
 await assert.rejects(write(receiptA),{code:'23514'});
 const receiptWrite=await write(receiptA,receiptB);
 await as(1);
 await assert.rejects(write({...receiptA,expected:receiptWrite.rows.find(row=>row.id===receiptA.id).revision,
  data:{...receiptA.data,shoppingEvents:[]}}),{code:'23514'});
 await assert.rejects(write(item('shop','receipt-private',{shoppingReceiptId:'receipt-a'},{private:true})),{code:'23514'});
 await as(0);
 await assert.rejects(write(item('finTx','partial-receipt',{type:'expense',date:'2026-01-01',cur:'UAH',
  accId:'common',amount:300,shopIds:['receipt-a']})),{code:'23514'});
 console.log('Shopping SQL: migration replay, atomic receipt creation, immutable history, scope and partial financial link rejection');
 await db.exec('reset role');
 await load('supabase-stage56-shopping-completion.sql');
 await load('supabase-stage56-shopping-completion.sql');
 await as(0);
 const named=item('templates','named-trip',{name:'Test list',items:[],shoppingList:{name:'Test list'}});
 const purchaseParent=item('shop','shopping-need',{name:'Test purchase',list:'all',inventoryId:'shopping-stock',inventoryNeed:'2000000',
  shoppingListId:'named-trip',shoppingEvents:[{id:'purchase-operation'}]});
 const move={id:'purchase-operation',lot:'purchase-operation',qty:'2000000',kind:'receive',date,actor:users[0],meta:{shop:'shopping-need'}};
 const purchasedStock=item('homeItems','shopping-stock',{title:'Stock',inventory:{group:'house',unit:'шт',moves:[move]}});
 const shoppingPurchaseRow=item('shop','shopping-event:purchase-operation',{name:'Purchase',list:'bought',inventoryId:'shopping-stock',
  shoppingListId:'named-trip',shoppingPurchase:{id:'purchase-operation',sourceId:'shopping-need',quantity:'2000000',cover:'2000000',lot:move.lot}});
 const changes=[named,purchaseParent,purchasedStock,shoppingPurchaseRow];
 const savedPurchase=await write(...changes);
 const ordered=rows=>rows.slice().sort((a,b)=>a.id.localeCompare(b.id));
 assert.deepEqual(ordered((await write(...changes)).rows),ordered(savedPurchase.rows));
 await as(1);
 await assert.rejects(write(item('shop','private-shopping-list-link',{shoppingListId:'named-trip'},{private:true})),{code:'23514'});
 const updatedPurchase={...shoppingPurchaseRow,expected:savedPurchase.rows.find(row=>row.id===shoppingPurchaseRow.id).revision,
  data:{...shoppingPurchaseRow.data,shoppingReturns:[{id:'return-one',quantity:'1000000'}]}};
 await assert.rejects(write(updatedPurchase),{code:'23514'});
 await as(0);
 const returnDebit={id:'shopping-return:return-one',lot:move.lot,qty:'1000000',kind:'decrease',date,actor:users[0]};
 await write(updatedPurchase,{...purchasedStock,expected:savedPurchase.rows.find(row=>row.id===purchasedStock.id).revision,
  data:{...purchasedStock.data,inventory:{...purchasedStock.data.inventory,moves:[move,returnDebit]}}});
 await as(2);
 assert.equal((await db.query('select id from public.items where id=$1',[shoppingPurchaseRow.id])).rows.length,0);
 console.log('Shopping completion SQL: named-list scope, atomic purchase and return, replay and outsider isolation');
 await db.exec('reset role');
 await load('supabase-stage56-shopping-events.sql');
 await load('supabase-stage56-shopping-events.sql');
 await as(0);
 const deferNeed=item('shop','deferred-need',{inventoryId:'deferred-stock',list:'all',inventoryNeed:'2000000',
  shoppingEvents:[{id:'deferred-acquisition'}]});
 const deferStock=item('homeItems','deferred-stock',{title:'Cups',inventory:{group:'house',unit:'шт',moves:[]}});
 const deferPurchase=item('shop','shopping-event:deferred-acquisition',{inventoryId:'deferred-stock',list:'bought',
  shoppingPurchase:{id:'deferred-acquisition',sourceId:'deferred-need',quantity:'2000000',cover:'2000000',lot:'',deferred:true}});
 const deferred=await write(deferNeed,deferStock,deferPurchase);
 const deferRevision=id=>deferred.rows.find(row=>row.id===id).revision;
 const receiptMove={id:'deferred-receipt',lot:'deferred-receipt',qty:'1000000',kind:'receive',date,actor:users[0],
  meta:{shop:deferPurchase.data.id}};
 const receivedPurchase={...deferPurchase,expected:deferRevision(deferPurchase.id),data:{...deferPurchase.data,
  shoppingReceipts:[{id:receiptMove.id,lot:receiptMove.lot,quantity:receiptMove.qty}]}};
 const receivedStock={...deferStock,expected:deferRevision(deferStock.id),
  data:{...deferStock.data,inventory:{...deferStock.data.inventory,moves:[receiptMove]}}};
 await assert.rejects(write(receivedPurchase),{code:'23514'});
 await assert.rejects(write(receivedStock),{code:'23514'});
 const receivedDeferred=await write(receivedPurchase,receivedStock);
 assert.deepEqual(ordered((await write(receivedPurchase,receivedStock)).rows),ordered(receivedDeferred.rows));

 const receiptMove2={...receiptMove,id:'deferred-receipt-two',lot:'deferred-receipt-two'};
 const receivedRevision=id=>receivedDeferred.rows.find(row=>row.id===id).revision;
 const completePurchase={...receivedPurchase,expected:receivedRevision(deferPurchase.id),data:{...receivedPurchase.data,
  shoppingReceipts:[...receivedPurchase.data.shoppingReceipts,{id:receiptMove2.id,lot:receiptMove2.lot,quantity:receiptMove2.qty}]}};
 const completeStock={...receivedStock,expected:receivedRevision(deferStock.id),data:{...receivedStock.data,
  inventory:{...receivedStock.data.inventory,moves:[receiptMove,receiptMove2]}}};
 const complete=await write(completePurchase,completeStock);
 const debits=[receiptMove,receiptMove2].map((move,index)=>({id:'shopping-return:split-return:'+index,
  lot:move.lot,qty:'1000000',kind:'decrease',date,actor:users[0]}));
 const distributedReturn={...completePurchase,expected:complete.rows.find(row=>row.id===deferPurchase.id).revision,
  data:{...completePurchase.data,shoppingReturns:[{id:'split-return',quantity:'2000000',parts:debits.map(move=>
   ({lot:move.lot,quantity:move.qty,move:move.id}))}]}};
 const distributedStock={...completeStock,expected:complete.rows.find(row=>row.id===deferStock.id).revision,
  data:{...completeStock.data,inventory:{...completeStock.data.inventory,moves:[receiptMove,receiptMove2,...debits]}}};
 await assert.rejects(write(distributedReturn),{code:'23514'});
 const distributed=await write(distributedReturn,distributedStock);
 assert.deepEqual(ordered((await write(distributedReturn,distributedStock)).rows),ordered(distributed.rows));
 console.log('Shopping return SQL: two source lots, atomic rejection and replay');
 const exchangeReceiptRecord=item('shop','exchange-receipt',{list:'bought',shoppingReceiptId:'exchange-receipt',
  shoppingReceipt:{currency:'UAH',total:80000,lines:[{id:'exchange-receipt',net:80000}]}});
 const exchangeBill=item('finTx','exchange-original',{type:'expense',date,cur:'UAH',accId:'common',amount:80000,
  shopIds:['exchange-receipt']});
 const exchangeFee=item('finTx','exchange-fee',{type:'expense',date,cur:'UAH',accId:'common',amount:15000});
 const exchangeFigures=await write(exchangeReceiptRecord,exchangeBill,exchangeFee);
 const exchangePatch={...exchangeReceiptRecord,expected:exchangeFigures.rows.find(row=>row.id===exchangeReceiptRecord.id).revision,
  data:{...exchangeReceiptRecord.data,shoppingExchange:{paymentId:'exchange-fee',currency:'UAH',adjustment:15000}}};
 const exchangeBound=await write(exchangePatch);
 assert.deepEqual((await write(exchangePatch)).rows,exchangeBound.rows);
 await assert.rejects(write({...exchangeFee,expected:exchangeFigures.rows.find(row=>row.id===exchangeFee.id).revision,
  data:{...exchangeFee.data,amount:95000}}),{code:'23514'});
 console.log('Shopping exchange SQL: original 800 and delta 150, immutable matching amount and replay');

 const personalReceipt=item('shop','private-receipt',{list:'bought',shoppingReceiptId:'private-receipt',
  shoppingReceipt:{currency:'USD',total:2500,lines:[{id:'private-receipt',net:2500}]}},{private:true});
 await write(personalReceipt);
 const personalReceiptTx=item('finTx','private-receipt-expense',{type:'expense',date,cur:'USD',accId:'private-card',amount:2500,
  shoppingPrivateReceipt:'private-receipt'},{private:true});
 await write(personalReceiptTx);
 await assert.rejects(write({...personalReceiptTx,id:'finTx:private-receipt-expense-copy',
  data:{...personalReceiptTx.data,id:'private-receipt-expense-copy'}}),{code:'23514'});
 await as(1);
 assert.equal((await db.query('select id from public.items where id in ($1,$2)',[personalReceipt.id,personalReceiptTx.id])).rows.length,0);
 console.log('Shopping event SQL: acquisition without stock, atomic partial receipt, replay and private expense isolation');




 await db.exec('reset role');
 await load('supabase-stage56-shopping-access.sql');
 await load('supabase-stage56-shopping-access.sql');
 for(const priorMigration of ['supabase-stage56-shopping.sql','supabase-stage56-shopping-events.sql']){
  await assert.rejects(load(priorMigration),/do not overwrite its entry point/);
  await db.exec('rollback');
 }
 await as(0);
 const dInvite=(await db.query('select public.create_invite($1) code',[house])).rows[0].code;
 await as(3);
 await db.query('select public.join_household($1, $$D$$)',[dInvite]);
 await as(0);
 const protectedList=item('templates','acl-list',{name:'Restricted list',shoppingList:{access:{[users[1]]:'editor'}}});
 const protectedRow=item('shop','acl-item',{name:'Restricted purchase',shoppingListId:'acl-list',list:'all'});
 const createdACL=await write(protectedList,protectedRow);
 const byRevision=(result,id)=>result.rows.find(row=>row.id===id).revision;
 await as(1);
 assert.ok((await read()).rows.some(row=>row.id===protectedRow.id));
 const aclEdited={...protectedRow,expected:byRevision(createdACL,protectedRow.id),data:{...protectedRow.data,name:'B edit'}};
 const changedACL=await write(aclEdited);

 const aclReceiptPatch={...aclEdited,expected:byRevision(changedACL,protectedRow.id),data:{...aclEdited.data,list:'bought',
  shoppingReceiptId:'acl-item',shoppingReceipt:{currency:'UAH',total:1000,lines:[{id:'acl-item',net:1000}]}}};
 const aclReceiptWrite=await write(aclReceiptPatch);
 await assert.rejects(write(item('finTx','acl-spend',{type:'expense',date,cur:'UAH',accId:'common',amount:1000,
  shopIds:['acl-item']})),{code:'23514'});
 assert.ok((await read()).rows.find(row=>row.id===protectedRow.id).data.shoppingReceipt);
 await assert.rejects(write({...protectedList,expected:byRevision(createdACL,protectedList.id),data:{...protectedList.data,
  shoppingList:{access:{[users[1]]:'editor',[users[3]]:'editor'}}}}),{code:'42501'});
 for(const index of [2,3]){
  await as(index);
  assert.equal((await db.query('select id from public.items where id=$1',[protectedRow.id])).rows.length,0);
  const snapshot=(await db.query('select public.mp_finance_snapshot($1) data',[house])).rows[0].data;
  assert.ok(!snapshot?.rows?.some(row=>[protectedList.id,protectedRow.id].includes(row.id)));
  await assert.rejects(write({...aclEdited,expected:byRevision(aclReceiptWrite,protectedRow.id)},item('notes','acl-atomic-'+index,{title:'Must roll back'})),{code:'42501'});
  await assert.rejects(db.query('select * from public.mp_sync_items_v56_access_prior($1,$2)',[house,'[]']),{code:'42501'});
 }
 await as(0);
 assert.equal((await db.query("select count(*)::int n from public.items where id like 'notes:acl-atomic-%'")).rows[0].n,0);
 await assert.rejects(write(item('notes','acl-leak',{title:'Outside',relatedId:protectedRow.data.id})),{code:'23514'});
 const revoked={...protectedList,expected:byRevision(createdACL,protectedList.id),data:{...protectedList.data,shoppingList:{access:{}}}};
 const changedList=await write(revoked);
 await as(1);
 assert.ok(!(await read()).rows.some(row=>row.id===protectedRow.id));
 await assert.rejects(write({...aclEdited,expected:byRevision(changedACL,protectedRow.id)}),{code:'42501'});
 await as(0);
 await write({...revoked,expected:byRevision(changedList,protectedList.id),data:{...revoked.data,shoppingList:{access:{[users[1]]:'viewer'}}}});
 await as(1);
 assert.ok((await read()).rows.some(row=>row.id===protectedRow.id));
 await assert.rejects(write({...aclEdited,expected:byRevision(changedACL,protectedRow.id)}),{code:'42501'});
 console.log('Shopping ACL SQL: A/B/C/D, REST and snapshot visibility, viewer/editor, revoked reads and writes, reverse links and atomic denial');


 await db.exec('reset role');
 await load('supabase-stage56-shopping-links.sql');
 await load('supabase-stage56-shopping-links.sql');
 await as(0);
 const bridgeList=item('templates','bridge-list',{name:'Only A and B',shoppingList:{access:{[users[1]]:'editor'}}});
 const bridgePurchase=item('shop','bridge-purchase',{list:'bought',shoppingListId:'bridge-list',name:'Protected cups',qty:'2 шт',
  shoppingReceiptId:'bridge-purchase',shoppingReceipt:{currency:'USD',date,store:'Fixture shop',total:500,lines:[{id:'bridge-purchase',net:500}]}});
 const bridgeStock=item('homeItems','bridge-stock',{title:'Family cups',inventory:{group:'house',unit:'шт',moves:[]}});
 const bridgePayment=item('finTx','bridge-payment',{type:'expense',date,cur:'USD',amount:500,accId:'private-card'},{private:true});
 const bridgeStart=await write(bridgeList,bridgePurchase,bridgeStock,bridgePayment);
 const op=n=>'10000000-0000-4000-8000-00000000000'+n;
 const bridge=(mode,target,key,quantity=null,day=null,revision=1)=>db.query(
  'select public.mp_shopping_link_commit($1,$2,$3,$4,$5,$6,$7,$8,$9) data',
  [house,bridgePurchase.id,mode,target,op(key),byRevision(bridgeStart,bridgePurchase.id),revision,quantity,day]);
 const summary=()=>db.query('select public.mp_shopping_link_summary($1,$2) data',[house,bridgePurchase.id]);
 const receivedBridge=await bridge('stock',bridgeStock.id,1,'1000000',date);
 assert.deepEqual((await bridge('stock',bridgeStock.id,1,'1000000',date)).rows,receivedBridge.rows);
 await assert.rejects(bridge('stock',bridgeStock.id,1,'2000000',date),{code:'23514'});
 await assert.rejects(bridge('stock',bridgeStock.id,2,'1000000',date),{code:'40001'});
 await bridge('payment',bridgePayment.id,3);
 const publicMove=(await db.query('select data from public.items where id=$1',[bridgeStock.id])).rows[0].data.inventory.moves[0];
 assert.ok(!JSON.stringify(publicMove).match(/bridge-purchase|bridge-list|bridge-payment|private-card/));
 await as(1);
 const expectedSummary={received:'1000000',unit:'шт',lastReceipt:date,fromMenu:false,paid:true,returned:'0',refunded:'0',
  availableLots:[{id:publicMove.id,stock:bridgeStock.id,quantity:'1000000'}]};
 assert.deepEqual((await summary()).rows[0].data,expectedSummary);
 assert.ok(!(await read()).rows.some(row=>row.id===bridgePayment.id));
 for(const index of [2,3]){
  await as(index);
  await assert.rejects(summary(),{code:'42501'});
  await assert.rejects(bridge('stock',bridgeStock.id,1,'1000000',date),{code:'42501'});
  await assert.rejects(db.query('select * from public.mp_shopping_links'),{code:'42501'});
 }
 assert.deepEqual((await db.query('select data from public.items where id=$1',[bridgeStock.id])).rows[0].data.inventory.moves,[publicMove]);
 await as(0);
 await bridge('stock',bridgeStock.id,2,'1000000',date,2);
 const lotsToReturn=(await summary()).rows[0].data.availableLots.map(lot=>({lot:lot.id,quantity:'1000000'}));
 const returnBridge=()=>db.query('select public.mp_shopping_return_stock($1,$2,$3,$4,1,3,$5,$6) data',
  [house,bridgePurchase.id,bridgeStock.id,op(9),JSON.stringify(lotsToReturn),date]);
 const returnedBridge=await returnBridge();
 assert.equal(returnedBridge.rows[0].data.returned,'2000000');
 assert.deepEqual((await returnBridge()).rows,returnedBridge.rows);
 const stockAfterReturn=(await db.query('select data from public.items where id=$1',[bridgeStock.id])).rows[0].data;
 assert.equal(stockAfterReturn.inventory.moves.length,4);
 assert.ok(!JSON.stringify(stockAfterReturn).match(/bridge-purchase|bridge-list|bridge-payment|private-card/));
 const bridgeRefund=item('finTx','bridge-refund',{type:'refund',date,cur:'USD',amount:100,accId:'private-card',
  refundOf:'bridge-payment'},{private:true});
 await write(bridgeRefund);
 const refundBridge=await bridge('refund',bridgeRefund.id,5);
 assert.equal(refundBridge.rows[0].data.refunded,'100');
 assert.deepEqual((await bridge('refund',bridgeRefund.id,5)).rows,refundBridge.rows);
 await assert.rejects(bridge('refund',bridgeRefund.id,8),{code:'23505'});



 const bridgeOpen=item('shop','bridge-open',{list:'all',shoppingListId:'bridge-list',name:'Protected glasses',qty:'4 шт'});
 const bridgeMenu=item('menu','bridge-menu',{date,meal:'dinner',note:'A only recipe reference'},{private:true});
 const bridgeFood=item('homeItems','bridge-food',{title:'Family rice',inventory:{group:'food',unit:'г',moves:[]}});
 await write(bridgeOpen,bridgeMenu,bridgeFood);
 const acquire=(key,amount='2000000')=>db.query('select public.mp_shopping_acquire($1,$2,$3,1,$4) id',
  [house,bridgeOpen.id,op(key),amount]);
 const purchased=(await acquire(4)).rows[0].id;
 assert.equal((await acquire(4)).rows[0].id,purchased);
 await assert.rejects(acquire(8),{code:'40001'});
 assert.equal((await read()).rows.find(row=>row.id===bridgeOpen.id).data.qty,'2 шт');
 const menuNeed=key=>db.query('select public.mp_shopping_menu_need($1,$2,$3,$4,$5,1,1,1,$6) id',
  [house,bridgeList.id,bridgeMenu.id,bridgeFood.id,op(key),'400000000']);
 const planned=(await menuNeed(6)).rows[0].id;
 assert.equal((await menuNeed(7)).rows[0].id,planned);
 await as(1);
 const visiblePlan=(await read()).rows.find(row=>row.id===planned).data;
 assert.equal(visiblePlan.qty,'400 г');
 assert.ok(!JSON.stringify(visiblePlan).match(/bridge-menu|only recipe reference/));
 assert.ok(!(await read()).rows.some(row=>row.id===bridgeMenu.id));
 await assert.rejects(menuNeed(8),{code:'42501'});
 await as(0);

 let linkedBrowser,linkedContexts=[];
 if(process.env.MP_LINKS_CHROMIUM_URL){
  const {chromium}=await import('playwright-core'),base=process.env.MP_LINKS_CHROMIUM_URL;
  const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
  linkedBrowser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
  try{
   const src=html.replace('offl();route();Cloud.init();',`offl();route();
    window.__linksTest={
     mount(user,house,rows){
      Cloud.user={id:user};Cloud.hh={id:house};Cloud.profile='links-test:'+user;
      Cloud.sb={rpc:(_name,args)=>window.__testSummary(args.p_shop)};
      this.merge(rows);
     },
     merge(rows){Cloud.merge(rows);render()},
     backup(){
      return Daily.encodeBackup({schema:1,scope:backupScope(),mode:backupMode(),state:S,prefs:S.prefs,
       inbox:readInbox()||[],drafts:[],focus:null},'synthetic-backup-passphrase');
     },
     async restore(copy){
      const data=await Daily.decodeBackup(copy,'synthetic-backup-passphrase');
      if(!compatibleBackup(data))throw new Error('Incompatible fixture');
      restoreDailyBackup(data);
     },
     entryPoints(){
      const routes=['today','shop','inbox','recipes','supplies','fin','storage','calendar'];
      const previous=U.smartShopping,views=[];
      for(const route of routes){if(V[route])views.push([route,V[route]()]);}
      for(const tab of ['lists','receipts','history']){
       U.smartShopping=tab;views.push(['shop:'+tab,V.shop()]);
      }
      U.smartShopping=previous;
      ACT.bell();
      views.push(['notifications',document.querySelector('#mb').innerHTML]);
      closeModal();
      return views.map(([where,html])=>({where,leak:/bridge-(purchase|list|widget)|Protected cups|Protected widget fixture/.test(html)}));
     },
     restoredView(){
      const widgets=Object.keys(WR).filter(id=>WLINK[id]==='#shop').map(id=>WR[id]());
      return {receipt:ssReceipts().some(row=>row.id==='bridge-purchase'),
       list:ssLists().some(row=>row.id==='bridge-list'),
       search:recordsFor('shop').some(row=>row.id==='bridge-purchase'),
       widgets:widgets.some(html=>/bridge-(purchase|list|widget)|Protected cups/.test(html)),
       shared:!!invRow('bridge-stock'),
       own:recordsFor('notes').some(row=>row.id==='bridge-b-own'),
       pendingWrite:Cloud.diff().some(row=>row.id==='shop:bridge-purchase')};
     }
    };`);
   for(const [index,viewport] of [[0,{width:1300,height:1000}],[1,{width:390,height:844}]]){
    await as(index);
    const actorRows=(await read()).rows;
    const context=await linkedBrowser.newContext({viewport});
    await context.route('**/*',route=>{
     const url=new URL(route.request().url());
     if(url.origin!==new URL(base).origin)return route.abort();
     if(url.pathname==='/'&&route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:src});
     if(url.pathname==='/config.js')return route.fulfill({contentType:'text/javascript',
      body:'window.MP_CONFIG={shoppingACL:true,smartShopping:true,shoppingLinks:true};'});
     return route.continue();
    });
    const page=await context.newPage();
    await page.exposeFunction('__testSummary',async shop=>{
     await as(index);
     try{return {data:(await db.query('select public.mp_shopping_link_summary($1,$2) data',[house,shop])).rows[0].data}}
     catch(error){return {error:{code:error.code}}}
    });
    await page.goto(base+'#shop');
    await page.evaluate(([user,house,rows])=>window.__linksTest.mount(user,house,rows),[users[index],house,actorRows]);
    await page.locator('[data-act="ss-tab"][data-v="receipts"]').click();
    await page.locator('[data-act="ss-link-summary"][data-id="bridge-purchase"]').click();
    const modal=page.locator('#mb');
    await modal.getByText(/Оплачено/).waitFor();
    assert.ok((await modal.innerText()).includes('Відшкодовано'));
    assert.ok(!(await modal.innerText()).includes('private-card'));
    if(process.env.MP_LINKS_SHOTS)await page.screenshot({path:process.env.MP_LINKS_SHOTS+(index?'/mobile-protected-links.png':'/desktop-protected-links.png')});
    linkedContexts.push({page,index});
   }
   const b=linkedContexts.at(-1).page;
   await as(0);
   await write(item('shop','bridge-widget',{list:'all',prio:'high',shoppingListId:'bridge-list',name:'Protected widget fixture'}));
   await as(1);
   const ownNote=item('notes','bridge-b-own',{title:'Own recovery note'},{private:true});
   await write(ownNote);
   await b.evaluate(rows=>window.__linksTest.merge(rows),(await read()).rows);
   assert.equal((await b.evaluate(()=>window.__linksTest.restoredView())).widgets,true);
   const encrypted=await b.evaluate(()=>window.__linksTest.backup());
   assert.equal(encrypted.includes('Protected cups'),false);
   await as(0);
   await write({...bridgeList,expected:1,data:{...bridgeList.data,shoppingList:{access:{}}}});
   await as(1);
   const currentRows=(await read()).rows;
   assert.ok(!currentRows.some(row=>row.id===bridgePurchase.id));
   await assert.rejects(write({...bridgePurchase,expected:1,data:{...bridgePurchase.data,name:'Stale backup edit'}}),{code:'42501'});
   await b.evaluate(rows=>window.__linksTest.merge(rows),currentRows);
   assert.equal(await b.locator('[data-act="ss-link-summary"][data-id="bridge-purchase"]').count(),0);
   assert.equal(await b.locator('#modal').isVisible(),false);
   await b.evaluate(copy=>window.__linksTest.restore(copy),encrypted);
   await b.evaluate(rows=>window.__linksTest.merge(rows),currentRows);
   assert.deepEqual(await b.evaluate(()=>window.__linksTest.restoredView()),{
    receipt:false, list:false, search:false, widgets:false, shared:true, own:true, pendingWrite:false
   });
   assert.deepEqual((await b.evaluate(()=>window.__linksTest.entryPoints())).filter(point=>point.leak),[]);
   for(const mode of ['mp_shopping_link_summary']){
    await assert.rejects(db.query('select public.'+mode+'($1,$2)',[house,bridgePurchase.id]),{code:'42501'});
   }
   if(process.env.MP_LINKS_SHOTS)await b.screenshot({path:process.env.MP_LINKS_SHOTS+'/mobile-revocation-after-restore.png'});
   console.log('Chromium protected links: separate profiles, projections and revocation after encrypted profile restore');
  }finally{await linkedBrowser.close()}
 }
 await as(0);
 if(!linkedBrowser)await write({...bridgeList,expected:1,data:{...bridgeList.data,shoppingList:{access:{}}}});
 await as(1);
 await assert.rejects(summary(),{code:'42501'});
 assert.ok((await read()).rows.some(row=>row.id===bridgeStock.id));

 await as(0);
 const oldList=item('templates','bridge-old-list',{name:'Old list',shoppingList:{}});
 const oldPurchase=item('shop','bridge-old-purchase',{name:'Historical cups',list:'all',shoppingListId:'bridge-old-list'});
 const oldUnsafeList=item('templates','bridge-unsafe-list',{name:'Shared list with stock',shoppingList:{}});
 const oldUnsafe=item('shop','bridge-unsafe-purchase',{name:'Shared historical cups',list:'all',shoppingListId:'bridge-unsafe-list',inventoryId:'bridge-stock'});
 await write(oldList,oldPurchase,oldUnsafeList,oldUnsafe);
 const applyBridgeAccess=async(list,revision,review)=>{
  const current=(await db.query('select public.mp_shopping_access_preview($1,$2) data',[house,list.id])).rows[0].data;
  return db.query('select public.mp_shopping_access_apply($1,$2,$3,$4,$5)',
   [house,list.id,revision,JSON.stringify({[users[1]]:'viewer'}),review??current.review]);
 };
 await assert.rejects(applyBridgeAccess(oldList,1,'stale'),{code:'40001'});
 await applyBridgeAccess(oldList,1);
 await assert.rejects(applyBridgeAccess(oldUnsafeList,1),{code:'23514'});
 await as(3);
 const oldVisible=(await read()).rows;
 assert.ok(!oldVisible.some(row=>row.id===oldPurchase.id));
 assert.ok(oldVisible.some(row=>row.id===oldUnsafe.id));
 console.log('Shopping links SQL: acquisition, menu deduplication, neutral stock and return, private payment/refund, migration, revision conflict, replay and A/B/C/D');


 await db.exec('reset role');
 await load('supabase-stage56-shopping-final.sql');
 await load('supabase-stage56-shopping-final.sql');
 await as(0);
 const finalList=item('templates','final-list',{name:'Exchange list',shoppingList:{access:{[users[1]]:'editor'}}});
 const finalPurchase=item('shop','final-purchase',{list:'bought',shoppingListId:'final-list',name:'Returned item',qty:'1 шт',
  shoppingReceiptId:'final-purchase',shoppingReceipt:{currency:'UAH',date,total:80000,lines:[{id:'final-purchase',net:80000}]}});
 const finalStock=item('homeItems','final-stock',{title:'Old product',inventory:{group:'house',unit:'шт',moves:[]}});
 const replacementStock=item('homeItems','final-new-stock',{title:'Replacement',inventory:{group:'house',unit:'шт',moves:[]}});
 const exchangeAccount=item('finAccounts','exchange-account',{title:'Personal account',cur:'UAH',initial:500000},{private:true});
 const finalPayment=item('finTx','final-payment',{type:'expense',date,cur:'UAH',amount:80000,accId:'exchange-account'},{private:true});
 const finalDelta=item('finTx','final-delta',{type:'expense',date,cur:'UAH',amount:15000,accId:'exchange-account'},{private:true});
 await write(finalList,finalPurchase,finalStock,replacementStock,exchangeAccount,finalPayment,finalDelta);
 const finalKey=n=>'20000000-0000-4000-8000-'+String(n).padStart(12,'0');
 const linkFinal=(mode,target,key,quantity=null,day=null)=>db.query(
  'select public.mp_shopping_link_commit($1,$2,$3,$4,$5,1,1,$6,$7) data',
  [house,finalPurchase.id,mode,target,finalKey(key),quantity,day]);
 await linkFinal('payment',finalPayment.id,1);
 const finalArrival=(await linkFinal('stock',finalStock.id,2,'1000000',date)).rows[0].data;
 await db.query('select public.mp_shopping_return_stock($1,$2,$3,$4,1,2,$5,$6)',[house,finalPurchase.id,finalStock.id,finalKey(3),
  JSON.stringify([{lot:finalArrival.availableLots[0].id,quantity:'1000000'}]),date]);
 const doFinal=(action,target=null,qty=null,price=null)=>db.query(
  'select public.mp_protected_exchange($1,$2,$3,$4,1,$5,1,$6,$7) data',[house,finalPurchase.id,finalKey(4),action,target,qty,price]);
 const started=(await doFinal('start',replacementStock.id,'1000000','95000')).rows[0].data;
 assert.equal(started.adjustment,'15000');
 assert.equal(started.collected,false);
 await assert.rejects(doFinal('payment',finalPayment.id),{code:'23514'});
 await doFinal('payment',finalDelta.id);
 const collected=(await doFinal('collect')).rows[0].data;
 assert.ok(collected.paid&&collected.collected&&collected.replacement);
 assert.deepEqual((await doFinal('collect')).rows[0].data,collected);
 const ownerState=(await read()).rows;
 assert.equal(ownerState.find(row=>row.id===replacementStock.id).data.inventory.moves.length,0);
 assert.equal(ownerState.find(row=>row.id===finalPayment.id).data.amount,80000);
 assert.equal(ownerState.find(row=>row.id===finalDelta.id).data.amount,15000);
 await db.query('select public.mp_shopping_link_commit($1,$2,$3,$4,$5,1,1,$6,$7)',[house,collected.replacement,'stock',replacementStock.id,
  finalKey(5),'1000000',date]);
 await as(1);
 assert.deepEqual((await db.query('select public.mp_protected_exchange_summary($1,$2) data',[house,finalPurchase.id])).rows[0].data,collected);
 assert.ok(!(await read()).rows.some(row=>row.id===finalDelta.id));
 for(const index of [2,3]){
  await as(index);
  await assert.rejects(db.query('select public.mp_protected_exchange_summary($1,$2)',[house,finalPurchase.id]),{code:'42501'});
  await assert.rejects(doFinal('collect'),{code:'42501'});
 }
 await as(0);
 const restockFixture=item('homeItems','final-restock',{title:'Refill fixture',inventory:{group:'food',unit:'г',moves:[]}});
 await write(restockFixture);
 const confirmRefill=(revision,quantity)=>db.query('select public.mp_confirm_stock_refill($1,$2,$3,$4) id',[house,restockFixture.id,revision,quantity]);
 const refillConfirmed=(await confirmRefill(1,'3000000')).rows[0].id;
 await as(1);
 assert.equal((await confirmRefill(0,'4000000')).rows[0].id,refillConfirmed);
 assert.equal((await read()).rows.filter(row=>row.kind==='shop'&&row.data.inventoryId==='final-restock').length,1);
 console.log('Shopping final SQL: protected 800+150 exchange, delayed replacement, private roles and two-session refill deduplication');



 await db.exec('reset role');
 await load('supabase-stage56-shopping-settlement.sql');
 await load('supabase-stage56-shopping-exchange-lines.sql');
 await load('supabase-stage56-shopping-settlement.sql');
 await load('supabase-stage56-shopping-exchange-lines.sql');
 await load('supabase-stage56-shopping-history.sql');
 await load('supabase-stage56-shopping-history-graph.sql');
 await load('supabase-stage56-shopping-history.sql');
 await load('supabase-stage56-shopping-history-graph.sql');
 await load('supabase-stage56-shopping-history-review.sql');
 await load('supabase-stage57-cooking-reconcile.sql');
 await load('supabase-stage57-cooking-reconcile.sql');
 await as(0);
 const cheaperPurchase=item('shop','cheaper-purchase',{...finalPurchase.data,shoppingReceiptId:'cheaper-purchase',
  shoppingReceipt:{currency:'UAH',date,total:80000,lines:[{id:'cheaper-purchase',net:80000}]}});
 const cheaperStock=item('homeItems','cheaper-stock',{title:'Original cheaper scenario',inventory:{group:'house',unit:'шт',moves:[]}});
 const cheaperExpense=item('finTx','cheaper-expense',{type:'expense',date,cur:'UAH',amount:80000,accId:'exchange-account'},{private:true});
 const cheaperRefund=item('finTx','cheaper-refund',{type:'refund',date,cur:'UAH',amount:15000,accId:'exchange-account',
  refundOf:'cheaper-expense'},{private:true});
 await write(cheaperPurchase,cheaperStock,cheaperExpense,cheaperRefund);
 const linkCheaper=(mode,target,key,quantity=null,day=null)=>db.query(
  'select public.mp_shopping_link_commit($1,$2,$3,$4,$5,1,1,$6,$7) data',
  [house,cheaperPurchase.id,mode,target,finalKey(key),quantity,day]);
 await linkCheaper('payment',cheaperExpense.id,100);
 const cheaperArrival=(await linkCheaper('stock',cheaperStock.id,101,'1000000',date)).rows[0].data;
 await db.query('select public.mp_shopping_return_stock($1,$2,$3,$4,1,2,$5,$6)',[house,cheaperPurchase.id,cheaperStock.id,finalKey(102),
  JSON.stringify([{lot:cheaperArrival.availableLots[0].id,quantity:'1000000'}]),date]);
 const settle=async(action,target=null,qty=null,price=null)=>db.query(
  'select public.mp_protected_exchange($1,$2,$3,$4,1,$5,$6,$7,$8) data',[house,cheaperPurchase.id,finalKey(103),action,target,
   (await read()).rows.find(row=>row.id===target)?.revision??null,qty,price]);
 const pendingRefund=(await settle('start',replacementStock.id,'1000000','65000')).rows[0].data;
 assert.equal(pendingRefund.adjustment,'-15000');
 assert.equal(pendingRefund.paid,false);
 await assert.rejects(settle('payment',cheaperExpense.id),{code:'23514'});
 const paidRefund=(await settle('payment',cheaperRefund.id)).rows[0].data;
 assert.equal(paidRefund.paid,true);
 const alternateExpense=item('finTx','alternate-cheaper-expense',cheaperExpense.data,{private:true});
 await write(alternateExpense);
 await assert.rejects(write({...cheaperRefund,expected:1,data:{...cheaperRefund.data,
  refundOf:'alternate-cheaper-expense'}}),{code:'23514'});
 assert.deepEqual((await settle('payment',cheaperRefund.id)).rows[0].data,paidRefund);
 assert.equal((await read()).rows.find(row=>row.id===cheaperPurchase.id).data.shoppingReceipt.total,80000);
 await as(1);
 assert.ok(!(await read()).rows.some(row=>row.id===cheaperRefund.id));
 await as(3);
 await assert.rejects(db.query('select public.mp_protected_exchange_summary($1,$2)',[house,cheaperPurchase.id]),{code:'42501'});
 await as(0);
 const currentPlan=(await read()).rows.find(row=>row.id===planned);
 const partialMenu=(await db.query('select public.mp_shopping_acquire($1,$2,$3,$4,$5) id',
  [house,planned,finalKey(104),currentPlan.revision,'200000000'])).rows[0].id;
 const afterPartial=(await read()).rows.find(row=>row.id===planned);
 const reconcile=(key,rev,shortage)=>db.query('select public.mp_reconcile_protected_need($1,$2,$3,$4,$5,1,1,$6,$7) qty',
  [house,bridgeList.id,bridgeMenu.id,bridgeFood.id,finalKey(key),rev,shortage]);
 assert.equal((await reconcile(105,afterPartial.revision,'500000000')).rows[0].qty,'300 г');
 assert.equal((await reconcile(105,afterPartial.revision,'500000000')).rows[0].qty,'300 г');
 await assert.rejects(reconcile(106,afterPartial.revision,'500000000'),{code:'40001'});
 const afterIncrease=(await read()).rows.find(row=>row.id===planned);
 assert.equal((await reconcile(107,afterIncrease.revision,'0')).rows[0].qty,'0 г');
 const afterCancel=(await read()).rows;
 assert.equal(afterCancel.find(row=>row.id===partialMenu).data.qty,'200 г');
 assert.equal(afterCancel.find(row=>row.id===planned).data.qty,'0 г');
 const historyList=item('templates','history-valid',{name:'Historic two-line receipt',shoppingList:{}});
 const historicalReceipt={currency:'UAH',total:100000,lines:[
  {id:'history-anchor',net:60000},{id:'history-line',net:40000}]};
 const historyAnchor=item('shop','history-anchor',{list:'bought',shoppingListId:'history-valid',
  shoppingReceiptId:'history-anchor',shoppingReceipt:historicalReceipt});
 const historyLine=item('shop','history-line',{list:'bought',shoppingListId:'history-valid',shoppingReceiptId:'history-anchor'});
 await write(historyList,historyAnchor,historyLine);
 const historicPreview=(list)=>db.query('select public.mp_shopping_access_preview($1,$2) data',[house,list.id])
  .then(result=>result.rows[0].data);
 const preview=await historicPreview(historyList);
 assert.equal(preview.items,2);
 assert.equal(preview.unstableItems,0);
 assert.equal((await historicPreview(oldUnsafeList)).stockLinks,1);
 await applyBridgeAccess(historyList,1,preview.review);
 await assert.rejects(applyBridgeAccess(historyList,1,preview.review),{code:'40001'});
 await as(1);
 const historyRows=(await read()).rows;
 assert.deepEqual(historyRows.find(row=>row.id===historyAnchor.id).data.shoppingReceipt,historicalReceipt);
 assert.equal(historyRows.find(row=>row.id===historyLine.id).data.shoppingReceiptId,'history-anchor');
 await as(3);
 assert.ok(!(await read()).rows.some(row=>[historyAnchor.id,historyLine.id].includes(row.id)));
 await as(0);
 const unstableList=item('templates','history-unstable',{name:'Legacy inconsistent ID',shoppingList:{}});
 const unstableLine=item('shop','history-unstable-line',{name:'Legacy line',list:'all',shoppingListId:'history-unstable'});
 await write(unstableList,unstableLine);
 await db.exec('reset role');
 await db.query("update public.items set data=data-'id' where household_id=$1 and id=$2",[house,unstableLine.id]);
 await as(0);
 const unstablePreview=await historicPreview(unstableList);
 assert.equal(unstablePreview.unstableItems,1);
 await assert.rejects(applyBridgeAccess(unstableList,1,unstablePreview.review),{code:'23514'});
 await as(3);
 assert.ok((await read()).rows.some(row=>row.id===unstableLine.id));
 await as(0);
 console.log('Shopping migration: two historic receipt lines kept stable IDs and original amounts; stale replay rejected');
 async function batchFixture(prefix,sequence){
  const anchor=prefix+'-anchor',second=prefix+'-second',stock=prefix+'-stock';
  const receipt={currency:'UAH',date,total:100000,lines:[
   {id:anchor,name:'Five packs',net:60000},{id:second,name:'Retained original',net:40000}]};
  const root=item('shop',anchor,{name:'Five packs',list:'bought',qty:'5 шт',shoppingListId:'final-list',
   shoppingReceiptId:anchor,shoppingReceipt:receipt});
  const secondLine=item('shop',second,{name:'Retained original',list:'bought',qty:'1 шт',shoppingListId:'final-list',shoppingReceiptId:anchor});
  const originalStock=item('homeItems',stock,{title:'Five packs',inventory:{group:'house',unit:'шт',moves:[]}});
  const expense=item('finTx',prefix+'-expense',{type:'expense',date,cur:'UAH',amount:100000,accId:'exchange-account'},{private:true});
  await write(root,secondLine,originalStock,expense);
  const link=(mode,target,key,qty=null)=>db.query('select public.mp_shopping_link_commit($1,$2,$3,$4,$5,1,1,$6,$7) data',
   [house,root.id,mode,target,finalKey(sequence+key),qty,date]);
  await link('payment',expense.id,0);
  const lot=(await link('stock',originalStock.id,1,'5000000')).rows[0].data.availableLots[0].id;
  return {root,secondLine,originalStock,expense,receipt,lot,sequence,prefix};
 }
 const replacementRevision=(await read()).rows.find(row=>row.id===replacementStock.id).revision;
 const secondReplacement=item('homeItems','batch-extra-stock',{title:'Second replacement',inventory:{group:'house',unit:'шт',moves:[]}});
 await write(secondReplacement);
 const fullBatch=await batchFixture('batch-full',200),partialBatch=await batchFixture('batch-partial',220);
 const browserBatch=process.env.MP_LINKS_CHROMIUM_URL?await batchFixture('batch-browser',240):null;
 const beginBatch=(fixture,qty,replacements,revision=2)=>db.query(
  'select public.mp_exchange_batch_start($1,$2,$3,1,$4,$5,$6) data',[house,fixture.root.id,finalKey(fixture.sequence+2),
   JSON.stringify([{line:fixture.root.data.id,revision:1,operation:finalKey(fixture.sequence+3),stock:fixture.originalStock.id,
    stockRevision:revision,parts:[{lot:fixture.lot,quantity:qty}]}]),JSON.stringify(replacements),date])
  .then(result=>result.rows[0].data);
 const fullReplacements=[{stock:replacementStock.id,revision:replacementRevision,quantity:'1000000',price:'45000'},
  {stock:secondReplacement.id,revision:1,quantity:'1000000',price:'30000'}];
 await assert.rejects(beginBatch(fullBatch,'6000000',fullReplacements),{code:'23514'});
 const fullState=await beginBatch(fullBatch,'5000000',fullReplacements);
 assert.equal(fullState.returnedValue,'60000');
 assert.equal(fullState.adjustment,'15000');
 assert.equal(fullState.paid,false);
 assert.deepEqual(await beginBatch(fullBatch,'5000000',fullReplacements),fullState);
 assert.equal(fullState.replacements.length,2);
 const finishBatch=(fixture,action,replacement=null,payment=null,revision=null)=>db.query(
  'select public.mp_exchange_batch_finish($1,$2,$3,$4,$5,$6,$7) data',
  [house,fixture.root.id,finalKey(fixture.sequence+2),action,replacement,payment,revision]).then(result=>result.rows[0].data);
 const surcharge=item('finTx','batch-surcharge',{type:'expense',date,cur:'UAH',amount:15000,accId:'exchange-account'},{private:true});
 await write(surcharge);
 assert.equal((await finishBatch(fullBatch,'payment',null,surcharge.id,1)).paid,true);
 await as(1);
 const firstCollection=await finishBatch(fullBatch,'collect',fullState.replacements[0].id);
 assert.ok(firstCollection.replacements[0].purchase);
 assert.equal(firstCollection.replacements[1].purchase,undefined);
 assert.deepEqual(await finishBatch(fullBatch,'collect',fullState.replacements[0].id),firstCollection);
 const fullCollected=await finishBatch(fullBatch,'collect',fullState.replacements[1].id);
 assert.ok(fullCollected.replacements[1].purchase);
 const partialReceiptArgs=[house,fullCollected.replacements[0].purchase,'stock',replacementStock.id,finalKey(208),
  replacementRevision,'500000',date];
 const stockReplacement=()=>db.query('select public.mp_shopping_link_commit($1,$2,$3,$4,$5,1,$6,$7,$8) data',partialReceiptArgs)
  .then(result=>result.rows[0].data);
 assert.equal((await stockReplacement()).received,'500000');
 assert.equal((await stockReplacement()).received,'500000');
 assert.ok(!JSON.stringify(fullCollected).includes('exchange-account'));
 assert.ok(!(await read()).rows.some(row=>row.id===surcharge.id));
 const retained=(await read()).rows;
 assert.deepEqual(retained.find(row=>row.id===fullBatch.root.id).data.shoppingReceipt,fullBatch.receipt);
 assert.equal(retained.find(row=>row.id===fullBatch.secondLine.id).data.qty,'1 шт');
 for(const index of [2,3]){
  await as(index);
  await assert.rejects(db.query('select public.mp_exchange_batch_view($1,$2)',[house,fullBatch.root.id]),{code:'42501'});
  await assert.rejects(finishBatch(fullBatch,'collect',fullState.replacements[0].id),{code:'42501'});
 }
 await as(0);
 const partialReplacement=[{stock:replacementStock.id,revision:replacementRevision+1,quantity:'2000000',price:'22000'}];
 const reservation={id:'batch-reservation',lot:partialBatch.lot,kind:'reserve',qty:'4000000',date,actor:users[0]};
 const partiallyReceived=(await read()).rows.find(row=>row.id===partialBatch.originalStock.id);
 const addStockMove=(row,move)=>write({...partialBatch.originalStock,expected:row.revision,data:{...row.data,
  inventory:{...row.data.inventory,moves:[...row.data.inventory.moves,move]}}});
 await addStockMove(partiallyReceived,reservation);
 await assert.rejects(beginBatch(partialBatch,'2000000',partialReplacement,3),{code:'23514'});
 const reservedStock=(await read()).rows.find(row=>row.id===partialBatch.originalStock.id);
 await addStockMove(reservedStock,{...reservation,id:'batch-release',reserve:reservation.id,kind:'release'});
 const partialState=await beginBatch(partialBatch,'2000000',partialReplacement,4);
 assert.equal(partialState.returnedValue,'24000');
 assert.equal(partialState.adjustment,'-2000');
 assert.equal(partialState.paid,false);
 assert.deepEqual(await beginBatch(partialBatch,'2000000',partialReplacement,4),partialState);
 const afterStock=(await read()).rows.find(row=>row.id===partialBatch.originalStock.id);
 assert.deepEqual(afterStock.data.inventory.moves.filter(move=>move.kind==='decrease').map(move=>move.qty),['2000000']);
 const partialRefund=item('finTx','batch-refund',{type:'refund',date,cur:'UAH',amount:2000,accId:'exchange-account',
  refundOf:partialBatch.expense.data.id},{private:true});
 await write(partialRefund);
 const settledRefund=await finishBatch(partialBatch,'payment',null,partialRefund.id,1);
 assert.equal(settledRefund.paid,true);
 assert.deepEqual(await finishBatch(partialBatch,'payment',null,partialRefund.id,1),settledRefund);
 const priorBatch=await batchFixture('batch-prior-return',280);
 const priorPart=JSON.stringify([{lot:priorBatch.lot,quantity:'2000000'}]);
 await db.query('select public.mp_shopping_return_stock($1,$2,$3,$4,1,2,$5,$6)',
  [house,priorBatch.root.id,priorBatch.originalStock.id,finalKey(285),priorPart,date]);
 const priorReplacement=[{stock:secondReplacement.id,revision:1,quantity:'2000000',price:'24000'}];
 await assert.rejects(beginBatch(priorBatch,'4000000',priorReplacement,3),{code:'23514'});
 const afterPrior=await beginBatch(priorBatch,'2000000',priorReplacement,3);
 assert.equal(afterPrior.returnedValue,'24000');
 assert.equal(afterPrior.adjustment,'0');
 const priorStock=(await read()).rows.find(row=>row.id===priorBatch.originalStock.id);
 assert.deepEqual(priorStock.data.inventory.moves.filter(move=>move.kind==='decrease').map(move=>move.qty),['2000000','2000000']);
 const twoSource=await batchFixture('batch-two-source',260);
 const secondLot=(await db.query('select public.mp_shopping_link_commit($1,$2,$3,$4,$5,1,2,$6,$7) data',
  [house,twoSource.secondLine.id,'stock',twoSource.originalStock.id,finalKey(264),'1000000',date])).rows[0].data.availableLots[0].id;
 const selectedLines=[[twoSource.root,twoSource.lot,'1000000',265],[twoSource.secondLine,secondLot,'1000000',266]]
  .map(([row,lot,quantity,key])=>({line:row.data.id,revision:1,operation:finalKey(key),stock:twoSource.originalStock.id,
   stockRevision:3,parts:[{lot,quantity}]}));
 const twoSourceState=(await db.query('select public.mp_exchange_batch_start($1,$2,$3,1,$4,$5,$6) data',
  [house,twoSource.root.id,finalKey(267),JSON.stringify(selectedLines),
   JSON.stringify([{stock:secondReplacement.id,revision:1,quantity:'2000000',price:'52000'}]),date])).rows[0].data;
 assert.equal(twoSourceState.returnedValue,'52000');
 assert.equal(twoSourceState.adjustment,'0');
 assert.equal(twoSourceState.paid,true);
 console.log('Protected exchange batches: 1000 receipt, 600 returned, 750 replacement, 150 surcharge; partial 2/5, reservations, refund, replay, A/B/C/D');
 const migrationList=item('templates','direct-history-list',{name:'Historical payment list',shoppingList:{}});
 const historicalPayment=item('finTx','direct-history-payment',{type:'expense',date,cur:'UAH',amount:13300,accId:'exchange-account'},{private:true});
 const historyRecord=item('shop','direct-history-receipt',{list:'bought',name:'Historical receipt',
  shoppingListId:migrationList.data.id,shoppingReceiptId:'direct-history-receipt',txId:historicalPayment.data.id,
  shoppingReceipt:{currency:'UAH',date,total:13300,lines:[{id:'direct-history-receipt',net:13300}]}});
 await write(migrationList,historicalPayment,historyRecord);
 const migratePayment=(review,key=290,receipt=historyRecord.id)=>db.query(
  'select public.mp_shopping_migrate_payment($1,$2,$3,1,$4,$5,$6)',
  [house,migrationList.id,receipt,JSON.stringify({[users[1]]:'viewer'}),review,finalKey(key)]);
 await assert.rejects(migratePayment('stale'),{code:'40001'});
 await assert.rejects(migratePayment((await historicPreview(migrationList)).review,290,fullBatch.root.id),{code:'23514'});
 const historicalReview=(await historicPreview(migrationList)).review;
 await migratePayment(historicalReview);
 await migratePayment(historicalReview);
 assert.deepEqual((await read()).rows.find(row=>row.id===historicalPayment.id).data,historicalPayment.data);
 await as(1);
 const migratedHistory=(await read()).rows;
 assert.deepEqual(migratedHistory.find(row=>row.id===historyRecord.id).data.shoppingReceipt,historyRecord.data.shoppingReceipt);
 assert.equal(migratedHistory.find(row=>row.id===historyRecord.id).data.txId,undefined);
 assert.ok(!migratedHistory.some(row=>row.id===historicalPayment.id));
 assert.equal((await db.query('select public.mp_shopping_link_summary($1,$2) data',[house,historyRecord.id])).rows[0].data.paid,true);
 await as(0);
 const rollbackList=item('templates','rollback-history-list',{name:'Rollback history',shoppingList:{}});
 const rollbackReceipt=item('shop','rollback-history-receipt',{...historyRecord.data,
  shoppingListId:rollbackList.data.id,shoppingReceiptId:'rollback-history-receipt',
  shoppingReceipt:{currency:'UAH',date,total:14400,lines:[{id:'rollback-history-receipt',net:14400}]}});
 await write(rollbackList,rollbackReceipt);
 const rollbackReview=(await historicPreview(rollbackList)).review;
 await assert.rejects(db.query('select public.mp_shopping_migrate_payment($1,$2,$3,1,$4,$5,$6)',
  [house,rollbackList.id,rollbackReceipt.id,JSON.stringify({[users[1]]:'viewer'}),rollbackReview,finalKey(291)]),{code:'23514'});
 assert.equal((await historicPreview(rollbackList)).review,rollbackReview);
 await as(3);
 const afterRollback=(await read()).rows;
 assert.equal(afterRollback.find(row=>row.id===rollbackReceipt.id).data.txId,historicalPayment.data.id);
 assert.equal(afterRollback.find(row=>row.id===rollbackList.id).data.shoppingList.access,undefined);
 await as(0);
 console.log('Shopping history: exact private payment migration, stale review, unrelated receipt denial and no duplicate on replay');
 const graphList=item('templates','history-graph',{name:'History graph',shoppingList:{}});
 const graphStock=item('homeItems','history-graph-stock',{title:'Historical rice',inventory:{group:'food',unit:'г',moves:[
  {id:'graph-lot-one',lot:'graph-lot-one',kind:'receive',qty:'200000000',date,actor:users[0],meta:{}},
  {id:'graph-lot-two',lot:'graph-lot-two',kind:'receive',qty:'300000000',date,actor:users[0],meta:{}},
  {id:'graph-reserve',lot:'graph-lot-two',kind:'reserve',qty:'50000000',date,actor:users[0]},
  {id:'graph-return',lot:'graph-lot-one',kind:'decrease',qty:'25000000',date,actor:users[0]}
 ]}});
 const graphRecipe=item('recipes','history-graph-recipe',{title:'A private recipe',serves:4,ingredients:[],steps:[],
  book:{version:1,ingredients:[{id:'rice',name:'Rice',quantity:'600',unit:'г',productId:graphStock.data.id}],steps:[]}});
 const graphMenu=item('menu','history-graph-dish',{date,meal:'dinner',recipeId:graphRecipe.data.id,
  mealPlan:{servings:4,status:'planned'}});
 const graphDemand={source:'meal-plan',key:'stable-need-key',productId:graphStock.data.id,amount:'300000000',
  unit:'г',list:'all',firstUse:date,dishIds:[graphMenu.data.id]};
 const graphNeed=item('shop','history-graph-need',{name:'Historical rice',list:'all',qty:'300 г',shoppingListId:graphList.data.id,
  inventoryId:graphStock.data.id,inventoryNeed:'300000000',mealDemand:graphDemand,shoppingSources:{[graphDemand.key]:graphDemand}});
 const graphShop=item('shop','history-graph-shop',{name:'Rice',list:'bought',qty:'500 г',shoppingListId:graphList.data.id,
  inventoryId:graphStock.data.id,shoppingEvents:[
   {id:'graph-lot-one',productId:graphStock.data.id,amount:'200',unit:'г',actor:users[0]},
   {id:'graph-lot-two',productId:graphStock.data.id,amount:'300',unit:'г',actor:users[0]}
  ]});
 const graphPayment=item('finTx','history-graph-payment',{type:'expense',date,cur:'UAH',amount:9000,accId:'exchange-account'},{private:true});
 const graphReceipt=item('shop','history-graph-receipt',{list:'bought',name:'Graph receipt',shoppingListId:graphList.data.id,
  shoppingReceiptId:'history-graph-receipt',txId:graphPayment.data.id,
  shoppingReceipt:{currency:'UAH',date,total:9000,lines:[{id:'history-graph-receipt',net:9000}]}});
 await write(graphList,graphStock,graphRecipe,graphMenu,graphNeed,graphShop,graphPayment,graphReceipt);
 const graphReview=(await historicPreview(graphList)).review;
 const probe=()=>db.query('select public.mp_shopping_history_review($1,$2) data',[house,graphList.id]).then(r=>r.rows[0].data);
 const reviewTables=['households','members','items','mp_shopping_links','mp_shopping_access_scope','mp_shopping_history_runs',
  'mp_protected_exchanges','mp_protected_exchange_batches','mp_menu_need_adjustments'];
 const reviewDigest=async()=>{
  await db.exec('reset role');
  try{
   return await Promise.all(reviewTables.map(table=>db.query(
    `select md5(coalesce(string_agg(to_jsonb(t)::text, chr(10) order by to_jsonb(t)::text),'')) digest from public.${table} t`)
    .then(result=>result.rows[0].digest)));
  }finally{await as(0)}
 };
 const beforeInspect=await reviewDigest();
 const inspected=await probe();
 assert.deepEqual(await reviewDigest(),beforeInspect);
 assert.deepEqual(inspected.links.map(({kind,status,proof})=>[kind,status,proof]).sort(),
  [['menu','confirmed',1],['payment','confirmed',1],['stock','confirmed',2]]);
 assert.equal((await historicPreview(graphList)).review,graphReview);
 const migrateGraph=(review,key,token=inspected.review)=>db.query('select public.mp_shopping_confirm_history($1,$2,1,$3,$4,$5,$6) count',
  [house,graphList.id,JSON.stringify({[users[1]]:'viewer'}),review,finalKey(key),token]).then(result=>result.rows[0].count);
 await assert.rejects(migrateGraph('stale',305),{code:'40001'});
 // Simulate new versions, including a repaired historical record whose import
 // retained its revision number. Roll back every synthetic change independently.
 const mutations=[
  [graphStock.id,"'{inventory,moves,0,qty}'",'"199000000"'],
  [graphStock.id,"'{inventory,moves,2,qty}'",'"49000000"'],
  [graphStock.id,"'{inventory,moves,3,qty}'",'"24000000"'],
  [graphNeed.id,"'{mealDemand,dishIds,0}'",'"changed-dish"'],
  [graphNeed.id,"'{qty}'",'"299 г"'],
  [graphPayment.id,"'{amount}'",'8900'],
  [graphList.id,"'{shoppingList,access}'",JSON.stringify({[users[1]]:'viewer'})]
 ];
 for(const [id,path,value] of mutations){
  await db.exec('begin; reset role');
  try{
   await db.query('update public.items set data=jsonb_set(data,'+path+',$3,true) where household_id=$1 and id=$2',[house,id,value]);
   await as(0);
   await assert.rejects(migrateGraph(graphReview,305),{code:'40001'});
  }finally{await db.exec('rollback');await as(0)}
 }
 for(const change of [
  "delete from public.members where name='B' and household_id=$1",
  "update public.mp_shopping_links set recorded_on=recorded_on+1 where household_id=$1"
 ]){
  await db.exec('begin; reset role');
  try{
   await db.query(change,[house]);
   await as(0);
   await assert.rejects(migrateGraph(graphReview,305),{code:'40001'});
  }finally{await db.exec('rollback');await as(0)}
 }
 assert.deepEqual(await reviewDigest(),beforeInspect);

 await write({...graphPayment,expected:1,data:{...graphPayment.data,note:'Payment source advanced after review'}});
 await assert.rejects(migrateGraph(graphReview,305),{code:'40001'});
 const currentReview=await probe();
 assert.notEqual(currentReview.review,inspected.review);
 assert.equal(await migrateGraph(graphReview,306,currentReview.review),4);
 assert.equal(await migrateGraph(graphReview,306,currentReview.review),4);
 assert.ok((await probe()).links.every(link=>link.status==='migrated'));
 const graphRows=(await read()).rows;
 assert.deepEqual(graphRows.find(row=>row.id===graphStock.id).data,graphStock.data);
 assert.equal(graphRows.find(row=>row.id===graphStock.id).revision,1);
 assert.equal(graphRows.find(row=>row.id===graphNeed.id).data.qty,'300 г');
 await write({...graphRecipe,expected:1,private:true},{...graphMenu,expected:1,private:true});
 await as(1);
 const graphShared=(await read()).rows;
 assert.ok(!graphShared.some(row=>[graphMenu.id,graphRecipe.id].includes(row.id)));
 assert.doesNotMatch(JSON.stringify(graphShared.find(row=>row.id===graphNeed.id).data),/history-graph-(dish|recipe|stock)/);
 const graphStockSummary=(await db.query('select public.mp_shopping_link_summary($1,$2) data',[house,graphShop.id])).rows[0].data;
 assert.equal(graphStockSummary.received,'500000000');
 assert.equal(graphStockSummary.availableLots.length,2);
 await as(3);
 assert.ok(!(await read()).rows.some(row=>row.id===graphShop.id));
 assert.ok(!graphShared.some(row=>row.id===graphPayment.id));
 await as(0);
 const wrongList=item('templates','history-graph-wrong',{name:'Unproven graph',shoppingList:{}});
 const wrongShop=item('shop','history-graph-wrong-row',{...graphShop.data,shoppingListId:wrongList.data.id,
  shoppingEvents:[{...graphShop.data.shoppingEvents[0],id:'unknown-movement'}]});
 await write(wrongList,wrongShop);
 const wrongReview=(await historicPreview(wrongList)).review;
 const beforeWrongReview=await reviewDigest();
 const failedReview=(await db.query('select public.mp_shopping_history_review($1,$2) data',[house,wrongList.id])).rows[0].data;
 assert.equal(failedReview.links[0].status,'incompatible');
 assert.deepEqual(await reviewDigest(),beforeWrongReview);
 await assert.rejects(db.query('select public.mp_shopping_history_graph($1,$2,1,$3,$4,$5)',
  [house,wrongList.id,'{}',wrongReview,finalKey(307)]),{code:'23514'});
 assert.equal((await historicPreview(wrongList)).review,wrongReview);
 assert.equal((await read()).rows.find(row=>row.id===wrongShop.id).data.inventoryId,graphStock.data.id);
 console.log('Shopping history graph: two exact stock movements, private menu source, unchanged stock revision, idempotent replay');
 console.log('Shopping settlement SQL: 800-650 refund, original receipt, idempotence, private roles, 500-200 adjustment and zero clamp');

 const reconcileStock=item('homeItems','ordinary-cooking-stock',{title:'Fixture milk',inventory:{group:'food',unit:'мл',moves:[
  {id:'ordinary-opening',lot:'ordinary-lot',kind:'receive',date,qty:'400000000',actor:users[0],meta:{expiry:'2026-12-30'}}]}});
 const reconcileRecipe=item('recipes','ordinary-cooking-recipe',{title:'Fixture ordinary recipe',serves:2,book:{
  version:1,ingredients:[{id:'milk',name:'Milk',productId:reconcileStock.data.id,quantity:'600',unit:'мл'}],steps:[]}});
 await write(reconcileStock,reconcileRecipe);
 const revisions57=async()=>Object.fromEntries((await read()).rows.filter(row=>
  !row.deleted&&['shop','menu','recipes','homeItems','templates'].includes(row.kind)).map(row=>[row.id,row.revision]));
 const ordinary=item('shop','ordinary-cooking-need',{name:'Fixture milk',list:'all',qty:'200 мл',inventoryNeed:'200000000',
  inventoryId:reconcileStock.data.id,shoppingSources:{source:{key:'source',kind:'cooking',productId:reconcileStock.data.id,amount:'200000000'}}});
 const reconcile57=(revisions,change=ordinary,list=null)=>db.query('select public.mp_cooking_reconcile($1,$2,$3,$4,$5)',
  [house,reconcileRecipe.id,list,JSON.stringify(revisions),JSON.stringify([change])]);
 const initial57=await revisions57();
 await write({...reconcileStock,expected:1,data:{...reconcileStock.data,inventory:{...reconcileStock.data.inventory,moves:[
  ...reconcileStock.data.inventory.moves,{id:'ordinary-hold',lot:'ordinary-lot',kind:'reserve',date,qty:'100000000',actor:users[0]}
 ]}}});
 await assert.rejects(reconcile57(initial57),{code:'40001'});
 assert.ok(!(await read()).rows.some(row=>row.id===ordinary.id));
 const fresh57=await revisions57();
 await reconcile57(fresh57);
 await reconcile57(fresh57);
 assert.equal((await read()).rows.filter(row=>row.id===ordinary.id).length,1);
 const revisedOrdinary={...ordinary,expected:1,data:{...ordinary.data,qty:'300 мл',inventoryNeed:'300000000'}};
 await reconcile57(await revisions57(),revisedOrdinary);
 await assert.rejects(reconcile57(await revisions57(),{...revisedOrdinary,expected:2,
  data:{...revisedOrdinary.data,name:'Changed outside reconciliation'}}),{code:'42501'});
 await assert.rejects(reconcile57(await revisions57(),revisedOrdinary,'templates:final-list'),{code:'42501'});
 assert.equal((await read()).rows.find(row=>row.id===ordinary.id).data.qty,'300 мл');
 await assert.rejects(reconcile57(fresh57),{code:'40001'});
 await as(1);
 await reconcile57(await revisions57(),revisedOrdinary);
 await as(0);
 await write({...reconcileRecipe,expected:1,data:{...reconcileRecipe.data,archived:true}});
 await assert.rejects(reconcile57(await revisions57(),revisedOrdinary),{code:'42501'});
 await write({...reconcileRecipe,expected:2});
 await write({...reconcileRecipe,expected:3,deleted:true});
 await assert.rejects(reconcile57(await revisions57(),revisedOrdinary),{code:'42501'});
 assert.equal((await read()).rows.find(row=>row.id===ordinary.id).revision,2);
 console.log('Stage 5.7 SQL: stale changed result, replay by an authorized member and denial after archiving or deleting the recipe');

 console.log('Stage 5.7 SQL: stale inventory reservation rejects write, exact replay is a no-op, protected list requires its own RPC');

 if(process.env.MP_LINKS_CHROMIUM_URL){
  const {chromium}=await import('playwright-core'),base=process.env.MP_LINKS_CHROMIUM_URL;
  await as(0);
  const competingNeed=item('shop','final-competing',{list:'all',shoppingListId:'final-list',name:'Last unit',qty:'1 шт'});
  const previewMilk=item('homeItems','final-preview-milk',{title:'Milk fixture',inventory:{group:'food',unit:'мл',moves:[
   {id:'preview-milk',lot:'preview-lot',kind:'receive',date,qty:'250000000',actor:users[0],meta:{expiry:'2026-01-11'}}
  ]}});
  const previewRecipe=item('recipes','final-preview-recipe',{title:'Private fixture recipe',serves:4,
   book:{version:1,ingredients:[{id:'milk-ingredient',name:'Milk',quantity:'600',unit:'мл',productId:'final-preview-milk'}],steps:[]}},
   {private:true});
  const previewMenu=item('menu','final-preview-menu',{date,meal:'dinner',recipeId:'final-preview-recipe',
   mealPlan:{servings:4,status:'planned'}},{private:true});
  const revokedRecipe=item('recipes','cooking-revoked-recipe',{title:'Recipe visibility fixture',serves:4,book:previewRecipe.data.book});
  const cookingList=item('templates','cooking-protected-fixture',{name:'Cooking protected fixture',shoppingList:{access:{[users[1]]:'editor'}}});
  const routeRecipe=item('recipes','cooking-route-recipe',{title:'Recipe protected shopping fixture',serves:4,book:previewRecipe.data.book});
  await write(competingNeed,previewMilk,previewRecipe,previewMenu,revokedRecipe,cookingList,routeRecipe);
  const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const source=html.replace('offl();route();Cloud.init();',`offl();route();
   window.__exchangeFixture=(user,house,rows)=>{
    Cloud.user={id:user};Cloud.hh={id:house};Cloud.profile='exchange-test:'+user;
    Cloud.sb={rpc:(name,args)=>window.__exchangeRead(name,args)};
    Cloud.sync=async()=>{
     const changes=Cloud.diff().filter(row=>row.id.startsWith('menu:cooking-menu:')&&row.expected===null);
     const response=await window.__exchangeRead('fixture-snapshot',{changes});
     if(!response.error)Cloud.merge(response.data);
    };
    Cloud.merge(rows);render();
   };
   window.__shoppingRecovery={
    prepare(){
     S.prefs.shoppingRules=[{id:'recovery-rule',title:'Fixture rule',next:'2026-12-15'}];
     S.prefs.shoppingDrafts=[{id:'recovery-refill',kind:'ssRefill',original:'Fixture refill'}];
    },
    async restore(bytes){
     const archive=await Daily.decodeBackup(bytes,'complete-shopping-fixture');
     if(!compatibleBackup(archive))throw new Error('Wrong fixture scope');
     restoreDailyBackup(archive);
    },
    view(ids){return {rows:ids.map(([kind,id])=>find(S[kind],id)),
     rules:S.prefs.shoppingRules||[],drafts:S.prefs.shoppingDrafts||[]}},
    open(){ACT['daily-backup']()}
   };
`);
  const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
  try{
   let queue=Promise.resolve();
   const withActor=(index,query)=>{
    const result=queue.then(async()=>{await as(index);try{return {data:await query()}}catch(error){return {error:error.code}}});
    queue=result.catch(()=>{});
    return result;
   };
   const pages=[];
   for(const index of [0,1]){
    await as(index);
    const actorRows=(await read()).rows;
    const context=await browser.newContext({viewport:index?{width:390,height:844}:{width:1300,height:1000}});
    await context.route('**/*',route=>{
     const url=new URL(route.request().url());
     if(url.origin!==new URL(base).origin)return route.abort();
     if(url.pathname==='/'&&route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:source});
     if(url.pathname==='/config.js')return route.fulfill({contentType:'text/javascript',
      body:'window.MP_CONFIG={shoppingACL:true,smartShopping:true,shoppingLinks:true,shoppingFinal:true,shoppingSettlement:true,shoppingExchangeLines:true,shoppingHistory:true,shoppingHistoryGraph:true,shoppingHistoryReview:true,homeInventory:true,homeRecipes:true,homeMealPlans:true};'});
     return route.continue();
    });
    const page=await context.newPage();
    page.setDefaultTimeout(8000);
    await page.exposeFunction('__exchangeRead',(name,args)=>withActor(index,async()=>{
     if(name==='mp_protected_menu_status')return (await db.query('select public.mp_protected_menu_status($1,$2,$3) data',[house,args.p_list,args.p_menu])).rows[0].data;
     if(name==='mp_shopping_history_review')return (await db.query('select public.mp_shopping_history_review($1,$2) data',[house,args.p_list])).rows[0].data;
     if(name==='mp_shopping_access_preview')return (await db.query('select public.mp_shopping_access_preview($1,$2) data',[house,args.p_list])).rows[0].data;
     if(name==='fixture-snapshot'){
      if(args.changes?.length)await write(...args.changes);
      return (await read()).rows;
     }
     if(name==='mp_shopping_menu_need')return (await db.query('select public.mp_shopping_menu_need($1,$2,$3,$4,$5,$6,$7,$8,$9) id',
      [house,args.p_list,args.p_menu,args.p_product,args.p_operation,args.p_list_revision,args.p_menu_revision,args.p_product_revision,args.p_quantity])).rows[0].id;
     if(name==='mp_shopping_link_summary')return (await db.query('select public.mp_shopping_link_summary($1,$2) data',[house,args.p_shop])).rows[0].data;
     if(name==='mp_exchange_batch_start')return (await db.query('select public.mp_exchange_batch_start($1,$2,$3,$4,$5,$6,$7) data',
      [house,args.p_source,args.p_id,args.p_revision,JSON.stringify(args.p_returns),JSON.stringify(args.p_replacements),args.p_date])).rows[0].data;
     if(name==='mp_exchange_batch_view')return (await db.query('select public.mp_exchange_batch_view($1,$2) data',[house,args.p_source])).rows[0].data;
     if(name==='mp_protected_menu_review')return (await db.query('select public.mp_protected_menu_review($1,$2,$3) data',[house,args.p_list,args.p_menu])).rows[0].data;
     assert.equal(name,'mp_protected_exchange_summary');
     return (await db.query('select public.mp_protected_exchange_summary($1,$2) data',[house,args.p_source])).rows[0].data;
    }));
    await page.exposeFunction('__exchangeConfirmLast',(key)=>withActor(index,async()=>
     (await db.query('select public.mp_shopping_acquire($1,$2,$3,1,$4) id',
      [house,competingNeed.id,key,'1000000'])).rows[0].id));
    await page.goto(base+'#shop');
    await page.evaluate(([user,house,rows])=>window.__exchangeFixture(user,house,rows),[users[index],house,actorRows]);
    await page.locator('[data-act="ss-tab"][data-v="receipts"]').click();
    await page.locator('[data-act="ss-exchange-protected"][data-id="final-purchase"]').click();
    const modal=page.locator('#mb');
    await modal.getByText(/Доплату підтверджено/).waitFor();
    const text=await modal.innerText();
    assert.match(text,/150/);
    assert.ok(!text.includes('exchange-account'));
    if(process.env.MP_LINKS_SHOTS)await page.screenshot({path:process.env.MP_LINKS_SHOTS+(index?'/mobile-exchange.png':'/desktop-exchange.png')});
    await page.keyboard.press('Escape');
    await page.locator('[data-act="ss-exchange-protected"][data-id="cheaper-purchase"]').click();
    await modal.getByText(/Відшкодування підтверджено/).waitFor();
    const refundText=await modal.innerText();
    assert.match(refundText,/150/);
    assert.ok(!refundText.includes('exchange-account'));
    if(process.env.MP_LINKS_SHOTS)await page.screenshot({path:process.env.MP_LINKS_SHOTS+(index?'/mobile-refund-exchange.png':'/desktop-refund-exchange.png')});
    await page.keyboard.press('Escape');
    await page.locator('[data-act="ss-exchange-lines"][data-id="batch-full-anchor"]').click();
    await modal.getByText(/Розрахунок підтверджено/).waitFor();
    assert.equal(await modal.getByText(/Отримано/).count(),2);
    assert.match(await modal.innerText(),/150/);
    assert.ok(!(await modal.innerText()).includes('exchange-account'));
    if(process.env.MP_LINKS_SHOTS)await page.screenshot({path:process.env.MP_LINKS_SHOTS+(index?'/mobile-exchange-lines.png':'/desktop-exchange-lines.png')});
    await page.keyboard.press('Escape');
    if(index===0){
     await page.locator('[data-act="ss-exchange-lines"][data-id="batch-browser-anchor"]').click();
     const form=modal.locator('[data-form="ss-exchange-lines"]');
     await form.locator('[name="return:0:0"]').fill('2');
     await form.locator('[name="stock:0"]').selectOption(secondReplacement.id);
     await form.locator('[name="qty:0"]').fill('2');
     await form.locator('[name="price:0"]').fill('240');
     await form.locator('button.pri').click();
     await modal.getByText(/Рівноцінний обмін/).waitFor();
     await page.keyboard.press('Escape');
    }
    await page.locator('[data-act="ss-tab"][data-v="lists"]').click();
    if(index===0){
     await page.locator('[data-act="ss-list-open"][data-id="rollback-history-list"]').click();
     await page.locator('[data-act="ss-access"][data-id="rollback-history-list"]').click();
     await modal.getByText(/Звірити всі історичні зв’язки/).waitFor();
     await modal.getByText(/Несумісно/).waitFor();
     assert.ok(!(await modal.innerText()).includes('direct-history-payment'));
     if(process.env.MP_LINKS_SHOTS)await page.screenshot({path:process.env.MP_LINKS_SHOTS+'/desktop-history-review.png'});
     await page.keyboard.press('Escape');
     await page.locator('[data-act="ss-tab"][data-v="lists"]').click();
    }
    await page.locator('[data-act="ss-list-open"][data-id="final-list"]').click();
    await page.locator('[data-act="ss-menu-need"][data-id="final-list"]').click();
    const previewOption=page.locator('[data-form="ss-menu-calculate"] option[value="menu:final-preview-menu"]');
    assert.equal(await previewOption.count(),index===0?1:0);
    if(index===0){
     await page.locator('[data-form="ss-menu-calculate"] select[name="menu"]').selectOption('menu:final-preview-menu');
     await page.locator('[data-form="ss-menu-calculate"] button.pri').click();
     await page.getByText(/бракує 350 мл/i).waitFor();
     if(process.env.MP_LINKS_SHOTS)await page.screenshot({path:process.env.MP_LINKS_SHOTS+'/desktop-protected-menu.png'});
    }
    if(index===0){
     const recoveryIds=[['templates',graphList.data.id],['shop',graphShop.data.id],['shop',graphNeed.data.id],
      ['shop',fullBatch.root.data.id],['shop',partialBatch.root.data.id],['finTx',surcharge.data.id],
      ['finTx',partialRefund.data.id],['homeItems',graphStock.data.id],['menu',graphMenu.data.id],['recipes',graphRecipe.data.id]];
     await page.evaluate(()=>window.__shoppingRecovery.prepare());
     const beforeRecovery=await page.evaluate(ids=>window.__shoppingRecovery.view(ids),recoveryIds);
     assert.ok(beforeRecovery.rows.every(Boolean));
     await page.evaluate(()=>window.__shoppingRecovery.open());
     await page.locator('[data-form="daily-backup"] [name="password"]').fill('complete-shopping-fixture');
     const [file]=await Promise.all([page.waitForEvent('download'),page.locator('[data-form="daily-backup"] button').click()]);
     const bytes=await readFile(await file.path(),'utf8');
     const isolated=await browser.newContext();
     try{
      await isolated.route('**/*',route=>{
       const url=new URL(route.request().url());
       if(url.origin!==new URL(base).origin)return route.abort();
       if(url.pathname==='/'&&route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:source});
       if(url.pathname==='/config.js')return route.fulfill({contentType:'text/javascript',body:'window.MP_CONFIG={};'});
       return route.continue();
      });
      const restored=await isolated.newPage();
      await restored.goto(base+'#shop');
      await restored.evaluate(([user,house])=>window.__exchangeFixture(user,house,[]),[users[index],house]);
      await restored.evaluate(copy=>window.__shoppingRecovery.restore(copy),bytes);
      assert.ok((await restored.evaluate(ids=>window.__shoppingRecovery.view(ids),recoveryIds)).rows.every(row=>!row));
      const latestRows=(await withActor(index,async()=>(await read()).rows)).data;
      await restored.evaluate(([user,house,rows])=>window.__exchangeFixture(user,house,rows),[users[index],house,latestRows]);
      assert.deepEqual(await restored.evaluate(ids=>window.__shoppingRecovery.view(ids),recoveryIds),beforeRecovery);
      await restored.evaluate(copy=>window.__shoppingRecovery.restore(copy),bytes);
      assert.deepEqual(await restored.evaluate(ids=>window.__shoppingRecovery.view(ids),recoveryIds),beforeRecovery);
      console.log('Chromium recovery: encrypted profile preferences restore once while current server rehydrates the authorized purchasing graph');
     }finally{await isolated.close()}
     await page.keyboard.press('Escape');
    }
    pages.push(page);
   }
   const requests=pages.map((page,index)=>page.evaluate(key=>window.__exchangeConfirmLast(key),finalKey(20+index)));
   const results=await Promise.all(requests);
   assert.equal(results.filter(row=>row.data).length,1);
   assert.equal(results.find(row=>row.error)?.error,'40001');
   await as(0);
   assert.equal((await db.query('select public.mp_exchange_batch_view($1,$2) data',[house,browserBatch.root.id])).rows[0].data.adjustment,'0');
   for(const [index,page] of pages.entries()){
    await page.evaluate(()=>{location.hash='cooking'});
    const tabs=page.getByRole('navigation',{name:'Режими підбору'});
    await tabs.getByRole('button',{name:'Усі рецепти'}).click();
    await page.getByRole('heading',{name:'Recipe visibility fixture'}).waitFor();
    assert.equal(await page.getByRole('heading',{name:'Private fixture recipe'}).count(),index===0?1:0);
    assert.doesNotMatch(await page.locator('#app').innerText(),/exchange-account|private-card/);
   }
   async function protectedPreview(page){
    await page.locator('[data-act="cook-buy"][data-id="cooking-route-recipe"]').click();
    await page.locator('[data-form="cook-buy-preview"] [name="list"]').selectOption('cooking-protected-fixture');
    await page.locator('[data-form="cook-buy-preview"] button.pri').click();
   }
   async function saveSuggestedPlan(page){
    await page.locator('#askYes').click();
    await page.locator('[data-form="mp-edit"] button.pri').click();
    await page.locator('#askYes').click();
    await page.locator('[data-form="ss-menu-need"]').first().waitFor();
   }
   await protectedPreview(pages[0]);
   await saveSuggestedPlan(pages[0]);
   await pages[0].locator('[data-form="ss-menu-need"] button.pri').first().click();
   await pages[0].waitForFunction(()=>location.hash==='#shop');
   await pages[0].evaluate(()=>{location.hash='cooking'});
   await protectedPreview(pages[0]);
   await pages[0].locator('#mb').getByText(/Було відкрито/).waitFor();
   await pages[0].keyboard.press('Escape');
   await protectedPreview(pages[1]);
   await saveSuggestedPlan(pages[1]);
   await as(0);
   const afterOwnerWrite=(await read()).rows;
   assert.equal(afterOwnerWrite.filter(row=>row.kind==='shop'&&row.data.shoppingListId===cookingList.data.id).length,1);
   await write({...cookingList,expected:1,data:{...cookingList.data,shoppingList:{access:{}}}});
   await pages[1].locator('[data-form="ss-menu-need"] button.pri').first().click();
   await pages[1].getByText(/Потребу не підтверджено/).waitFor();
   await as(0);
   assert.equal((await read()).rows.filter(row=>row.kind==='shop'&&row.data.shoppingListId===cookingList.data.id).length,1);
   console.log('Chromium 5.7 protected shopping: plan handoff, existing need and revocation with SQL authorization');
   await write({...revokedRecipe,private:true,expected:1});
   await as(1);
   const visibleAfterRevoke=(await read()).rows;
   assert.ok(!visibleAfterRevoke.some(row=>row.id===revokedRecipe.id));
   await pages[1].evaluate(([user,house,rows])=>window.__exchangeFixture(user,house,rows),[users[1],house,visibleAfterRevoke]);
   assert.equal(await pages[1].getByRole('heading',{name:'Recipe visibility fixture'}).count(),0);
   console.log('Chromium cooking: authorized SQL snapshots recompute recommendations after recipe visibility changes');
   await as(0);
   const kitchenStock=item('homeItems','kitchen-analytics-shared',{title:'Окремий запас для аналітики',
    inventory:{group:'food',unit:'пакунок',moves:[
     {id:'analytics-open',kind:'opening',lot:'analytics-open',qty:'987654321',date,actor:users[0],meta:{expiry:'2099-12-31'}}
    ]}});
   const kitchenPrivate=item('homeItems','kitchen-analytics-private',{title:'Приватний запас для аналітики',private:true,
    inventory:{group:'food',unit:'мішок',moves:[
     {id:'analytics-private',kind:'opening',lot:'analytics-private',qty:'887654321',date,actor:users[0],meta:{expiry:'2099-12-31'}}
    ]}},{private:true});
   await write(kitchenStock,kitchenPrivate);
   await as(1);
   const kitchenRows=(await read()).rows;
   assert.ok(kitchenRows.some(row=>row.id===kitchenStock.id));
   assert.ok(!kitchenRows.some(row=>row.id===kitchenPrivate.id));
   for(const index of [0,1]){
    const scoped=await withActor(index,async()=>(await read()).rows);
    await pages[index].evaluate(([user,house,rows])=>window.__exchangeFixture(user,house,rows),[users[index],house,scoped.data]);
    await pages[index].evaluate(()=>{location.hash='supplies'});
    await pages[index].locator('[data-act="inv-tab"][data-v="kitchen"]').first().click();
    await pages[index].locator('[data-act="food-section"][data-v="analytics"]').click();
    await pages[index].getByText(/Вільно 987,654321/).waitFor();
    assert.equal(await pages[index].getByText(/887,654321/).count(),0);
   }
   await as(0);
   await write({...kitchenStock,expected:1,private:true,data:{...kitchenStock.data,private:true}});
   const afterKitchenRevoke=await withActor(1,async()=>(await read()).rows);
   assert.ok(!afterKitchenRevoke.data.some(row=>row.id===kitchenStock.id));
   await pages[1].evaluate(([user,house,rows])=>window.__exchangeFixture(user,house,rows),[users[1],house,afterKitchenRevoke.data]);
   assert.equal(await pages[1].getByText(/987,654321/).count(),0);
   console.log('Chromium kitchen analytics: family aggregate omits personal quantities and recomputes after an authorized stock disappears');

   console.log('Chromium final exchange: authorized desktop/mobile projection, private recipe forecast 600-250=350 and two independent submissions from revision 1');
  }finally{await browser.close()}
 }
 console.log('Documents SQL: pending/ready gate, family and private metadata and paths, spoofed upload, outsider and anonymous denied');
 console.log('Utilities SQL: migration replay, duplicate reading and over-allocation rejection, family and outsider access');
 console.log('Renovation SQL: idempotent migration, cycle rejection, private nested link rejection and family/outsider access');
 console.log('Appliances SQL: migration replay, family visibility, private links rejected and outsider isolation');
 console.log('Chores SQL: migration replay, shared result, duplicate retry, stale competing completion, immutable completion and outsider isolation');
 console.log('Home SQL: idempotent migration, shared edit, owner-only private record, rejected dependent links, outsider denied');
 console.log('PostgreSQL projection: migration/replay, A and B visibility, third-party denial, private-account reference rejection, edit, atomic conflict, cancellation, deletion, protected refunds, splits, fees, reserve funding, idempotency, concurrency revisions, classified obligations, private settlements, recurring payments and savings, exchange uniqueness, and RLS');
 await db.exec('reset role');
 const previousItems=(await db.query('select to_jsonb(i) row from public.items i order by household_id,id')).rows;
 for(const migration of ['supabase-stage71-leisure.sql','supabase-stage72-media.sql','supabase-stage73-travel.sql','supabase-stage74-selfcare.sql','supabase-stage81-family-archive.sql','supabase-stage82-memories.sql']){
  await load(migration);
  await load(migration);
  assert.deepEqual((await db.query('select to_jsonb(i) row from public.items i order by household_id,id')).rows,previousItems,migration);
 }
 console.log('PGlite: stage 7.1–8.2 migrations applied twice; existing rows unchanged');
} finally { await db.close() }
