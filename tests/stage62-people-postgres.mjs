import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {promisify} from 'node:util';
import {chromium} from 'playwright-core';

const exec=promisify(execFile),db=process.env.MP_WISH_DB;
assert.ok(db,'Run with wishlist-stage61-postgres.sh and MP_WISH_BROWSER_TEST');
const house='20000000-0000-4000-8000-000000000001';
const [a,b,c,d]=Array.from({length:4},(_,i)=>'10000000-0000-4000-8000-00000000000'+(i+1));
const quote=value=>"'"+String(value).replaceAll("'","''")+"'";
async function sql(actor,statement){
 const prefix=actor===undefined?'':actor?'set role authenticated; select set_config(\'request.jwt.claim.sub\','+quote(actor)+',false); ':'set role anon; ';
 const r=await exec('docker',['exec',db,'psql','-XqAt','-U','postgres','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-c',prefix+statement]);
 return (actor?r.stdout.split('\n').slice(1).join('\n'):r.stdout).trim();
}
const change=(kind,id,data,privateRow=true,expected)=>({id:kind+':'+id,kind,data:{id,...data},private:privateRow,deleted:false,expected});
const sync=(actor,...rows)=>sql(actor,'select public.mp_sync_items('+quote(house)+','+quote(JSON.stringify(rows))+')');
const state=async()=>JSON.parse(await sql(undefined,`select jsonb_build_object('items',(select jsonb_agg(to_jsonb(i) order by id) from public.items i),
 'links',(select jsonb_agg(to_jsonb(l) order by id) from public.mp_wish_links l),
 'bookings',(select jsonb_agg(to_jsonb(b) order by id) from public.mp_wish_reservations b))`));
const snapshot=async actor=>JSON.parse(await sql(actor,'select public.mp_finance_snapshot('+quote(house)+')->\'rows\'')||'[]');
const restricted=await sql(a,`select public.mp_wish_create('${house}','surprise','{"surprise":1}',array[]::text[],5,true,false,array['${c}']::uuid[])`);
assert.equal(typeof restricted,'string');
await sync(a,change('finGoals','old-linked-goal',{title:'Контрольна ціль 6.1',target:12500,family:false,wishId:'surprise'}),
 change('events','old-linked-event',{title:'Контрольна подія 6.1',date:'2099-12-20',type:'remind',listId:'surprise'}));
const before=await state();
await sql(undefined,await readFile('supabase-stage62-people-gifts.sql','utf8'));
assert.deepEqual(await state(),before);
const contact={title:'Тестова близька людина',personCard:{category:'friends',birthday:{day:29,month:2,year:null},interests:'Фіктивний інтерес',memberUid:''}};
await sync(a,change('homeItems','close',contact));
assert.equal((await snapshot(a)).find(row=>row.id==='homeItems:close').data.personCard.birthday.year,null);
for(const actor of [b,c,d])assert.ok(!(await snapshot(actor)).some(row=>row.id==='homeItems:close'));
for(const actor of [b,c,d,null]){
 await assert.rejects(sync(actor,change('wish','forbidden-'+(actor?.at(-1)||'anon'),{title:'Не дозволено',listId:'surprise',giftPersonId:'close'})));
}
assert.equal(await sql(undefined,"select count(*) from public.items where id like 'wish:forbidden-%'"),'0');
// Both members can write their own wishes in this public collection. The
// inaccessible contact is the only difference in the rejected requests.
const cardMarker='H12_PRIVATE_CONTACT_PAYLOAD';
await sync(a,
 change('wishLists','h12-collection',{name:'Контрольна сімейна колекція'},false),
 change('homeItems','h12-hidden',{...contact,title:cardMarker}),
 change('homeItems','h12-family',{...contact,title:'Доступна сімейна картка'},false));
const stored=async id=>JSON.parse(await sql(undefined,
 "select coalesce(jsonb_agg(to_jsonb(i)),'[]') from public.items i where household_id="+quote(house)+' and id='+quote(id)));
