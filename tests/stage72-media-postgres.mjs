import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

const db=process.env.MP_WISH_DB;
assert.ok(db,'Use the disposable local PostgreSQL fixture');
const house='20000000-0000-4000-8000-000000000001';
const [a,b,d]=[1,2,4].map(n=>'10000000-0000-4000-8000-00000000000'+n);
const literal=x=>"'"+String(x).replaceAll("'","''")+"'";
function sql(actor,query){
 const prefix=actor===null?'set role anon;':actor?'set role authenticated; set request.jwt.claim.sub='+literal(actor)+';':'';
 return execFileSync('docker',['exec',db,'psql','-XqAt','-U','postgres','-v','ON_ERROR_STOP=1','-c',prefix+query],
  {encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
}
const state=()=>sql(undefined,'select jsonb_agg(to_jsonb(i) order by id) from public.items i');
const sync=(actor,...rows)=>sql(actor,'select * from public.mp_sync_items('+literal(house)+','+literal(JSON.stringify(rows))+')');
const snapshot=actor=>sql(actor,'select public.mp_finance_snapshot('+literal(house)+')::text');
const item=(id,data,isPrivate=false,expected=null)=>({kind:'homeItems',id:'homeItems:'+id,data:{...data,id},private:isPrivate,deleted:false,expected});
// Align legacy bootstrap visibility flags with the application's serialized fixture format.
sql(undefined,"update public.items set data=jsonb_set(data,'{private}','true') where private and kind in ('wish','wishLists') and not data ? 'private'");
const baseline=state();
for(const name of ['supabase-stage71-leisure.sql','supabase-stage72-media.sql','supabase-stage72-media.sql'])
 sql(undefined,readFileSync(name,'utf8'));
assert.equal(state(),baseline);
sync(a,item('public-title',{title:'MEDIA_SHARED_MARKER',media:{type:'book'}}),
 item('private-title',{title:'MEDIA_PRIVATE_MARKER',media:{type:'film',category:'Тестова категорія',genre:'Тестовий жанр',cover:''}},true),
 item('list',{title:'MEDIA_LIST_MARKER',mediaList:true}),
 item('scope-list',{title:'MEDIA_SCOPE_LIST',mediaList:true},true),
 item('private-list',{title:'MEDIA_PRIVATE_LIST',mediaList:true},true),
 item('media-entry:private-list:private-title',{mediaEntry:{list:'private-list',item:'private-title'}},true));
sync(a,item('media-personal:'+a+':private-title',{mediaPersonal:{item:'private-title',status:'active',rating:4,review:'MEDIA_SCOPE_REVIEW'}},true));
sync(b,item('private-b',{title:'MEDIA_B_PRIVATE_TITLE',media:{type:'board'}},true));
sync(a,{kind:'tasks',id:'tasks:ordinary',data:{id:'ordinary',title:'SYNTHETIC_ORDINARY_TASK'},private:false,deleted:false,expected:null});
const personal=(actor,review,rating,page,expected=null)=>item('media-personal:'+actor+':public-title',
 {mediaPersonal:{item:'public-title',status:'active',review,rating,page,pages:200,quotes:[{id:actor,text:actor===a?'MEDIA_A_QUOTE':'MEDIA_B_QUOTE'}]}},true,expected);
sync(a,personal(a,'MEDIA_A_REVIEW',5,25));
sync(b,personal(b,'MEDIA_B_REVIEW',2,10));
if(!process.env.MP_MEDIA_PROFILE_BROWSER)
 sync(b,item('media-entry:list:public-title',{mediaEntry:{list:'list',item:'public-title'}}));
const repeated=state();
if(!process.env.MP_MEDIA_PROFILE_BROWSER)
 sync(b,item('media-entry:list:public-title',{mediaEntry:{list:'list',item:'public-title'}}));
assert.equal(state(),repeated);
assert.match(snapshot(a),/MEDIA_SHARED_MARKER.*|MEDIA_A_REVIEW/);
assert.match(snapshot(a),/MEDIA_A_REVIEW/);
assert.doesNotMatch(snapshot(a),/MEDIA_B_REVIEW/);
assert.match(snapshot(b),/MEDIA_SHARED_MARKER/);
assert.match(snapshot(b),/MEDIA_B_REVIEW/);
assert.doesNotMatch(snapshot(b),/MEDIA_PRIVATE_MARKER|MEDIA_A_REVIEW/);
assert.doesNotMatch(snapshot(d),/MEDIA_/);
assert.throws(()=>snapshot(null),/permission denied/);
assert.throws(()=>sync(a,personal(a,'invalid',4,201,1)),/Invalid media progress/);
assert.equal(state(),repeated);
sync(a,personal(a,'MEDIA_A_UPDATED',4,30,1));
const updated=state();
assert.throws(()=>sync(a,personal(a,'stale',1,30,1)),/Item changed or is no longer writable/);
assert.equal(state(),updated);
let final=updated;
const readRows=actor=>JSON.parse(snapshot(actor)||'null')?.rows||[];
const record=id=>JSON.parse(state()).find(row=>row.id==='homeItems:'+id);
const entries=()=>JSON.parse(state()).filter(row=>row.data.mediaEntry&&!row.deleted);
const memberRecord=actor=>record('media-personal:'+actor+':public-title');
if(process.env.MP_MEDIA_PROFILE_BROWSER){
 // Restore the initial A values before the UI run, keeping the RPC conflict evidence above.
 sync(a,personal(a,'MEDIA_A_REVIEW',5,25,2));
 const profiles=[a,b,d].map((actor,index)=>({actor,house,rows:readRows(actor),
  review:index===0?'MEDIA_A_REVIEW':index===1?'MEDIA_B_REVIEW':'',canSeeShared:index<2,canSeePrivate:index===0}));
 const {verifyMediaProfiles}=await import(process.env.MP_MEDIA_PROFILE_BROWSER);
 await verifyMediaProfiles({profiles,readRows,record,memberRecord,entries,transport:(actor,name,args)=>{
  try{
   if(name==='mp_finance_snapshot')return {data:JSON.parse(snapshot(actor))};
   assert.equal(name,'mp_sync_items');
   return {data:JSON.parse(sql(actor,"select coalesce(jsonb_agg(to_jsonb(result)),'[]') from public.mp_sync_items("+literal(house)+','+
    literal(JSON.stringify(args.p_changes))+') result'))};
  }catch(error){return {error:{message:error.stderr||error.message}}}
 }});
 const entry=record('media-entry:list:public-title');
 const card=record('public-title'), list=record('list'), before=state();
 for(const row of [card,list]){
  assert.throws(()=>sync(b,item(row.data.id,{...row.data,title:'Non-owner title'},false,row.revision)),
   /Media record unavailable|Item changed or is no longer writable/);
  assert.equal(state(),before);
  assert.throws(()=>sync(a,item(row.data.id,{...row.data,title:'Rejected title'},true,row.revision)),
   /Media visibility conflicts/);
  assert.equal(state(),before);
 }
 sync(a,item(card.data.id,{...card.data,archived:true},false,card.revision));
 sync(a,item(card.data.id,{...card.data,archived:false},false,card.revision+1));
 assert.deepEqual(record(entry.data.id),entry);
 final=state();
}
const familyIds=['homeItems:public-title','homeItems:list'];
for(const id of familyIds)assert.ok(readRows(b).some(row=>row.id===id&&!row.deleted));
sql(undefined,'delete from public.members where household_id='+literal(house)+' and user_id='+literal(b));
for(const id of familyIds)assert.ok(!readRows(b).some(row=>row.id===id));
assert.throws(()=>sync(b,personal(b,'revoked',1,30,1)),/member|writable|permission|access denied/i);
assert.equal(state(),final);
const previous=JSON.parse(baseline);
assert.deepEqual(JSON.parse(final).filter(row=>previous.some(old=>old.id===row.id)),previous);
console.log('N14–N17/N21/N23: migration replay, two independent personal records, private snapshots, list replay, stale edit and revoked writes');
