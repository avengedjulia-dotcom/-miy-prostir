import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const key='miy-prostir-test-v1';
const width=Number(process.env.MP_VIEWPORT||1280);
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18978/';
const previous=execFileSync('git',['show','1d826d7:index.html'],{encoding:'utf8',maxBuffer:4*1024*1024});
const current=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',
 'window.__wishlistBackup=()=>ACT["daily-backup"]();offl();route();Cloud.init();');
const picture='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRV8AAAAASUVORK5CYII=';
const fixture={
 wishLists:[{id:'legacy-own',name:'Особиста колекція',private:true,color:'#F5ACD7'},
  {id:'legacy-family',name:'Сімейна колекція',private:false,color:'#70D4AB'}],
 wish:[{id:'legacy-book',listId:'legacy-own',title:'Архівна книжка',cat:'Книги',photo:picture,url:'https://example.test/book',
  price:'125',expectedMinor:12500,currency:'UAH',prio:'high',status:'idea',private:true,secret:true,note:'Синтетична примітка'},
  {id:'legacy-lamp',listId:'legacy-family',title:'Архівна лампа',cat:'Дім',price:'30',currency:'EUR',status:'got',prio:'mid'}],
 events:[{id:'legacy-event',title:'Синтетичне свято',date:'2099-01-05',type:'birthday',wishListId:'legacy-own',private:true}],
 finGoals:[{id:'legacy-goal',name:'Синтетична ціль',target:12500,cur:'UAH',wishId:'legacy-book',scope:'personal',private:true}],
 hist:[{id:'legacy-history',wishId:'legacy-book',date:'2026-01-02',kind:'fixture'}]
};
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
let old=true;
async function context(){
 const ctx=await browser.newContext({acceptDownloads:true,serviceWorkers:'block',viewport:{width,height:850}});
 await ctx.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin!==new URL(base).origin)return route.abort();
  if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:old?previous:current});
  return route.continue();
 });
 return ctx;
}
async function fits(page){
 assert.ok(await page.evaluate(()=>{
  const pane=document.querySelector('#mb');
  return document.documentElement.scrollWidth<=innerWidth&&pane.scrollWidth<=pane.clientWidth+1;
 }));
}
const state=page=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
try{
 const first=await context();
 await first.addInitScript(([key,data])=>{if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify(data))},[key,fixture]);
 const page=await first.newPage();
 page.setDefaultTimeout(10000);
 await page.goto(base+'#wish');
 await page.getByRole('heading',{name:'Архівна книжка'}).waitFor();
 const before=await state(page);
 old=false;
 await page.reload();
 await page.getByRole('heading',{name:'Архівна книжка'}).waitFor();
 const after=await state(page);
 for(const collection of Object.keys(fixture))assert.deepEqual(after[collection],before[collection]);
 assert.equal(await page.locator('article').filter({hasText:'Архівна книжка'}).locator('img').getAttribute('src'),picture);
 await page.locator('[data-act="qa"][data-v="gift"]').first().click();
 await fits(page);
 await page.locator('[data-form="quick"] [name="title"]').fill('Нова синтетична ідея');
 await page.locator('[data-form="quick"] button.pri').click();
 await page.getByRole('heading',{name:'Нова синтетична ідея'}).waitFor();
 const added=(await state(page)).wish.find(row=>row.title==='Нова синтетична ідея');
 await page.locator('[data-act="gedit"][data-id="'+added.id+'"]').click();
 await fits(page);
 await page.locator('#mb [name="title"]').fill('Змінена синтетична ідея');
 await page.locator('#mb button.pri').click();
 await page.getByRole('heading',{name:'Змінена синтетична ідея'}).waitFor();
 await page.locator('[data-act="gstat"][data-id="'+added.id+'"]').click();
 assert.equal((await state(page)).wish.find(row=>row.id===added.id).status,'got');
 await page.locator('[data-act="gdel"][data-id="'+added.id+'"]').click();
 assert.ok(!(await state(page)).wish.some(row=>row.id===added.id));
 await page.locator('[data-act="wlnew"]').click();
 await fits(page);
 await page.locator('[data-form="wlist"] [name="name"]').fill('Нова синтетична колекція');
 await page.locator('[data-form="wlist"] [name="private"]').check();
 await page.locator('[data-form="wlist"] button.pri').click();
 const created=(await state(page)).wishLists.find(row=>row.name==='Нова синтетична колекція');
 assert.equal(created.private,true);
 await page.locator('[data-act="wledit"]').click();
 await fits(page);
 await page.locator('[data-form="wlist-edit"] [name="name"]').fill('Змінена синтетична колекція');
 await page.locator('[data-form="wlist-edit"] button.pri').click();
 assert.equal((await state(page)).wishLists.find(row=>row.id===created.id).name,'Змінена синтетична колекція');
 await page.locator('[data-act="wldel"]').click();
 await page.locator('#askYes').click();
 assert.ok(!(await state(page)).wishLists.some(row=>row.id===created.id));

 await page.evaluate(()=>window.__wishlistBackup());
 const password='fixture-wishlist-61-passphrase';
 await page.locator('[data-form="daily-backup"] [name="password"]').fill(password);
 const [download]=await Promise.all([page.waitForEvent('download'),page.locator('[data-form="daily-backup"] button').click()]);
 const bytes=await readFile(await download.path());
 assert.ok(!bytes.includes(Buffer.from('Архівна книжка')));
 const clean=await context();
 const restore=await clean.newPage();
 await restore.goto(base+'#wish');
 await restore.evaluate(()=>window.__wishlistBackup());
 await restore.locator('[data-form="daily-restore"] [name="file"]').setInputFiles({name:'wishlist.json',mimeType:'application/json',buffer:bytes});
 await restore.locator('[data-form="daily-restore"] [name="password"]').fill(password);
 await restore.locator('[data-form="daily-restore"] button').click();
 await restore.locator('#askYes').click();
 await restore.getByRole('heading',{name:'Архівна книжка'}).waitFor();
 const recovered=await state(restore);
 const saved=await state(page);
 for(const collection of ['wish','wishLists','events','finGoals']){
  const ids=new Set(saved[collection].map(row=>row.id));
  assert.deepEqual(recovered[collection].filter(row=>ids.has(row.id)),saved[collection]);
  assert.equal(new Set(recovered[collection].map(row=>row.id)).size,recovered[collection].length);
 }
 console.log('Chromium legacy at '+width+' px: 1d826d7 → current, stored wishlist and photo, CRUD and guest encrypted restore');
}finally{await browser.close()}
