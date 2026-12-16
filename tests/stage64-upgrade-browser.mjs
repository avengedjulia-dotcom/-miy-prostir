import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';

const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
const key='miy-prostir-test-v1';
const old=execFileSync('git',['show','06db4d8:index.html'],{encoding:'utf8',maxBuffer:4*1024*1024});
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
try{
 const context=await browser.newContext({serviceWorkers:'block'});
 let previous=true;
 await context.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(url.origin!==base.origin)return route.abort();
  if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
  if(route.request().isNavigationRequest()){
   const html=previous?old:await (await route.fetch()).text();
   return route.fulfill({contentType:'text/html',body:html.replace(
    'offl();route();Cloud.init();','window.readUpgradeBalances=()=>S.finAccounts.map(account=>[account.id,financeLedger.balance(account,S.finTx,[],today())]);offl();route();Cloud.init();'
   )});
  }
  return route.continue();
 });
 const fixture={
  wishLists:[{id:'list',name:'Тестова колекція',private:true}],
  wish:[{id:'wish',listId:'list',title:'Тестове бажання',giftPersonId:'contact',photo:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRV8AAAAASUVORK5CYII=',private:true}],
  homeItems:[{id:'contact',title:'Тестова людина',private:false,personCard:{category:'family',birthday:{day:29,month:2,year:null},birthdayCalendar:{enabled:true,lead:7}}},
   {id:'delivery',title:'Тестове вручення',private:true,giftHistory:{personId:'contact',wishId:'wish',date:'2025-01-03'}}],
  events:[{id:'public',title:'Сімейне свято',type:'holiday',date:'2026-10-21',personId:'contact'},
   {id:'private',title:'Особиста подія',type:'holiday',date:'2026-10-22',private:true}],
  finAccounts:[{id:'cash',name:'Особистий',cur:'UAH',init:500000,shared:false},{id:'common',name:'Сімейний',cur:'UAH',init:300000,shared:true}],
  finGoals:[{id:'goal',title:'Тестова ціль',target:100000,family:false,wishId:'wish'}],
  finReserves:[{id:'cash',accId:'cash',scope:'personal',cur:'UAH',events:[],buckets:{fund:{id:'fund',title:'Тестовий фонд',kind:'fund',status:'active'}}}],
  finTx:[{id:'expense',cur:'UAH',type:'expense',accId:'cash',date:'2025-01-01',amount:25000},
   {id:'refund',cur:'UAH',type:'refund',accId:'cash',refundOf:'expense',date:'2025-01-02',amount:5000},
   {id:'transfer',cur:'UAH',type:'transfer',accId:'cash',accTo:'common',date:'2025-01-03',amount:10000,amountTo:10000},
   {id:'saving',cur:'UAH',type:'save',accId:'cash',goalId:'goal',date:'2025-01-04',amount:8000}]
 };
 await context.addInitScript(({key,fixture})=>{
  if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify(fixture));
 },{key,fixture});
 const page=await context.newPage();
 await page.goto(new URL('#gifts',base).href);
 await page.waitForFunction(()=>typeof window.readUpgradeBalances==='function');
 const observe=()=>page.evaluate(key=>({saved:JSON.parse(localStorage.getItem(key)),balances:window.readUpgradeBalances()}),key);
 const before=await observe();
 assert.equal(before.balances.length,2);
 assert.ok(before.balances.every(([,balance])=>Number.isFinite(balance)),JSON.stringify(before.balances));
 previous=false;
 await page.reload();
 await page.getByRole('button',{name:'Бюджети свят',exact:true}).click();
 assert.match(await page.locator('#app').innerText(),/щоб створити бюджет/);
 const after=await observe();
 assert.deepEqual(after,before);
 assert.equal(after.saved.finBudgets?.length||0,0);
 console.log('K01 Chromium: same origin from 06db4d8, source records and both live balances unchanged');
}finally{await browser.close()}
