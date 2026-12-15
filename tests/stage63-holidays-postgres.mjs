import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {promisify} from 'node:util';
import {chromium} from 'playwright-core';

const db=process.env.MP_WISH_DB,exec=promisify(execFile);
assert.ok(db,'Run via tests/wishlist-stage61-postgres.sh');
const household='20000000-0000-4000-8000-000000000001';
const [a,b,c,d]=[1,2,3,4].map(n=>'10000000-0000-4000-8000-00000000000'+n);
const quote=value=>"'"+String(value).replaceAll("'","''")+"'";
async function sql(actor,query){
 const prefix=actor===undefined?'':actor?'set role authenticated; select set_config(\'request.jwt.claim.sub\','+quote(actor)+',false); ':'set role anon; ';
 const {stdout}=await exec('docker',['exec',db,'psql','-XqAt','-U','postgres','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-c',prefix+query]);
 return (actor?stdout.split('\n').slice(1).join('\n'):stdout).trim();
}
const change=(kind,id,data,isPrivate,expected)=>({kind,id:kind+':'+id,data:{id,...data},private:isPrivate,deleted:false,expected});
const sync=(actor,...rows)=>sql(actor,'select public.mp_sync_items('+quote(household)+','+quote(JSON.stringify(rows))+')');
const state=()=>sql(undefined,"select jsonb_build_array((select jsonb_agg(to_jsonb(i) order by id) from public.items i),(select jsonb_agg(to_jsonb(w) order by id) from public.mp_wish_links w),(select jsonb_agg(to_jsonb(b) order by id) from public.mp_wish_reservations b))");
const row=id=>sql(undefined,'select to_jsonb(i) from public.items i where id='+quote(id));
const snap=async actor=>JSON.parse(await sql(actor,'select public.mp_finance_snapshot('+quote(household)+')->\'rows\'')||'[]');
await sql(undefined,await readFile('supabase-stage62-people-gifts.sql','utf8'));
const birth={category:'family',memberUid:b,birthday:{day:29,month:2,year:null}};
await sync(a,change('homeItems','private-person',{title:'PRIVATE_PERSON_J63',personCard:birth},true),
 change('homeItems','family-person',{title:'Сімейна картка',personCard:birth},false),
 change('events','legacy-calendar',{title:'Контрольний рядок 6.2',date:'2028-01-01',yearly:true},false));
await sync(a,change('homeItems','legacy-delivery',{title:'Контрольна історія 6.2',giftHistory:{personId:'private-person',date:'',wishId:''}},true));
const before=await state();
await sql(undefined,await readFile('supabase-stage63-holidays-calendar.sql','utf8'));
assert.equal(await state(),before);
const event={title:'Сімейна подія',date:'2028-02-29',type:'familyHoliday',allDay:true,holiday:true,holidayLead:7};
await sync(b,change('events','calendar-control',event,false));
const original=await row('events:calendar-control');
const denied=error=>/^ERROR: {2}42501: Calendar relation unavailable/m.test(error.stderr)&&
 /CONTEXT:.*public\.mp_holiday_calendar_validate/.test(error.stderr)&&!error.stderr.includes('PRIVATE_PERSON_J63');
