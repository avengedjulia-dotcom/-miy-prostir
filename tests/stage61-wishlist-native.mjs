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
 await page.goto(base+'#wish');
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
try{
 const [organizer,recipient,other,outsider,anonymous]=await Promise.all([session(a,{width:390,height:844}),session(b),session(c),session(d),session(null)]);
 assert.match(recipient.rows.find(row=>row.id==='wish:book').data.photo,/^data:image\/png;base64,/);
 for(const actor of [a,c,d,null])assert.equal(await sql(actor,"select data->>'photo' from public.items where id='wish:book'"),'');
 assert.ok(!JSON.stringify(recipient.rows).includes('SYNTHETIC SECRET MARKER'));
 assert.deepEqual(outsider.rows,[]);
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
 await recipient.page.locator('#mb p').filter({hasText:'Колекція для перевірки'}).getByRole('button',{name:'Відкликати посилання'}).click();await recipient.page.locator('#askYes').click();
 await recipient.page.locator('#mb').getByText(/Відкликано/).waitFor();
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
 assert.ok(await organizer.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 console.log('Chromium + PostgreSQL 16: limited links, secret receipt denial, idempotent lost response, cancellation, rebooking, offline and revocation');
}finally{await browser.close()}
