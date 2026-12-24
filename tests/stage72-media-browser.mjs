import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';

const base=new URL(process.env.MP_TEST_URL||'http://127.0.0.1:18978/');
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
const baseline=execFileSync('git',['show','3a2a9e4:index.html'],{encoding:'utf8',maxBuffer:4*1024*1024});
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC','base64');
const replacement=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC','base64');
const key='miy-prostir-test-v1';
const n11Only=process.env.MP_MEDIA_N11_ONLY==='1';
try {
 for(const width of (n11Only?[1280]:[1280,390,320])){
  const context=await browser.newContext({viewport:{width,height:880},serviceWorkers:'block'});
  let previous=width===1280&&!n11Only;
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.origin!==base.origin)return route.abort();
   if(url.pathname==='/config.js')return route.fulfill({contentType:'application/javascript',body:'window.MP_CONFIG={};'});
   if(previous&&route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:baseline});
   return route.continue();
  });
  const fixture={
   tasks:[{id:'task',title:'Синтетична справа'}],
   events:[{id:'event',title:'Тестова прогулянка',date:'2027-04-10',type:'meet',leisureId:'leisure',personId:'person'}],
   homeItems:[{id:'leisure',title:'Тестова прогулянка',private:true,leisure:{category:'places',mood:'active',season:'any'}},
    {id:'person',title:'Тестова людина',personCard:{category:'family'}}],
   wishLists:[{id:'list',name:'Тестовий список'}],
   wish:[{id:'wish',title:'Тестове бажання',listId:'list',giftPersonId:'person'}],
   archiveItems:[{id:'archive',kind:'tasks',item:{id:'archived',title:'Архівна справа'}}],
   finAccounts:[{id:'cash',name:'Тестовий рахунок',cur:'UAH',init:10000}],
   finTx:[{id:'expense',type:'expense',accId:'cash',amount:500,cur:'UAH',date:'2027-04-10'}]
  };
  await context.addInitScript(({key,fixture})=>{
   if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify(fixture));
  },{key,fixture});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const state=async()=>page.evaluate(()=>window.__mpFin.S);
  if(previous){
   await page.goto(new URL('#today',base).href);
   await page.waitForFunction(()=>window.__mpFin?.S?.finAccounts.length===1);
   const before=await state();
   previous=false;
   await page.reload();
   const after=await state();
   for(const kind of Object.keys(fixture))assert.deepEqual(after[kind],before[kind],kind);
   assert.equal(after.events[0].leisureId,'leisure');
   assert.equal(after.wish[0].giftPersonId,'person');
  }

  await page.goto(new URL('#all',base).href);
  await page.locator('#app a[href="#media"]').click();
  const button=action=>page.locator('[data-act='+action+']:visible').first();
  const form=name=>page.locator('[data-form='+name+']');
  const submit=target=>target.locator('button.pri').click();
  const back=()=>button('media-back').click();
  const progress=form('media-progress');
  const titles={book:'Тестова книга',film:'Тестовий фільм',series:'Тестовий серіал',video:'Тестова відеогра',board:'Тестова настільна гра'};
  async function create(type,title,scope='personal',category='Пригоди',genre='Детектив'){
   await button('media-new').click();
   await page.locator('[data-act=media-type][data-id='+type+']').click();
   const editor=form('media-save');
   await editor.locator('[name=title]').fill(title);
   await editor.locator('[name=category]').fill(category);
   await editor.locator('[name=genre]').fill(genre);
   await editor.locator('[name=scope]').selectOption(scope);
   await submit(editor);
   await button('media-back').waitFor();
  }
  for(const [type,title] of (n11Only?[['book',titles.book]]:Object.entries(titles))){
   await create(type,title,type==='book'?'family':'personal');
   await button('media-progress').click();
   await progress.locator('[name=status]').selectOption(type==='series'?'active':'done');
   if(type==='book'){
    await progress.locator('[name=pages]').fill('100');
    if(!n11Only){
     await progress.locator('[name=page]').fill('101');
     await submit(progress);
     await page.getByText('Перевірте оцінку, межі прогресу та дату.').waitFor();
    }
    await progress.locator('[name=page]').fill('100');
    await progress.locator('[name=rating]').selectOption('5');
    await progress.locator('[name=review]').fill('Мій тестовий відгук');
   }
   if(type==='series'){
    await progress.locator('[name=season]').fill('2');
    await progress.locator('[name=episode]').fill('3');
   }
   await submit(progress);
   await progress.waitFor({state:'hidden'});
   if(type==='book'&&width===1280){
    if(!n11Only){
     const editor=form('media-save');
     const editCover=async(buffer,name='test.png')=>{
      await button('media-edit').click();
      await editor.locator('[name=cover]').setInputFiles({name,mimeType:'image/png',buffer});
      await submit(editor);
     };
     await editCover(png);
     await editor.waitFor({state:'hidden'});
     assert.ok((await state()).homeItems.find(row=>row.title===title).media.cover.startsWith('data:image/png;'));
     await editCover(Buffer.alloc(1048577));
     await editor.waitFor({state:'visible'});
     await page.getByText('Оберіть справжнє зображення PNG, JPEG або WebP до 1 МіБ.').waitFor();
     await editor.locator('[name=cover]').setInputFiles({name:'broken.png',mimeType:'image/png',buffer:Buffer.from('bad')});
     await submit(editor);
     await editor.waitFor({state:'visible'});
     assert.ok((await state()).homeItems.find(row=>row.title===title).media.cover.endsWith(png.toString('base64')));
     await editor.locator('[name=cover]').setInputFiles({name:'replace.png',mimeType:'image/png',buffer:replacement});
     await submit(editor);
     await editor.waitFor({state:'hidden'});
     assert.ok((await state()).homeItems.find(row=>row.title===title).media.cover==='data:image/png;base64,'+replacement.toString('base64'));
     await button('media-edit').click();
     await editor.locator('[name=removeCover]').check();
     await submit(editor);
     await editor.waitFor({state:'hidden'});
     assert.equal((await state()).homeItems.find(row=>row.title===title).media.cover,'');
    }
    const readPersonal=async()=>(await state()).homeItems.find(row=>row.mediaPersonal);
    const beforeQuotes=await readPersonal();
    assert.equal(beforeQuotes.mediaPersonal.rating,5);
    assert.equal(beforeQuotes.mediaPersonal.review,'Мій тестовий відгук');
    const addQuote=async text=>{
     await page.getByRole('button',{name:'Додати цитату',exact:true}).click();
     await form('media-quote').locator('[name=text]').fill(text);
     await submit(form('media-quote'));
    };
    await addQuote('Перша тестова цитата');
    const firstSave=(await readPersonal()).mediaPersonal.quotes;
    assert.equal(firstSave.length,1);
    const [first]=firstSave;
    assert.equal(first.text,'Перша тестова цитата');
    assert.ok(typeof first.id==='string'&&first.id.trim());
    await addQuote('Друга тестова цитата');
    const initial=await readPersonal();
    assert.equal(initial.mediaPersonal.quotes.length,2);
    assert.deepEqual(initial.mediaPersonal.quotes.map(quote=>quote.text),['Перша тестова цитата','Друга тестова цитата']);
    assert.deepEqual(initial.mediaPersonal.quotes[0],first);
    const [,second]=initial.mediaPersonal.quotes;
    assert.ok(typeof second.id==='string'&&second.id.trim());
    assert.notEqual(first.id,second.id);
    await page.getByRole('button',{name:'Редагувати цитату',exact:true}).first().click();
    await form('media-quote').locator('[name=text]').fill('Уточнена цитата');
    await submit(form('media-quote'));
    let expected={...initial,mediaPersonal:{...initial.mediaPersonal,quotes:[{...first,text:'Уточнена цитата'},second]}};
    assert.deepEqual(await readPersonal(),expected);
    assert.deepEqual((await readPersonal()).mediaPersonal.quotes[1],second);
    await button('media-quote-remove').click();
    expected.mediaPersonal.quotes=[second];
    assert.deepEqual(await readPersonal(),expected);
    assert.deepEqual((await readPersonal()).mediaPersonal.quotes,[second]);
    for(const [rating,review] of [['4','Оновлений тестовий відгук'],['','Оновлений тестовий відгук']]){
     await button('media-progress').click();
     await progress.locator('[name=rating]').selectOption(rating);
     await progress.locator('[name=review]').fill(review);
     await submit(progress);
     expected.mediaPersonal.rating=rating?Number(rating):null;
     expected.mediaPersonal.review=review;
     assert.deepEqual(await readPersonal(),expected);
    }
    await page.reload();
    await button('media-open').waitFor();
    assert.deepEqual(await readPersonal(),expected);
    await page.locator('[data-act=media-open][data-id="'+initial.mediaPersonal.item+'"]').click();
    await button('media-progress').click();
    await progress.locator('[name=rating]').selectOption('5');
    await submit(progress);
    expected.mediaPersonal.rating=5;
    assert.deepEqual(await readPersonal(),expected);
   }
   if(n11Only)break;
   const saved=await state();
   const current=saved.homeItems.find(row=>row.title===title);
   const personal=saved.homeItems.find(row=>row.mediaPersonal?.item===current.id);
   await button('media-edit').click();
   const editor=form('media-save');
   await editor.locator('[name=genre]').fill('Оновлений жанр');
   await submit(editor);
   await editor.waitFor({state:'hidden'});
   assert.equal((await state()).homeItems.find(row=>row.id===current.id).media.genre,'Оновлений жанр');
   await button('media-edit').click();
   await editor.locator('[name=genre]').fill(current.media.genre);
   await submit(editor);
   await editor.waitFor({state:'hidden'});
   await button('media-archive').click();
   assert.equal((await state()).homeItems.find(row=>row.id===current.id).archived,true);
   await button('media-archive').click();
   const restored=(await state()).homeItems;
   assert.equal(restored.find(row=>row.id===current.id).archived,false);
   assert.deepEqual(restored.find(row=>row.id===personal.id),personal);
   await back();
  }
  if(n11Only){
   assert.deepEqual(errors,[]);
   await context.close();
   console.log('N11 Chromium: initial rating and review, exact quote texts and stable independent IDs, changes and reload');
   continue;
  }
  const items=(await state()).homeItems;
  assert.equal(items.filter(row=>row.media).length,5);
  assert.equal(items.filter(row=>row.mediaPersonal?.completed).length,4);
  const book=items.find(row=>row.media?.type==='book');
  await button('media-list-new').click();
  await form('media-list-new').locator('[name=title]').fill('Сімейний список');
  await submit(form('media-list-new'));
  await page.locator('[data-act=media-open][data-id="'+book.id+'"]').click();
  for(let i=0;i<2;i++){
   await button('media-list-add').click();
   await submit(form('media-list-add'));
  }
  assert.equal((await state()).homeItems.filter(row=>row.mediaEntry).length,1);
  await button('media-archive').click();
  await button('media-archive').click();
  assert.deepEqual((await state()).homeItems.find(row=>row.id===book.id).media,book.media);
  await back();
  if(width===1280){
   for(const variant of [
    {type:'film',title:'Інший тип'},
    {type:'book',title:'Інша категорія',category:'Історія'},
    {type:'book',title:'Інший жанр',genre:'Фантастика'},
    {type:'book',title:'Інший статус',status:'later'},
    {type:'book',title:'Інша оцінка',rating:'4'},
    {type:'book',title:'Друга відповідність'}
   ]){
    await create(variant.type,variant.title,'personal',variant.category,variant.genre);
    await button('media-progress').click();
    await progress.locator('[name=status]').selectOption(variant.status||'done');
    await progress.locator('[name=rating]').selectOption(variant.rating||'5');
    await submit(progress);
    await back();
   }
   await page.locator('[data-act=media-open][data-id="'+book.id+'"]').click();
   const completion=()=>page.evaluate(id=>window.__mpFin.S.homeItems.filter(row=>row.mediaPersonal?.item===id),book.id);
   const old=await completion();
   await button('media-progress').click();
   await submit(progress);
   assert.deepEqual(await completion(),old);
   await back();
   await page.locator('[data-act=media-view][data-id=history]').click();
   assert.equal(await page.getByRole('heading',{name:titles.book,exact:true}).count(),1);
   await page.locator('[data-act=media-view][data-id=catalog]').click();
  }
  const filter=form('media-filter');
  for(const [field,value] of Object.entries({type:'book',category:'Пригоди',genre:'Детектив',status:'done',rating:'5'}))
   await filter.locator('[name='+field+']').selectOption(value);
  await submit(filter);
  assert.deepEqual(await page.locator('#app .home-grid article h3').allTextContents(),width===1280?[titles.book,'Друга відповідність']:[titles.book]);
  await page.reload();
  assert.equal((await state()).homeItems.filter(row=>row.media).length,width===1280?11:5);
  assert.equal((await state()).finTx.length,1);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
  await context.close();
  console.log('Chromium '+width+': five types, progress, lists/replay, archive, filters, reload and existing data');
 }
 if(!n11Only&&process.env.MP_MEDIA_OFFLINE_URL){
  const context=await browser.newContext();
  const page=await context.newPage();
  await page.goto(new URL('#media',process.env.MP_MEDIA_OFFLINE_URL).href);
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await context.setOffline(true);
  const button=action=>page.locator('[data-act='+action+']:visible').first();
  await button('media-new').click();
  await page.locator('[data-act=media-type][data-id=book]').click();
  const editor=page.locator('[data-form=media-save]');
  await editor.locator('[name=title]').fill('Твір офлайн');
  await editor.locator('button.pri').click();
  await page.reload();
  await button('media-open').click();
  await button('media-edit').click();
  await editor.locator('[name=title]').fill('Змінено офлайн');
  await editor.locator('button.pri').click();
  await button('media-archive').click();
  await page.reload();
  await page.locator('[data-act=media-view][data-id=archive]').click();
  await button('media-open').click();
  await button('media-archive').click();
  await page.reload();
  await page.getByText('Змінено офлайн',{exact:true}).waitFor();
  await context.close();
  console.log('Chromium ZIP offline: create, reload, edit, archive, restore and reload');
 }
}finally{await browser.close()}
