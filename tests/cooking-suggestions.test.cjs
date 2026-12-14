const {test}=require('node:test');
const assert=require('node:assert/strict');
for(const name of ['home-inventory','home-food','recipe-book','meal-plans','cooking-suggestions'])require('../src/'+name+'.js');
const cooking=global.MPCookingSuggestions,inventory=global.MPInventory;
const day='2026-12-14';
function stock(amount,expiry='2026-12-16',reserved='0'){
 return {id:'milk',title:'Молоко',inventory:{group:'food',unit:'мл',moves:[
  {id:'opening',lot:'lot',kind:'receive',qty:String(inventory.quantity(amount)),date:day,meta:{expiry}},
  ...reserved==='0'?[]:[{id:'hold',lot:'lot',kind:'reserve',qty:String(inventory.quantity(reserved)),date:day}]
 ]}};
}
const recipe=(id='porridge',quantity='600',unit='мл')=>({id,title:id,serves:4,book:{
 ingredients:[{id:'milk-line',name:'Молоко',productId:'milk',quantity,unit}] }});
const evaluate=(recipes,stocks,planned=[],servings=4)=>cooking.evaluate({
 candidates:recipes.map((recipe,slot)=>({recipe,slot,servings})),stocks,planned,resolve:dish=>dish.recipe,visible:()=>true,day
});
test('exact shortage, confirmed quantities and stock deadline priority',()=>{
 let [result]=evaluate([recipe()],[stock('400')]);
 assert.equal(result.missing[0].entry.missing,200000000n);
 assert.equal(result.near,true);
 assert.equal(result.expiring.length,1);
 assert.equal(cooking.purchaseNeeds([result],new Map([['milk',150000000n]]))[0].add,50000000n);
 [result]=evaluate([recipe()],[stock('600')]);
 assert.equal(result.ready,true);
});
test('portion scaling is exact and indivisible items round upward',()=>{
 assert.deepEqual(cooking.scale({quantity:'3',unit:'шт'},4,2),{quantity:'2',rounded:true});
 assert.equal(evaluate([recipe()],[stock('400')],[],2)[0].ready,true);
});
test('reserves, expiry, unknown quantity and unsuitable units cannot imply availability',()=>{
 assert.equal(evaluate([recipe()],[stock('600',undefined,'200')])[0].missing[0].entry.missing,200000000n);
 assert.equal(evaluate([recipe()],[stock('600','2026-12-13')])[0].ready,false);
 assert.equal(evaluate([recipe()],[stock('600','')])[0].review,true);
 assert.equal(evaluate([recipe('x','')],[stock('600')])[0].review,true);
 assert.equal(evaluate([recipe('x','200','г')],[stock('600')])[0].review,true);
});
test('a planned dish and a selected group share one physical lot without double counting',()=>{
 const scheduled={id:'planned',date:day,recipe:recipe('planned','200'),mealPlan:{status:'planned',servings:4}};
 const results=evaluate([recipe('a','300'),recipe('b','300')],[stock('600')],[scheduled]);
 assert.equal(results.flatMap(result=>result.lines).reduce((sum,item)=>sum+item.entry.assigned,0n),400000000n);
 assert.equal(cooking.purchaseNeeds(results,new Map())[0].missing,200000000n);
});
test('substitutions are explicit and critical ingredient gaps cannot rank as almost ready',()=>{
 const input=recipe(),line=input.book.ingredients[0];
 line.critical=true;line.substitutes=['Йогурт'];
 assert.equal(evaluate([input],[stock('400')])[0].near,false);
 const other={...stock('600'),id:'yogurt',title:'Йогурт'};
 const args={candidates:[{recipe:input,slot:0,servings:4}],stocks:[other],planned:[],resolve:()=>null,visible:()=>true,day};
 assert.equal(cooking.evaluate(args)[0].review,true);
 const [result]=cooking.evaluate({...args,choices:{porridge:{'milk-line':'yogurt'}}});
 assert.equal(result.ready,true);
 assert.equal(result.lines[0].line.replacement,true);
 assert.equal(line.productId,'milk');
});
