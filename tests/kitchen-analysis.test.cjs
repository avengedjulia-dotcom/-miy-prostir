const test=require('node:test');
const assert=require('node:assert/strict');
global.window=global;
require('../src/home-inventory.js');
require('../src/home-food.js');
require('../src/finance-ledger.js');
require('../src/smart-shopping.js');
require('../src/kitchen-analysis.js');
const {analyze}=global.MPKitchenAnalysis;
const day='2026-02-03';
const movement=(id,kind,qty,extra={})=>({id,lot:'lot',kind,qty,date:day,...extra});
const stock=(id,unit,category,moves)=>({id,inventory:{group:'food',unit,category,moves}});
const report=(values={})=>analyze({stocks:[],shopping:[],plans:[],transactions:[],start:'2026-02-01',end:day,today:day,...values});

test('keeps incompatible units separate and excludes expired or uncertain lots from the available product count',()=>{
 const result=report({stocks:[
  stock('milk','мл','Молочні',[
   movement('received','receive','500000000',{meta:{expiry:day}}),movement('held','reserve','200000000'),
   movement('used','consume','100000000',{reserve:'held'}),movement('waste','discard','50000000',{foodReason:'Зіпсувався'})]),
  stock('oats','г','Крупи',[movement('oats','opening','5000000',{meta:{expiry:'2026-02-02'}})]),
  stock('rice','г','Крупи',[movement('rice','opening','3000000')])
 ]});
 assert.deepEqual(result.stock,{available:1,expiring:1,expired:1,unknown:1,invalid:0});
 assert.deepEqual(result.units.get('мл'),{free:250000000n,held:100000000n});
 assert.deepEqual(result.units.get('г'),{free:8000000n,held:0n});
 assert.deepEqual(result.movement.get('2026-02|мл'),{received:500000000n,used:100000000n,discarded:50000000n});
 assert.equal(result.reasons.get('Зіпсувався'),1n);
});

test('counts only posted money once, with separate currencies, refunds and period boundaries',()=>{
 const items=[stock('milk','мл','Молочні',[movement('r','receive','1000000',{meta:{tx:'paid'}})]),
  stock('rice','г','Крупи',[])];
 const shopping=[{id:'a',inventoryId:'milk',txId:'paid',shoppingRefund:{payments:['refund']}},
  {id:'b',inventoryId:'rice'},{id:'foreign',inventoryId:'rice',txId:'foreign-paid'}];
 const tx=(id,type,amount,extra={})=>({id,type,amount,cur:'UAH',date:day,...extra});
 const result=report({stocks:items,shopping,transactions:[
  tx('paid','expense',12500,{shopIds:['a','b']}),tx('paid','expense',12500,{shopIds:['a','b']}),
  tx('refund','refund',2300),tx('foreign-paid','expense',500,{cur:'EUR'}),
  tx('mixed','expense',999,{shopIds:['a','not-visible']}),tx('old','expense',5,{date:'2026-01-31',shopIds:['a']}),
  tx('planned','expense',300,{status:'planned',shopIds:['a']})
 ]});
 assert.deepEqual([...result.expense],[['UAH',{paid:12500n,refund:2300n}],['EUR',{paid:500n,refund:0n}]]);
 assert.equal(result.categories.get('Спільний чек|UAH'),12500n);
 assert.equal(result.monthly.get('2026-02|UAH'),10200n);
});

test('distinguishes present open demand, acquisitions, partial receipt and cooked plans',()=>{
 const line={id:'demand',inventoryId:'milk',list:'all'};
 const purchase={id:'purchase',inventoryId:'milk',list:'bought',
  shoppingPurchase:{id:'one',sourceId:'demand',dateLocal:day,quantity:'200000000',deferred:true},
  shoppingReceipts:[{id:'partial',quantity:'100000000'}]};
 const result=report({stocks:[stock('milk','мл','Молочні',[])],shopping:[line,purchase,purchase],
  sessions:[{id:'session',cook:{date:day,completedAt:100,menuId:'b'}}],plans:[{id:'a',date:day},{id:'b',date:day,mealPlan:{status:'cooked'}},{id:'c',date:day,mealPlan:{status:'cancelled'}}]});
 assert.deepEqual(result.order,{open:1,acquired:1,pending:1,returns:0,exchanges:0});
 assert.deepEqual(result.menu,{planned:1,cooked:1,cancelled:1,skipped:0,served:0});
 assert.equal(report().expense.size,0);
});