const rejectedLink=promise=>assert.rejects(promise,error=>{
 const lines=error.stderr?.split('\n')||[];
 assert.match(lines[0]||'',/^ERROR: {2}42501: Gift record unavailable$/);
 assert.match(error.stderr,/CONTEXT:.*public\.mp_people_gifts_validate\(\)/);
 assert.ok(!error.stderr.includes(cardMarker));
 return true;
});
for(const [actor,label] of [[b,'b'],[c,'c']]){
 const wishId='h12-wish-'+label,ownId='h12-own-'+label,historyId='h12-history-'+label;
 const wish={title:'Контрольне бажання',listId:'h12-collection',status:'got'};
 await sync(actor,change('homeItems',ownId,contact));
 const visible=await snapshot(actor);
 assert.equal(visible.find(row=>row.id==='wishLists:h12-collection')?.private,false);
 assert.equal(visible.find(row=>row.id==='homeItems:h12-family')?.private,false);
 assert.ok(!visible.some(row=>row.id==='homeItems:h12-hidden'));

 await rejectedLink(sync(actor,change('wish',wishId,{...wish,giftPersonId:'h12-hidden'})));
 assert.deepEqual(await stored('wish:'+wishId),[]);
 await sync(actor,change('wish',wishId,wish));
 const update={...wish,title:'Відредаговане бажання'};
 await sync(actor,change('wish',wishId,update,true,1));
 const unlinked=await stored('wish:'+wishId);
 assert.equal(unlinked.length,1);
 assert.equal(unlinked[0].revision,2);
 assert.equal(unlinked[0].data.giftPersonId,undefined);
 await rejectedLink(sync(actor,change('wish',wishId,{...update,giftPersonId:'h12-hidden'},true,2)));
 assert.deepEqual(await stored('wish:'+wishId),unlinked);
 await sync(actor,change('wish',wishId,{...update,giftPersonId:ownId},true,2));
 const ownLink=await stored('wish:'+wishId);
 assert.equal(ownLink[0].data.giftPersonId,ownId);
 assert.equal(ownLink[0].revision,3);
 await rejectedLink(sync(actor,change('wish',wishId,{...update,giftPersonId:'h12-hidden'},true,3)));
 assert.deepEqual(await stored('wish:'+wishId),ownLink);
 await sync(actor,change('wish',wishId,{...update,giftPersonId:'h12-family'},true,3));
 const familyLink=await stored('wish:'+wishId);
 assert.equal(familyLink[0].data.giftPersonId,'h12-family');
 assert.equal(familyLink[0].revision,4);
 await sync(actor,change('wish',wishId,update,true,4));
 const removed=await stored('wish:'+wishId);
 assert.equal(removed.length,1);
 assert.equal(removed[0].revision,5);
 assert.equal(removed[0].data.giftPersonId,undefined);

 const entry=personId=>({title:'Контрольна історія',giftHistory:{personId,wishId:'',date:'2024-02-29'}});
 await rejectedLink(sync(actor,change('homeItems',historyId,entry('h12-hidden'))));
 assert.deepEqual(await stored('homeItems:'+historyId),[]);
 await sync(actor,change('homeItems',historyId,entry(ownId)));
 const historyEdit={...entry(ownId),title:'Відредагована історія'};
 await sync(actor,change('homeItems',historyId,historyEdit,true,1));
 const allowed=await stored('homeItems:'+historyId);
 assert.equal(allowed.length,1);
 assert.equal(allowed[0].private,true);
 assert.equal(allowed[0].revision,2);
 assert.equal(allowed[0].data.giftHistory.personId,ownId);
 await rejectedLink(sync(actor,change('homeItems',historyId,entry('h12-hidden'),true,2)));
 assert.deepEqual(await stored('homeItems:'+historyId),allowed);
 await sync(actor,change('homeItems',historyId+'-family',entry('h12-family')));
 const familyHistory=await stored('homeItems:'+historyId+'-family');
 assert.equal(familyHistory.length,1);
 assert.equal(familyHistory[0].private,true);
 assert.equal(familyHistory[0].data.giftHistory.personId,'h12-family');
}
console.log('H12 PostgreSQL 16: allowed collection, exact gift trigger denial, independent row and revision verification, B/C controls');
const linked={title:'ЛИШЕ_ОРГАНІЗАТОР',listId:'surprise',giftPersonId:'close',secret:true,recipientUid:'',status:'got'};
await sync(a,change('wish','gift-close',linked));
assert.equal(await sql(a,`select public.mp_wish_create('${house}','surprise','{"gift-close":1}',array[]::text[],5,false,false,array[]::uuid[])`),'');
await assert.rejects(sync(a,change('homeItems','close',{...contact,personCard:{...contact.personCard,memberUid:b}},false,1)));
await sync(a,change('homeItems','close',{...contact,personCard:{...contact.personCard,memberUid:b}},false,1),
 change('wish','gift-close',{...linked,recipientUid:b},true,1));
