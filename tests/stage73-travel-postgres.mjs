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
const initial=read();
for(const migration of ['supabase-stage71-leisure.sql','supabase-stage72-media.sql','supabase-stage73-travel.sql','supabase-stage73-travel.sql'])
 sql(undefined,readFileSync(migration,'utf8'));
assert.deepEqual(read(),initial);
const period={from:'2027-04-10',to:'2027-04-11',destination:'SYNTHETIC_CITY',notes:'SYNTHETIC_SHARED_NOTES',items:[
 {id:'route-a',title:'Stop A',kind:'route'},{id:'day-a',title:'First day',kind:'days',route:'route-a',date:'2027-04-10'},
 {id:'day-b',title:'Second day',kind:'days',date:'2027-04-11'},{id:'place-a',title:'Test place',kind:'places',route:'route-a',day:'day-b'},
 {id:'booking-a',title:'Booking',kind:'booking',status:'confirmed',cur:'UAH',cost:10000,expense:'trip-expense'},
 {id:'ticket-a',title:'Ticket',kind:'ticket',status:'planned',cur:'EUR',cost:2500,expense:'trip-expense',date:'2027-04-10',end:'2027-04-10',time:'08:00',endTime:'10:00'},
 {id:'stay-a',title:'Stay',kind:'stay',status:'confirmed',cur:'UAH',date:'2027-04-10',end:'2027-04-11'},
 {id:'pack-a',title:'Bag',kind:'packing',qty:2,packed:true},
 {id:'memory-a',title:'Memory',kind:'memory',notes:'SYNTHETIC_TRIP_MEMORY',date:'2027-04-11'}
],refs:[{kind:'tasks',id:'trip-task',generated:true},{kind:'events',id:'trip-event',generated:true},{kind:'finTx',id:'trip-expense'},
 {kind:'finGoals',id:'trip-goal'},{kind:'finBudgets',id:'trip-budget'},{kind:'finReserves',id:'fund-account',bucket:'trip-fund'}]};
sync(a,item('finSet','main',{cur:'UAH',cushionMonths:6,mode:'family',monthStart:1,onboarded:false,rates:{},ratesDate:'',th:[75,90,100]}),
 item('finAccounts','trip-account',{name:'Synthetic account',shared:true,cur:'UAH',init:90000}),
 item('finAccounts','fund-account',{name:'Synthetic fund account',shared:true,cur:'EUR',init:3500}),
 item('finReserves','fund-account',{accId:'fund-account',scope:'family',cur:'EUR',events:[],
  buckets:{'trip-fund':{id:'trip-fund',title:'Synthetic fund',kind:'fund',mode:'bank',status:'active',target:0,restore:true}}}),
 item('finTx','trip-expense',{date:'2027-04-10',status:'posted',type:'expense',accId:'trip-account',cur:'UAH',amount:12000}),
 item('finGoals','trip-goal',{title:'Synthetic savings',family:true,target:30000}),
 item('finTx','trip-save',{date:'2027-04-10',status:'posted',type:'save',goalId:'trip-goal',cur:'UAH',amount:7000}),
 item('finBudgets','trip-budget',{title:'Synthetic budget',plan:true,scope:'family',cur:'UAH',limit:50000,from:'2027-04-01',to:'2027-04-30'}));
const sharedPhoto='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const privatePhoto='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC';
period.items.find(item=>item.kind==='memory').photo=sharedPhoto;
sync(a,item('finAccounts','private-account',{name:'Private UAH',shared:false,cur:'UAH',init:20000},true),
 item('finAccounts','private-fund',{name:'Private EUR',shared:false,cur:'EUR',init:1900},true),
 item('finReserves','private-fund',{accId:'private-fund',scope:'personal',cur:'EUR',events:[],
  buckets:{'private-bucket':{id:'private-bucket',title:'SYNTHETIC_PRIVATE_FUND',kind:'fund',mode:'bank',status:'active',target:0,restore:true}}},true),
 item('finGoals','private-goal',{title:'SYNTHETIC_PRIVATE_GOAL',family:false,target:10000},true),
 item('finTx','private-expense',{date:period.from,status:'posted',type:'expense',accId:'private-account',cur:'UAH',amount:1300,payee:'SYNTHETIC_PRIVATE_EXPENSE'},true),
 item('finTx','private-save',{date:period.from,status:'posted',type:'save',goalId:'private-goal',cur:'UAH',amount:2700},true),
 item('finTx','private-shared-goal',{date:period.from,status:'posted',type:'save',goalId:'trip-goal',cur:'UAH',amount:2300,scope:'personal'},true));
