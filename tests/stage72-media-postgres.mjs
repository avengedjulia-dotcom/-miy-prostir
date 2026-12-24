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
const baseline=state();
for(const name of ['supabase-stage71-leisure.sql','supabase-stage72-media.sql','supabase-stage72-media.sql'])
 sql(undefined,readFileSync(name,'utf8'));
assert.equal(state(),baseline);
sync(a,item('public-title',{title:'MEDIA_SHARED_MARKER',media:{type:'book'}}),
 item('private-title',{title:'MEDIA_PRIVATE_MARKER',media:{type:'film'}},true),
 item('list',{title:'MEDIA_LIST_MARKER',mediaList:true}));
const personal=(actor,review,rating,page,expected=null)=>item('media-personal:'+actor+':public-title',
 {mediaPersonal:{item:'public-title',status:'active',review,rating,page,pages:200}},true,expected);
sync(a,personal(a,'MEDIA_A_REVIEW',5,25));
sync(b,personal(b,'MEDIA_B_REVIEW',2,10),item('media-entry:list:public-title',{mediaEntry:{list:'list',item:'public-title'}}));
const repeated=state();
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
if(process.env.MP_MEDIA_PROFILE_BROWSER){
 const profiles=[a,b,d].map((actor,index)=>({actor,house,rows:JSON.parse(snapshot(actor)||'null')?.rows||[],
  review:index===0?'MEDIA_A_UPDATED':index===1?'MEDIA_B_REVIEW':'',canSeeShared:index<2,canSeePrivate:index===0}));
 const {verifyMediaProfiles}=await import(process.env.MP_MEDIA_PROFILE_BROWSER);
 await verifyMediaProfiles({profiles,transport:(actor,name,args)=>{
  if(name==='mp_finance_snapshot')return JSON.parse(snapshot(actor));
  assert.equal(name,'mp_sync_items');
  return JSON.parse(sql(actor,"select coalesce(jsonb_agg(to_jsonb(result)),'[]') from public.mp_sync_items("+literal(house)+','+
   literal(JSON.stringify(args.p_changes))+') result'));
 }});
 final=state();
 const records=JSON.parse(final).filter(row=>row.data.mediaPersonal?.review==='MEDIA_SYNCED_REVIEW');
 assert.equal(records.length,1);
 assert.equal(records[0].revision,3);
}
sql(undefined,'delete from public.members where household_id='+literal(house)+' and user_id='+literal(b));
assert.throws(()=>sync(b,personal(b,'revoked',1,30,1)),/member|writable|permission|access denied/i);
assert.equal(state(),final);
assert.deepEqual(JSON.parse(final).filter(row=>!row.id.includes('public-title')&&!row.id.includes('private-title')&&row.id!=='homeItems:list'&&row.kind!=='people'),JSON.parse(baseline));
console.log('N14–N17/N21/N23: migration replay, two independent personal records, private snapshots, list replay, stale edit and revoked writes');
