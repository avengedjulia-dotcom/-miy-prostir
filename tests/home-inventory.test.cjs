const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../src/home-inventory.js');
const i=global.MPInventory;
const movement=(id,kind,lot,qty,extra={})=>({id,kind,lot,qty:String(i.quantity(qty)),date:'2026-12-05',...extra});
const receive=(item,id,qty,meta={})=>i.append(item,movement(id,'receive',id,qty,{meta}));
test('pack size, exact conversions and incompatible units',()=>{
 assert.equal(i.convert('2','упак.',{unit:'г',pack:'900'}),i.quantity('1800'));
 assert.equal(i.convert('3','упак.',{unit:'л',pack:'1,5'}),i.quantity('4,5'));
 assert.equal(i.convert('1000','мл',{unit:'л'}),i.quantity('1'));
 assert.equal(i.convert('1','кг',{unit:'г'}),i.quantity('1000'));
 assert.equal(i.convert('1','г',{unit:'мл'}),null);
 assert.equal(i.convert('2','г',{unit:'мл',equivalentUnit:'г',equivalent:'1,5'}),i.quantity('3'));
 assert.equal(i.convert('1','упак.',{unit:'г'}),null);
 assert.equal(i.quantity('1/0'),null);
 assert.equal(i.quantity('1/3'),null);
});
test('separate batches retain expiry and transfer conserves physical stock',()=>{
 let milk=receive({unit:'мл'},'a','500',{expiry:'2026-12-10',place:'fridge'});
 milk=receive(milk,'b','1000',{expiry:'2026-12-15',place:'fridge'});
 assert.equal(i.project(milk).actual,i.quantity('1500'));
 const transfer=movement('transfer','transfer','a','200',{to:'c',meta:{place:'kitchen'}});
 milk=i.append(milk,transfer);
 assert.equal(i.project(milk).actual,i.quantity('1500'));
 assert.equal(i.project(milk).lots.get('c').expiry,'2026-12-10');
 assert.strictEqual(i.append(milk,transfer),milk);
 assert.throws(()=>i.append(milk,{...transfer,qty:'1'}),/duplicate/);
 assert.deepEqual(i.offer(milk,i.quantity('600'),'2026-12-11'),{allocation:[{lot:'b',qty:i.quantity('600')}],missing:0n});
});
test('reserving and consuming updates the same available balance once',()=>{
 let item=receive({unit:'г'},'a','1000');
 item=i.append(item,movement('reservation','reserve','a','300'));
 let state=i.project(item);
 assert.deepEqual([state.actual,state.reserved,state.available],['1000','300','700'].map(i.quantity));
 assert.throws(()=>i.append(item,movement('excess','use','a','800')),/shortage/);
 item=i.append(item,movement('usage','consume','a','300',{reserve:'reservation'}));
 state=i.project(item);
 assert.deepEqual([state.actual,state.reserved,state.available],['700','0','700'].map(i.quantity));
 assert.throws(()=>i.append(item,movement('repeat','consume','a','300',{reserve:'reservation'})),/reserve/);
});
test('fractional medication and plant material remain exact',()=>{
 for(const [unit,start,used,end] of [['таблетка','10','1/4','9,75'],['л','5','1,5','3,5']]){
  const item=receive({unit},'a',start),use=movement('use','use','a',used);
  const next=i.append(item,use);
  assert.equal(i.format(i.project(i.append(next,use)).actual),end);
 }
});
test('menu shortage and usage-based forecast ignore reservations and transfers',()=>{
 let item=receive({unit:'г'},'a','800');
 item=i.append(item,movement('use1','use','a','100'));
 item=i.append(item,movement('use2','use','a','100',{date:'2026-12-06'}));
 assert.equal(i.forecast(item,'2026-12-06').left,6);
 item=i.append(item,movement('reserved','reserve','a','200'));
 assert.deepEqual(i.demand(item,'600','г','2026-12-06'),{needed:i.quantity('600'),available:i.quantity('400'),reserved:i.quantity('200'),missing:i.quantity('200')});
});
test('five positions sharing one receipt refer to one financial operation',()=>{
 const home={window:{}};
 require('node:vm').runInNewContext(require('node:fs').readFileSync(require.resolve('../src/home-space.js'),'utf8'),home);
 const items=Array.from({length:5},(_,index)=>receive({unit:'шт'},'a'+index,'1',{tx:'receipt'}));
 const totals=home.window.MPHome.totals([{txIds:i.financialReferences(items)}],
  [{id:'receipt',type:'expense',amount:100000,cur:'UAH'}]);
 assert.equal(totals.UAH,100000);
});