const finance=read().filter(row=>row.kind.startsWith('fin'));
const trip=item('homeItems','trip-shared',{title:'SYNTHETIC_TRIP_SHARED',private:false,trip:period});
const task=item('tasks','trip-task',{title:'Synthetic task',due:period.from});
const event=item('events','trip-event',{title:'Synthetic event',date:period.to,type:'meet'});
const personal=item('homeItems','trip-private',{title:'SYNTHETIC_TRIP_PRIVATE',private:true,trip:{...period,items:[],refs:[]}},true);
sync(a,trip,task,event,personal);
const fullPrivate=item('homeItems','trip-full-private',{title:'SYNTHETIC_PRIVATE_FULL',private:true,
 trip:{...period,notes:'SYNTHETIC_PRIVATE_NOTES',items:[
  {id:'private-memory',title:'Private photo',kind:'memory',notes:'SYNTHETIC_PRIVATE_MEMORY',date:period.from,photo:privatePhoto}
 ],refs:[{kind:'tasks',id:'full-private-task',generated:true},{kind:'events',id:'private-event',generated:true},
  {kind:'finTx',id:'private-expense'},{kind:'finGoals',id:'private-goal'},{kind:'finReserves',id:'private-fund',bucket:'private-bucket'}]}},true);
const bTrip=item('homeItems','trip-b',{title:'SYNTHETIC_B_TRIP',private:true,trip:{...period,items:[],refs:[]}},true);
sync(a,fullPrivate,item('tasks','full-private-task',{title:'SYNTHETIC_PRIVATE_TASK',due:period.from,private:true},true),
 item('events','private-event',{title:'SYNTHETIC_PRIVATE_EVENT',date:period.to,type:'meet',private:true},true),
 item('homeItems','trip-arch-shared',{...trip.data,title:'SYNTHETIC_ARCH_SHARED',archived:true,trip:{...period,items:period.items.filter(item=>item.kind==='memory'),refs:[]}}),
 item('homeItems','trip-arch-private',{...fullPrivate.data,title:'SYNTHETIC_ARCH_PRIVATE',archived:true},true),
 item('trashItems','trip-trash',{kind:'homeItems',item:{...fullPrivate.data,id:'trashed-trip',title:'SYNTHETIC_PRIVATE_TRASH'},at:1800000000000},true));
sync(b,bTrip);
const saved=read();
sync(a,trip,task,event,personal);
assert.deepEqual(read(),saved);
for(const actor of [a,b,c])assert.match(snapshot(actor),/SYNTHETIC_TRIP_SHARED/);
assert.match(snapshot(a),/SYNTHETIC_TRIP_PRIVATE/);
for(const actor of [b,c])assert.doesNotMatch(snapshot(actor),/SYNTHETIC_TRIP_PRIVATE/);
assert.doesNotMatch(snapshot(d),/SYNTHETIC_TRIP_/);
assert.throws(()=>snapshot(null),/permission denied/);
assert.throws(()=>sync(b,update(row(trip.id),{title:'Forbidden edit'})),/Travel record unavailable|no longer writable/);
assert.throws(()=>sync(a,update(row(trip.id),{trip:{...period,to:period.from}})),/Invalid travel entry|outside trip period/);
assert.throws(()=>sync(a,update(row(task.id),{due:'2027-04-30'})),/Travel link would become unavailable/);
assert.throws(()=>sync(a,update(row(event.id),{},true)),/Travel link would become unavailable/);
assert.throws(()=>sync(a,update(row(trip.id),{private:true},true)),/Travel link unavailable/);
assert.deepEqual(read(),saved);
const sealed=item('homeItems','trip-sealed',{title:'SYNTHETIC_TRIP_SEALED',private:true,
 trip:{...period,items:[],refs:[{kind:'tasks',id:'private-task'}]}},true);
