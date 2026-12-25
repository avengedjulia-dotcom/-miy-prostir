import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

export async function verifyWrappedProfiles({house,actors,snapshot,sync,read,changeTitle,makePrivate,revoke}){
 const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
 assert.ok(['127.0.0.1','localhost'].includes(base.hostname));
 const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
 window.wrappedFixture=(actor,house,records,load=false)=>{
  Cloud.user={id:actor};Cloud.hh={id:house};CFG.financeLedger=true;
  Cloud.switchStore(Cloud.profileKey(actor,house));
  if(!load)Cloud.merge(records);
  Cloud.sb={rpc:(name,args)=>window.wrappedTransport(actor,name,args)};render();
 };
 window.wrappedSync=()=>Cloud.sync();
 window.wrappedProjection=scope=>wrappedReport(wrapped.period('month','2028-02-29'),scope,today());
 window.wrappedPublic=()=>{ACT.settings();ACT.export();};
 window.wrappedIcs=()=>ACT.ics();
 window.wrappedBackup=()=>ACT['daily-backup']();
 window.wrappedDecode=Daily.decodeBackup;
 window.wrappedStore=()=>Cloud.storeLocal();
 offl();route();`);
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 const open=async actor=>{
  const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:true,timezoneId:'Europe/Kyiv'});
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==base.origin)return route.abort();
   if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
   if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
   return route.continue();
  });
  const page=await context.newPage();
  await page.clock.setFixedTime(new Date('2028-03-01T11:00:00Z'));
  await page.exposeFunction('wrappedTransport',(actor,name,args)=>({data:name==='mp_finance_snapshot'?snapshot(actor):sync(actor,...args.p_changes)}));
  const hydrate=(actor,load=false)=>page.evaluate(({actor,house,rows,load})=>window.wrappedFixture(actor,house,rows,load),
   {actor,house,rows:load?[]:snapshot(actor)?.rows||[],load});
  await page.goto(new URL('#stats',base).href);
  await hydrate(actor);
  return {context,page,hydrate};
 };
 const projection=(page,scope)=>page.evaluate(scope=>window.wrappedProjection(scope),scope);
 const sectionIds=report=>Object.fromEntries(Object.entries(report.sections).map(([key,group])=>[key,group.rows.map(row=>row.id)]));
 const display=page=>page.locator('#app').innerText();
 const refresh=page=>page.evaluate(()=>window.wrappedSync());
 const download=async(page,action)=>{
  const [file]=await Promise.all([page.waitForEvent('download'),action()]);
  return readFile(await file.path(),'utf8');
 };
 try{
  const clients=[];
  for(const actor of actors)clients.push(await open(actor));
  const initial=read();
  for(const [index,{page}] of clients.entries()){
   const balances=()=>page.evaluate(()=>window.__mpFin.S.finAccounts.map(row=>[row.id,window.__mpFin.accBal(row)]));
   const family=await projection(page,'family'),personal=await projection(page,'personal');
   assert.deepEqual(sectionIds(family),index<3?{
    tasks:['wrapped-task'],books:[],trips:['wrapped-trip'],events:['wrapped-event'],memories:['wrapped-memory','wrapped-trip:photo-note']
   }:{tasks:[],books:[],trips:[],events:[],memories:[]});
   assert.deepEqual(sectionIds(personal),{
    tasks:index===0?['wrapped-a-task']:index===1?['wrapped-b-task']:[],
    books:index===0?['wrapped-book']:[],trips:[],events:[],memories:[]
   });
   assert.deepEqual(family.finance,index<3?[
    {currency:'UAH',income:1200n,expense:250n,net:950n,ids:['wrapped-expense','wrapped-income']}
   ]:[]);
   assert.deepEqual(personal.finance,index===0?[
    {currency:'UAH',income:0n,expense:165n,net:-165n,ids:['wrapped-neutral','wrapped-secret-expense']}
   ]:[]);
   const screen=await display(page);
   assert.equal(screen.includes('ЛИШЕ ПРОФІЛЬ A'),index===0);
   assert.equal(screen.includes('ЛИШЕ ПРОФІЛЬ B'),index===1);
   assert.doesNotMatch(screen,/ЗАХИЩЕНИЙ РАХУНОК|ОСОБИСТИЙ ВІДГУК/);
   assert.equal(await page.evaluate(()=>window.wrappedSync()),index<3);
   const beforeExports=await balances();
   const [json,ics]=await (async()=>{
    await page.evaluate(()=>window.wrappedPublic());
    const json=await download(page,()=>page.locator('#expOut [data-act=dl]').click());
    await page.keyboard.press('Escape');
    return [json,await download(page,()=>page.evaluate(()=>window.wrappedIcs()))];
   })();
   assert.equal(json.includes('Звичайна контрольна подія'),index<3);
   assert.equal(ics.includes('Звичайна контрольна подія'),index<3);
   assert.doesNotMatch(json+ics,/data-wrapped|unknownFinance|ЛИШЕ ПРОФІЛЬ|ЗАХИЩЕНИЙ РАХУНОК/);
   await page.evaluate(()=>window.wrappedBackup());
   const password='synthetic-wrapped-backup',form=page.locator('[data-form=daily-backup]');
   await form.locator('[name=password]').fill(password);
   const encrypted=await download(page,()=>form.locator('button.pri').click());
   const decoded=await page.evaluate(({encrypted,password})=>window.wrappedDecode(encrypted,password),{encrypted,password});
   assert.doesNotMatch(JSON.stringify(decoded),/unknownFinance|data-wrapped|familyWrapped/);
   assert.equal(decoded.state.tasks.some(row=>row.id==='wrapped-a-task'),index===0);
   assert.equal(decoded.state.tasks.some(row=>row.id==='wrapped-b-task'),index===1);
   assert.deepEqual(await balances(),beforeExports);
   await page.keyboard.press('Escape');
  }
  assert.deepEqual(read(),initial);
  const [A,B,C]=clients;
  changeTitle();
  const updated=read();
  await refresh(B.page);
  assert.match(await display(B.page),/Оновлена спільна робота/);
  assert.deepEqual(read(),updated);
  makePrivate();
  const narrowed=read();
  for(const {page} of [A,B,C])await refresh(page);
  assert.deepEqual((await projection(B.page,'family')).sections.tasks.rows,[]);
  assert.deepEqual((await projection(C.page,'family')).sections.tasks.rows,[]);
  assert.deepEqual((await projection(A.page,'personal')).sections.tasks.rows.map(row=>row.id),['wrapped-a-task','wrapped-task']);
  assert.deepEqual(read(),narrowed);
  await A.page.evaluate(()=>window.wrappedStore());
  await B.page.evaluate(()=>window.wrappedStore());
  await A.context.setOffline(true);
  await A.hydrate(actors[1]);
  let switched=await display(A.page);
  assert.doesNotMatch(switched,/ЛИШЕ ПРОФІЛЬ A|Оновлена спільна робота/);
  assert.match(switched,/ЛИШЕ ПРОФІЛЬ B/);
  await A.page.evaluate(()=>window.wrappedStore());
  await A.context.setOffline(false);
  await A.page.reload();
  await A.hydrate(actors[0],true);
  switched=await display(A.page);
  assert.match(switched,/ЛИШЕ ПРОФІЛЬ A/);
  assert.doesNotMatch(switched,/ЛИШЕ ПРОФІЛЬ B/);
  revoke();
  assert.equal(await refresh(B.page),false);
  assert.equal(await B.page.locator('[data-wrapped-unavailable]').count(),1);
  assert.equal(await B.page.locator('[data-wrapped-group]').count(),0);
  await B.page.reload();
  await B.hydrate(actors[1],true);
  assert.equal(await B.page.locator('[data-wrapped-unavailable]').count(),1);
  assert.deepEqual(read(),narrowed);
  for(const {context} of clients)await context.close();
  console.log('Stage 8.3 Chromium + PostgreSQL: exact A–D IDs and amounts, sync, revoke, profile switch, unchanged rows and exports');
 }finally{await browser.close()}
}