await assert.rejects(sync(b,change('events','calendar-control',{...event,personId:'private-person'},true,1)),denied);
assert.equal(await row('events:calendar-control'),original);
await assert.rejects(sync(b,change('events','blocked-create',{...event,personId:'private-person'},true)),denied);
assert.equal(await row('events:blocked-create'),'');
await sync(b,change('events','calendar-control',{...event,personId:'family-person'},false,1));
assert.equal(JSON.parse(await row('events:calendar-control')).data.personId,'family-person');
await assert.rejects(sync(a,change('homeItems','family-person',{title:'Сімейна картка',personCard:birth},true,1)),denied);
const enable=change('homeItems','family-person',{title:'Сімейна картка',personCard:{...birth,birthdayCalendar:{enabled:true,lead:7}}},false,1);
const race=await Promise.allSettled([sync(a,enable),sync(a,enable)]);
assert.ok(race.some(result=>result.status==='fulfilled'));
const enabled=JSON.parse(await row('homeItems:family-person'));
assert.equal(enabled.revision,2);
assert.deepEqual(enabled.data.personCard.birthdayCalendar,{enabled:true,lead:7});
assert.equal(await sql(undefined,"select count(*) from public.items where id like 'events:person-birthday:%'"),'0');
await assert.rejects(sync(a,change('homeItems','family-person',{...enabled.data,title:'Стара правка'},false,1)));
await assert.rejects(sync(a,change('events','person-birthday:family-person',event,false)),denied);
for(const actor of [b,c]){
 const rows=await snap(actor);
 assert.ok(rows.some(item=>item.id==='events:calendar-control'));
 assert.ok(!rows.some(item=>item.id==='wish:surprise'||item.id==='homeItems:private-person'));
}
assert.deepEqual(await snap(d),[]);
await assert.rejects(sync(null,change('events','anon',event,false)));
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18978/';
const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
 window.__holidaySnapshot=(actor,house,rows)=>{
  Cloud.user=actor?{id:actor}:null;
  Cloud.hh=actor&&house?{id:house}:null;Cloud.profile=actor?(house?'holiday-family:'+actor:'holiday-personal:'+actor):null;
  Cloud.snap={};S={...blank(),wishLists:[],people:[]};Cloud.merge(rows);
  CFG.financeLedger=true;window.__mpCloud=Cloud;window.__holidaySync=()=>Cloud.sync();
  Cloud.sb={rpc:(name,args)=>window.__holidayTransport(name,args)};
  render();
 };
 window.__holidayBackup=()=>ACT['daily-backup']();
 window.__holidayNotification=async()=>{
  const reports=[];
  const descriptor=Object.getOwnPropertyDescriptor(Notification,'permission');
  const registration=navigator.serviceWorker.getRegistration;
  Object.defineProperty(Notification,'permission',{configurable:true,value:'granted'});
  navigator.serviceWorker.getRegistration=async()=>({showNotification:async(title,data)=>reports.push({title,...data})});
  try{await notifyForeground();await notifyForeground();return reports}
  finally{Object.defineProperty(Notification,'permission',descriptor);navigator.serviceWorker.getRegistration=registration}
 };
 window.__holidayViews=()=>({
  agenda:activeCalendarEvents(),reminders:dailyReminders(),results:recordsFor('calendar'),
  widgets:Object.entries(WR).map(([id,view])=>[id,view()]),family:V.family(),archive:V.storage(),backup:publicBackupData(),ics:buildIcs()
 });
 offl();route();
