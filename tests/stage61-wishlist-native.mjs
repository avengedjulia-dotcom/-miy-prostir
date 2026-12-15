import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const run=promisify(execFile);
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18978/';
const db=process.env.MP_WISH_DB;
const shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
assert.ok(db,'Run through wishlist-stage61-postgres.sh');
const house='20000000-0000-4000-8000-000000000001';
const users=[1,2,3,4].map(id=>'10000000-0000-4000-8000-00000000000'+id);
const [a,b,c,d]=users;
const literal=value=>value==null?'null':typeof value==='number'||typeof value==='boolean'?String(value):
 "'"+String(value).replaceAll("'","''")+"'";
async function sql(actor,query){
 const prefix=actor?'set role authenticated; select set_config(\'request.jwt.claim.sub\','+literal(actor)+',false); ':'set role anon; ';
 const {stdout}=await run('docker',['exec',db,'psql','-XqAt','-U','postgres','-v','ON_ERROR_STOP=1','-c',
  (actor===undefined?'':prefix)+query]);
 return (actor?stdout.split('\n').slice(1).join('\n'):stdout).trim();
}
const fields={mp_wish_create:['p_house','p_collection','p_selection','p_fields','p_days','p_restricted','p_bookable','p_organizers'],
 mp_wish_manage:['p_house','p_revoke'],mp_wish_read:['p_token'],mp_wish_book:['p_token','p_wish','p_operation'],
 mp_wish_my_bookings:['p_house','p_cancel']};
const argumentsFor=(key,value)=>key==='p_selection'?literal(JSON.stringify(value)):
 ['p_fields','p_organizers'].includes(key)?'array['+(value||[]).map(literal).join(',')+']::'+(key==='p_fields'?'text[]':'uuid[]'):
 literal(value);
const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
 Cloud.sb={rpc:(name,args)=>window.__wishNativeRpc(name,args)};
 window.__wishState=()=>JSON.stringify(S);
 if (new URLSearchParams(location.search).has('linked')) window.__wishLinked={
  action:(name,id)=>ACT[name](null,id),
  finance:()=>{
   const results={};
   for(const scope of ['all','family','personal']){
    const report=financeExportData({accounts:[],categories:[],kinds:['operations','accounts','funds','installments','schedule','analytics'],scope,currency:'UAH'});
    results[scope]=[JSON.stringify(report),financeCsv(report),financePrintReport(report)];
   }
   return results;
  },
  calendar:()=>buildIcs(),
  selectors:()=>[fundFields({},null),installmentFields({})],
  exportScreen:()=>{$('#app').innerHTML=exportScreen()},
  shopping:(screen)=>{CFG.smartShopping=true;U.smartShopping=screen;U.view='shop';render()}
 };
 window.__wishDerivatives=()=>({
  widgets:Object.fromEntries(Object.entries(WR).map(([key,view])=>[key,view()])),
  foreground:notifs(),reminders:dailyReminders(),export:publicBackupData(),
  storage:V.storage(),analytics:V.stats(),funds:fundFields({},null)
 });
 window.__wishForeground=async()=>{
  const sent=[];
  const permission=Object.getOwnPropertyDescriptor(Notification,'permission');
  const registration=navigator.serviceWorker.getRegistration;
  Object.defineProperty(Notification,'permission',{configurable:true,value:'granted'});
  navigator.serviceWorker.getRegistration=async()=>({showNotification:async(title,options)=>sent.push({title,...options})});
  try{
   await notifyForeground();
   await notifyForeground();
   return {sent,seen:lsGet('mp-notify-'+today(),[])};
  }finally{
   Object.defineProperty(Notification,'permission',permission);
   navigator.serviceWorker.getRegistration=registration;
  }
 };
 window.__wishProfile=(user,house,rows,members)=>{
  Cloud.user=user?{id:user}:null;Cloud.hh=user?{id:house}:null;Cloud.profile=user;Cloud.members=members;
  S=blank();Cloud.snap={};Cloud.merge(rows);Cloud.diff=()=>[];
  U.wl=user===members[1].user_id?'browser':'surprise';render();
 };
 offl();route();
