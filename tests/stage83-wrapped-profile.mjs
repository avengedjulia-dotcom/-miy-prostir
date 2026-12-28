import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

export async function verifyWrappedProfiles({house,actors,snapshot,sync,read,changeTitle,makePrivate,revoke}){
 const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
 assert.ok(['127.0.0.1','localhost'].includes(base.hostname));
 const followup=process.env.MP_WRAPPED_FOLLOWUP==='1';
 const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
 window.wrappedFixture=(actor,house,records,load=false)=>{
  Cloud.user={id:actor};Cloud.hh={id:house};CFG.financeLedger=true;window.__mpCloud=Cloud;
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
 window.wrappedSaved=()=>({key:Cloud.profile,data:localStorage.getItem(Cloud.profile)});
 window.wrappedKinds=()=>KINDS;
 offl();route();`);
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 const open=async actor=>{
  const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:true,timezoneId:'Europe/Kyiv'});
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==base.origin)return route.abort();
   if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
   if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
   return followup?route.fulfill({path:'.'+url.pathname}):route.continue();
  });
  const page=await context.newPage();
  await page.clock.setFixedTime(new Date('2028-03-01T11:00:00Z'));
  let requests=0;
  await page.exposeFunction('wrappedTransport',(actor,name,args)=>{
   requests++;
   return {data:name==='mp_finance_snapshot'?snapshot(actor):sync(actor,...args.p_changes)};
  });
  const hydrate=(actor,load=false)=>page.evaluate(({actor,house,rows,load})=>window.wrappedFixture(actor,house,rows,load),
   {actor,house,rows:load?[]:snapshot(actor)?.rows||[],load});
  await page.goto(new URL('#stats',base).href);
  await hydrate(actor);
  return {context,page,hydrate,requests:()=>requests};
 };
 const projection=(page,scope)=>page.evaluate(scope=>window.wrappedProjection(scope),scope);
 const sectionIds=report=>Object.fromEntries(Object.entries(report.sections).map(([key,group])=>[key,group.rows.map(row=>row.id)]));
 const display=page=>page.locator('#app').innerText();
 const refresh=page=>page.evaluate(()=>window.wrappedSync());
 const download=async(page,action)=>{
  const [file]=await Promise.all([page.waitForEvent('download'),action()]);
  return readFile(await file.path(),'utf8');
 };
 const allSections=['tasks','books','trips','events','memories'];
 const day='2028-02-29';
 const entry=(id,title,date=day)=>[id,date+' · '+title];
 const sharedRows={
  tasks:[entry('wrapped-task','Спільна робота')],books:[],trips:[entry('wrapped-trip','Спільна подорож')],
  events:[entry('wrapped-event','Звичайна контрольна подія')],
  memories:[entry('wrapped-memory','Спільний спогад'),entry('wrapped-trip:photo-note','Спогад у подорожі')]
 };
 const personalRows=index=>{
  const label=['A','B'][index],id='wrapped-'+String(label).toLowerCase();
  if(!label)return {};
  return {
   tasks:[entry(id+'-task','ЛИШЕ ПРОФІЛЬ '+label)],
   books:index===0?[entry('wrapped-a-private-book','Особиста книжка A'),entry('wrapped-book','Спільна книжка')]:
    [entry('wrapped-book','Спільна книжка','2028-02-28')],
   trips:[entry(id+'-trip','Приватний маршрут '+label)],events:[entry(id+'-event','Приватна подія '+label)],
   memories:[entry(id+'-memory','Приватний спогад '+label)]
  };
 };
 const compareDOM=async(page,scope,rows,finance,unknown=0)=>{
  const group=page.locator('[data-wrapped-group='+scope+']');
  for(const type of allSections){
   const panel=group.locator('[data-wrapped-section='+type+']');
   const expected=rows[type]||[];
   assert.deepEqual(await panel.locator('[data-wrapped-id]').evaluateAll(nodes=>nodes.map(node=>[node.dataset.wrappedId,node.textContent])),expected,scope+' '+type);
   assert.equal(await panel.locator('[data-wrapped-count]').textContent(),String(expected.length));
   assert.equal(Number((await panel.textContent()).match(/Без підтвердженої дати: (\d+)/)?.[1]||0),type==='tasks'?unknown:0);
  }
  const rowsFinance=await group.locator('[data-wrapped-currency]').evaluateAll(nodes=>nodes.map(node=>[
   node.dataset.wrappedCurrency,...['income','expense','net'].map(field=>node.querySelector('[data-wrapped-'+field+']').textContent)
  ]));
  assert.deepEqual(rowsFinance,finance);
 };
 const familyAmounts=[['UAH','12.00','2.50','9.50']];
 const privateAmounts=[['UAH','0.00','1.65','-1.65']];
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
    books:followup?(index===0?['wrapped-a-private-book','wrapped-book']:index===1?['wrapped-book']:[]):index===0?['wrapped-book']:[],
    trips:followup?(personalRows(index).trips||[]).map(row=>row[0]):[],
    events:followup?(personalRows(index).events||[]).map(row=>row[0]):[],
    memories:followup?(personalRows(index).memories||[]).map(row=>row[0]):[]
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
   if(followup){
    await compareDOM(page,'family',index<3?sharedRows:{},index<3?familyAmounts:[]);
    await compareDOM(page,'personal',personalRows(index),index===0?privateAmounts:[],index<2?1:0);
    const foreign=index===0?'B':'A';
    assert.doesNotMatch(screen,new RegExp('Приватн(?:а подія|ий спогад|ий маршрут) '+foreign));
   }

   assert.equal(await page.evaluate(()=>window.wrappedSync()),index<3);
   const beforeExports=await balances();
   if(followup&&index===1)assert.deepEqual(beforeExports,[['wrapped-shared',20855]]);
   if(followup){
    const persisted=await page.evaluate(()=>window.wrappedSaved());
    if(index<3){
     assert.ok(persisted.data);
     assert.doesNotMatch(persisted.data,/unknownFinance|data-wrapped|familyWrapped/);
    }
   }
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
   if(followup){
    const actual=snapshot(actors[index])?.rows||[],kinds=await page.evaluate(()=>window.wrappedKinds());
    const sort=rows=>rows.sort((a,b)=>a.id.localeCompare(b.id));
    for(const kind of kinds){
     const expected=actual.filter(row=>row.kind===kind&&!row.deleted).map(row=>{
      const copy={...row.data};
      if(kind==='homeItems'&&(copy.media||copy.mediaPersonal||copy.trip||copy.memory))copy.private=row.private;
      return copy;
     });
     assert.deepEqual(sort(decoded.state[kind]),sort(expected),kind);
    }
    assert.deepEqual(Object.keys(decoded).sort(),['created','drafts','focus','inbox','mode','prefs','schema','scope','state']);
   }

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
  if(followup){
   const savedB=await B.page.evaluate(()=>window.wrappedSaved());
   assert.ok(savedB.data);
   await A.page.evaluate(({key,data})=>localStorage.setItem(key,data),savedB);
   const requests=A.requests();
   await A.context.setOffline(true);
   const remainingShared={...sharedRows,tasks:[]};
   for(const index of [1,0]){
    const rows=personalRows(index);
    if(index===0)rows.tasks.push(entry('wrapped-task','Оновлена спільна робота'));
    await A.hydrate(actors[index],true);
    await compareDOM(A.page,'family',remainingShared,familyAmounts);
    await compareDOM(A.page,'personal',rows,index===0?privateAmounts:[],1);
    await A.page.reload();
    await A.hydrate(actors[index],true);
    assert.equal(await A.page.evaluate(()=>navigator.onLine),false);
    await compareDOM(A.page,'family',remainingShared,familyAmounts);
    await compareDOM(A.page,'personal',rows,index===0?privateAmounts:[],1);
   }
   assert.equal(A.requests(),requests);
   await A.context.setOffline(false);
  }else {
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
  }
  revoke();
  assert.equal(await refresh(B.page),false);
  assert.equal(await B.page.locator('[data-wrapped-unavailable]').count(),1);
  assert.equal(await B.page.locator('[data-wrapped-group]').count(),0);
  if(followup)await B.context.setOffline(true);
  await B.page.reload();
  await B.hydrate(actors[1],true);
  assert.equal(await B.page.locator('[data-wrapped-unavailable]').count(),1);
  assert.deepEqual(read(),narrowed);
  for(const {context} of clients)await context.close();
  console.log('Stage 8.3 Chromium + PostgreSQL: exact A–D IDs and amounts, sync, revoke, profile switch, unchanged rows and exports');
 }finally{await browser.close()}
}
