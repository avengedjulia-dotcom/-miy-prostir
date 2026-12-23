import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

export async function checkBudgetPrivacy(profiles,house,completion=false){
 const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
 const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
  window.loadPrivacy=(user,house,rows)=>{
   Cloud.user=user?{id:user}:null;Cloud.hh=house?{id:house}:null;
   Cloud.snap={};S={...blank(),people:[],wishLists:[]};Cloud.merge(rows);
   render();
  };
  window.openPrivacyBudget=id=>ACT['holiday-budget-view'](null,id);
  window.privacyCompletionState=()=>({day:U.calSel,person:U.closePerson,tasks:recordsFor('tasks'),
   archive:S.archiveItems,trash:S.trashItems});
  window.navigatePrivacy=view=>{go(view);render()};
  window.openPrivacyExport=()=>{U.ft='export';go('fin');render()};
  window.privacySurfaces=()=>({
   search:['gifts','calendar','fin','wish'].flatMap(recordsFor),
   events:activeCalendarEvents(), reminders:dailyReminders(),
   widgets:Object.fromEntries(Object.keys(WR).filter(key=>key.startsWith('fw')||key==='miniCal').map(key=>[key,WR[key]()])),
   storage:V.storage(), family:V.family()
  });
  window.privacyNotification=async()=>{
   const result=[];
   Object.defineProperty(Notification,'permission',{configurable:true,value:'granted'});
   navigator.serviceWorker.getRegistration=async()=>({showNotification:async(title,options)=>result.push({title,...options})});
   await notifyForeground();
   return result;
  };
  window.privacyDerived=()=>{
   const options={...exportSettings(),scope:'family',from:'',to:'2027-04-30',accounts:[],categories:[],forecast:false};
   const before=financeExportData(options);
   const budgets=S.finBudgets;
   try{
    S.finBudgets=budgets.filter(row=>!row.holidayBudget);
    return {before,after:financeExportData(options)};
   }finally{S.finBudgets=budgets}
  };
  offl();route();
 `);
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 const closed=/\bsurprise\b|k-goal|k-private|k-secret-cost|k-own|SYNTHETIC SECRET MARKER|K18_CLOSED_PAYEE/;
 try{
  for(const {role,user,rows,budget} of profiles){
   const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:true});
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==base.origin)return route.abort();
    if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
    if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
    return route.continue();
   });
   const page=await context.newPage();
   await page.clock.setFixedTime(new Date('2027-04-10T12:00:00Z'));
   await page.goto(new URL('#gifts',base).href);
   await page.evaluate(({user,house,rows})=>window.loadPrivacy(user,house,rows),{user,house:['A','B','C'].includes(role)?house:null,rows});
   if(completion){
    const member=['A','B','C'].includes(role);
    await page.evaluate(()=>window.navigatePrivacy('today'));
    const main=page.locator('#app');
    const prohibited=role==='A'?/k18-(today|archive|trash)-[BC]/:closed;
    assert.doesNotMatch(await main.innerText(),prohibited);
    const data=await page.evaluate(()=>window.privacyCompletionState());
    for(const candidate of ['A','B','C']){
     const allowed=role===candidate;
     assert.equal(data.tasks.some(record=>record.id==='k18-today-'+candidate),allowed);
     assert.equal(data.archive.some(record=>record.id==='k18-archive-'+candidate),allowed);
     assert.equal(data.trash.some(record=>record.id==='k18-trash-'+candidate),allowed);
    }
    assert.equal(await main.locator('[data-act=stage-tasks][data-v=today] strong').innerText(),member?'1':'0');
    if(member){
     await main.locator('[data-act=stage-tasks][data-v=today]').click();
     await page.waitForURL('**/#tasks');
     await main.locator('.rt').filter({hasText:'K18 Справа '+role}).first().waitFor();
    }
    for(const other of ['A','B','C'].filter(candidate=>candidate!==role))
     assert.doesNotMatch(await main.innerText(),new RegExp('K18 Справа '+other));
    await page.evaluate(()=>window.navigatePrivacy('storage'));
    await main.getByRole('heading',{name:'Архів і кошик',exact:true}).waitFor();
    if(member){
     await main.locator('[data-act=restoreStored][data-v=archiveItems][data-id=k18-archive-'+role+']').waitFor();
     await main.locator('[data-act=restoreStored][data-v=trashItems][data-id=k18-trash-'+role+']').waitFor();
     await main.getByText('K18 Архів '+role,{exact:true}).waitFor();
     await main.getByText('K18 Кошик '+role,{exact:true}).waitFor();
    }
    for(const other of ['A','B','C'].filter(candidate=>candidate!==role))
     assert.doesNotMatch(await main.innerText(),new RegExp('K18 (Архів|Кошик) '+other));
    if(role!=='A')assert.doesNotMatch(await main.innerText(),closed);
    await page.evaluate(()=>window.openPrivacyBudget('k-family'));
    const receipt=main.locator('[data-act=txedit][data-id=k-shared-cost]');
    if(member){
     await receipt.click();
     const form=page.locator('[data-form=tx]');
     assert.equal(await form.locator('[name=id]').inputValue(),'k-shared-cost');
     assert.equal(await form.locator('[name=amount]').inputValue(),'2500,00');
     await page.keyboard.press('Escape');
     await main.locator('[data-act=holiday-budget-calendar][data-id="2027-04-10"]').click();
     await page.waitForURL('**/#calendar');
     assert.equal((await page.evaluate(()=>window.privacyCompletionState())).day,'2027-04-10');
     await main.getByText('Синтетична подія',{exact:true}).first().waitFor();
     const person=main.locator('[data-act=people-open][data-id=k16-contact]').first();
     await person.click();
     assert.equal((await page.evaluate(()=>window.privacyCompletionState())).person,'k16-contact');
     await main.getByText('K16 Сімейна картка',{exact:true}).first().waitFor();
    }else{
     assert.equal(await receipt.count(),0);
     assert.doesNotMatch(await main.innerText(),/K16 Сімейна картка|Синтетична подія|2500[,.]00/);
    }
    if(role!=='A')assert.doesNotMatch(await main.innerText(),closed);
    await context.close();
    continue;
   }
   const surfaces=await page.evaluate(()=>window.privacySurfaces());
   if(role!=='A')assert.doesNotMatch(JSON.stringify(surfaces),closed,role);
   if(budget){
    assert.ok(surfaces.events.some(row=>row.id==='k-holiday'));
    assert.ok(surfaces.search.some(row=>row.id==='k-holiday'));
    assert.ok(surfaces.reminders.some(row=>row.target==='k-holiday'));
    const notifications=await page.evaluate(()=>window.privacyNotification());
    assert.ok(notifications.length);
    assert.doesNotMatch(JSON.stringify(notifications),closed);

    await page.evaluate(id=>window.openPrivacyBudget(id),budget);
    await page.locator('[data-act=holiday-budget-edit]').click();
    const form=page.locator('[data-form=holiday-budget-save]');
    for(const [name,id] of [['wish','k-public-wish'],['goal','k-public-goal'],['fund','["k-common","fund"]'],['expense','k-public-free']]){
     const options=await form.locator('[name='+name+'] option').evaluateAll(items=>items.map(item=>item.value));
     assert.ok(options.includes(id),role+' '+name);
     if(role!=='A')assert.doesNotMatch(options.join(' '),closed);
    }
    await page.keyboard.press('Escape');
    if(role==='B'){
     await page.locator('[data-act=goaledit][data-id=k-public-goal]').click();
     assert.equal(await page.locator('[data-form=goal] [name=title]').inputValue(),'K20 Спільна ціль');
     await page.keyboard.press('Escape');
     await page.evaluate(()=>window.openPrivacyBudget('k-public-1'));
     await page.locator('[data-act=reserve-edit][data-id=k-common]').click();
     assert.equal(await page.locator('[data-form=reserve-save] [name=title]').inputValue(),'K20 Спільний фонд');
     await page.keyboard.press('Escape');
    }
    const derived=await page.evaluate(()=>window.privacyDerived());
    assert.deepEqual(derived.before,derived.after);
    assert.match(JSON.stringify(derived.before),/K18 Звичайний місячний бюджет/);
    assert.doesNotMatch(JSON.stringify(derived.before),closed);
    await page.evaluate(()=>window.openPrivacyExport());
    const formExport=page.locator('[data-form=finance-exchange]');
    for(const format of ['csv','json','html']){
     await formExport.locator('[name=scope]').selectOption('family');
     await formExport.locator('[name=format]').selectOption(format);
     await formExport.locator('[name=from]').fill('');
     await formExport.locator('[name=to]').fill('2027-04-30');
     await formExport.locator('input[value=operations]').check();
     await formExport.locator('input[value=budgets]').check();
     await formExport.locator('button.pri').click();
     const [file]=await Promise.all([page.waitForEvent('download'),page.locator('#askYes').click()]);
     const content=await readFile(await file.path(),'utf8');
     assert.match(content,/K18_OPEN_PAYEE/);
     assert.match(content,/K18 Звичайний місячний бюджет/);
     assert.doesNotMatch(content,closed);
    }
    if(role==='A'){
     await formExport.locator('[name=scope]').selectOption('personal');
     await formExport.locator('[name=format]').selectOption('json');
     await formExport.locator('button.pri').click();
     const [file]=await Promise.all([page.waitForEvent('download'),page.locator('#askYes').click()]);
     const personal=await readFile(await file.path(),'utf8');
     assert.match(personal,/K18_CLOSED_PAYEE/);
     assert.doesNotMatch(personal,/K18_OPEN_PAYEE|SYNTHETIC SECRET MARKER|k-private/);
    }
   }else{
    for(const route of ['#gifts','#today','#family','#calendar']){
     await page.goto(new URL(route,base).href);
     assert.doesNotMatch(await page.locator('#app').innerText(),/Синтетична подія|K18_OPEN_PAYEE|K18_CLOSED_PAYEE/);
    }
   }
   await context.close();
  }
 }finally{await browser.close()}
 if(completion)console.log('K16/K18 Chromium A–E: finance, calendar, person, today, archive and trash');
 else console.log('K16 selectors and K18 family CSV/JSON/HTML: actual forms, downloads and comparison without holiday budgets');
}