`);
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
const members=users.slice(0,3).map((user_id,index)=>({user_id,name:['Організатор','Отримувач','Учасник'][index]}));
const requests=[];
let lost=true;
async function session(actor,viewport={width:1300,height:850}){
 const context=await browser.newContext({viewport});
 await context.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin!==new URL(base).origin)return route.abort();
  if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
  return route.continue();
 });
 const page=await context.newPage();
 page.setDefaultTimeout(10000);
 await page.exposeFunction('__wishNativeRpc',async(name,args)=>{
  assert.ok(fields[name]);
  const data=await sql(actor,'select public.'+name+'('+fields[name].map(key=>argumentsFor(key,args[key])).join(',')+')');
  requests.push({actor,name,operation:args.p_operation});
  if(name==='mp_wish_book'&&actor===a&&lost){lost=false;return {error:{code:'transport'}}}
  return {data:data?(name==='mp_wish_create'||name==='mp_wish_book'?data:JSON.parse(data)):null};
 });
 const refresh=async()=>{
  const rows=actor?JSON.parse(await sql(actor,'select public.mp_finance_snapshot('+literal(house)+')->\'rows\'')||'[]'):[];
  await page.evaluate(args=>window.__wishProfile(...args),[actor,house,rows,members]);
  return rows;
 };
 await page.goto(base+(process.env.MP_WISH_LINKED_TEST==='1'?'?linked':'')+'#wish');
 const rows=await refresh();
 return {context,page,rows,refresh};
}
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const status=page=>page.getByRole('status').filter({hasText:'Посилання більше не діє'});
async function share(owner,item,organizer,restricted=true){
 const page=owner.page;
 await button(page,'Поділитися').click();
 await page.locator('[name="item"][value="'+item+'"]').check();
 await page.locator('[name="field"][value="cat"]').check();
 await page.locator('[name="mode"]').selectOption(restricted?'restricted':'public');
 if(restricted){
  await page.locator('[name="book"]').check();
  await page.locator('[name="organizer"][value="'+organizer+'"]').check();
 }
 await button(page,'Переглянути').click();
 assert.equal(await page.locator('#mb').getByText('Private note').count(),0);
 await button(page,'Створити посилання').click();
 const field=page.getByLabel('Посилання',{exact:true});
 await field.waitFor();
 const url=await field.inputValue();
 assert.match(new URL(url).hash,/^#wish-live-[0-9a-f]{64}$/);
 await page.keyboard.press('Escape');
 return url;
}
const count=async()=>Number(await sql(undefined,"select count(*) from public.mp_wish_reservations where wish_id='book' and cancelled_at is null"));
async function accountBrowser(){
 const api='https://wishlist-fixture.invalid';
 const context=await browser.newContext({serviceWorkers:'block'});
 const snapshot=actor=>sql(actor,'select public.mp_finance_snapshot('+literal(house)+')');
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin===new URL(base).origin){
   if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',
    body:'window.MP_CONFIG='+JSON.stringify({supabaseUrl:api,supabaseAnonKey:'synthetic',financeLedger:true})});
   return route.continue();
  }
  if(url.origin!==api)return route.abort();
  const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'};
  const fulfill=(json,status=200)=>route.fulfill({json,status,headers});
  if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
  if(url.pathname.endsWith('/token')){
   const email=req.postDataJSON().email;
   const id=email==='c@example.test'?c:b;
   const user={id,email,aud:'authenticated',role:'authenticated',user_metadata:{}};
   const jwt=[{alg:'HS256'},{sub:id,exp:Math.floor(Date.now()/1000)+3600}].map(x=>
    Buffer.from(JSON.stringify(x)).toString('base64url')).concat('fixture').join('.');
   return fulfill({access_token:jwt,refresh_token:'fixture-only',expires_in:3600,token_type:'bearer',user});
  }
  if(url.pathname.endsWith('/logout'))return route.fulfill({status:204,headers});
  const bearer=req.headers().authorization?.split('.')[1];
  const actor=bearer?JSON.parse(Buffer.from(bearer,'base64url')).sub:null;
  if(url.pathname.endsWith('/members')){
   const rows=actor?await snapshot(actor):'';
   return fulfill(rows?[{household_id:house,user_id:actor,name:'Тестовий учасник',
    households:{name:'Синтетична сім’я'},role:'member'}]:[]);
  }
  const name=url.pathname.split('/').at(-1);
  if(name==='mp_finance_snapshot')return fulfill(JSON.parse(await snapshot(actor)||'null'));
  if(name==='mp_wish_read'){
   const reply=await sql(actor,'select public.mp_wish_read('+literal(req.postDataJSON().p_token)+')');
   return fulfill(JSON.parse(reply||'null'));
  }
  return fulfill({message:'Unexpected local fixture endpoint'},400);
 });
 if(context.routeWebSocket)await context.routeWebSocket(api.replace('https:','wss:')+'/**',()=>{});
 const page=await context.newPage();
 page.setDefaultTimeout(10000);
 const login=async(who,hasFamily=true)=>{
  await page.locator('#syncBtn').click();
  await page.locator('#mb [name=email]').fill(who+'@example.test');
  await page.locator('#mb [name=password]').fill('synthetic-password');
  await page.locator('#mb form[data-form=signin] button[type=submit], #mb form[data-form=signin] button.pri').click();
  await page.waitForFunction(([user,family])=>window.__mpUid===user&&!!window.__mpHH===family,[who==='c'?c:b,hasFamily]);
 };
 await page.goto(base+'#today');
 const backupPanel=async()=>{
  await page.locator('[data-act=settings]:visible').first().click();
  await page.locator('#mb [data-act="daily-backup"]').click();
 };
 return {context,page,login,backupPanel};
}
if(process.env.MP_WISH_LINKED_TEST==='1'){
 try{
  const {checkLinkedWishlist}=await import('./stage61-wishlist-linked.mjs');
  await checkLinkedWishlist({sql,literal,house,a,b,c,d,session,share,base});
 }finally{await browser.close()}
}else try{
 const [organizer,recipient,other,outsider,anonymous]=await Promise.all([session(a,{width:390,height:844}),session(b),session(c),session(d),session(null)]);
 assert.match(recipient.rows.find(row=>row.id==='wish:book').data.photo,/^data:image\/png;base64,/);
 for(const actor of [a,c,d,null])assert.equal(await sql(actor,"select data->>'photo' from public.items where id='wish:book'"),'');
 assert.ok(!JSON.stringify(recipient.rows).includes('SYNTHETIC SECRET MARKER'));
 assert.deepEqual(outsider.rows,[]);
 const linked=[
  ['events',{title:'SECRET_EVENT_61',date:new Date().toISOString().slice(0,10),type:'birthday',listId:'surprise'}],
  ['finGoals',{title:'SECRET_GOAL_61',target:128500,wishId:'surprise',family:false}],
  ['shop',{name:'SECRET_PURCHASE_61',list:'all'}],
  ['hist',{title:'SECRET_HISTORY_61',wishId:'surprise'}],
  ['trashItems',{kind:'wish',item:{id:'private-trash',title:'SECRET_TRASH_61'}}],
  ['archiveItems',{kind:'wish',item:{id:'private-archive',title:'SECRET_ARCHIVE_61'}}]
 ];
 const fixtures=linked.map(([kind,row])=>({kind,id:kind+':private-linked',private:true,deleted:false,
  data:{id:'private-linked',...row}}));
 await sql(a,'select public.mp_sync_items('+literal(house)+','+literal(JSON.stringify(fixtures))+')');
 const ownReminder={kind:'tasks',id:'tasks:b-reminder',private:true,deleted:false,
  data:{id:'b-reminder',title:'Власна тестова справа',due:'2001-01-01',done:false}};
 await sql(b,'select public.mp_sync_items('+literal(house)+','+literal(JSON.stringify([ownReminder]))+')');
 const organizerRows=await organizer.refresh();
 for(const row of fixtures)assert.ok(organizerRows.some(item=>item.id===row.id));
 for(const actor of [b,c,d]){
  const ids=fixtures.map(row=>literal(row.id)).join(',');
  assert.equal(await sql(actor,'select count(*) from public.items where id in ('+ids+')'),'0');
 }
 const organizerExport=await organizer.page.evaluate(()=>window.__wishDerivatives().export);
 assert.doesNotMatch(JSON.stringify(organizerExport),/SECRET_[A-Z]+_61|SYNTHETIC SECRET MARKER/);
 const secretUrl=await share(organizer,'surprise',c);
 await recipient.page.goto(secretUrl);
 await status(recipient.page).waitFor();
 await other.page.goto(secretUrl);
 await other.page.getByRole('heading',{name:'SYNTHETIC SECRET MARKER'}).waitFor();
 await other.page.evaluate(([user,house,members])=>window.__wishProfile(user,house,[],members),[b,house,members]);
 assert.equal(await other.page.getByRole('heading',{name:'SYNTHETIC SECRET MARKER'}).count(),0);
 // The tab switched identity locally, while the bridge still authenticates C.
 // The same test exercises B's genuine SQL denial in a separate context above.

 await anonymous.page.goto(secretUrl);
 await status(anonymous.page).waitFor();
 await recipient.page.goto(base+'#wish');
 await recipient.page.keyboard.press("Escape");
 await recipient.refresh();
 const url=await share(recipient,'book',a);
 await organizer.page.goto(url);
 await organizer.page.getByRole('heading',{name:'Синтетична книжка'}).waitFor();
 await outsider.page.goto(url);
 await status(outsider.page).waitFor();
 const book=()=>button(organizer.page,'Забронювати подарунок');
 const confirm=()=>organizer.page.locator('#askYes').click();
 await book().click();await confirm();
 await organizer.page.getByText('Не вдалося підтвердити бронювання.',{exact:true}).waitFor();
 assert.equal(await count(),1);
 await book().click();await confirm();
 await organizer.page.getByText('Бронювання підтверджено',{exact:true}).waitFor();
 assert.equal(await count(),1);
 const writes=requests.filter(entry=>entry.name==='mp_wish_book');
 assert.equal(writes.length,2);
 assert.equal(writes[0].operation,writes[1].operation);
 if(shots)await organizer.page.screenshot({path:shots+'/mobile-wishlist-sql.png'});
 const snapshot=await recipient.refresh();
 assert.ok(snapshot.some(row=>row.id==='wish:book'&&row.data.status==='idea'));
 assert.ok(!JSON.stringify(snapshot).includes(writes[0].operation));
 const reservation=await sql(undefined,"select id from public.mp_wish_reservations where wish_id='book' and cancelled_at is null");
 assert.equal(await sql(b,'select public.mp_wish_my_bookings('+literal(house)+','+literal(reservation)+')'),'[]');
 assert.equal(await count(),1);
 const derived=await recipient.page.evaluate(()=>window.__wishDerivatives());
 assert.doesNotMatch(JSON.stringify(derived),/SECRET_[A-Z]+_61|SYNTHETIC SECRET MARKER/);
 assert.ok(!JSON.stringify(derived).includes(reservation));
 assert.ok(Object.keys(derived.widgets).length>10);
 assert.ok(derived.export.wish.every(row=>row.id!=='surprise'));
 assert.match(derived.funds,/Синтетична книжка/);
 assert.ok(!derived.funds.includes('value="surprise"'));
 assert.ok(snapshot.some(row=>row.id===ownReminder.id));
 assert.ok(fixtures.every(row=>!snapshot.some(item=>item.id===row.id)));
 assert.match(JSON.stringify(derived.foreground),/Власна тестова справа/);
 const foreground=await recipient.page.evaluate(()=>window.__wishForeground());
 assert.deepEqual(foreground.sent,[{title:'Мій простір',body:'Відкрийте застосунок, щоб побачити нагадування.',tag:'mp-daily'}]);
 assert.doesNotMatch(JSON.stringify(foreground),/SECRET_[A-Z]+_61|SYNTHETIC SECRET MARKER/);

 const local=await recipient.page.evaluate(()=>window.__wishState());
 assert.ok(!local.includes('SYNTHETIC SECRET MARKER')&&!local.includes(reservation));
 for(const route of ['today','family','calendar','fin','shop','wish']){
  await recipient.page.goto(base+'#'+route);
  assert.ok(!(await recipient.page.locator('body').innerText()).includes('SYNTHETIC SECRET MARKER'));
 }
 await recipient.page.locator('#q').fill('SYNTHETIC SECRET MARKER');
 await recipient.page.getByText('Нічого не знайдено',{exact:true}).waitFor();
 await recipient.page.keyboard.press('Escape');
 await recipient.page.locator('#bellBtn').click();
 assert.ok(!(await recipient.page.locator('#mb').innerText()).includes('SYNTHETIC SECRET MARKER'));
 await recipient.page.keyboard.press('Escape');
 if(shots)await recipient.page.screenshot({path:shots+'/desktop-wishlist-sql.png'});
 await organizer.page.goto(base+'#wish');await organizer.refresh();
 await button(organizer.page,'Мої бронювання').click();
 await button(organizer.page,'Скасувати бронювання').click();await confirm();
 await organizer.page.getByText('Активних бронювань немає.',{exact:true}).waitFor();
 assert.equal(await count(),0);
 await organizer.page.locator('#toast.show').waitFor({state:'hidden'});
 await organizer.page.goto(url);await book().click();await confirm();
 await organizer.page.locator('#toast.show').getByText('Бронювання підтверджено',{exact:true}).waitFor();
 assert.equal(requests.filter(entry=>entry.name==='mp_wish_book').length,3);
 const beforeOffline=requests.length;
 await organizer.context.setOffline(true);
 await status(organizer.page).waitFor();
 assert.equal(requests.length,beforeOffline);
 assert.equal(await count(),1);
 await button(recipient.page,'Поділитися').click();
 await button(recipient.page,'Керування посиланнями').click();
 const revokeButton=recipient.page.locator('#mb p').filter({hasText:'Колекція для перевірки'})
  .getByRole('button',{name:'Відкликати посилання'});
 await revokeButton.click();await recipient.page.locator('#askYes').click();
 await revokeButton.waitFor({state:'hidden'});
 await organizer.context.setOffline(false);
 await button(organizer.page,'Перевірити доступ').click();
 await status(organizer.page).waitFor();
 assert.equal(await count(),1);
 assert.equal(await sql(a,'select public.mp_wish_book('+literal(new URL(url).hash.slice(11))+
  ",'book','30000000-0000-4000-8000-000000000041')"),'');
 await recipient.page.keyboard.press("Escape");
 await recipient.refresh();
 const publicUrl=await share(recipient,'book',a,false);
 await anonymous.page.goto(publicUrl);
 await anonymous.page.getByRole('heading',{name:'Синтетична книжка'}).waitFor();
 assert.equal(await button(anonymous.page,'Забронювати подарунок').count(),0);
 assert.ok(!(await anonymous.page.locator('body').innerText()).includes('Private note'));
 assert.ok(!(await sql(null,'select public.mp_wish_read('+literal(new URL(publicUrl).hash.slice(11))+')')).includes('data:image'));
 assert.equal(await anonymous.page.locator('#app img').count(),0);
 await sql(b,'select public.mp_sync_items('+literal(house)+','+literal(JSON.stringify([{
  id:'wish:later',kind:'wish',private:true,deleted:false,data:{id:'later',listId:'browser',title:'Пізніше бажання'}
 }]))+')');
 await button(anonymous.page,'Перевірити доступ').click();
 await anonymous.page.getByRole('heading',{name:'Синтетична книжка'}).waitFor();
 assert.equal(await anonymous.page.getByRole('heading',{name:'Пізніше бажання'}).count(),0);
 await sql(b,'select public.mp_sync_items('+literal(house)+','+literal(JSON.stringify([{
  id:'wish:book',kind:'wish',expected:1,private:true,deleted:false,
  data:{id:'book',listId:'browser',title:'Змінена книжка',status:'idea'}
 }]))+')');
 await button(anonymous.page,'Перевірити доступ').click();
 await anonymous.page.getByText('Немає доступних бажань.',{exact:true}).waitFor();
 await sql(undefined,"update public.mp_wish_links set expires_at=now()-interval '1 day' where token_hash=sha256(convert_to("+
  literal(new URL(publicUrl).hash.slice(11))+",'UTF8'))");
 await button(anonymous.page,'Перевірити доступ').click();
 await status(anonymous.page).waitFor();
 const switcher=await accountBrowser();
 await switcher.login('c');
 await switcher.page.goto(secretUrl);
 await switcher.page.getByRole('heading',{name:'SYNTHETIC SECRET MARKER'}).waitFor();
 await switcher.page.goto(base+'#today');
 await switcher.page.locator('#syncBtn').click();
 await switcher.page.locator('#mb [data-act=signout]').click();
 await switcher.page.locator('#askYes').click();
 await switcher.page.waitForFunction(()=>window.__mpUid==='');
 await switcher.login('b');
 await switcher.page.goBack();
 await status(switcher.page).waitFor();
 await switcher.page.reload();
 await status(switcher.page).waitFor();
 assert.ok(!(await switcher.page.locator('body').innerText()).includes('SYNTHETIC SECRET MARKER'));
 const cache=await switcher.page.evaluate(()=>Object.entries(localStorage));
 assert.ok(!cache.filter(([key])=>key.includes('10000000-0000-4000-8000-000000000002')).some(([,value])=>
  value.includes('SYNTHETIC SECRET MARKER')||value.includes('wish:surprise')));
 await switcher.context.close();
 const revokedProfile=await accountBrowser();
 await revokedProfile.login('c');
 const passphrase='synthetic-stage61-recovery-passphrase';
 await revokedProfile.backupPanel();
 await revokedProfile.page.locator('[data-form="daily-backup"] [name="password"]').fill(passphrase);
 const [file]=await Promise.all([revokedProfile.page.waitForEvent('download'),
  revokedProfile.page.locator('[data-form="daily-backup"] button').click()]);
 const archive=await readFile(await file.path());
 assert.ok(!archive.includes(Buffer.from('SYNTHETIC SECRET MARKER')));
 await revokedProfile.page.goto(secretUrl);
 await revokedProfile.page.getByRole('heading',{name:'SYNTHETIC SECRET MARKER'}).waitFor();
 await sql(undefined,"delete from public.members where household_id="+literal(house)+" and user_id="+literal(c));
 await revokedProfile.page.evaluate(()=>window.__mpCloud.boot());
 await status(revokedProfile.page).waitFor();
 assert.ok(!(await revokedProfile.page.locator('body').innerText()).includes('SYNTHETIC SECRET MARKER'));
 await revokedProfile.context.close();
 const recovery=await accountBrowser();
 await recovery.login('c',false);
 await recovery.backupPanel();
 await recovery.page.locator('[data-form="daily-restore"] [name="file"]').setInputFiles({
  name:'wishlist.json',mimeType:'application/json',buffer:archive});
 await recovery.page.locator('[data-form="daily-restore"] [name="password"]').fill(passphrase);
 await recovery.page.locator('[data-form="daily-restore"] button').click();
 await recovery.page.locator('#toast.show').getByText('Копія іншого профілю або несумісної версії').waitFor();
 await recovery.page.goto(secretUrl);
 await status(recovery.page).waitFor();
 assert.equal(await sql(c,'select public.mp_finance_snapshot('+literal(house)+')'),'');
 assert.equal(await sql(c,'select public.mp_wish_my_bookings('+literal(house)+','+literal(reservation)+')'),'[]');
 assert.equal(await count(),1);
 await recovery.context.close();
 assert.ok(await organizer.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 console.log('Chromium + PostgreSQL 16: limited links, secret receipt denial, idempotent lost response, cancellation, rebooking, offline and revocation');
}finally{await browser.close()}
