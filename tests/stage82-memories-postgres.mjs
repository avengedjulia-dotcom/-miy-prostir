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
const photo='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
for(const [actor,label] of [[a,'A'],[b,'B'],[c,'C']])
 sync(actor,item('people','memory-person-'+label,{uid:actor,name:label}));
sync(a,item('finSet','main',{cur:'UAH',cushionMonths:6,mode:'family',monthStart:1,onboarded:false,rates:{},ratesDate:'',th:[75,90,100]}));
const baseline=read();
for(const migration of ['supabase-stage73-travel.sql','supabase-stage74-selfcare.sql','supabase-stage81-family-archive.sql',
 'supabase-stage82-memories.sql','supabase-stage82-memories.sql'])sql(undefined,readFileSync(migration,'utf8'));
assert.deepEqual(read(),baseline);
const common=item('events','memory-event',{title:'Синтетична звичайна подія',date:'2028-03-20',type:'meet'});
const secret=item('events','memory-secret-event',{title:'Синтетична приватна подія',date:'2028-03-20',type:'meet',private:true},true);
const trip=item('homeItems','memory-trip',{title:'Синтетична подорож',private:false,trip:{destination:'Київ',from:'2028-03-18',
 to:'2028-03-22',notes:'Початковий маршрут',refs:[],items:[{id:'original',kind:'memory',title:'Старий спогад',photo,date:'2028-03-20'}]}});
const record=(id,title,privateRow,details={})=>item('homeItems',id,{title,private:privateRow,memory:{
 category:'date',date:'2028-02-29',text:'',photo:'',event:'',trip:'',...details}},privateRow);
const shared=record('memory-shared','Синтетичний сімейний спогад',false,{text:'Сімейний текст',event:common.data.id,trip:trip.data.id,photo});
const privatePhoto='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC';
const privateA=record('memory-a','Синтетичний приватний A',true,{text:'Приватний текст A',photo:privatePhoto,event:secret.data.id});
const privateB=record('memory-b','Синтетичний приватний B',true,{text:'Приватний текст B'});
sync(a,common,secret,trip,shared,privateA);
sync(b,privateB);
const sources=()=>read().filter(item=>[common.id,secret.id,trip.id].includes(item.id));
const sourceBefore=sources(),initial=read();
const change=(record,fields={},privateRow=record.private)=>update(record,{private:privateRow,memory:{...record.data.memory,...fields}},privateRow);
sync(a,shared,privateA);
assert.deepEqual(read(),initial);
for(const member of [a,b,c])assert.ok(visible(member,shared.id));
assert.ok(visible(a,privateA.id)&&!visible(b,privateA.id)&&!visible(c,privateA.id)&&!visible(d,shared.id));
assert.throws(()=>snapshot(null),/permission denied/);
assert.throws(()=>sync(a,change(row(privateA.id),{},false),update(row(shared.id),{title:'Must roll back'})),/Memory source unavailable/);
assert.throws(()=>sync(a,change(row(shared.id),{photo:'data:image/png;base64,ZmFrZQ=='})),/Invalid memory photo/);
assert.throws(()=>sync(a,change(row(shared.id),{date:'2027-02-29'})),/date\/time|Invalid memory/);
assert.throws(()=>sync(b,update(row(privateA.id),{title:'Unavailable'})),/Item access denied|Memory unavailable|writable/i);
assert.throws(()=>sync(a,update(row(common.id),{private:true},true)),/Memory source unavailable/);
assert.deepEqual(read(),initial);
if(process.env.MP_MEMORIES_PROFILE_BROWSER){
 const followup=process.env.MP_MEMORIES_FOLLOWUP==='1';
 const archived=record('memory-archived','Синтетичний архівний спогад',false,{text:'Архівний текст',...(followup?{photo}: {})});
 archived.data.archived=true;
 sync(a,archived,item('trashItems','memory-trash',{kind:'homeItems',at:1800000000000,item:{...privateA.data,id:'memory-trash-entry'}},true));
 const removed=item('events','memory-removed',{title:'Джерело, яке видалили',date:'2028-03-21',type:'meet'});
 const dangling=record('memory-dangling','Синтетичний спогад без джерела',true,{event:removed.data.id});
 sync(a,removed,dangling);
 const removedRow=row(removed.id);
 sync(a,{...removedRow,expected:removedRow.revision,data:{},deleted:true});
 assert.deepEqual(row(dangling.id).data,dangling.data);
 if(followup){
  const vanished=item('homeItems','memory-vanished-trip',{...trip.data,title:'Видалена синтетична подорож'});
  const tripLink=record('memory-dangling-trip','Синтетичний спогад без подорожі',true,{trip:vanished.data.id});
  sync(a,vanished,tripLink);
  const stored=row(vanished.id);
  sync(a,{...stored,expected:stored.revision,data:{},deleted:true});
  assert.deepEqual(row(tripLink.id).data,tripLink.data);
  const hidden=item('homeItems','memory-private-trip',{...trip.data,title:'Закрита подорож профілю B',private:true},true);
  sync(b,hidden);
  assert.ok(visible(b,hidden.id)&&!visible(a,hidden.id));
  const beforePrivateLink=read();
  assert.throws(()=>sync(a,change(row(privateA.id),{trip:hidden.data.id})),/Memory source unavailable/);
  assert.deepEqual(read(),beforePrivateLink);
 }
 const {verifyMemoryProfiles}=await import(process.env.MP_MEMORIES_PROFILE_BROWSER);
 await verifyMemoryProfiles({house,actors:[a,b,c,d],snapshot:actor=>JSON.parse(snapshot(actor)||'null'),sync,read});
}
const current=row(shared.id),renamed=update(current,{title:'Перейменовано власником'});
sync(a,renamed);
const newest=read();
sync(a,renamed);
assert.deepEqual(read(),newest);
const stale=update(current,{title:'Застарілий запис'});
assert.throws(()=>sync(a,stale),/no longer writable|stale/i);
assert.deepEqual(read(),newest);
assert.deepEqual(sources(),sourceBefore);
const pending=update(row(privateA.id),{title:'Стара підготовлена правка'});
const beforeRevoke=read();
sql(undefined,'delete from public.members where household_id='+quote(house)+' and user_id='+quote(a));
assert.equal(JSON.parse(snapshot(a)||'null'),null);
assert.equal(sql(a,'select count(*) from public.items where household_id='+quote(house)),'0');
assert.throws(()=>sync(a,pending),/denied|not a member|not writable/i);
assert.deepEqual(read(),beforeRevoke);
console.log('Stage 8.2 PostgreSQL 16: A–E photo and link scope, exact rollback/replay, stale revision, revocation and original sources');
