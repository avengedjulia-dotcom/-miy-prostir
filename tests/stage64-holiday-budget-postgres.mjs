import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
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
const change=(kind,id,data,privateRow=false,expected=null)=>({kind,id:kind+':'+id,data:{id,...data},private:privateRow,deleted:false,expected});
const sync=(actor,...rows)=>sql(actor,'select * from public.mp_sync_items('+quote(house)+','+quote(JSON.stringify(rows))+')');
const denied=(op,text)=>assert.throws(op,error=>String(error.stderr).includes(text));
for(const file of ['supabase-stage62-people-gifts.sql','supabase-stage63-holidays-calendar.sql'])
 sql(undefined,readFileSync(file,'utf8'));
const legacy=state();
sql(undefined,readFileSync('supabase-stage64-holiday-budget.sql','utf8'));
assert.equal(state(),legacy);
sync(a,change('events','k-holiday',{title:'Синтетична подія',type:'holiday',date:'2027-04-10',yearly:true}));
sync(a,change('finAccounts','k-common',{name:'Спільний рахунок',cur:'UAH',init:600000,shared:true}),
 change('finAccounts','k-own',{name:'Особистий рахунок',cur:'UAH',init:600000,shared:false},true));
sync(a,change('finTx','k-shared-cost',{type:'expense',cur:'UAH',date:'2027-04-10',accId:'k-common',amount:250000}),
 change('finTx','k-secret-cost',{type:'expense',cur:'UAH',date:'2027-04-10',accId:'k-own',amount:350000},true));
sync(a,change('finGoals','k-goal',{title:'Особиста ціль',target:200000,family:false},true),
 change('finReserves','k-own',{accId:'k-own',cur:'UAH',scope:'personal',events:[],
  buckets:{fund:{id:'fund',title:'Особистий фонд',kind:'fund',status:'active',target:200000}}},true));
const ledger=()=>sql(undefined,"select jsonb_agg(to_jsonb(i) order by id) from public.items i where kind in ('finAccounts','finTx','finGoals')");
const recordsBeforeBudget=ledger();
const budget={holidayBudget:true,source:'k-holiday',day:'2027-04-10',scope:'personal',cur:'UAH',limit:500000,limits:{},goalId:'k-goal',wishIds:['surprise'],expenseIds:[]};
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
const get=actor=>sql(actor,"select coalesce(string_agg(id,',' order by id),'') from public.items where id like 'finBudgets:k-%'");
assert.equal(get(a),'finBudgets:k-family,finBudgets:k-private');
assert.equal(get(b),'finBudgets:k-family');
assert.equal(get(c),'finBudgets:k-family');
assert.equal(get(d),'');
assert.equal(get(null),'');
const snapshot=actor=>sql(actor,'select public.mp_finance_snapshot('+quote(house)+')::text');
assert.match(snapshot(a),/finBudgets:k-private/);
assert.match(snapshot(b),/finBudgets:k-family/);
for(const actor of [b,c,d])assert.doesNotMatch(snapshot(actor),/finBudgets:k-private|k-secret-cost|SYNTHETIC SECRET MARKER/);
denied(()=>sync(a,change('finBudgets','k-repeat',{...budget},true)),'23505');
const original=state();
denied(()=>sync(a,change('finBudgets','k-family',{...budget,scope:'family',goalId:'',wishIds:[],fundBookId:'k-own',fundId:'fund'},false,1)),
 'Holiday budget relation unavailable');
denied(()=>sync(a,change('finBudgets','k-family',{...budget,scope:'family',goalId:''},false,1)),'Holiday budget relation unavailable');
assert.equal(state(),original);
sync(a,change('finBudgets','k-private',{...budget,archived:true,goalId:'',fundBookId:'k-own',fundId:'fund'},true,1));
assert.match(get(a),/k-private/);
denied(()=>sync(a,change('finBudgets','k-private',{...budget,note:'stale edit'},true,1)),'40001');
assert.equal(ledger(),recordsBeforeBudget,'Only budget rows changed');
sql(undefined,'delete from public.members where household_id='+quote(house)+' and user_id='+quote(c));
assert.equal(get(c),'');
denied(()=>sync(c,change('finBudgets','k-revoked',{...budget,wishIds:[]},true)),'42501');
console.log('PostgreSQL 16: upgrade without data writes, replay, uniqueness, archive and private relationship controls');
