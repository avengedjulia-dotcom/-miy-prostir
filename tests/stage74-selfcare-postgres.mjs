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
const update=(original,change={},isPrivate=original.private)=>({...original,expected:original.revision,data:{...original.data,...change},private:isPrivate});
// Match the app's hydrated privacy flags in the inherited synthetic wishlist fixture.
sql(undefined,"update public.items set data=jsonb_set(data,'{private}','true') where private and kind in ('wish','wishLists') and not data ? 'private'");
sync(a,item('finSet','main',{cur:'UAH',cushionMonths:6,mode:'family',monthStart:1,onboarded:false,rates:{},ratesDate:'',th:[75,90,100]}));
sync(a,item('people','care-actor-a',{uid:a,name:'Синтетичний A'}));
sync(b,item('people','care-actor-b',{uid:b,name:'Синтетичний B'}));
sync(c,item('people','care-actor-c',{uid:c,name:'Синтетичний C'}));
const initial=read();
for(const migration of ['supabase-stage62-people-gifts.sql','supabase-stage63-holidays-calendar.sql','supabase-stage64-holiday-budget.sql','supabase-stage71-leisure.sql','supabase-stage72-media.sql','supabase-stage73-travel.sql','supabase-stage74-selfcare.sql','supabase-stage74-selfcare.sql'])
 sql(undefined,readFileSync(migration,'utf8'));
assert.deepEqual(read(),initial);
const product=(id,title,privateRow=false,extra={})=>item('homeItems',id,{title,private:privateRow,care:{kind:'product',...extra}},privateRow);
const shared=product('care-family','SYNTHETIC_CARE_FAMILY',false,{opened:'2027-02-28',expires:'2028-02-29',notes:'SYNTHETIC_SHARED_NOTES'});
const personal=product('care-private','SYNTHETIC_CARE_PRIVATE',true,{notes:'SYNTHETIC_PRIVATE_NOTES'});
const own=product('care-b','SYNTHETIC_CARE_B',true,{notes:'SYNTHETIC_B_NOTES'});
const routine=item('homeItems','care-routine',{title:'SYNTHETIC_CARE_ROUTINE',private:false,
 care:{kind:'routine',period:'morning',days:[0,3],order:1,time:'07:35',product:'care-family',dayOrder:{3:2}}});
const need=item('homeItems','care-need',{title:'SYNTHETIC_CARE_NEED',private:true,care:{kind:'need',qty:2,purchase:'care-shop'}},true);
const shop=item('shop','care-shop',{name:'SYNTHETIC_CARE_SHOP',private:true,qty:'2',cat:'beauty',list:'all'},true);
sync(a,shared,personal,routine,need,shop);
sync(b,own);
const saved=read();
sync(a,shared,personal,routine,need,shop);
assert.deepEqual(read(),saved);
for(const actor of [a,b,c])assert.match(snapshot(actor),/SYNTHETIC_CARE_FAMILY/);
for(const actor of [b,c])assert.doesNotMatch(snapshot(actor),/SYNTHETIC_CARE_PRIVATE|SYNTHETIC_CARE_SHOP/);
assert.doesNotMatch(snapshot(a),/SYNTHETIC_CARE_B/);
assert.doesNotMatch(snapshot(d),/SYNTHETIC_CARE_/);
assert.throws(()=>snapshot(null),/permission denied/);
const reviseCare=(record,change,privateRow=record.private)=>update(record,{private:privateRow,care:{...record.data.care,...change}},privateRow);
assert.throws(()=>sync(b,update(row(shared.id),{title:'Forbidden'})),/not writable|Self-care record unavailable/);
assert.throws(()=>sync(b,reviseCare(row(own.id),{opened:'2027-02-29'})),/date\/time field value out of range/);
assert.throws(()=>sync(a,reviseCare(row(shared.id),{},true)),/Self-care visibility conflicts/);
assert.throws(()=>sync(b,update(row(own.id),{title:'Must roll back'}),item('homeItems','care-denied',{
 title:'Synthetic denied',private:true,care:{...routine.data.care,product:'care-private'}},true)),/Self-care link unavailable/);
