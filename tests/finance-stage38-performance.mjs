import {chromium} from 'playwright-core';
const url=process.env.MP_TEST_URL||'http://127.0.0.1:18822/';
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',
 args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 for(const count of [100,1000,10000,50000]){
  const ctx=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
  try{
   await ctx.route('**/*',route=>route.request().url().startsWith(url)?route.continue():route.abort());
   const page=await ctx.newPage();
   await page.goto(url);
   const bytes=await page.evaluate(count=>{
    const date=new Date().toLocaleDateString('sv-SE');
    const state=JSON.stringify({finSet:[{id:'main',cur:'UAH',onboarded:true}],
     finAccounts:[{id:'c',cur:'UAH',name:'Готівка',init:1000000,type:'cash'}],
     finTx:Array.from({length:count},(_,id)=>({id:String(id),date,accId:'c',cur:'UAH',type:'expense',amount:100}))});
    localStorage.setItem('miy-prostir-test-v1',state);
    return state.length;
   },count);
   const start=performance.now();
   await page.reload({waitUntil:'load'});
   const coldMs=Math.round(performance.now()-start);
   const metrics=await page.evaluate(()=>{
    const start=performance.now();
    const issues=MPFinanceIntegrity.audit(window.__mpFin.S).length;
    return {loaded:window.__mpFin.S.finTx.length,issues,auditMs:Math.round(performance.now()-start)};
   });
   if(metrics.loaded!==count||metrics.issues)throw new Error(JSON.stringify(metrics));
   console.log(JSON.stringify({count,bytes,coldMs,...metrics}));
  }catch(error){console.log(JSON.stringify({count,error:error.message}));process.exitCode=1}
  finally{await ctx.close()}
 }
}finally{await browser.close()}