for(const actor of [b,c]){
 const rows=await snapshot(actor);
 assert.ok(rows.some(row=>row.id==='homeItems:close'));
 assert.doesNotMatch(JSON.stringify(rows),/ЛИШЕ_ОРГАНІЗАТОР|wish:gift-close/);
}
assert.deepEqual(await snapshot(d),[]);
for(const actor of [b,c,d]){
 await assert.rejects(sync(actor,change('homeItems','close',{...contact,title:'Підміна'},false,2)));
 await assert.rejects(sync(actor,change('wish','gift-close',{...linked,recipientUid:b},true,2)));
}
assert.equal(await sql(a,`select public.mp_wish_create('${house}','surprise','{"gift-close":2}',array[]::text[],5,false,false,array[]::uuid[])`),'');
const token=await sql(a,`select public.mp_wish_create('${house}','surprise','{"gift-close":2}',array[]::text[],5,true,false,array['${c}']::uuid[])`);
assert.match(await sql(c,`select public.mp_wish_read('${token}')`),/ЛИШЕ_ОРГАНІЗАТОР/);
for(const actor of [b,d,null])assert.equal(await sql(actor,`select public.mp_wish_read('${token}')`),'');
const history={title:'ЛИШЕ_ОРГАНІЗАТОР',giftHistory:{personId:'close',wishId:'gift-close',date:'2024-02-29',amount:12500,currency:'UAH'}};
const op=change('homeItems','delivered-gift-close',history);
await assert.rejects(sync(b,op));
const results=await Promise.allSettled([sync(a,op),sync(a,op)]);
assert.ok(results.some(result=>result.status==='fulfilled'));
assert.equal(await sql(undefined,"select count(*) from public.items where id='homeItems:delivered-gift-close'"),'1');
for(const actor of [b,c,d])assert.doesNotMatch(JSON.stringify(await snapshot(actor)),/delivered-gift-close|ЛИШЕ_ОРГАНІЗАТОР/);
await sync(a,change('homeItems','separate-history',{title:'Раніше вручено',giftHistory:{personId:'close',wishId:'',date:''}}));
const archivable={...contact,personCard:{...contact.personCard,memberUid:b},archived:true};
await sync(a,change('homeItems','close',archivable,false,2));
await assert.rejects(sync(a,change('homeItems','close',contact,true,2)));
await assert.rejects(sync(b,change('wish','on-archive',{title:'Підміна',listId:'browser',giftPersonId:'close'})));
const after=await state();
assert.deepEqual(after.bookings,before.bookings);
assert.ok(before.links.every(link=>after.links.some(next=>JSON.stringify(next)===JSON.stringify(link))));
assert.deepEqual(after.items.filter(item=>item.kind==='finTx'),before.items.filter(item=>item.kind==='finTx'));
assert.ok(after.items.some(item=>item.id==='wish:gift-close'&&item.revision===2));
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18978/';
const document=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
 window.__acceptPeopleSnapshot=(user,house,rows)=>{
  Cloud.user=user?{id:user}:null;Cloud.hh=user&&house?{id:house}:null;
  Cloud.profile=user?(house?'fixture-family:'+user:'fixture-account:'+user):null;
  Cloud.members=house?['10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002',
   '10000000-0000-4000-8000-000000000003'].map((user_id,index)=>({user_id,name:'Тестовий профіль '+index})):[];
  window.__peopleBackup=()=>ACT['daily-backup']();
  Cloud.snap={};S=house?{...blank(),people:[],wishLists:[]}:blank();Cloud.merge(rows);
  Cloud.sb={rpc:(name,parameters)=>window.__peopleTransport(name,parameters)};
  window.__mpCloud=Cloud;CFG.financeLedger=true;
  window.__peopleSync=()=>Cloud.sync();
  render();
 };
 window.__peopleProjections=()=>({
  widgets:Object.values(WR).map(view=>view()),search:recordsFor('gifts'),wish:recordsFor('wish'),
  finance:recordsFor('fin'),shopping:recordsFor('shop'),reminders:dailyReminders(),ics:buildIcs(),
  family:V.family(),storage:V.storage(),export:publicBackupData()
 });
 offl();route();