assert.deepEqual(read(),saved);
const beforeA=row(personal.id),beforeB=row(own.id);
sync(a,update(beforeA,{title:'SYNTHETIC_CARE_A_UPDATED'}));
assert.deepEqual(row(own.id),beforeB);
const currentA=row(personal.id);
sync(b,update(beforeB,{title:'SYNTHETIC_CARE_B_UPDATED'}));
assert.deepEqual(row(personal.id),currentA);
const staleState=read();
const staleDraft=update(beforeA,{title:'Stale'});
for(let attempt=0;attempt<2;attempt++){
 assert.throws(()=>sync(a,staleDraft),/stale|revision|conflict/i);
 assert.deepEqual(read(),staleState);
}
const unchangedReplay=update(beforeA,{title:'SYNTHETIC_CARE_A_UPDATED'});
sync(a,unchangedReplay);
assert.deepEqual(read(),staleState);
sync(a,update(row(shared.id),{archived:true}));
assert.equal(row(routine.id).data.care.product,'care-family');
sync(a,update(row(shared.id),{archived:false}));
assert.deepEqual({...row(shared.id).data,archived:undefined},{...shared.data,archived:undefined});
sync(a,reviseCare(row(personal.id),{},false));
assert.match(snapshot(b),/SYNTHETIC_CARE_A_UPDATED/);
sync(a,reviseCare(row(personal.id),{},true));
assert.doesNotMatch(snapshot(b),/SYNTHETIC_CARE_A_UPDATED/);
const scopeProbe=product('care-scope','SYNTHETIC_SCOPE_CONTROL',true,{brand:'Тестовий бренд',category:'Креми',
 opened:'2027-01-01',expires:'2027-12-01',notes:'SYNTHETIC_SCOPE_NOTES',impressions:'SYNTHETIC_SCOPE_IMPRESSIONS'});
sync(a,scopeProbe,product('care-archive-family','SYNTHETIC_ARCH_SHARED',false,{notes:'SYNTHETIC_ARCH_SHARED_NOTES'}),
 product('care-archive-private','SYNTHETIC_ARCH_PRIVATE',true,{notes:'SYNTHETIC_ARCH_PRIVATE_NOTES'}),
 item('shop','care-shop-shared',{name:'SYNTHETIC_SHOP_SHARED',qty:'1',cat:'beauty',list:'all'}),
 item('trashItems','care-trash-family',{kind:'homeItems',item:{id:'old-care-family',title:'SYNTHETIC_CARE_TRASH_FAMILY',care:{kind:'product',notes:'SYNTHETIC_TRASH_FAMILY_NOTES'}},at:1800000000000},true),
 item('trashItems','care-trash-private',{kind:'homeItems',item:{id:'old-care-private',title:'SYNTHETIC_CARE_TRASH_PRIVATE',private:true,care:{kind:'product',notes:'SYNTHETIC_TRASH_PRIVATE_NOTES'}},at:1800000000000},true));
for(const id of ['care-archive-family','care-archive-private'])sync(a,update(row('homeItems:'+id),{archived:true}));
if(process.env.MP_SELFCARE_PROFILE_BROWSER){
 const {verifySelfcareProfiles}=await import(process.env.MP_SELFCARE_PROFILE_BROWSER);
 await verifySelfcareProfiles({house,profiles:[a,b,c,d].map((actor,index)=>({actor,index})),read,
  assertAnonymousDenied:()=>assert.throws(()=>snapshot(null),/permission denied/),
  transport:(actor,name,args)=>name==='mp_finance_snapshot'?JSON.parse(snapshot(actor)||'null'):sync(actor,...args.p_changes)});
}
const beforeRevoke=read();
const revokedDraft=update(row(own.id),{title:'Revoked'});
const householdKeys=actor=>JSON.parse(sql(actor,
 "select coalesce(jsonb_agg(id order by id),'[]') from public.items where household_id="+quote(house)));
assert.ok(householdKeys(b).includes(shared.id));
assert.ok(rows(b).some(record=>record.id===own.id));
sql(undefined,'delete from public.members where household_id='+quote(house)+' and user_id='+quote(b));
assert.equal(JSON.parse(snapshot(b)||'null'),null);
assert.deepEqual(householdKeys(b),[]);
assert.throws(()=>sync(b,revokedDraft),/denied|not a member|unavailable|not writable/i);
assert.deepEqual(read(),beforeRevoke);
assert.deepEqual(read().filter(record=>!['homeItems','shop','trashItems'].includes(record.kind)),initial.filter(record=>!['homeItems','shop','trashItems'].includes(record.kind)));
console.log('PostgreSQL 16 self-care: migration twice, A–E scopes, valid RPC, atomic links, replay, revisions, archive/restore, revoke');