test('a partially received acquisition from last month remains pending in the current month',()=>{
 const purchase={id:'purchase',inventoryId:'milk',list:'bought',
  shoppingPurchase:{id:'event',sourceId:'demand',dateLocal:'2026-01-31',quantity:'200000000',deferred:true},
  shoppingReceipts:[{id:'first',quantity:'100000000'}]};
 const data={stocks:[stock('milk','мл','Молочні',[])],shopping:[
  {id:'demand',inventoryId:'milk',list:'all'},purchase,purchase]};
 assert.equal(report(data).order.acquired,0);
 assert.equal(report(data).order.pending,1);
 purchase.shoppingReceipts.push({id:'second',quantity:'100000000'});
 assert.equal(report(data).order.pending,0);
});

test('only fully classified food receipts and their posted refunds enter food spending',()=>{
 const milk=stock('milk','мл','Молочні',[]),rice=stock('rice','г','Крупи',[]);
 const other=stock('unknown','г','Інше',[]),uncategorized=stock('uncategorized','г',undefined,[]);
 const soap=stock('soap','шт','Гігієна',[]);soap.inventory.group='household';
 const cases=[
  ['food',rice,true],['mixed',soap,false],['other',other,false],
  ['unknown',uncategorized,false],['hidden',rice,false],['missing-anchor',rice,false]
 ];
 for(const [id,second,eligible] of cases){
  const root={id,inventoryId:'milk',shoppingReceiptId:id,shoppingRefund:{payments:['refund']},
   shoppingReceipt:{lines:[{id,productId:'milk'},{id:id+'-2',productId:second.id}]}};
  const line={id:id+'-2',inventoryId:second.id,shoppingReceiptId:id};
  const shopping=id==='hidden'?[root]:id==='missing-anchor'?[line]:[root,line];
  const result=report({stocks:[milk,second],shopping,transactions:[
   {id:'paid',type:'expense',amount:1000,cur:'UAH',date:day,shopIds:id==='missing-anchor'?[line.id]:[id]},
   {id:'refund',type:'refund',amount:200,cur:'UAH',date:day,refundOf:'paid'}
  ]});
  assert.deepEqual(result.expense.get('UAH'),eligible?{paid:1000n,refund:200n}:undefined,id);
 }
});

test('read-only review counts invalid journals, duplicate purchases, contradictory statuses and incomplete links',()=>{
 const receipt={id:'lost',inventoryId:'food',list:'bought',shoppingReceiptId:'missing'};
 const invalid={id:'bad',inventoryId:'food',list:'all',
  shoppingPurchase:{id:'same-event',sourceId:'unknown',quantity:'1000000',deferred:true},
  shoppingReceipts:[{id:'too-large',quantity:'2000000'}]};
 const data={stocks:[stock('food','г','Крупи',[]),stock('bad-stock','г','Крупи',[
  movement('x','opening','1000000'),movement('x','receive','1000000')
 ])],visibleFoodIds:new Set(['food','bad-stock','filtered-food']),
  shopping:[receipt,invalid,{...invalid,id:'duplicate',list:'bought'},
   {...invalid,id:'unavailable-product',cat:'food',inventoryId:'not-available'},
   {...invalid,id:'filtered-product',cat:'food',inventoryId:'filtered-food'}]};
 const original=structuredClone(data);
 const result=report(data);
 assert.equal(result.stock.invalid,1);
 assert.equal(result.review,3);
 assert.equal(result.receiptReview,1);
 assert.equal(result.order.pending,0);
 assert.deepEqual(data,original);
});
