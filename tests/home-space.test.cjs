const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const vm=require('node:vm');
const context={window:{}};
vm.runInNewContext(fs.readFileSync(require.resolve('../src/home-space.js'),'utf8'),context);
const home=context.window.MPHome;
const rows=[
 {id:'h',title:'Дім',homeType:'space'},
 {id:'r',title:'Спальня',homeType:'room',spaceId:'h'},
 {id:'p',title:'Шафа',homeType:'place',roomId:'r'},
 {id:'s',title:'Полиця',homeType:'place',roomId:'r',parentId:'p'}
];
test('validates nested storage and computes the useful location path',()=>{
 const item={id:'x',homeType:'item',roomId:'r',placeId:'s'};
 assert.equal(home.validLocation(rows,item),true);
 assert.equal(home.path(rows,item),'Дім → Спальня → Шафа → Полиця');
 assert.equal(home.validLocation(rows,{...rows[2],parentId:'s'}),false);
 assert.equal(home.validLocation(rows,{...item,roomId:'another'}),false);
});
test('a move preserves identity and has one history entry on replay',()=>{
 const original={id:'x',homeType:'item',roomId:'r',placeId:'s'};
 const moved=home.move(original,'two','','A',1);
 assert.equal(moved.id,original.id);
 assert.equal(moved.moves.length,1);
 assert.equal(home.move(moved,'two','','A',2),moved);
 assert.equal(original.roomId,'r');
});
test('shared entries cannot reference personal locations and private details are owner only',()=>{
 const privateRoom={...rows[1],private:true,author:'A'};
 assert.equal(home.accessible(privateRoom,'A'),true);
 assert.equal(home.accessible(privateRoom,'B'),false);
 assert.equal(home.validLocation([privateRoom],{id:'x',homeType:'item',roomId:'r'}),false);
});
test('archiving leaves children intact and duplicate expense links count once',()=>{
 const archived={...rows[1],archived:true};
 const costs=home.totals([{roomId:'r',txIds:['e']},{roomId:'r',txIds:['e','future']}],
  [{id:'e',type:'expense',cur:'UAH',amount:100000},{id:'future',type:'expense',cur:'UAH',amount:500,status:'planned'}],'r');
 assert.equal(home.active(archived),false);
 assert.equal(home.validLocation([rows[0],archived],{id:'x',homeType:'item',roomId:'r'}),true);
 assert.equal(costs.UAH,100000);
});
