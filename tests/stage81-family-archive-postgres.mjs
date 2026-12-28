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
const before=read();
for(let attempt=0;attempt<2;attempt++)sql(undefined,readFileSync('supabase-stage81-family-archive.sql','utf8'));
assert.deepEqual(read(),before);
for(const [actor,label] of [[a,'A'],[b,'B'],[c,'C']])
 sync(actor,item('people','archive-person-'+label,{uid:actor,name:label}));
sync(a,item('finSet','main',{cur:'UAH',cushionMonths:6,mode:'family',monthStart:1,onboarded:false,rates:{},ratesDate:'',th:[75,90,100]}));
const task=item('tasks','archive-task',{title:'Спільне джерело',private:false});
const privateTask=item('tasks','archive-private-task',{title:'Приватне джерело',private:true},true);
const card=item('homeItems','archive-card',{title:'Синтетична гарантія',private:true,familyArchive:{
 category:'warranty',note:'Лише безпечна нотатка',date:'2028-02-29',expires:'2028-03-20',reminder:'2028-03-19',
 link:{kind:'tasks',id:'archive-private-task'}
}},true);
const event=item('events','family-archive:archive-card',{title:'Нагадування сімейного архіву',date:'2028-03-19',
 private:true,type:'meet',allDay:true,familyArchiveId:'archive-card'},true);
sync(a,task,privateTask);
sync(a,card,event);
const original=read();
sync(a,card,event);
assert.deepEqual(read(),original);
for(const id of [card.id,event.id]){
 assert.ok(visible(a,id));
 for(const other of [b,c,d])assert.ok(!visible(other,id));
}
assert.throws(()=>snapshot(null),/permission denied/);
const changeCard=(record,delta,privateRow=record.private)=>update(record,{
 private:privateRow,familyArchive:{...record.data.familyArchive,...delta}},privateRow);
