import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

const db=process.env.MP_WISH_DB;
assert.ok(db,'Use the disposable local PostgreSQL fixture');
const house='20000000-0000-4000-8000-000000000001';
const [a,b,c,d]=[1,2,3,4].map(n=>'10000000-0000-4000-8000-00000000000'+n);
const quote=x=>"'"+String(x).replaceAll("'","''")+"'";
function sql(actor,query){
 const prefix=actor===null?'set role anon;':actor?'set role authenticated; set request.jwt.claim.sub='+quote(actor)+';':'';
 return execFileSync('docker',['exec',db,'psql','-XqAt','-U','postgres','-v','ON_ERROR_STOP=1','-c',prefix+query],
  {encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
}
const read=()=>JSON.parse(sql(undefined,"select coalesce(jsonb_agg(to_jsonb(i) order by id),'[]') from public.items i"));
const snapshot=actor=>sql(actor,'select public.mp_finance_snapshot('+quote(house)+')::text');
const rows=actor=>JSON.parse(snapshot(actor)||'null')?.rows||[];
const sync=(actor,...changes)=>JSON.parse(sql(actor,"select coalesce(jsonb_agg(to_jsonb(r)),'[]') from public.mp_sync_items("+
 quote(house)+','+quote(JSON.stringify(changes))+') r'));
const item=(kind,id,data,privateRow=false,expected=null)=>({kind,id:kind+':'+id,data:{...data,id},private:privateRow,deleted:false,expected});
const row=id=>read().find(row=>row.id===id);
const update=(original,data={},privateRow=original.private)=>({...original,expected:original.revision,data:{...original.data,...data},private:privateRow});
const visible=(actor,id)=>rows(actor).some(record=>record.id===id);
// Older wishlist fixtures predate the explicit privacy flag persisted by the current client.
sql(undefined,"update public.items set data=jsonb_set(data,'{private}','true') where private and kind in ('wish','wishLists') and not data ? 'private'");
for(const [actor,label] of [[a,'A'],[b,'B'],[c,'C']])
 sync(actor,item('people','wrapped-person-'+label,{uid:actor,name:label}));
sync(a,item('finSet','main',{cur:'UAH',cushionMonths:6,mode:'family',monthStart:1,onboarded:false,rates:{},ratesDate:'',th:[75,90,100]}));
const day='2028-02-29',doneAt=Date.parse(day+'T10:00:00Z');
const account=item('finAccounts','wrapped-shared',{name:'Спільний рахунок',init:20000,cur:'UAH',shared:true,type:'cash'});
const personal=item('finAccounts','wrapped-private-account',{name:'ЗАХИЩЕНИЙ РАХУНОК',init:5000,cur:'UAH',shared:false,type:'cash'},true);
const operation=(id,type,amount,fields={},privateRow=false)=>item('finTx',id,{type,amount,cur:'UAH',date:day,
 accId:account.data.id,...fields},privateRow);
const ordinary=item('events','wrapped-event',{title:'Звичайна контрольна подія',date:day,type:'meet'});
const sharedTask=item('tasks','wrapped-task',{title:'Спільна робота',done:true,doneAt});
const personalTask=item('tasks','wrapped-a-task',{title:'ЛИШЕ ПРОФІЛЬ A',done:true,doneAt,private:true},true);
const personalB=item('tasks','wrapped-b-task',{title:'ЛИШЕ ПРОФІЛЬ B',done:true,doneAt,private:true},true);
const memory=item('homeItems','wrapped-memory',{title:'Спільний спогад',private:false,memory:{date:day,category:'event'}});
const trip=item('homeItems','wrapped-trip',{title:'Спільна подорож',private:false,trip:{destination:'Львів',from:'2028-02-27',
 to:day,notes:'',refs:[],items:[{id:'photo-note',kind:'memory',title:'Спогад у подорожі',date:day}]}});
const book=item('homeItems','wrapped-book',{title:'Спільна книжка',private:false,media:{type:'book'}});
const reading=item('homeItems','media-personal:'+a+':wrapped-book',{private:true,
 mediaPersonal:{item:'wrapped-book',status:'done',completed:day,review:'ОСОБИСТИЙ ВІДГУК'}},true);
sync(a,account,personal,ordinary,sharedTask,personalTask,memory,trip,book,reading,
 operation('wrapped-income','income',1200),operation('wrapped-expense','expense',250),
 operation('wrapped-secret-expense','expense',70,{accId:personal.data.id,scope:'personal'},true),
 operation('wrapped-neutral','expense',95,{scope:'personal'},true),
 operation('wrapped-planned','expense',1000,{status:'planned'}));
sync(b,personalB);
if(process.env.MP_WRAPPED_FOLLOWUP==='1'){
 for(const [actor,label] of [[a,'A'],[b,'B']]){
  const privateItem=(kind,id,data)=>item(kind,'wrapped-'+label.toLowerCase()+'-'+id,{...data,private:true},true);
  const bookId=label==='A'?'wrapped-a-private-book':'wrapped-book';
  const rows=[
   privateItem('events','event',{title:'Приватна подія '+label,date:day,type:'meet'}),
   privateItem('homeItems','memory',{title:'Приватний спогад '+label,memory:{date:day,category:'event'}}),
   privateItem('homeItems','trip',{title:'Приватний маршрут '+label,trip:{destination:'Київ',from:'2028-02-27',to:day,refs:[],items:[]}}),
   privateItem('tasks','unknown',{title:'Прихована справа без дати '+label,done:true,due:day})
  ];
  if(label==='A')rows.push(privateItem('homeItems','private-book',{title:'Особиста книжка A',media:{type:'book'}}));
  rows.push(item('homeItems','media-personal:'+actor+':'+bookId,{private:true,
   mediaPersonal:{item:bookId,status:'done',completed:label==='A'?day:'2028-02-28'}},true));
  sync(actor,...rows);
 }
}
for(const actor of [a,b,c])assert.ok(visible(actor,sharedTask.id));
assert.ok(visible(a,personalTask.id)&&!visible(a,personalB.id));
assert.ok(visible(b,personalB.id)&&!visible(b,personalTask.id)&&!visible(c,personalTask.id));
assert.equal(JSON.parse(snapshot(d)||'null'),null);
assert.throws(()=>snapshot(null),/permission denied/);
const snapshotData=actor=>JSON.parse(snapshot(actor)||'null');
assert.deepEqual(snapshotData(b).movements,[{account_id:account.data.id,date:day,delta:'-95'}]);
assert.ok(!visible(b,'finTx:wrapped-neutral')&&!visible(b,personal.id));

const changeTitle=()=>{
 const current=row(sharedTask.id);
 sync(a,update(current,{title:'Оновлена спільна робота'}));
};
const makePrivate=()=>{
 const current=row(sharedTask.id);
 sync(a,update(current,{private:true},true));
};
const revoke=()=>{
 sql(undefined,'delete from public.members where household_id='+quote(house)+' and user_id='+quote(b));
 assert.equal(snapshotData(b),null);
};
if(process.env.MP_WRAPPED_PROFILE_BROWSER){
 const {verifyWrappedProfiles}=await import(process.env.MP_WRAPPED_PROFILE_BROWSER);
 await verifyWrappedProfiles({house,actors:[a,b,c,d],snapshot:snapshotData,sync,read,changeTitle,makePrivate,revoke});
}
console.log('Stage 8.3 PostgreSQL 16: A–E authorized snapshots and redacted ledger movements, fresh changes and membership revocation');
