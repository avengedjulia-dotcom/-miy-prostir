const {test}=require('node:test');
const assert=require('node:assert/strict');
for(const file of ['home-inventory','home-food','recipe-book'])require('../src/'+file+'.js');
const r=global.MPRecipeBook,i=global.MPInventory;
const date='2026-12-07';
const receipt=(id,qty,unit='г')=>({id,inventory:{group:'food',unit,moves:[{id:'receipt',lot:'a',kind:'receive',
 qty:String(i.quantity(qty)),date,meta:{expiry:'2026-12-20'}}]}});
test('portions use exact fractions and migrate legacy amounts without changing the original',()=>{
 const old={id:'old',title:'Суп',serves:4,ingredients:[{name:'Яйця',qty:'2 шт'},{name:'Сіль',qty:'за смаком'}],steps:['Відварити']};
 const view=r.decode(old);
 assert.equal(view.ingredients[0].raw,'2 шт');
 assert.equal(view.ingredients[1].raw,'за смаком');
 assert.equal(r.scale('200',4,6),'300');
 assert.equal(r.scale('2',4,3),'1,5');
 assert.equal(r.scale('1/4',4,2),'0,125');
 assert.equal(r.scale('1',3,1),'1/3');
 assert.equal(old.id,'old');
 assert.equal(i.quantity(r.scale('1',3,1)),null);
});
test('availability allocates a known lot only once, keeps unknown amounts and honours replacements',()=>{
 const flour=receipt('flour','400'),sugar=receipt('sugar','900');
 const book={ingredients:[{id:'x',name:'Борошно',unit:'г',productId:'flour',quantity:'250'},
  {id:'y',name:'Начинка',unit:'г',productId:'flour',quantity:'250'},
  {id:'z',name:'За смаком',unit:'дрібка',quantity:''}]};
 assert.deepEqual(r.plan(book,4,4,[flour,sugar],date).map(line=>line.status),['enough','partial','unknown']);
 assert.equal(r.plan(book,4,4,[flour,sugar],date,{lines:{y:{productId:'sugar'}}})[1].status,'enough');
 assert.equal(book.ingredients[1].productId,'flour');
 assert.equal(r.plan(book,4,4,[flour],date,{lines:{x:{unit:'склянка'}}})[0].status,'unit');
 assert.equal(r.plan(book,4,4,[flour],'2026-12-21')[0].status,'missing');
});
test('cooking completes exact consumption and reservation in one pure batch with leftovers',()=>{
 const flour=receipt('flour','500'),dish={id:'dish',inventory:{group:'food',unit:'порція',moves:[]}};
 flour.inventory=i.append(flour.inventory,{id:'hold',lot:'a',kind:'reserve',qty:String(i.quantity('300')),date});
 const session={id:'session'},input=[{productId:'flour',lotId:'a',quantity:'280',unit:'г',reserve:'hold'}];
 const result=r.complete(session,input,{productId:'dish',quantity:'2'},[flour,dish],date,'a');
 assert.equal(i.format(i.project(result.updated.get('flour')).actual),'220');
 assert.equal(i.format(i.project(result.updated.get('flour')).reserved),'20');
 assert.equal(i.format(i.project(result.updated.get('dish')).actual),'2');
 assert.deepEqual(i.financialReferences([...result.updated.values()]),[]);
 assert.equal(r.complete(session,input,{productId:'dish',quantity:'2'},
  [{id:'flour',inventory:result.updated.get('flour')},{id:'dish',inventory:result.updated.get('dish')}],date,'a').updated.get('flour').moves.length,3);
 assert.throws(()=>r.complete(session,[...input,{...input[0],quantity:'400'}],null,[flour,dish],date,'a'));
 assert.equal(i.format(i.project(flour.inventory).actual),'500');
});
test('multiple timers track independent timestamps through restoration',()=>{
 const first=r.timer({duration:60000,remaining:60000},'start',1000),second=r.timer({duration:120000,remaining:120000},'start',1000);
 assert.equal(r.remaining(JSON.parse(JSON.stringify(first)),31000),30000);
 assert.equal(r.remaining(second,31000),90000);
 const paused=r.timer(first,'pause',31000);
 assert.equal(r.remaining(paused,61000),30000);
 assert.equal(r.remaining(r.timer(paused,'start',61000),91000),0);
 assert.equal(r.area('rectangle',20,30),600);
});
test('scales separate ingredient groups and calculates a 200 g shortage without mutating the recipe',()=>{
 const rice=receipt('rice','400');
 const book={ingredients:[
  {id:'base',name:'Рис',group:'Основа',productId:'rice',quantity:'400',unit:'г'},
  {id:'top',name:'Декор',group:'Подача',quantity:'2',unit:'шт'}
 ]};
 const all=r.plan(book,4,6,[rice],date);
 assert.equal(all[0].quantity,'600');
 assert.equal(i.format(all[0].missing),'200');
 assert.equal(all[1].quantity,'3');
 assert.equal(r.plan(book,4,6,[rice],date,{exclude:['Подача']}).length,1);
 assert.equal(book.ingredients.length,2);
 assert.equal(r.scale('400',4,6),'600');
});