`);
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
async function bridgeContext(){
 const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
 await context.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin!==new URL(base).origin)return route.abort();
  if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:document});
  if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
  return route.continue();
 });
 return context;
}
try{
 let archive,offlineClient;
 const password='synthetic-revoked-profile-62';
 for(const actor of [a,b,c,d,null]){
  const context=await bridgeContext();
  const page=await context.newPage();
  const transportErrors=[];
  await page.exposeFunction('__peopleTransport',async(name,parameters)=>{
   try{
    if(name==='mp_finance_snapshot')return {data:JSON.parse(await sql(actor,
     'select public.mp_finance_snapshot('+quote(parameters.p_household)+')')||'null')};
    assert.equal(name,'mp_sync_items');
    const data=await sql(actor,"select coalesce(jsonb_agg(to_jsonb(result)),'[]') from public.mp_sync_items("+
     quote(parameters.p_household)+','+quote(JSON.stringify(parameters.p_changes))+') result');
    return {data:JSON.parse(data)};
   }catch(error){const message=error.stderr||error.message;transportErrors.push(message);return {error:{message}}}
  });
  await page.goto(base+'#gifts');
  await page.evaluate(args=>window.__acceptPeopleSnapshot(...args),[actor,house,actor?await snapshot(actor):[]]);
  if(actor===a){
   await context.setOffline(true);
   await page.getByRole('button',{name:'Додати людину',exact:true}).click();
   await page.locator('[data-form=people-save] [name=title]').fill('Офлайн-синхронізація A');
   await page.locator('[data-form=people-save] button.pri').click();
   await page.getByRole('heading',{name:'Офлайн-синхронізація A'}).waitFor();
   assert.equal(await page.evaluate(()=>window.__peopleSync()),false);
   await context.setOffline(false);
   assert.equal(await page.evaluate(()=>window.__peopleSync()),true,transportErrors.join('\n'));
   assert.equal(await page.evaluate(()=>window.__peopleSync()),true,transportErrors.join('\n'));
   assert.equal(await sql(undefined,"select count(*) from public.items where data->>'title'='Офлайн-синхронізація A'"),'1');
   await page.getByRole('button',{name:'Усі картки',exact:true}).click();
  }
  const output=await page.evaluate(()=>window.__peopleProjections());
  if(actor!==a)assert.doesNotMatch(JSON.stringify(output),/ЛИШЕ_ОРГАНІЗАТОР|delivered-gift-close/);
  assert.doesNotMatch(JSON.stringify(output.export),/Тестова близька людина|ЛИШЕ_ОРГАНІЗАТОР|giftPersonId/);
  if(actor===a||actor===b||actor===c){
   await page.getByRole('button',{name:'Архів',exact:true}).click();
   await page.getByRole('button',{name:'Відкрити',exact:true}).click();
   await page.getByRole('heading',{name:'Тестова близька людина'}).waitFor();
   if(actor===a){
    assert.match(await page.locator('#app').innerText(),/ЛИШЕ_ОРГАНІЗАТОР/);
    await page.getByRole('button',{name:'Пов’язати з учасником родини',exact:true}).click();
    assert.equal(await page.locator('#mb [name=memberUid]').inputValue(),b);
    await page.keyboard.press('Escape');
   }
   else assert.doesNotMatch(await page.locator('#app').innerText(),/ЛИШЕ_ОРГАНІЗАТОР/);
  }else assert.equal(await page.getByRole('heading',{name:'Тестова близька людина'}).count(),0);
  if(actor===c){
   await page.evaluate(()=>window.__peopleBackup());
   await page.locator('[data-form=daily-backup] [name=password]').fill(password);
   const [file]=await Promise.all([page.waitForEvent('download'),page.locator('[data-form=daily-backup] button').click()]);
   archive=await readFile(await file.path());
   await page.keyboard.press('Escape');
   await page.getByRole('button',{name:'Усі картки',exact:true}).click();
   await page.getByRole('button',{name:'Активні картки',exact:true}).click();
   await context.setOffline(true);
   await page.getByRole('button',{name:'Додати людину',exact:true}).click();
   await page.locator('[data-form=people-save] [name=title]').fill('Відкликаний офлайн-запис C');
   await page.locator('[data-form=people-save] button.pri').click();
   await page.getByRole('heading',{name:'Відкликаний офлайн-запис C'}).waitFor();
   offlineClient={context,page};
  }else await context.close();
 }
 await sql(undefined,`delete from public.members where household_id='${house}' and user_id='${c}'`);
 await offlineClient.context.setOffline(false);
 assert.equal(await offlineClient.page.evaluate(()=>window.__peopleSync()),false);
 assert.equal(await sql(undefined,"select count(*) from public.items where data->>'title'='Відкликаний офлайн-запис C'"),'0');
 await offlineClient.context.close();
 const clean=await bridgeContext(),restored=await clean.newPage();
 await restored.goto(base+'#gifts');
 await restored.evaluate(args=>window.__acceptPeopleSnapshot(...args),[c,null,await snapshot(c)]);
 await restored.evaluate(()=>window.__peopleBackup());
 const form=restored.locator('[data-form=daily-restore]');
 await form.locator('[name=file]').setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:archive});
 await form.locator('[name=password]').fill(password);
 await form.locator('button').click();
 await restored.locator('#toast.show').getByText('Копія іншого профілю або несумісної версії').waitFor();
 assert.equal(await restored.getByRole('heading',{name:'Тестова близька людина'}).count(),0);
 await clean.close();
}finally{await browser.close()}
console.log('Chromium projections and revoked profile restore from genuine A–E PostgreSQL snapshots; local snapshot bridge only');
assert.deepEqual(await snapshot(c),[]);
await assert.rejects(sync(c,change('homeItems','offline-contact',contact)));
assert.equal(await sql(c,`select public.mp_wish_read('${token}')`),'');
console.log('PostgreSQL 16: migration, A–E snapshots, contact and secret link authorization, exact delivery count, archive, stale revision and revoked writes');
