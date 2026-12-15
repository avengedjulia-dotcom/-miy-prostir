import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {mkdir,readFile} from 'node:fs/promises';
const base=process.env.MP_TEST_URL||'http://127.0.0.1:18978/';
const shots=process.env.MP_SCREENSHOTS;
if(shots)await mkdir(shots,{recursive:true});
const token='a'.repeat(64);
const html=(await readFile('index.html','utf8')).replace('offl();route();Cloud.init();',`
 Cloud.sb={rpc:(name,args)=>window.__wishFixtureRpc(name,args)};
 window.__wishSeed=()=>{
  Cloud.user={id:'owner'};Cloud.hh={id:'house'};Cloud.profile='fixture-owner';Cloud.diff=()=>[];
  Cloud.members=[{user_id:'organizer',name:'Організатор'}];
  S.wishLists=[{id:'sample',name:'Тестова колекція',private:true}];
  S.wish=[{id:'lamp',listId:'sample',title:'Тестова лампа',status:'idea',cat:'Дім',note:'Приватна нотатка'}];
  U.wl='sample';Cloud.snap={'wishLists:sample':{owner:'owner'},'wish:lamp':{owner:'owner',revision:1}};
  render();
 };
 window.__legacyWishFixture=()=>pack({n:'Попередня колекція',i:[['Стара ідея','Дім']]});
 offl();route();
`);
const browser=await chromium.launch({executablePath:process.env.MP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
try{
 for(const width of [1280,390,320]){
  const context=await browser.newContext({viewport:{width,height:850}});
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==new URL(base).origin)return route.abort();
   if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:html});
   return route.continue();
  });
  const page=await context.newPage();
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  let revoked=false,reads=0;
  await page.exposeFunction('__wishFixtureRpc',(name,args)=>{
   if(name==='mp_wish_create'){
    assert.deepEqual(args.p_selection,{lamp:1});
    assert.deepEqual(args.p_fields,['cat']);
    assert.equal(args.p_days,7);
    return {data:token};
   }
   if(name==='mp_wish_manage')return {data:[{id:'link-id',collection:'sample',expires:'2099-01-01',revoked:args.p_revoke?'2098-01-01':null}]};
   assert.equal(name,'mp_wish_read');
   assert.equal(args.p_token,token);
   reads++;
   return {data:revoked?null:{items:[{key:'lamp',title:'Тестова лампа',cat:'Дім'}],bookable:false}};
  });
  await page.goto(base+'#wish-live-'+token);
  await page.getByRole('heading',{name:'Тестова лампа'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Забронювати подарунок'}).count(),0);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(shots&&width!==320)await page.screenshot({path:shots+'/'+(width>390?'desktop':'mobile')+'-wishlist.png'});
  revoked=true;
  await page.getByRole('button',{name:'Перевірити доступ'}).click();
  await page.getByRole('status').filter({hasText:'Посилання більше не діє'}).waitFor();
  assert.equal(await page.getByRole('heading',{name:'Тестова лампа'}).count(),0);
  assert.equal(reads,2);
  if(width===1280){
   await page.goto(base+'#wish');
   await page.evaluate(()=>window.__wishSeed());
   await page.getByRole('button',{name:'Поділитися'}).click();
   await page.locator('[name="item"][value="lamp"]').check();
   await page.locator('[name="field"][value="cat"]').check();
   await page.getByRole('button',{name:'Переглянути'}).click();
   assert.equal(await page.locator('#mb').getByText('Приватна нотатка').count(),0);
   await page.getByRole('button',{name:'Створити посилання'}).click();
   assert.equal(await page.getByLabel('Посилання',{exact:true}).inputValue(),base+'#wish-live-'+token);
   await page.keyboard.press('Escape');
   await page.getByRole('button',{name:'Поділитися'}).click();
   await page.getByRole('button',{name:'Керування посиланнями'}).click();
   await page.getByRole('button',{name:'Відкликати посилання'}).click();
   await page.locator('#askYes').click();
   await page.locator('#mb').getByText(/Відкликано/).waitFor();
   const legacy=await page.evaluate(()=>window.__legacyWishFixture());
   await page.goto(base+'#wish-'+legacy);
   await page.getByRole('heading',{name:'Стара ідея'}).waitFor();
   await page.locator('#footNote').getByText(/Серверне відкликання недоступне/).waitFor();
   assert.equal(await page.getByRole('button',{name:'Забронювати подарунок'}).count(),0);
   assert.equal(reads,2);

  }
  assert.deepEqual(errors,[]);
  await context.close();
 }
 console.log('Chromium: 1280/390/320 px, public projection UI and clearing after server denial (transport adapter)');
}finally{await browser.close()}
