import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
const db=process.env.MP_WISH_DB;
assert.ok(db,'Run via tests/wishlist-stage61-postgres.sh');
const house='20000000-0000-4000-8000-000000000001';
const [a,b,c,d]=[1,2,3,4].map(n=>'10000000-0000-4000-8000-00000000000'+n);
const quote=value=>"'"+String(value).replaceAll("'","''")+"'";
function sql(actor,query){
 const scope=actor===null?'set role anon; ':actor?'set role authenticated; select set_config(\'request.jwt.claim.sub\','+quote(actor)+',false); ':'';
 const output=execFileSync('docker',['exec',db,'psql','-XqAt','-U','postgres','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-c',scope+query],
  {encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 return actor?output.split('\n').slice(1).join('\n'):output;
}
const state=()=>sql(undefined,'select jsonb_agg(to_jsonb(i) order by id) from public.items i');
const change=(kind,id,data,privateRow=false,expected=null)=>({kind,id:kind+':'+id,data:{...data,id},private:privateRow,deleted:false,expected});
const sync=(actor,...rows)=>sql(actor,'select * from public.mp_sync_items('+quote(house)+','+quote(JSON.stringify(rows))+')');
const denied=(op,text)=>assert.throws(op,error=>String(error.stderr).includes(text));
for(const file of ['supabase-stage62-people-gifts.sql','supabase-stage63-holidays-calendar.sql'])
 sql(undefined,readFileSync(file,'utf8'));
const sharingState=()=>sql(undefined,`select jsonb_build_array(
 (select jsonb_agg(to_jsonb(i) order by id) from public.mp_wish_links i),
 (select jsonb_agg(to_jsonb(i) order by id) from public.mp_wish_reservations i))`);
const legacy=state(),legacySharing=sharingState();
sql(undefined,readFileSync('supabase-stage64-holiday-budget.sql','utf8'));
assert.equal(state(),legacy);
assert.equal(sharingState(),legacySharing);
sync(a,change('events','k-holiday',{title:'Синтетична подія',type:'holiday',date:'2027-04-10',yearly:true}));
sync(a,change('finAccounts','k-common',{name:'Спільний рахунок',cur:'UAH',init:600000,shared:true}),
 change('finAccounts','k-own',{name:'Особистий рахунок',cur:'UAH',init:600000,shared:false},true));
sync(a,change('finTx','k-shared-cost',{type:'expense',cur:'UAH',date:'2027-04-10',accId:'k-common',amount:250000}),
 change('finTx','k-secret-cost',{type:'expense',cur:'UAH',date:'2027-04-10',accId:'k-own',amount:350000},true));
sync(a,change('finGoals','k-goal',{title:'Особиста ціль',target:200000,family:false},true),
 change('finReserves','k-own',{accId:'k-own',cur:'UAH',scope:'personal',events:[],
  buckets:{fund:{id:'fund',title:'Особистий фонд',kind:'fund',status:'active',target:200000}}},true));
const ledger=()=>sql(undefined,"select jsonb_agg(to_jsonb(i) order by id) from public.items i where kind in ('finAccounts','finTx','finGoals','finReserves')");
const recordsBeforeBudget=ledger();
const budget={holidayBudget:true,source:'k-holiday',day:'2027-04-10',scope:'personal',cur:'UAH',limit:500000,updated:1800000000000,limits:{},goalId:'k-goal',wishIds:['surprise'],expenseIds:[]};
const periodState=state();
const ordinary={...budget,wishIds:[],goalId:''};
assert.throws(()=>sync(a,change('finBudgets','k-invalid-period',{...ordinary,day:'2027-04-11'},true)),
 error=>/22023: Invalid holiday budget period/.test(String(error.stderr)));
assert.equal(state(),periodState);
const first=change('finBudgets','k-private',budget,true);
sync(a,first);
const saved=state();
sync(a,first);
assert.equal(state(),saved,'Retry preserves rows and revisions');
const secretFamily=change('finBudgets','k-family',{...budget,scope:'family',goalId:''});
denied(()=>sync(a,secretFamily),'Holiday budget relation unavailable');
denied(()=>sync(a,change('finBudgets','k-family',{...budget,scope:'family',goalId:'',wishIds:[],expenseIds:['k-secret-cost']})),
 'Holiday budget relation unavailable');
denied(()=>sync(a,change('finBudgets','k-private',{...budget,expenseIds:['k-shared-cost']},true,1)),
 'Holiday budget relation unavailable');
denied(()=>sync(b,change('finBudgets','k-foreign',{...budget,day:'2028-04-10'},true)),'Holiday budget relation unavailable');
assert.equal(state(),saved,'Denied writes do not change the database');
const family=change('finBudgets','k-family',{...budget,scope:'family',goalId:'',wishIds:[],expenseIds:['k-shared-cost']});
sync(a,family);
denied(()=>sync(a,change('finBudgets','k-double',{...budget,scope:'family',goalId:'',day:'2028-04-10',wishIds:[],expenseIds:['k-shared-cost']})),
 'Holiday budget relation unavailable');
assert.equal(sql(b,"select id from public.items where id='finTx:k-shared-cost'"),'finTx:k-shared-cost');
assert.equal(sql(b,"select id from public.items where id='finTx:k-secret-cost'"),'');
const snapshot=actor=>sql(actor,'select public.mp_finance_snapshot('+quote(house)+')::text');
const bookingState=ledger();
const bBeforeBooking=snapshot(b);
const token=sql(b,`select public.mp_wish_create('${house}','browser','{"book":1}',array[]::text[],5,true,true,array['${a}']::uuid[])`);
const booking=sql(a,`select public.mp_wish_book(${quote(token)},'book','94000000-0000-4000-8000-000000000001')`);
assert.ok(booking);
assert.equal(sql(undefined,`select count(*) from public.mp_wish_reservations where id=${quote(booking)} and cancelled_at is null`),'1');
assert.equal(ledger(),bookingState);
assert.equal(snapshot(b),bBeforeBooking);
const budgetTransport=(actor,name,args)=>{
  if(name==='mp_finance_snapshot')return JSON.parse(snapshot(actor)||'null');
  assert.equal(name,'mp_sync_items');
  return JSON.parse(sql(actor,"select coalesce(jsonb_agg(to_jsonb(result)),'[]') from public.mp_sync_items("+
   quote(house)+','+quote(JSON.stringify(args.p_changes))+') result'));
 };
if(process.env.MP_64_FAMILY_BROWSER){
 const {checkFamilyBudgetViews}=await import(process.env.MP_64_FAMILY_BROWSER);
 await checkFamilyBudgetViews([a,b,c,d,null].map((user,index)=>({
  role:'ABCDE'[index],user,rows:user?(JSON.parse(snapshot(user)||'null')?.rows||[]):[]
 })),house,budgetTransport,()=>({ledger:ledger(),budget:JSON.parse(sql(undefined,"select to_jsonb(i) from public.items i where id='finBudgets:k-family'"))}));
 // Restore the test value through the application protocol for later fixture assertions.
 const revision=Number(sql(undefined,"select revision from public.items where id='finBudgets:k-family'"));
 sync(a,change('finBudgets','k-family',family.data,false,revision));

}
sync(a,change('events','k-closed-event',{title:'Контрольна особиста подія',type:'holiday',date:ordinary.day},true),
 change('homeItems','k-closed-birthday',{title:'Контрольна особиста картка',personCard:{category:'family',birthday:{day:10,month:4,year:null}}},true));
const isolated=[
 {source:'k-closed-event'},
 {source:'person-birthday:k-closed-birthday'},
 {wishIds:['surprise']},
 {goalId:'k-goal'},
 {fundBookId:'k-own',fundId:'fund'},
 {expenseIds:['k-secret-cost']}
];
const beforeIsolated=state();
for(const relation of isolated){
 denied(()=>sync(b,change('finBudgets','k-isolated',{...ordinary,...relation},true)),
  '42501: Holiday budget relation unavailable');
 assert.equal(state(),beforeIsolated);
}
sync(b,change('finBudgets','k-isolated',{...ordinary,day:'2030-04-10'},true));
const beforeEdit=state();
for(const relation of isolated.slice(2)){
 denied(()=>sync(b,change('finBudgets','k-isolated',{...ordinary,day:'2030-04-10',...relation},true,1)),
  '42501: Holiday budget relation unavailable');
 assert.equal(state(),beforeEdit);
}
const get=actor=>sql(actor,"select coalesce(string_agg(id,',' order by id),'') from public.items where id in ('finBudgets:k-family','finBudgets:k-private')");
assert.equal(get(a),'finBudgets:k-family,finBudgets:k-private');
assert.equal(get(b),'finBudgets:k-family');
assert.equal(get(c),'finBudgets:k-family');
assert.equal(get(d),'');
assert.equal(get(null),'');

assert.match(snapshot(a),/finBudgets:k-private/);
assert.match(snapshot(b),/finBudgets:k-family/);
for(const actor of [b,c,d])assert.doesNotMatch(snapshot(actor),/finBudgets:k-private|k-secret-cost|SYNTHETIC SECRET MARKER/);
denied(()=>sync(a,change('finBudgets','k-repeat',{...budget},true)),'23505');
const beforeVisibility=state();
const sourceData={title:'Синтетична подія',type:'holiday',date:'2027-04-10',yearly:true};
denied(()=>sync(a,change('events','k-holiday',sourceData,true,1)),'42501: Holiday budget relation unavailable');
assert.equal(state(),beforeVisibility);
const familyRevision=Number(sql(undefined,"select revision from public.items where id='finBudgets:k-family'"));
const original=state();
denied(()=>sync(a,change('finBudgets','k-family',{...budget,scope:'family',goalId:'',wishIds:[],fundBookId:'k-own',fundId:'fund'},false,familyRevision)),
 'Holiday budget relation unavailable');
denied(()=>sync(a,change('finBudgets','k-family',{...budget,scope:'family',goalId:''},false,familyRevision)),'Holiday budget relation unavailable');
assert.equal(state(),original);
// Unlink an expense, then use it in a different occurrence without altering the ledger.
sync(a,change('finBudgets','k-family',{...family.data,expenseIds:[]},false,familyRevision));
sync(a,change('finBudgets','k-next',{...family.data,day:'2028-04-10'}));
assert.equal(ledger(),recordsBeforeBudget);
sync(a,change('homeItems','k-birthday',{title:'Синтетичний день народження',
 personCard:{category:'family',birthday:{day:29,month:2,year:null}}}));
sync(b,change('finBudgets','k-leap',{...ordinary,source:'person-birthday:k-birthday',day:'2027-02-28'},true));
const leapState=state();
denied(()=>sync(b,change('finBudgets','k-bad-leap',{...ordinary,source:'person-birthday:k-birthday',day:'2028-02-28'},true)),
 '22023: Invalid holiday budget period');
assert.equal(state(),leapState);
sync(a,change('finBudgets','k-private',{...budget,archived:true,goalId:'',fundBookId:'k-own',fundId:'fund'},true,1));
assert.match(get(a),/k-private/);
denied(()=>sync(a,change('finBudgets','k-private',{...budget,note:'stale edit'},true,1)),'40001');
assert.equal(ledger(),recordsBeforeBudget,'Only budget rows changed');
// Independent PostgreSQL processes overlap while one transaction holds the household lock.
const race=(actor,id)=>new Promise(resolve=>{
 const row=change('finBudgets',id,{...family.data,day:'2029-04-10',expenseIds:[]});
 const query=`set role authenticated; select set_config('request.jwt.claim.sub','${actor}',false);
  begin; select * from public.mp_sync_items('${house}',${quote(JSON.stringify([row]))}); select pg_sleep(0.5); commit;`;
 execFile('docker',['exec',db,'psql','-XqAt','-U','postgres','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-c',query],
  (error,_stdout,stderr)=>resolve({error,stderr}));
});
const contenders=await Promise.all([race(a,'k-race-a'),race(b,'k-race-b')]);
assert.equal(contenders.filter(result=>!result.error).length,1);
assert.match(contenders.find(result=>result.error).stderr,/23505/);
assert.equal(sql(undefined,"select count(*) from public.items where id like 'finBudgets:k-race-%' and not deleted"),'1');
assert.equal(ledger(),recordsBeforeBudget);
if(process.env.MP_64_SYNC_ONLY==='1'){
 const expense='k-race-cost';
 sync(a,change('finTx',expense,{type:'expense',cur:'UAH',date:'2027-04-10',accId:'k-common',amount:15000}));
 const first=change('finBudgets','k-expense-a',{...family.data,day:'2031-04-10',expenseIds:[]});
 const second=change('finBudgets','k-expense-b',{...family.data,day:'2032-04-10',expenseIds:[]});
 sync(a,first);sync(b,second);
 const financial=ledger();
 const readBudget=id=>sql(undefined,'select to_jsonb(i) from public.items i where id='+quote(id));
 const unchanged=readBudget(second.id);
 const attach=(actor,row,application,hold=false)=>new Promise(resolve=>{
  const item={...row,expected:1,data:{...row.data,expenseIds:[expense]}};
  const query=`set application_name='${application}';set role authenticated;
   select set_config('request.jwt.claim.sub','${actor}',false);
   begin; select * from public.mp_sync_items('${house}',${quote(JSON.stringify([item]))});
   ${hold?'select pg_sleep(8);':''} commit;`;
  execFile('docker',['exec',db,'psql','-XqAt','-U','postgres','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-c',query],
   (error,_stdout,stderr)=>resolve({error,stderr}));
 });
 const waitFor=async(predicate)=>{
  for(let attempt=0;attempt<45;attempt++){
   if(predicate())return;
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.fail('Expected overlapping PostgreSQL transactions');
 };
 const firstAttach=attach(a,first,'k64-expense-owner',true);
 await waitFor(()=>sql(undefined,"select count(*) from pg_stat_activity where application_name='k64-expense-owner' and wait_event='PgSleep'")==='1');
 const secondAttach=attach(b,second,'k64-expense-waiter');
 await waitFor(()=>sql(undefined,"select count(*) from pg_stat_activity where application_name='k64-expense-waiter' and cardinality(pg_blocking_pids(pid))>0")==='1');
 const [winner,loser]=await Promise.all([firstAttach,secondAttach]);
 assert.equal(winner.error,null);
 assert.match(loser.stderr,/42501: Holiday budget relation unavailable/);
 assert.match(loser.stderr,/mp_holiday_budget_validate/);
 assert.equal(readBudget(second.id),unchanged);
 assert.deepEqual(JSON.parse(readBudget(first.id)).data.expenseIds,[expense]);
 assert.equal(ledger(),financial);
 sync(a,{...first,expected:2});
 sync(b,{...second,expected:1,data:{...second.data,expenseIds:[expense]}});
 assert.deepEqual(JSON.parse(readBudget(second.id)).data.expenseIds,[expense]);
 assert.equal(ledger(),financial);
 console.log('K23: independent connections overlapped, one expense link, unchanged loser and ledger, unlink/relink succeeds');
}
if(process.env.MP_64_SYNC_ONLY==='1'&&process.env.MP_64_FAMILY_BROWSER){
 const {checkFamilyBudgetViews}=await import(process.env.MP_64_FAMILY_BROWSER);
  const id='k-recovery',cost='k-recovery-cost';
  sync(a,change('finTx',cost,{type:'expense',cur:'UAH',date:'2027-04-10',accId:'k-common',amount:7500}));
  sync(c,change('finBudgets',id,{...family.data,day:'2033-04-10',expenseIds:[cost]}),
   change('people','k-recovery-person',{name:'Профіль C',uid:c}));
  const current=()=>JSON.parse(snapshot(c)||'null')?.rows||[];
  const recovery={user:c,id,rows:current(),current,
   revoke:()=>sql(undefined,'delete from public.members where household_id='+quote(house)+' and user_id='+quote(c)),
   membership:()=>JSON.parse(sql(c,"select coalesce(jsonb_agg(to_jsonb(m)),'[]') from public.members m where user_id="+quote(c))),
   read:()=>sql(undefined,"select jsonb_agg(to_jsonb(i) order by id) from public.items i where kind in ('finAccounts','finTx','finGoals','finReserves','finBudgets')")};
 await checkFamilyBudgetViews([],house,budgetTransport,null,recovery);
}
sql(undefined,'delete from public.members where household_id='+quote(house)+' and user_id='+quote(c));
assert.equal(get(c),'');
denied(()=>sync(c,change('finBudgets','k-revoked',{...budget,wishIds:[]},true)),'42501');
console.log('PostgreSQL 16: upgrade without data writes, replay, uniqueness, archive and private relationship controls');
