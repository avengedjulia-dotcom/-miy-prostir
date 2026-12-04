import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18829/';
const shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 const context=await browser.newContext({viewport:{width:1350,height:950},acceptDownloads:true,timezoneId:'Europe/Kyiv'});
 await context.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
 await context.addInitScript(()=>{
  if(window.top!==window)return;
  const key='miy-prostir-test-v1';
  if(localStorage.getItem(key))return;
  localStorage.setItem(key,JSON.stringify({homeItems:[
   {id:'home',homeType:'space',title:'Тестова квартира'},
   {id:'room',homeType:'room',spaceId:'home',title:'Ванна'},
   {id:'washer',homeType:'item',title:'Пральна машина',roomId:'room',appliance:{status:'Працює'}},
   {id:'repair',title:'Ремонт',spaceId:'home',renovation:{currency:'UAH',stages:[]}},
   {id:'water',title:'Вода',spaceId:'home',utility:{currency:'UAH',bills:[{id:'bill',official:1000}],meters:[{id:'meter',readings:[{id:'reading',value:'1250'}]}]}}
  ],finAccounts:[{id:'account',cur:'UAH',init:100000,type:'cash'}],finTx:[{id:'payment',type:'expense',amount:1000,cur:'UAH',date:'2026-12-01',accId:'account'}]}));
 });
 const page=await context.newPage(),errors=[];
 page.setDefaultTimeout(9000);page.on('pageerror',error=>errors.push(error.message));
 const field=(form,name)=>page.locator(`[data-form="${form}"] [name="${name}"]`);
 const submit=form=>page.locator(`[data-form="${form}"] button.pri`).click();
 const act=name=>page.locator(`[data-act="${name}"]`).first();
 const password='vault-test-passphrase';
 const unlock=async()=>{
  await field('document-unlock','password').fill(password);await submit('document-unlock');await act('document-new').waitFor();
 };
 const persisted=()=>page.evaluate(async()=>{
  const record=await MPDocumentVault.read('guest');
  return {revision:record.revision,count:Object.keys(record.files).length,plain:JSON.stringify(localStorage)};
 });
 await page.goto(base+'#home');
 await page.locator('[data-act="home41-tab"][data-v="documents"]').first().click();
 await unlock();
 await act('document-new').click();
 await field('document-save','title').fill('Тестова інструкція');
 await field('document-save','number').fill('SENSITIVE-DOCUMENT-NUMBER');
 await field('document-save','category').selectOption('Гарантії');
 await field('document-save','space').selectOption('home');
 await field('document-save','room').selectOption('room');
 const deadline=await page.evaluate(()=>MPChores.plus(new Date().toLocaleDateString('sv-SE'),14));
 await field('document-save','expires').fill(deadline);
 for(const id of ['washer','repair'])await page.locator('[data-form="document-save"] [name="link"]').evaluateAll((inputs,id)=>{
  const input=inputs.find(item=>JSON.parse(item.value)[1]===id);input.click();
 },id);
 const pdf={name:'manual.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\n%%EOF')};
 await field('document-save','files').setInputFiles(pdf);
 await submit('document-save');
 await page.getByText('Версія 1',{exact:false}).waitFor();
 assert.equal((await persisted()).count,1);
 assert.ok(!(await persisted()).plain.includes('SENSITIVE-DOCUMENT-NUMBER'));
 await act('document-preview').click();
 await page.locator('iframe[sandbox=""]').waitFor();
 await page.locator('#mb [data-act="document-open"]').click();
 await act('document-edit').click();
 await field('document-save','files').setInputFiles({name:'revision.txt',mimeType:'text/plain',buffer:Buffer.from('private revision')});
 await submit('document-save');
 await page.getByText('Версія 2',{exact:false}).waitFor();
 await act('document-version').click();
 await page.getByText('Версія 1 · поточна',{exact:false}).waitFor();
 assert.equal((await persisted()).count,2);
 await act('document-edit').click();
 await field('document-save','files').setInputFiles({name:'quota.txt',mimeType:'text/plain',buffer:Buffer.from('atomic failure')});
 const beforeQuota=(await persisted()).revision;
 await page.evaluate(()=>{
  const put=IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put=function(...args){
   if(this.name==='profiles')throw new DOMException('fixture quota','QuotaExceededError');
   return put.apply(this,args);
  };
  window.restoreVaultPut=()=>{IDBObjectStore.prototype.put=put};
 });
 await submit('document-save');
 await page.getByText('Бракує місця',{exact:false}).waitFor();
 await page.evaluate(()=>window.restoreVaultPut());
 assert.equal((await persisted()).revision,beforeQuota);
 assert.equal((await persisted()).count,2);
 await page.keyboard.press('Escape');
 if(shots)await page.screenshot({path:shots+'/desktop-documents.png',fullPage:true});
 const [download]=await Promise.all([page.waitForEvent('download'),act('document-backup').click()]);
 const backup=await readFile(await download.path(),'utf8');
 assert.ok(!backup.includes('SENSITIVE-DOCUMENT-NUMBER')&&!backup.includes('private revision'));
 const revision=(await persisted()).revision;
 await act('document-restore').click();
 await field('document-restore','file').setInputFiles({name:'vault.json',mimeType:'application/json',buffer:Buffer.from(backup)});
 await field('document-restore','password').fill('wrong-test-password');
 await submit('document-restore');
 await page.getByText('Пароль неправильний',{exact:false}).waitFor();
 assert.equal((await persisted()).revision,revision);
 await field('document-restore','password').fill(password);
 await submit('document-restore');
 await page.getByText('Сейф відновлено',{exact:true}).waitFor();
 assert.equal((await persisted()).count,2);
 await page.setViewportSize({width:390,height:844});
 await act('document-open').click();
 if(shots)await page.screenshot({path:shots+'/mobile-versions.png',fullPage:true});
 await page.evaluate(()=>navigator.serviceWorker.ready);
 await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
 await context.setOffline(true);
 await page.reload();await page.locator('.home-hero').waitFor();
 await page.locator('[data-act="home41-tab"][data-v="documents"]').first().click();
 await unlock();
 const isolated=await page.evaluate(async password=>(await MPDocumentVault.unlock('fixture-other-profile',password)).docs.length,password);
 assert.equal(isolated,0);
 const damaged=await page.evaluate(async password=>{
  const session=await MPDocumentVault.unlock('guest',password);
  const version=session.docs[0].versions[0];
  const changed=structuredClone(session.store);
  changed.files[version.id].data[0]^=1;
  try{await MPDocumentVault.readFile(session,version,changed);return false}catch(error){return error.name==='OperationError'}
 },password);
 assert.ok(damaged);
 await act('document-open').click();
 await page.getByText('Версія 2',{exact:false}).waitFor();
 await page.locator('#mb [data-act="document-state"][data-v="trash"]').click();
 await page.locator('#mb [data-act="document-delete"]').click();
 await page.locator('#ask button').last().click();
 await page.locator('#mb [data-act="document-delete"]').waitFor({state:'hidden'});
 assert.equal((await persisted()).count,0);
 await act('document-restore').click();
 await field('document-restore','file').setInputFiles({name:'vault.json',mimeType:'application/json',buffer:Buffer.from(backup)});
 await field('document-restore','password').fill(password);
 await submit('document-restore');
 await page.getByText('Сейф відновлено',{exact:true}).waitFor();
 assert.equal((await persisted()).count,2);
 await act('document-new').click();
 await field('document-save','title').fill('Файл без мережі');
 await field('document-save','files').setInputFiles({name:'offline.txt',mimeType:'text/plain',buffer:Buffer.from('offline contents')});
 await submit('document-save');
 await page.getByText('Версія 1',{exact:false}).waitFor();
 assert.equal((await persisted()).count,3);
 const ids=await page.evaluate(()=>JSON.parse(localStorage.getItem('miy-prostir-test-v1')).homeItems.map(row=>row.id));
 assert.deepEqual(ids,['home','room','washer','repair','water']);
 assert.deepEqual(errors,[]);
 console.log('Chromium 4.6: PDF vault, linked document, hashes and versions, encrypted backup, wrong password, offline reopen, confirmed deletion and 4.5 fixture');
}finally{await browser.close()}
