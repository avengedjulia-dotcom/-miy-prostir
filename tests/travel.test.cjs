const {test}=require('node:test');
const assert=require('node:assert/strict');
const travel=require('../src/travel');
const dateValid=date=>/^2027-04-\d\d$/.test(date);
const trip={from:'2027-04-10',to:'2027-04-11',refs:[],items:[
 {id:'stop',kind:'route',title:'Пункт'},
 {id:'first',kind:'days',title:'День 1',date:'2027-04-10',route:'stop'},
 {id:'second',kind:'days',title:'День 2',date:'2027-04-11'},
 {id:'place',kind:'places',title:'Місце',day:'second',route:'stop'}
]};
test('travel validates dates, stable day/stop references and inventory counts',()=>{
 assert.equal(travel.valid(trip,dateValid),true);
 assert.equal(travel.valid({...trip,to:trip.from},dateValid),false);
 assert.equal(travel.valid({...trip,items:trip.items.slice(1)},dateValid),false);
 for(const item of [{id:'new',kind:'days',title:'Дубль',date:trip.from},{id:'new',kind:'packing',title:'Річ',qty:0},
  {id:'new',kind:'ticket',title:'Квиток',status:'planned',date:trip.to,end:trip.from}]){
  assert.equal(travel.valid({...trip,items:[...trip.items,item]},dateValid),false);
 }
});
test('travel plan and confirmed actuals are separate and deduplicated by ledger ID',()=>{
 const expense={id:'cost',type:'expense',cur:'UAH',amount:12000,posted:true};
 const result=travel.finances([{cost:10000,cur:'UAH',status:'confirmed'},{cost:2500,cur:'EUR',status:'planned'},
  {cost:500,cur:'UAH',status:'cancelled'}],[expense,expense,{id:'refund',type:'refund',refundOf:'cost',cur:'UAH',amount:500,posted:true},
  {id:'other',type:'expense',cur:'UAH',amount:1000,posted:false}],tx=>tx.posted);
 assert.deepEqual(result,new Map([['UAH',{plan:10000n,actual:11500n}],['EUR',{plan:2500n,actual:0n}]]));
});