sync(a,sealed,item('tasks','private-task',{title:'Synthetic private task',due:period.from,private:true},true));
const sealedState=read();
assert.throws(()=>sync(a,update(row(sealed.id),{private:false},false)),/Travel link unavailable/);
assert.deepEqual(read(),sealedState);
sync(a,update(row(personal.id),{private:false},false));
assert.match(snapshot(b),/SYNTHETIC_TRIP_PRIVATE/);
assert.doesNotMatch(snapshot(d),/SYNTHETIC_TRIP_PRIVATE/);
sync(a,update(row(personal.id),{private:true},true));
assert.doesNotMatch(snapshot(b),/SYNTHETIC_TRIP_PRIVATE/);
const beforeDetach=read(),sourceTask=row(task.id),sourceTrip=row(trip.id);
assert.throws(()=>sync(a,{...update(sourceTask),deleted:true,data:{}}),/Travel link would become unavailable/);
assert.deepEqual(read(),beforeDetach);
sync(a,update(sourceTrip,{trip:{...period,refs:period.refs.filter(ref=>ref.id!=='trip-task')}}));
assert.deepEqual(row(task.id),sourceTask);
sync(a,{...update(sourceTask),deleted:true,data:{}});
assert.equal(row(task.id).deleted,true);
assert.deepEqual(row(trip.id).data.trip.refs,period.refs.filter(ref=>ref.id!=='trip-task'));
sync(a,item('tasks','trip-task',sourceTask.data,false,row(task.id).revision));
sync(a,update(row(trip.id),{trip:period}));
assert.deepEqual(row(task.id).data,sourceTask.data);
const beforeArchive=row(trip.id);
sync(a,update(beforeArchive,{archived:true}));
sync(a,update(row(trip.id),{archived:false}));
assert.deepEqual(row(trip.id).data,{...beforeArchive.data,archived:false});
assert.throws(()=>sync(a,update(beforeArchive,{title:'Stale'})),/Item changed or is no longer writable/);
if(process.env.MP_TRAVEL_PROFILE_BROWSER){
 const {verifyTravelProfiles}=await import(process.env.MP_TRAVEL_PROFILE_BROWSER);
 await verifyTravelProfiles({profiles:[a,b,c,d].map((actor,index)=>({actor,house,shared:index<3,personal:index===0,rows:rows(actor)})),read,
  transport:(actor,name,args)=>name==='mp_finance_snapshot'?JSON.parse(snapshot(actor)||'null'):sync(actor,...args.p_changes)});
 assert.equal(row(trip.id).data.trip.notes,'Синтетична офлайн-правка');
 assert.equal(row(trip.id).revision,beforeArchive.revision+3);
}
assert.ok(rows(b).some(row=>row.id===trip.id));
const beforeRevoke=read();
sql(undefined,'delete from public.members where household_id='+quote(house)+' and user_id='+quote(b));
assert.ok(!rows(b).some(row=>row.id===trip.id));
assert.throws(()=>sync(b,update(row(trip.id))),/access denied/i);
assert.deepEqual(read(),beforeRevoke);
assert.deepEqual(read().filter(row=>row.kind.startsWith('fin')),finance);
assert.deepEqual(read().filter(row=>initial.some(before=>before.id===row.id)),initial);
console.log('PostgreSQL 16: baseline and finance unchanged, A/B/C/D/E, generated relations and ID replay, validated dates and ACL, archive, scope, stale revision and revoked reads/writes.');
