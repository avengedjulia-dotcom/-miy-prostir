const assert=require('node:assert/strict');
const test=require('node:test');
const shopping=require('../src/smart-shopping.js');
test('confirmed manual and menu demand add exactly once for a canonical product',()=>{
 const row={id:'milk',inventoryId:'canonical',inventoryNeed:'400000000'};
 const menu={key:'menu:milk',productId:'canonical',amount:'600000000'};
 const next=shopping.attach(row,menu);
 assert.equal(next.inventoryNeed,'1000000000');
 assert.equal(next.shoppingSources['manual:milk'].amount,'400000000');
 assert.equal(shopping.attach(next,menu),next);
 assert.throws(()=>shopping.attach(row,{...menu,productId:'different'}));
});
test('five receipt lines retain every minor unit after discount',()=>{
 const lines=['a','b','c','d','e'].map((id,index)=>({id,gross:7001+index}));
 const receipt=shopping.receipt(lines,10000);
 assert.equal(receipt.total,25015);
 assert.equal(receipt.lines.reduce((sum,line)=>sum+line.discount,0),10000);
 assert.equal(receipt.lines.reduce((sum,line)=>sum+line.net,0),25015);
 assert.throws(()=>shopping.receipt([...lines,lines[0]],0));
 assert.throws(()=>shopping.receipt(lines,40000));
});
test('aisles follow user order with duplicate headings removed',()=>{
 assert.deepEqual(shopping.aisleOrder(' Молочні\nОвочі\nМолочні'),['Молочні','Овочі']);
});
test('returns count against the original purchase and thresholds use physical stock',()=>{
 assert.equal(shopping.returnable('5000000',[{quantity:'2000000'}]),3000000n);
 const item={minimum:'5',desired:'10',moves:[
  {id:'receipt',lot:'stock',kind:'receive',qty:'4000000'},
  {id:'hold',lot:'stock',kind:'reserve',qty:'2000000'}
 ]};
 assert.equal(shopping.refill(item),6000000n);
});
test('receipt OCR suggestions omit summary lines and preserve decimal text',()=>{
 assert.deepEqual(shopping.ocrLines('Молоко 42,50\nРазом 42,50\nнеясний рядок'),[{name:'Молоко',price:'42,50'}]);
});
test('tax already included is not added again, and added tax reconciles the exact total',()=>{
 const lines=[{id:'a',gross:1001},{id:'b',gross:2000}];
 const included=shopping.taxedReceipt(lines,1,'included',500);
 assert.equal(included.total,3000);
 assert.equal(included.beforeTax,2500);
 const addition=shopping.taxedReceipt(lines,1,'added',503);
 assert.equal(addition.total,3503);
 assert.equal(addition.lines.reduce((sum,line)=>sum+line.net,0),3503);
 assert.throws(()=>shopping.taxedReceipt([{...lines[0],tax:10}],0,'added',10));
});
test('return allocation uses explicit lot quantities and checks free stock',()=>{
 const lots=[{id:'a',actual:2000000n,reserved:0n},{id:'b',actual:3000000n,reserved:1000000n}];
 assert.deepEqual(shopping.allocateReturn(lots,new Map([['a','2'],['b','2']]),5000000n),{
  total:4000000n,parts:[{lot:'a',quantity:'2000000'},{lot:'b',quantity:'2000000'}]
 });
 assert.throws(()=>shopping.allocateReturn(lots,new Map([['b','3']]),5000000n));
 assert.throws(()=>shopping.allocateReturn(lots,new Map([['a','2'],['b','2']]),3000000n));
});
test('receipt preview separates multiplied quantities and unverified tax or return lines',()=>{
 const result=shopping.inspectReceipt('Чай 2 × 25,00 = 50,00\nМолоко | 1 | л | 42,50\nПДВ 7% 2,00\nПовернення -25,00\n?? слід OCR\nРазом 92,50');
 assert.deepEqual(result.lines,['Чай | 2 | шт | 50,00','Молоко | 1 | л | 42,50']);
 assert.equal(result.review.length,4);
});
test('line taxes at different rates stay exact with discount timing',()=>{
 const lines=[{id:'a',gross:5000,tax:350,taxRate:'7%'},{id:'b',gross:5000,tax:1000,taxRate:'20%'}];
 for(const timing of ['before','after']){
  const result=shopping.taxedReceipt(lines,999,'added',0,timing);
  assert.equal(result.total,10351);
  assert.equal(result.lines.reduce((sum,line)=>sum+line.net,0),result.total);
  assert.equal(result.lines[1].taxRate,'20%');
 }
});
