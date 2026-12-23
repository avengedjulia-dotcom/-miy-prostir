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
sync(a,change('events','k-holiday',{title:'Синтетична подія',type:'holiday',date:'2027-04-10',yearly:true,holiday:true,holidayLead:0}));
sync(a,change('finAccounts','k-common',{name:'Спільний рахунок',cur:'UAH',init:600000,shared:true}),
 change('finAccounts','k-own',{name:'Особистий рахунок',cur:'UAH',init:600000,shared:false},true));
sync(a,change('finTx','k-shared-cost',{type:'expense',cur:'UAH',date:'2027-04-10',accId:'k-common',amount:250000}),
 change('finTx','k-secret-cost',{type:'expense',cur:'UAH',date:'2027-04-10',accId:'k-own',amount:350000,payee:'K18_CLOSED_PAYEE'},true));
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
if(process.env.MP_65_INTEGRATION){
 const personal=JSON.parse(sql(undefined,"select data from public.items where id='wish:surprise'"));
 sync(a,change('wish','surprise',{...personal,currency:'UAH',expectedMinor:8500},true,1));
 const card={title:'L65 Сімейна картка',personCard:{category:'family',birthday:{day:10,month:4,year:null}}};
 sync(a,change('homeItems','l65-person',card),
  change('wishLists','l65-list',{name:'L65 Родинні ідеї'}));
 sync(a,change('wish','l65-family',{title:'L65 Сімейний подарунок',listId:'l65-list',currency:'UAH',expectedMinor:19000,status:'idea'}));
 sync(a,change('finTx','l65-receipt',{type:'expense',cur:'UAH',date:'2027-04-10',accId:'k-common',amount:19000}));
 const {verifyStage65}=await import(process.env.MP_65_INTEGRATION);
 const items=()=>JSON.parse(state());
 await verifyStage65({actor:a,house,transport:budgetTransport,items,booking:sharingState});
 process.exit(0);
}
if(process.env.MP_64_LIFECYCLE){
 const card={title:'K21 Тестова картка',personCard:{category:'family',memberUid:b,birthday:{day:10,month:4,year:null}}};
 sync(a,change('homeItems','k-life-card',card,true));
 const gift={...JSON.parse(sql(undefined,"select data from public.items where id='wish:surprise'")),
  giftPersonId:'k-life-card',status:'idea',currency:'UAH',expectedMinor:67123};
 sync(a,change('wish','surprise',gift,true,1));
 sync(a,change('finBudgets','k-life',{...budget,source:'person-birthday:k-life-card',goalId:'',
  fundBookId:'k-own',fundId:'fund',expenseIds:['k-secret-cost']},true));
 const {checkBudgetLifecycle}=await import(process.env.MP_64_LIFECYCLE);
 const read=id=>JSON.parse(sql(undefined,'select to_jsonb(i) from public.items i where id='+quote(id))||'null');
 await checkBudgetLifecycle({house,actors:[a,b,c,d,null],snapshot:actor=>actor?(budgetTransport(actor,'mp_finance_snapshot',{})?.rows||[]):[],
  transport:budgetTransport,read,ledger,sharingState,booking,
  replayDelivery:()=>{const row=read('homeItems:delivered-surprise');sync(a,change('homeItems','delivered-surprise',row.data,true));},
  deliveryCount:()=>sql(undefined,"select count(*) from public.items where not deleted and data->'giftHistory'->>'wishId'='surprise'")});
 process.exit(0);
}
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
if(process.env.MP_64_PRIVACY_COMPLETION){
 sync(a,change('homeItems','k16-contact',{title:'K16 Сімейна картка',personCard:{category:'family'}}));
 sync(a,change('events','k-holiday',{title:'Синтетична подія',type:'holiday',date:'2027-04-10',yearly:true,holiday:true,holidayLead:0,personId:'k16-contact'},false,1));
 for(const [index,actor] of [a,b,c].entries()){
  const role='ABC'[index];
  sync(actor,change('tasks','k18-today-'+role,{title:'K18 Справа '+role,due:'2027-04-10',done:false},true),
   change('archiveItems','k18-archive-'+role,{item:{id:'old-'+role,title:'K18 Архів '+role,done:true},kind:'tasks'},true),
   change('trashItems','k18-trash-'+role,{item:{id:'removed-'+role,title:'K18 Кошик '+role},kind:'tasks'},true));
 }
 const {checkBudgetPrivacy}=await import(process.env.MP_64_PRIVACY_COMPLETION);
 const before=state();
 await checkBudgetPrivacy([a,b,c,d,null].map((user,index)=>({
  role:'ABCDE'[index],user,rows:user?(JSON.parse(snapshot(user)||'null')?.rows||[]):[]
 })),house,true);
 assert.equal(state(),before);
 console.log('K16/K18: database rows and revisions unchanged');
 process.exit(0);
}
if(process.env.MP_64_PRIVACY==='1'){
 const goal={title:'K20 Спільна ціль',target:200000,family:true};
 const fund={accId:'k-common',cur:'UAH',scope:'family',events:[],
  buckets:{fund:{id:'fund',title:'K20 Спільний фонд',kind:'fund',status:'active',target:200000}}};
 sync(a,change('finGoals','k-public-goal',goal),change('finReserves','k-common',fund));
 const before=state();
 for(const relation of [{goalId:'k-public-goal'},{goalId:'',fundBookId:'k-common',fundId:'fund'}]){
  denied(()=>sync(a,change('finBudgets','k-private',{...budget,...relation},true,1)),
   '42501: Holiday budget relation unavailable');
  assert.equal(state(),before);
 }
 for(const [index,relation] of [{goalId:'k-public-goal'},{goalId:'',fundBookId:'k-common',fundId:'fund'}].entries()){
  sync(b,change('finBudgets','k-public-'+index,{...ordinary,...relation,scope:'family',day:(2034+index)+'-04-10'}));
 }
 const card={title:'K19 Сімейна картка',personCard:{category:'family',birthday:{day:10,month:4,year:null}}};
 sync(b,change('homeItems','k-public-card',card));
 const wish={title:'K19 Сімейне бажання',status:'idea',listId:'k-public-list'};
 sync(c,change('wishLists','k-public-list',{name:'Тестова сімейна колекція'}));
 sync(c,change('wish','k-public-wish',wish));
 const revisions=()=>state();
 const checkTransition=(actor,row,unlink)=>{
  const before=revisions();
  let refusal;
  try{sync(actor,row)}catch(error){refusal=String(error.stderr)}
  assert.ok(refusal,'A linked family source must not become private');
  assert.equal(revisions(),before);
  unlink();
  if(refusal.includes('mp_holiday_budget_validate')){
   assert.match(refusal,/42501: Holiday budget relation unavailable/);
   sync(actor,row);
  }else{
   const sourceRule={
    finGoals:/23514: A linked item must be private/,
    finReserves:/42501: Reserve source unavailable/
   }[row.kind];
   assert.ok(sourceRule,refusal);
   assert.match(refusal,sourceRule);
   let unlinkedRefusal;
   try{sync(actor,row)}catch(error){unlinkedRefusal=String(error.stderr)}
   if(unlinkedRefusal)assert.ok(unlinkedRefusal.includes(refusal.match(/ERROR:.*$/m)[0]),unlinkedRefusal);
   else console.log('K19: source transition permitted after unlinking:',row.kind);

  }
  console.log('K19 transition:',row.kind,refusal.match(/ERROR:.*$/m)?.[0]);
 };
 const cardBudget={...ordinary,source:'person-birthday:k-public-card',scope:'family',day:'2035-04-10'};
 sync(b,change('finBudgets','k-card-budget',cardBudget));
 const cardState=state();
 denied(()=>sync(b,change('homeItems','k-public-card',{...card,private:true},true,1)),'42501: Holiday budget relation unavailable');
 assert.equal(state(),cardState);
 const wishBudget={...ordinary,scope:'family',day:'2036-04-10',wishIds:['k-public-wish']};
 sync(c,change('finBudgets','k-wish-budget',wishBudget));
 console.log('K20: shared goal and fund rejected for surprise, accepted for ordinary family budgets');
 const freeExpense={type:'expense',cur:'UAH',date:'2027-04-10',accId:'k-common',amount:12345,payee:'K18_OPEN_PAYEE'};
 sync(a,change('finTx','k-public-free',freeExpense));
 if(process.env.MP_64_PRIVACY_BROWSER){
  sync(a,change('finBudgets','k-normal-plan',{plan:true,title:'K18 Звичайний місячний бюджет',status:'active',scope:'family',cur:'UAH',limit:800000,limits:{},from:'2027-04-01',to:'2027-04-30'}));
  const {checkBudgetPrivacy}=await import(process.env.MP_64_PRIVACY_BROWSER);
  const budgets=['k-private','k-public-0','k-wish-budget'];
  await checkBudgetPrivacy([a,b,c,d,null].map((user,index)=>({
   role:'ABCDE'[index],user,budget:budgets[index],rows:user?(JSON.parse(snapshot(user)||'null')?.rows||[]):[]
  })),house);
 }
 checkTransition(c,change('wish','k-public-wish',{...wish,private:true},true,1),
  ()=>sync(c,change('finBudgets','k-wish-budget',{...wishBudget,wishIds:[]},false,1)));
 checkTransition(a,change('finGoals','k-public-goal',{...goal,family:false},true,1),
  ()=>sync(b,change('finBudgets','k-public-0',{...ordinary,scope:'family',day:'2034-04-10'},false,1)));
 checkTransition(a,change('finReserves','k-common',{...fund,scope:'personal'},true,1),
  ()=>sync(b,change('finBudgets','k-public-1',{...ordinary,scope:'family',day:'2035-04-10'},false,1)));
 const expenseBudget={...ordinary,scope:'family',day:'2037-04-10',expenseIds:['k-public-free']};
 sync(c,change('finBudgets','k-expense-visibility',expenseBudget));
 checkTransition(a,change('finTx','k-public-free',{...freeExpense,scope:'personal'},true,1),
  ()=>sync(c,change('finBudgets','k-expense-visibility',{...expenseBudget,expenseIds:[]},false,1)));
 process.exit(0);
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
const sourceData={title:'Синтетична подія',type:'holiday',date:'2027-04-10',yearly:true,holiday:true,holidayLead:0};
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
