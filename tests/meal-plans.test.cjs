const {test}=require('node:test');
const assert=require('node:assert/strict');
for(const name of ['home-inventory','home-food','recipe-book','meal-plans'])require('../src/'+name+'.js');
const mp=global.MPMealPlans,i=global.MPInventory;
const stock=(qty='400',expiry='2026-12-14',unit='г')=>({id:'flour',inventory:{group:'food',unit,moves:[
 {id:'receipt',lot:'x',kind:'receive',qty:String(i.quantity(qty)),date:'2026-12-07',meta:{expiry}}
]}});
const dish=(id,date,quantity,unit='г')=>({id,date,mealPlan:{servings:1,status:'planned'},recipe:{serves:1,book:{
 ingredients:[{id:'line',name:'Борошно',productId:'flour',quantity,unit}]
}}});
const resolve=row=>row.recipe;
test('Monday, civil dates, month end and biweekly occurrences stay deterministic',()=>{
 assert.equal(mp.week('2026-12-13'),'2026-12-07');
 assert.equal(mp.shift('2026-10-25',1),'2026-10-26');
 assert.deepEqual(mp.occurrences({date:'2026-01-31',repeat:'month'},'2026-03-31'),['2026-02-28','2026-03-31']);
 assert.deepEqual(mp.occurrences({date:'2026-12-07',repeat:'biweek'},'2026-12-29'),['2026-12-21']);
});
test('combined need does not promise a lot twice or promise expired ingredients',()=>{
 const row=stock(),a=dish('a','2026-12-07','300'),b=dish('b','2026-12-08','250');
 const result=mp.allocate([b,a],[row],resolve);
 assert.deepEqual([result.totals[0].need,result.totals[0].assigned,result.totals[0].missing].map(i.format),['550','400','150']);
 assert.equal(result.entries[0].dish.id,'a');
 assert.equal(i.format(mp.allocate([dish('c','2026-12-15','300')],[row],resolve).totals[0].missing),'300');
 assert.equal(mp.allocate([dish('d','2026-12-07','1','ст. л.')],[row],resolve).issues[0].reason,'unit');
 assert.equal(i.format(mp.allocate([a],[stock('400','')],resolve).totals[0].uncertain),'400');
 assert.equal(mp.allocate([a],[row],resolve,()=>false).issues[0].reason,'link');
});
test('existing reserves are assigned only to their own plans, releasing one does not release the other',()=>{
 const row=stock(),a=dish('a','2026-12-07','300'),b=dish('b','2026-12-08','250');
 row.inventory=mp.reserve(mp.allocate([a,b],[row],resolve),[row],'2026-12-07','me').get(row.id);
 const first=i.project(row.inventory);
 assert.deepEqual([first.actual,first.reserved,first.available].map(i.format),['400','400','0']);
 assert.equal(mp.reserve(mp.allocate([a,b],[row],resolve),[row],'2026-12-07','me').size,0);
 row.inventory=mp.release([row],a.id,'2026-12-07','me').get(row.id);
 assert.equal(i.format(i.project(row.inventory).reserved),'100');
 const after=mp.allocate([b],[row],resolve);
 assert.equal(i.format(after.totals[0].reserved),'100');
 row.inventory=mp.reserve(after,[row],'2026-12-07','me').get(row.id);
 assert.equal(mp.holdRows(row,'b').length,1);
 assert.equal(i.format(mp.holdRows(row,'b')[0].qty),'250');
});
test('a prepared serving consumes its own hold without a second receipt',()=>{
 const row=stock('2','2026-12-14','порція'),a={id:'a',date:'2026-12-08',mealPlan:{stockId:row.id,servings:1}};
 row.inventory=mp.reserve(mp.allocate([a],[row],()=>null),[row],'2026-12-07','me').get(row.id);
 row.inventory=mp.prepared(row,a,'x','2026-12-08','me');
 assert.deepEqual([i.project(row.inventory).actual,i.project(row.inventory).reserved].map(i.format),['1','0']);
 assert.equal(row.inventory.moves.filter(move=>move.kind==='receive').length,1);
});

test('protected menu preview scales servings, respects dates and shares a lot only once',()=>{
 const {protectedMenuDemand}=require('../src/smart-shopping.js');
 const milk=stock('250','2026-12-10','мл');
 const first=dish('selected','2026-12-09','300','мл');
 first.recipe.serves=2;
 first.mealPlan.servings=4;
 const forecast=(rows,id)=>protectedMenuDemand(mp.allocate(rows,[milk],resolve),id).products[0];
 assert.deepEqual([forecast([first],first.id).need,forecast([first],first.id).missing].map(i.format),['600','350']);
 const competing=dish('earlier','2026-12-08','100','мл');
 assert.equal(i.format(forecast([first,competing],first.id).missing),'450');
 const moved={...first,date:'2026-12-11'};
 assert.equal(i.format(forecast([moved],first.id).missing),'600');
 const canceled={...first,mealPlan:{...first.mealPlan,status:'cancelled'}};
 assert.equal(forecast([canceled],first.id),undefined);
 const noUnit=dish('unknown','2026-12-09','1','ложка');
 assert.equal(protectedMenuDemand(mp.allocate([noUnit],[milk],resolve),noUnit.id).issues[0].reason,'unit');
});
