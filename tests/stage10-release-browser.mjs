import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const directory = await mkdtemp(join(tmpdir(),'mp-stage10-'));
const builds = ['stage-9-artifacts/miy-prostir-stage9-https.zip','stage-10-artifacts/miy-prostir-stage10-https.zip'];
for (const [index,build] of builds.entries()) execFileSync('unzip',['-q',build,'-d',join(directory,String(index))]);
const backupOnly=process.env.MP_STAGE10_BACKUP_ONLY==='1';
let version = backupOnly?1:0;
const type = { html:'text/html',js:'application/javascript',css:'text/css',png:'image/png',webmanifest:'application/manifest+json' };
const server = createServer(async (req,res) => {
  const path = new URL(req.url,'http://localhost').pathname;
  const file = path==='/'?'index.html':path.slice(1);
  if (!/^[\w./-]+$/.test(file)||file.split('/').includes('..')) return res.writeHead(404).end();
  try {
    const bytes = await readFile(join(directory,String(version),file));
    res.writeHead(200, {'Content-Type':type[file.split('.').at(-1)]||'application/octet-stream','Cache-Control':'no-cache','Content-Security-Policy':"connect-src 'self'; font-src 'self' data:; style-src 'self' 'unsafe-inline'"}).end(bytes);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const url = 'http://127.0.0.1:'+server.address().port+'/';
const browser = await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
const key = 'miy-prostir-test-v1', ruleKey=key+':guest:automation-v1';
const password = 'synthetic-stage10-passphrase';
const text = 'Release rehearsal synthetic attachment';
const fixture = {
  tasks:[{id:'task',title:'Сценарій випуску',due:'2028-02-29',subs:[]}],
  events:[{id:'event',title:'Подія випуску',type:'meet',date:'2028-02-29'}],
  archiveItems:[{id:'archived-record',kind:'tasks',item:{id:'archived-task',title:'Архівна справа',done:true},at:1835438400000}],
  trashItems:[{id:'trash-record',kind:'notes',item:{id:'trashed-note',title:'Нотатка в кошику',text:'Синтетична'},at:1835438400000}],
  homeItems:[
    {id:'space',title:'Тестовий дім',homeType:'space'},
    {id:'archive',title:'Архів випуску',familyArchive:{category:'document'}},
    {id:'memory',title:'Спогад випуску',memory:{category:'event',date:'2028-02-29',text:'Синтетичний текст',event:'event',trip:'',photo:''}},
    {id:'stock',title:'Тестовий запас',inventory:{unit:'г',moves:[{id:'receive',lot:'a',kind:'receive',qty:'500000000',date:'2028-02-29'}]}}
  ],
  finAccounts:[{id:'account',name:'Рахунок випуску',cur:'UAH',init:7000,type:'cash'}],
  finTx:[{id:'expense',type:'expense',amount:1200,tags:[],splits:[],shopIds:[],accId:'account',cur:'UAH',date:'2028-02-29'}]
};
const contextFor = async () => {
  const context = await browser.newContext({viewport:{width:390,height:844},acceptDownloads:true,timezoneId:'UTC'});
  return context;
};
const readStore = page => page.evaluate(keys => keys.map(key=>localStorage.getItem(key)),[key,ruleKey]);
const collections = state => Object.fromEntries(Object.entries(state).filter(([,value])=>Array.isArray(value)));
const fullSnapshot = async page => ({
  storage:await page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).sort())),
  vault:await vaultRecord(page)
});
const damagedFixture = (archive, select) => {
  const envelope = JSON.parse(archive);
  const payload = select(envelope);
  const bytes = Buffer.from(payload.data,'base64');
  assert.ok(bytes.length > 0);
  bytes[0] ^= 1;
  payload.data = bytes.toString('base64');
  return Buffer.from(JSON.stringify(envelope));
};
const field = (page,form,name) => page.locator('[data-form="'+form+'"] [name="'+name+'"]');
const action = (page,id) => page.locator('[data-act="'+id+'"]').first();
const submit = (page,form) => page.locator('[data-form="'+form+'"] button.pri').click();
const openVault = async page => {
  await page.goto(url+'#home');
  await page.locator('[data-act="home41-tab"][data-v="documents"]').first().click();
  const unlock=field(page,'document-unlock','password');
  await unlock.or(action(page,'document-new')).first().waitFor();
  if(await unlock.isVisible()){
    await unlock.fill(password);
    await submit(page,'document-unlock');
  }
  await action(page,'document-new').waitFor();
};
const vaultRecord = page => page.evaluate(async()=>JSON.stringify(await MPDocumentVault.read('guest')));
const vaultData = page => page.evaluate(async password=>{
  const session=await MPDocumentVault.unlock('guest',password);
  return { docs:session.docs, files:await Promise.all(session.docs.flatMap(doc=>doc.versions.map(async version=>
    Array.from(await MPDocumentVault.readFile(session,version))))) };
},password);
const download = async (page, trigger) => {
  const [file] = await Promise.all([page.waitForEvent('download'),trigger()]);
  return readFile(await file.path());
};
const transfer = (oldVersion, next) => async page => {
  version=next;
  const token=next?'10-release-candidate':'9-automations-review';
  const oldToken=oldVersion?'10-release-candidate':'9-automations-review';
  await page.evaluate(async()=>{await (await navigator.serviceWorker.ready).update();});
  await page.waitForFunction(async ({token,oldToken})=>{
    const names=await caches.keys();
    const registration=await navigator.serviceWorker.getRegistration();
    const target=names.find(key=>key.endsWith(token));
    if(!target||names.some(key=>key.endsWith(oldToken))||registration?.installing||registration?.waiting||
      navigator.serviceWorker.controller?.state!=='activated'||navigator.serviceWorker.controller!==registration?.active)return false;
    return !!await (await caches.open(target)).match(location.origin+'/');
  },{token,oldToken});
  await page.reload({waitUntil:'domcontentloaded'});
};
try {
  const context = await contextFor();
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.clock.setFixedTime(new Date('2028-02-29T12:00:00Z'));
  await page.goto(url+'#today');
  await page.evaluate(([key,fixture])=>localStorage.setItem(key,JSON.stringify(fixture)),[key,fixture]);
  await page.reload();
  await openVault(page);
  await action(page,'document-new').click();
  await field(page,'document-save','title').fill('Документ випуску');
  await field(page,'document-save','space').selectOption('space');
  await page.locator('[data-form="document-save"] [name="link"]').evaluateAll(inputs=>{
    const link=inputs.find(input=>JSON.parse(input.value)[1]==='expense');
    if(!link)throw Error('Missing expense link');
    link.click();
  });
  await field(page,'document-save','files').setInputFiles({name:'release.txt',mimeType:'text/plain',buffer:Buffer.from(text)});
  await submit(page,'document-save');
  await action(page,'document-backup').waitFor();
  const encrypted = await vaultRecord(page);
  const plaintext = await vaultData(page);
  assert.deepEqual(plaintext.files,[Array.from(Buffer.from(text))]);
  await page.goto(url+'#automation');
  await page.getByRole('button',{name:'Справи на сьогодні',exact:true}).click();
  await page.getByRole('button',{name:'Створити вимкнене правило'}).click();
  await page.getByRole('button',{name:'Симуляція'}).click();
  await page.getByRole('button',{name:'Увімкнути'}).click();
  await page.locator('[data-automation-run] [data-automation-source=task]').waitFor();
  const saved=await readStore(page);
  if(!backupOnly){
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    await transfer(0,1)(page);
    assert.deepEqual(await readStore(page),saved);
    assert.equal(await vaultRecord(page),encrypted);
    const offlineAfterRollback=process.env.MP_STAGE10_SW_AFTER_ROLLBACK==='1';
    const rollback = async () => {
      await transfer(1,0)(page);
      assert.deepEqual(await readStore(page),saved);
      assert.equal(await vaultRecord(page),encrypted);
      await transfer(0,1)(page);
    };
    if(offlineAfterRollback)await rollback();
    if(process.env.MP_STAGE10_RECOVERY_ONLY!=='1'){
      await page.goto(url+'?stage=10#automation');
      const cache = await page.evaluate(async()=>{
        const entry = await caches.match(location.origin+'/');
        const html = await entry?.text();
        return { active:navigator.serviceWorker.controller?.state, entry:!!html, automations:!!html?.includes('MPAutomations') };
      });
      if(!cache.entry) console.log(await page.evaluate(async()=>Promise.all((await caches.keys()).map(async key=>
        [key,(await (await caches.open(key)).keys()).slice(0,3).map(request=>request.url)]))));
      assert.deepEqual(cache,{active:'activated',entry:true,automations:true});
      await context.setOffline(true);
      await page.reload({waitUntil:'domcontentloaded'});
      assert.equal(await page.evaluate(()=>navigator.onLine),false);
      console.log(await page.evaluate(async()=>({
        url:location.href,automation:!!window.MPAutomations,keys:await caches.keys(),
        text:document.querySelector('#app')?.textContent?.slice(0,120),
        controlled:!!navigator.serviceWorker.controller
      })));
      await page.locator('[data-automation-run] [data-automation-source=task]').waitFor();
      assert.deepEqual(await readStore(page),saved);
      assert.equal(await vaultRecord(page),encrypted);
      await context.setOffline(false);
    }
    if(!offlineAfterRollback)await rollback();
    await page.goto(url+'#automation');
    await page.locator('[data-automation-run] [data-automation-source=task]').waitFor();
  }
  await openVault(page);
  const vault = await download(page,()=>action(page,'document-backup').click());
  const openBackup = async page => {
    await page.evaluate(()=>document.querySelector('#setBtn').click());
    await page.locator('#mb [data-act=export]').click();
    await page.locator('#mb [data-act=daily-backup]').click();
  };
  await openBackup(page);
  await field(page,'daily-backup','password').fill(password);
  const backup = await download(page,()=>page.locator('[data-form=daily-backup] button').click());
  assert.ok(!backup.includes(Buffer.from(text)));
  const normalized = await page.evaluate(async ({archive,password})=>
    (await MPProductivity.decodeBackup(archive,password)).state,{archive:backup.toString(),password});
  assert.deepEqual(collections(normalized),collections(await page.evaluate(()=>__mpFin.S)));
  assert.equal(normalized.archiveItems[0].item.id,'archived-task');
  assert.equal(normalized.trashItems[0].item.id,'trashed-note');
  assert.equal(normalized.homeItems.find(row=>row.id==='memory').memory.event,'event');
  assert.ok(!JSON.stringify(normalized).includes('automation-v1'));
  const corruptedProfile=damagedFixture(backup,pack=>pack);
  const corruptedVault=damagedFixture(vault,pack=>Object.values(pack.files)[0]);
  const clean = await contextFor();
  const restored = await clean.newPage();
  await restored.clock.setFixedTime(new Date('2028-02-29T12:00:00Z'));
  await restored.goto(url+'#home');
  await openBackup(restored);
  const ordinaryRestore = restored.locator('[data-form=daily-restore]');
  const restoreOrdinary = async (bytes,passphrase) => {
    await ordinaryRestore.locator('[name=file]').setInputFiles({name:'profile.json',mimeType:'application/json',buffer:bytes});
    await ordinaryRestore.locator('[name=password]').fill(passphrase);
    await ordinaryRestore.locator('button').first().click();
  };
  const ordinaryFailure=restored.locator('#toast.show').getByText('Не вдалося відкрити копію. Перевірте пароль і файл.',{exact:true});
  const rejectOrdinary=async (bytes,passphrase)=>{
    await ordinaryFailure.waitFor({state:'hidden'});
    const before=await fullSnapshot(restored);
    await restoreOrdinary(bytes,passphrase);
    await ordinaryFailure.waitFor();
    assert.equal(await restored.locator('#askYes').isVisible(),false);
    assert.deepEqual(await fullSnapshot(restored),before);
  };
  await rejectOrdinary(vault,password);
  await restoreOrdinary(backup,password);
  await restored.locator('#askYes').click();
  await restored.locator('#modal').waitFor({state:'hidden'});
  const [restoredRaw,restoredRules] = await readStore(restored);
  assert.equal(restoredRules,null);
  assert.deepEqual(collections(JSON.parse(restoredRaw)),collections(normalized));
  assert.equal(await restored.evaluate(()=>__mpFin.accBal(__mpFin.S.finAccounts.find(row=>row.id==='account'))),5800);
  await openVault(restored);
  const cleanVault = await fullSnapshot(restored);
  assert.equal(await restored.evaluate(async ({password,archive})=>{
    const foreign=await MPDocumentVault.unlock('stage10-other-profile',password);
    try { await MPDocumentVault.restore(foreign,archive,password,()=>true); return false; }
    catch { return foreign.docs.length===0; }
  },{password,archive:vault.toString()}),true);
  await action(restored,'document-restore').click();
  const restoreVault = async (bytes, passphrase) => {
    await field(restored,'document-restore','file').setInputFiles({name:'vault.json',mimeType:'application/json',buffer:bytes});
    await field(restored,'document-restore','password').fill(passphrase);
    await submit(restored,'document-restore');
  };
  await restoreVault(vault,'wrong-synthetic-secret');
  await restored.getByText('Пароль неправильний',{exact:false}).waitFor();
  assert.deepEqual(await fullSnapshot(restored),cleanVault);
  await restoreVault(vault,password);
  await restored.getByText('Сейф відновлено',{exact:true}).waitFor();
  assert.deepEqual(await vaultData(restored),plaintext);
  const [document]=plaintext.docs;
  assert.deepEqual(document.links,[{kind:'finTx',id:'expense',part:''}]);
  await restored.locator('[data-act="document-open"][data-id="'+document.id+'"]').first().click();
  await action(restored,'document-preview').click();
  const preview=restored.locator('#document-preview pre');
  await preview.waitFor();
  assert.equal(await preview.textContent(),text);
  const opened = await download(restored,()=>action(restored,'document-download').click());
  assert.deepEqual(opened,Buffer.from(text));
  await restored.keyboard.press('Escape');
  await action(restored,'document-restore').click();
  const populated = await fullSnapshot(restored);
  await restoreVault(corruptedVault,password);
  await restored.getByText('Пароль неправильний',{exact:false}).waitFor();
  assert.deepEqual(await fullSnapshot(restored),populated);
  await restored.keyboard.press('Escape');
  await openBackup(restored);
  await rejectOrdinary(corruptedProfile,password);
  await rejectOrdinary(backup,'wrong-synthetic-secret');
  assert.deepEqual(errors,[]);
  if(!backupOnly)console.log('Stage 10: real SW 9 → 10 → 9 → 10 with exact storage/vault/rule');
  console.log('U06: exact normalized collections, balance 5800, linked document and download bytes, malformed/corrupted archives and wrong passwords preserve both stores');
} finally {
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
  await rm(directory,{recursive:true});
}
