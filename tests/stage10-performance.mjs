import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = new URL(process.env.MP_TEST_URL || 'http://127.0.0.1:19010/');
assert.equal(base.hostname,'127.0.0.1');
const browser = await chromium.launch({ executablePath:'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
try {
  for (const width of [1280,390,320]) for(let sample=1;sample<=3;sample++) {
    const context = await browser.newContext({viewport:{width,height:844},serviceWorkers:'block'});
    const page = await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(()=>{
      const key='miy-prostir-test-v1';
      if(localStorage.getItem(key))return;
      const make=(count,prefix,fields)=>Array.from({length:count},(_,i)=>({
        id:prefix+i,title:prefix+' '+(i===42?'Унікальний '+prefix:i),...fields
      }));
      const date=new Date().toLocaleDateString('sv-SE');
      localStorage.setItem(key,JSON.stringify({
        tasks:make(1000,'Завдання',{due:date}),
        events:make(500,'Подія',{date,type:'meet'}),
        finSet:[{id:'main',cur:'UAH',onboarded:true}],
        finAccounts:[{id:'cash',cur:'UAH',init:1000000,type:'cash'}],
        finTx:Array.from({length:1000},(_,i)=>({id:String(i),date,accId:'cash',cur:'UAH',type:'expense',amount:100}))
      }));
    });
    const start=performance.now();
    await page.goto(base.href+'#today',{waitUntil:'domcontentloaded'});
    await page.locator('#app').locator('h1,h2').first().waitFor();
    const loadMs=Math.round(performance.now()-start);
    const repeatStart=performance.now();
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('#app').locator('h1,h2').first().waitFor();
    const repeatMs=Math.round(performance.now()-repeatStart);
    const search=await page.evaluate(()=>{
      const q=document.querySelector('#q');
      return ['Унікальний Завдання','Унікальний Подія','Невідомий маркер'].map(query=>{
        const start=performance.now();
        q.value=query;q.dispatchEvent(new Event('input',{bubbles:true}));
        const root=document.querySelector('#sres');
        return {ms:Math.round(performance.now()-start),titles:[...root.querySelectorAll('.st')].map(node=>node.textContent),
          count:root.querySelector('.sh2 span').textContent};
      });
    });
    assert.deepEqual(search.map(row=>row.titles),[['Завдання Унікальний Завдання'],['Подія Унікальний Подія'],[]]);
    assert.deepEqual(search.map(row=>row.count),['Знайдено: 1','Знайдено: 1','Нічого не знайдено']);
    await page.keyboard.press('Escape');
    const workStart=performance.now();
    await page.goto(base.href+'#fin',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>location.hash==="#fin"&&document.querySelector("#app h1"));
    const financeMs=Math.round(performance.now()-workStart);
    const values=await page.evaluate(()=>{
      const state=window.__mpFin.S;
      return { count:state.finTx.length,balance:window.__mpFin.accBal(state.finAccounts[0]),
        issues:MPFinanceIntegrity.audit(state).length,overflow:document.documentElement.scrollWidth>innerWidth };
    });
    assert.deepEqual(values,{count:1000,balance:900000,issues:0,overflow:false});
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({width,sample,records:2500,loadMs,repeatMs,search,financeMs,...values}));
    await context.close();
  }
} finally { await browser.close(); }
