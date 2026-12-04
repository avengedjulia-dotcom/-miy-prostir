import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const base=process.env.MP_TEST_URL||'http://127.0.0.1:18825/';
const shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 const ctx=await browser.newContext({viewport:{width:1320,height:930},timezoneId:'Europe/Kyiv'});
 await ctx.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 const profile='miy-prostir-test-v1';
 await ctx.addInitScript(profile=>{
  if(localStorage.getItem(profile))return;
  localStorage.setItem(profile,JSON.stringify({homeItems:[
   {id:'h',homeType:'space',title:'Дім для тесту'},
   ...['Кухня','Ванна','Вітальня','Кабінет','Спальня'].map((title,index)=>({id:'r'+index,homeType:'room',title,spaceId:'h'})),
   {id:'place',homeType:'place',title:'Шафа',roomId:'r0'},
   {id:'shelf',homeType:'place',title:'Полиця',roomId:'r0',parentId:'place'},
   {id:'lamp',homeType:'item',title:'Лампа',roomId:'r0',placeId:'shelf',txIds:['expense']}
  ],tasks:[{id:'legacy',title:'Існуюча справа',cat:'home',prio:'mid',done:false,subs:[]}]}));
 },profile);
 const page=await ctx.newPage(),errors=[];
 page.setDefaultTimeout(9000);
 page.on('pageerror',error=>errors.push(error.message));
 const stored=()=>page.evaluate(profile=>JSON.parse(localStorage.getItem(profile)),profile);
 const today=await (async()=>{await page.goto(base+'#home');return page.evaluate(()=>new Date().toLocaleDateString('sv-SE'))})();
 await page.locator('[data-act="home41-tab"][data-v="clean"]').first().click();
 await page.locator('[data-act="chore-new"]').click();
 const form=page.locator('[data-form="chore-rule"]');
 await form.locator('[name="title"]').fill('Протерти кухонні поверхні');
 await form.locator('[name="spaceId"]').selectOption('h');
 await form.locator('[name="room"][value="r0"]').check();
 await form.locator('[name="start"]').fill(today);
 await form.locator('[name="mode"]').selectOption('daily');
 await form.locator('[name="checks"]').fill('Протерти стіл');
 await form.locator('[name="materials"]').fill('Засіб для підлоги');
 await form.getByRole('button',{name:'Зберегти'}).click();
 const root=(await stored()).tasks.find(task=>task.chore);
 const id=root.id+':chore:0';
 const done=`[data-act="tdone"][data-id="${id}"]`;
 await page.locator(`[data-act="tedit"][data-id="${id}"]`).first().click();
 const dialog=page.locator('#mb');
 await dialog.locator('[data-ch="chore-check"]').check();
 assert.equal((await stored()).tasks.find(task=>task.id===root.id).choreMarks[0].status,'partial');
 await dialog.locator('[data-act="chore-buy"]').click();
 await page.locator('[data-form="chore-buy"] button').click();
 assert.equal((await stored()).shop.filter(row=>row.name==='Засіб для підлоги').length,1);
 await page.goto(base+'#tasks');
 await page.locator(done).first().waitFor();
 await page.goto(base+'#calendar');
 await page.locator(`[data-act="cedit"][data-id="t:${id}"], [data-act="tedit"][data-id="${id}"]`).first().waitFor();
 await page.goto(base+'#home');
 await page.locator('[data-act="home41-tab"][data-v="clean"]').first().click();
 await page.locator('[data-act="chore-tab"][data-v="week"]').click();
 if(shots)await page.screenshot({path:shots+'/desktop-week.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});
 await page.locator('[data-act="chore-tab"][data-v="today"]').click();
 if(shots)await page.screenshot({path:shots+'/mobile-today.png',fullPage:true});
 await page.evaluate(()=>navigator.serviceWorker.ready);
 await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
 await ctx.setOffline(true);
 await page.locator(done).first().click();
 await page.reload();
 await page.locator('.home-hero').waitFor();
 const state=await stored();
 assert.equal(state.tasks.find(task=>task.id===root.id).choreMarks[0].status,'done');
 assert.deepEqual(Object.keys(state.tasks.find(task=>task.id===root.id).choreMarks),['0']);
 assert.ok(state.tasks.some(task=>task.id==='legacy'));
 assert.equal(state.homeItems.filter(item=>item.homeType==='room').length,5);
 assert.equal(state.homeItems.find(item=>item.id==='lamp').txIds[0],'expense');
 await page.setViewportSize({width:1320,height:930});
 await page.locator('#q').fill('Протерти кухонні поверхні');
 await page.locator('#sres').getByText('Протерти кухонні поверхні',{exact:true}).first().waitFor();
 await page.locator('#q').fill('');
 await page.locator('[data-act="home41-tab"][data-v="rooms"]').first().click();
 await page.locator('.home-tile').filter({has:page.getByRole('heading',{name:'Кухня',exact:true})}).first().getByRole('button',{name:'Відкрити'}).click();
 await page.locator('[data-act="home41-archive"]').click();
 await page.locator('[data-act="home41-tab"][data-v="clean"]').first().click();
 await page.locator('[data-act="chore-tab"][data-v="week"]').click();
 assert.equal(await page.locator(`[data-act="tdone"][data-id^="${root.id}:chore:"]`).count(),0);
 assert.equal((await stored()).tasks.find(task=>task.id===root.id).choreMarks[0].status,'done');
 await page.goto(base+'#inbox');
 await page.locator('[data-act="inboxnew"]').first().click();
 await page.locator('form[data-form="inbox-edit"] textarea').fill('Вигадана чернетка обов’язку');
 await page.locator('form[data-form="inbox-edit"] button.pri').click();
 await page.locator('[data-act="inboxconvert"]').first().click();
 await page.locator('[data-act="inboxtarget"][data-v="chores"]').click();
 await form.locator('[name="title"]').fill('Підтверджений обов’язок');
 assert.ok(!(await stored()).tasks.some(task=>task.title==='Підтверджений обов’язок'));
 await form.getByRole('button',{name:'Зберегти'}).click();
 assert.ok((await stored()).tasks.some(task=>task.title==='Підтверджений обов’язок'&&task.private));
 assert.deepEqual(errors,[]);
 console.log('Chromium 4.2: one task ID in home, Tasks and Calendar, checklist, shopping, offline completion, room archive, search, Inbox confirmation and 4.1 fixture');
}finally{await browser.close()}