assert.throws(()=>sync(a,changeCard(row(card.id),{},false),update(row(event.id),{private:false},false)),/source unavailable/i);
const beforeInvalid=read();
assert.throws(()=>sync(a,changeCard(row(card.id),{date:'2027-02-29'})),/date\/time field value out of range|Invalid family archive date/);
assert.deepEqual(read(),beforeInvalid);
assert.throws(()=>sync(a,update(row(card.id),{file:'not allowed'})),/Invalid family archive card/);
assert.throws(()=>sync(a,changeCard(row(card.id),{reminder:'2028-03-18'})),/reminder mismatch/);
assert.throws(()=>sync(a,update(row(event.id),{title:'Source name must stay in archive'})),/reminder unavailable/);
assert.throws(()=>sync(b,update(row(card.id),{title:'Unavailable'})),/not writable|unavailable|access denied/i);
assert.deepEqual(read(),original);
const publicCard=changeCard(row(card.id),{link:{kind:'tasks',id:'archive-task'}},false);
sync(a,publicCard,update(row(event.id),{private:false},false));
for(const member of [a,b,c])for(const id of [card.id,event.id])assert.ok(visible(member,id));
for(const id of [card.id,event.id])assert.ok(!visible(d,id));
const published=read();
assert.throws(()=>sync(a,update(row(task.id),{private:true},true)),/source unavailable/);
const stale={...event,expected:1,data:{...event.data,date:'2028-03-18'}};
for(let attempt=0;attempt<2;attempt++){
 assert.throws(()=>sync(a,publicCard,stale),/no longer writable|reminder mismatch/);
 assert.deepEqual(read(),published);
}
assert.deepEqual(read(),published);
const syncPair=(date,privateRow)=>{
 const base=row(card.id),reminder=row(event.id);
 sync(a,changeCard(base,{reminder:date},privateRow),update(reminder,{date,private:privateRow},privateRow));
 assert.equal(row(card.id).revision,base.revision+1);
 assert.equal(row(event.id).revision,reminder.revision+1);
 assert.equal(row(card.id).data.familyArchive.reminder,date);
 assert.equal(row(event.id).data.date,date);
};
syncPair('2028-03-20',false);
if(process.env.MP_ARCHIVE_PROFILE_BROWSER){
 const privateControl=item('homeItems','archive-private-control',{title:'Синтетичний приватний контроль',private:true,
  familyArchive:{category:'document',note:'Приватна тестова нотатка',reminder:'2028-03-20'}},true);
 const privateEvent=item('events','family-archive:archive-private-control',{title:'Нагадування сімейного архіву',date:'2028-03-20',
  private:true,type:'meet',allDay:true,familyArchiveId:'archive-private-control'},true);
 sync(a,privateControl,privateEvent,item('homeItems','archive-archived-control',{title:'Синтетичний архівний контроль',
  private:false,archived:true,familyArchive:{category:'manual'}}),
  item('trashItems','archive-trash-control',{kind:'homeItems',at:1800000000000,item:{title:'Синтетичний контроль кошика',
   id:'archive-trash-card',private:true,familyArchive:{category:'receipt'}}},true));
 const bCard=item('homeItems','archive-b-control',{title:'Синтетична картка B',private:true,
  familyArchive:{category:'manual',note:'Нотатка B'}},true);
 const restricted=item('templates','archive-restricted-list',{name:'Синтетичний обмежений список',shoppingList:{access:{[b]:'viewer'}}});
 const purchase=item('shop','archive-restricted-purchase',{name:'Синтетична обмежена покупка',list:'all',shoppingListId:restricted.data.id});
 sync(a,restricted);
 sync(a,purchase,item('events','archive-ordinary-event',{title:'Синтетична звичайна подія',date:'2028-03-20',type:'meet'}));
 sync(b,bCard);
 assert.ok(visible(a,purchase.id)&&visible(b,purchase.id)&&!visible(c,purchase.id)&&!visible(d,purchase.id));
 const beforeRestricted=read();
 for(const actor of [a,c])assert.throws(()=>sync(actor,item('homeItems','archive-restricted-probe',{title:'Тест дозволу',private:true,familyArchive:{
  category:'receipt',link:{kind:'shop',id:purchase.data.id}}},true)),/Protected shopping records cannot cross list scope|source unavailable/);
 assert.deepEqual(read(),beforeRestricted);
 const {verifyArchiveProfiles}=await import(process.env.MP_ARCHIVE_PROFILE_BROWSER);
 await verifyArchiveProfiles({house,actors:[a,b,c,d],snapshot:actor=>JSON.parse(snapshot(actor)||'null'),sync,read});
}
syncPair('2028-03-20',true);
assert.ok(!visible(b,card.id)&&!visible(b,event.id));
const tombstone=record=>({...record,data:{},deleted:true,expected:record.revision});
sync(a,changeCard(row(card.id),{reminder:''}),tombstone(row(event.id)));
assert.equal(row(event.id).deleted,true);
sync(a,changeCard(row(card.id),{reminder:'2028-03-21'}),{...event,expected:row(event.id).revision,data:{...event.data,date:'2028-03-21'}});
assert.equal(row(event.id).deleted,false);
const offline=update(row(card.id),{title:'Очікує синхронізації'});
const beforeRevoke=read();
const keys=()=>JSON.parse(sql(a,"select coalesce(jsonb_agg(id order by id),'[]') from public.items where household_id="+quote(house)));
assert.ok(keys().includes(card.id));
sql(undefined,'delete from public.members where household_id='+quote(house)+' and user_id='+quote(a));
assert.equal(JSON.parse(snapshot(a)||'null'),null);
assert.deepEqual(keys(),[]);
assert.throws(()=>sync(a,offline),/denied|not a member|not writable/i);
assert.deepEqual(read(),beforeRevoke);
console.log('Stage 8.1 PostgreSQL 16: A–E, revisioned scope and dates, rollback, replay, recurring ID, revocation');
