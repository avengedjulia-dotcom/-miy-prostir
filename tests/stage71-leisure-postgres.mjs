import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {promisify} from 'node:util';
import {execFile,execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

const database=process.env.MP_WISH_DB;
assert.ok(database,'Use a disposable local PostgreSQL fixture');
const house='20000000-0000-4000-8000-000000000001';
const [owner,member,outsider]=[1,2,4].map(n=>'10000000-0000-4000-8000-00000000000'+n);
const quote=value=>"'"+String(value).replaceAll("'","''")+"'";
function query(actor,statement){
 const prefix=actor===null?'set role anon;':actor?
  "set role authenticated; set request.jwt.claim.sub="+quote(actor)+";":'';
 return execFileSync('docker',['exec',database,'psql','-XqAt','-U','postgres','-v','ON_ERROR_STOP=1','-c',prefix+statement],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
}
const rows=()=>query(undefined,'select jsonb_agg(to_jsonb(i) order by id) from public.items i');
const apply=readFileSync('supabase-stage71-leisure.sql','utf8');
const before=rows();
query(undefined,apply);
query(undefined,apply);
assert.equal(rows(),before);

function sync(actor,...changes){
 return query(actor,'select coalesce(jsonb_agg(to_jsonb(result)),\'[]\') from public.mp_sync_items('+quote(house)+','+quote(JSON.stringify(changes))+') result');
}
const snapshot=actor=>query(actor,'select public.mp_finance_snapshot('+quote(house)+')::text');
const item=(kind,id,data,isPrivate=false,expected=null)=>({kind,id:kind+':'+id,data:{...data,id},private:isPrivate,expected,deleted:false});
const idea={category:'games',mood:'calm',season:'any',budget:20000,minutes:60};
const personal=item('homeItems','closed',{title:'STAGE71_PRIVATE',leisure:idea},true);
const family=item('homeItems','shared',{title:'STAGE71_FAMILY',leisure:idea});
const date='2027-04-10';
function event(source,isPrivate){
 return item('events','leisure:'+source+':'+date,{leisureId:source,title:'STAGE71_EVENT_'+source,date,type:'meet',allDay:true},isPrivate);
}
const state=()=>JSON.parse(rows());
const financial=state().filter(row=>row.kind.startsWith('fin'));
sync(owner,personal,event('closed',true),family);
const profiles=()=>[owner,member,outsider].map((actor,index)=>({actor,house,rows:JSON.parse(snapshot(actor)||'null')?.rows||[],
  canSeeFamily:index<2,canSeePersonal:index===0}));
if(process.env.MP_LEISURE_EXPORT_ONLY==='1'){
 assert.ok(process.env.MP_LEISURE_BROWSER);
 sync(member,event('shared',false));
 execFileSync(process.execPath,[process.env.MP_LEISURE_BROWSER],{stdio:'inherit',
  env:{...process.env,MP_LEISURE_SNAPSHOTS:JSON.stringify(profiles())}});
 process.exit(0);
}
assert.match(snapshot(owner),/STAGE71_PRIVATE/);
assert.match(snapshot(member),/STAGE71_FAMILY/);
assert.doesNotMatch(snapshot(member),/STAGE71_PRIVATE|STAGE71_EVENT_closed/);
assert.doesNotMatch(snapshot(outsider),/STAGE71_/);
assert.throws(()=>snapshot(null),error=>/permission denied/.test(error.stderr));
const saved=rows();
assert.throws(()=>sync(member,{...event('closed',true),id:'events:another',data:{...event('closed',true).data,id:'another'}}),
 error=>/Leisure relation unavailable/.test(error.stderr));
assert.throws(()=>sync(owner,item('homeItems','invalid',{title:'Invalid',leisure:{...idea,minutes:0}})),
 error=>/Invalid leisure idea/.test(error.stderr));
assert.equal(rows(),saved);
sync(member,event('shared',false));
const linked=rows();
sync(member,event('shared',false));
assert.equal(rows(),linked);
assert.match(snapshot(owner),/STAGE71_EVENT_shared/);
assert.throws(()=>sync(owner,{...family,private:true,expected:1}),error=>/Leisure relation unavailable/.test(error.stderr));
assert.equal(rows(),linked);
sync(owner,{...family,data:{...family.data,archived:true},expected:1});
const archive=rows();
sync(owner,{...family,data:{...family.data,archived:true},expected:1});
assert.equal(rows(),archive);
assert.throws(()=>sync(owner,{...family,data:{...family.data,title:'STAGE71_STALE'},expected:1}),
 error=>/Item changed or is no longer writable/.test(error.stderr));
assert.equal(rows(),archive);
sync(owner,{...family,expected:2});
assert.equal(state().find(row=>row.id===family.id).data.title,family.data.title);
assert.deepEqual(state().filter(row=>row.kind.startsWith('fin')),financial);
console.log('PostgreSQL 16: migration replay, A/B/outsider/anon snapshots, relation privacy, linked event retry, stale edit, archive, finance stable');

if(process.env.MP_LEISURE_BROWSER){
 const bridge=createServer(async(req,res)=>{
  try{
   let body='';
   for await(const chunk of req)body+=chunk;
   const {name,args}=JSON.parse(body);
   const data=name==='mp_finance_snapshot'?JSON.parse(snapshot(owner)):
    name==='mp_sync_items'?JSON.parse(sync(owner,...args.p_changes)):null;
   res.end(JSON.stringify({data}));
  }catch(error){
   res.end(JSON.stringify({error:{message:String(error.stderr||error.message)}}));
  }
 });
 await new Promise(resolve=>bridge.listen(0,'127.0.0.1',resolve));
 try{
  const {stdout,stderr}=await promisify(execFile)(process.execPath,[process.env.MP_LEISURE_BROWSER],{
   env:{...process.env,MP_LEISURE_SNAPSHOTS:JSON.stringify(profiles()),
    MP_LEISURE_BRIDGE:'http://127.0.0.1:'+bridge.address().port}});
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  const edited=state().find(row=>row.id===family.id);
  assert.equal(edited.data.note,'Зміна без мережі');
  assert.equal(edited.revision,4);
  assert.deepEqual(state().filter(row=>row.kind.startsWith('fin')),financial);
 }finally{bridge.close()}
}