`);
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
async function bridgeContext(){
 const context=await browser.newContext({serviceWorkers:'block',timezoneId:'Europe/Kyiv',acceptDownloads:true});
 await context.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin!==new URL(base).origin)return route.abort();
  if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
  if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
  return route.continue();
 });
 return context;
}
const password='synthetic-holiday-family-archive';
let pending,archive;
try{
 for(const actor of [a,b,c,d,null]){
  const context=await bridgeContext();
  const page=await context.newPage();
  const errors=[];
  await page.exposeFunction('__holidayTransport',async(name,args)=>{
   try{
    if(name==='mp_finance_snapshot')return {data:JSON.parse(await sql(actor,'select public.mp_finance_snapshot('+quote(args.p_household)+')')||'null')};
    assert.equal(name,'mp_sync_items');
    return {data:JSON.parse(await sql(actor,"select coalesce(jsonb_agg(to_jsonb(result)),'[]') from public.mp_sync_items("+
     quote(args.p_household)+','+quote(JSON.stringify(args.p_changes))+') result'))};
   }catch(error){errors.push(error.stderr||error.message);return {error:{message:errors.at(-1)}}}
  });
  await page.clock.setFixedTime(new Date('2028-02-22T09:00:00Z'));
  await page.goto(base+'#calendar');
  await page.evaluate(args=>window.__holidaySnapshot(...args),[actor,household,actor?await snap(actor):[]]);
  const projection=await page.evaluate(()=>window.__holidayViews());
  const family=actor===a||actor===b||actor===c;
  assert.equal(projection.agenda.some(item=>item.id==='person-birthday:family-person'),family);
  assert.equal(projection.reminders.filter(item=>item.key==='event:person-birthday:family-person:2028-02-29').length,family?1:0);
  if(actor!==a)assert.doesNotMatch(JSON.stringify(projection),/PRIVATE_PERSON_J63|SYNTHETIC SECRET MARKER/);
  assert.doesNotMatch(projection.ics,/PRIVATE_PERSON_J63|SYNTHETIC SECRET MARKER/);
  if(actor===b)assert.deepEqual(await page.evaluate(()=>window.__holidayNotification()),[
   {title:'Мій простір',body:'Відкрийте застосунок, щоб побачити нагадування.',tag:'mp-daily'}
  ]);
  if(actor===c){
   await page.evaluate(()=>window.__holidayBackup());
   await page.locator('[data-form=daily-backup] [name=password]').fill(password);
   const [file]=await Promise.all([page.waitForEvent('download'),page.locator('[data-form=daily-backup] button').click()]);
   archive=await readFile(await file.path());
   await page.keyboard.press('Escape');
  }
  if(actor===b||actor===c){
   await context.setOffline(true);
   await page.goto(base+'#gifts');
   await page.getByRole('button',{name:'Додати свято',exact:true}).click();
   const form=page.locator('[data-form=event]');
   await form.locator('[name=title]').fill(actor===b?'Контроль офлайн B':'Контроль відмови C');
   await form.locator('button.pri').click();
   await page.locator('#modal').waitFor({state:'hidden'});
   assert.equal(await page.evaluate(()=>window.__holidaySync()),false);
   if(actor===b){
    await context.setOffline(false);
    await page.waitForFunction(()=>navigator.onLine);
    const result=await page.evaluate(async()=>{
     const ok=await window.__holidaySync();
     return {ok,state:window.__mpCloud.state,error:window.__mpCloud.lastErr,conflicts:window.__mpCloud.conflicts.map(row=>row.id)};
    });
    assert.equal(result.ok,true,JSON.stringify(result)+errors.join('\n'));
    assert.equal(await page.evaluate(()=>window.__holidaySync()),true,errors.join('\n'));
    assert.equal(await sql(undefined,"select count(*) from public.items where data->>'title'='Контроль офлайн B'"),'1');
   }else{pending={context,page};continue}
  }
  await context.close();
 }
 await sql(undefined,'delete from public.members where household_id='+quote(household)+' and user_id='+quote(c));
 await pending.context.setOffline(false);
 assert.equal(await pending.page.evaluate(()=>window.__holidaySync()),false);
 assert.equal(await sql(undefined,"select count(*) from public.items where data->>'title'='Контроль відмови C'"),'0');
 await pending.context.close();
 const clean=await bridgeContext(),restored=await clean.newPage();
 await restored.goto(base+'#gifts');
 await restored.evaluate(args=>window.__holidaySnapshot(...args),[c,null,await snap(c)]);
 await restored.evaluate(()=>window.__holidayBackup());
 const restore=restored.locator('[data-form=daily-restore]');
 await restore.locator('[name=file]').setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:archive});
 await restore.locator('[name=password]').fill(password);
 await restore.locator('button').click();
 await restored.locator('#toast.show').getByText('Копія іншого профілю або несумісної версії').waitFor();
 assert.deepEqual((await restored.evaluate(()=>window.__holidayViews())).agenda,[]);
 await clean.close();
}finally{await browser.close()}
console.log('Chromium A–E PostgreSQL snapshot and RPC bridge: holiday, one reminder, exports, offline replay and revoked write');
assert.deepEqual(await snap(c),[]);
await assert.rejects(sync(c,change('events','offline',event,false)));
assert.equal(await row('events:offline'),'');
console.log('6.3 PostgreSQL 16: unchanged migration, trigger-specific denial, positive control, concurrent series flag, A–E and revoked writes');
