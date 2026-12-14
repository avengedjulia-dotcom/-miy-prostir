import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const run=promisify(execFile);
const base=process.env.MP_TEST_URL;
const container=process.env.MP_PG_CONTAINER;
assert.ok(base&&container,'Run using the native shopping harness');
const house='20000000-0000-4000-8000-000000000001';
const actors=['10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002'];
const quote=value=>typeof value==='number'?String(value):"'"+String(value).replaceAll("'","''")+"'";
async function sql(actor,statement){
 const command=(actor?'set role authenticated; select set_config(\'request.jwt.claim.sub\','+quote(actor)+',false); ':'')+statement;
 const {stdout}=await run('docker',['exec',container,'psql','-XqAt','-U','postgres','-d','shopping_restore',
  '-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-c',command]);
 return stdout.trim().split('\n').at(-1);
}
const snapshot=async actor=>JSON.parse(await sql(actor,'select public.mp_finance_snapshot('+quote(house)+')->\'rows\''));
const source=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`offl();route();
window.__cookNative=(actor,house,rows)=>{
 Cloud.user={id:actor};Cloud.hh={id:house};Cloud.profile='cook-native:'+actor;
 Cloud.sb={rpc:(name,args)=>window.__cookRpc(name,args)};
 Cloud.sync=async()=>{Cloud.merge(await window.__cookSnapshot());render()};
 Cloud.merge(rows);render();
};`);
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
try{
 const pages=await Promise.all(actors.map(async(actor,index)=>{
  const context=await browser.newContext({viewport:{width:index?390:1300,height:900},timezoneId:'UTC'});
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==new URL(base).origin)return route.abort();
   if(route.request().isNavigationRequest()&&url.pathname==='/')return route.fulfill({contentType:'text/html',body:source});
   if(url.pathname==='/config.js')return route.fulfill({contentType:'text/javascript',
    body:'window.MP_CONFIG={smartShopping:true,shoppingACL:true,shoppingLinks:true,shoppingFinal:true,shoppingSettlement:true,homeInventory:true,homeRecipes:true,homeMealPlans:true};'});
   return route.continue();
  });
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  await page.exposeFunction('__cookSnapshot',()=>snapshot(actor));
  await page.exposeFunction('__cookRpc',async(name,args)=>{
   const common=[house,args.p_list,args.p_menu];
   const params=name==='mp_protected_menu_review'?common:name==='mp_shopping_menu_need'?
    [...common,args.p_product,args.p_operation,args.p_list_revision,args.p_menu_revision,args.p_product_revision,args.p_quantity]:null;
   assert.ok(params,name);
   try{
    const result=await sql(actor,'select public.'+name+'('+params.map(quote).join(',')+')');
    return {data:name==='mp_protected_menu_review'?JSON.parse(result):result};
   }catch(error){return {error:{code:/ERROR:\s*([0-9A-Z]{5})/.exec(error.stderr||'')?.[1]||'connection'}}}
  });
  await page.goto(base+'#cooking');
  await page.evaluate(([actor,house,rows])=>window.__cookNative(actor,house,rows),[actor,house,await snapshot(actor)]);
  return page;
 }));
 async function preview(page){
  await page.getByRole('navigation',{name:'Режими підбору'}).getByRole('button',{name:'Усі рецепти'}).click();
  await page.locator('[data-act="cook-buy"][data-id="cook-native-recipe"]').click();
  await page.locator('[data-form="cook-buy-preview"] [name="list"]').selectOption('cook-native');
  await page.locator('[data-form="cook-buy-preview"] button.pri').click();
  return page.locator('[data-form="ss-menu-need"] button.pri');
 }
 const submissions=await Promise.all(pages.map(preview));
 await Promise.all(submissions.map(button=>button.click()));
 await Promise.all(pages.map(page=>page.waitForFunction(()=>location.hash==='#shop')));
 const rows=(await snapshot(actors[0])).filter(row=>row.kind==='shop'&&row.data.shoppingListId==='cook-native');
 assert.equal(rows.length,1);
 assert.equal(rows[0].data.qty,'600 мл');
 console.log('5.7 Chromium + PostgreSQL 16: desktop and 390 px independently confirm the same protected need, one row remains');
}finally{await browser.close()}
