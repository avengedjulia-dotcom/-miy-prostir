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
