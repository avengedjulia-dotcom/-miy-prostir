/* Структура маршруту і розрахунки без запису у фінансовий журнал. */
((root)=>{
 'use strict';
 const kinds={route:'Маршрут',days:'План за днями',places:'Цікаві місця',booking:'Бронювання',
  ticket:'Квитки',stay:'Житло',packing:'Список речей',memory:'Спогади'};
 const reservations=['booking','ticket','stay'];
 const references={tasks:'Справи',events:'Календар',finBudgets:'Бюджет',finTx:'Проведені витрати',finGoals:'Ціль накопичення',finReserves:'Фонд'};
 const statuses={planned:'Заплановано',confirmed:'Підтверджено',cancelled:'Скасовано'};
 const inPeriod=(date,trip)=>date>=trip.from&&date<=trip.to;
 function valid(trip,dateValid){
  if(!dateValid(trip.from)||!dateValid(trip.to)||trip.from>trip.to||trip.items.length>250)return false;
  const byId=new Map(trip.items.map(item=>[item.id,item]));
  const days=new Set();
  if(byId.size!==trip.items.length)return false;
  for(const item of trip.items){
   if(!Object.hasOwn(kinds,item.kind)||!item.id||!item.title)return false;
   if((item.kind==='days'&&!item.date)||[item.date,item.end].some(date=>date&&(!dateValid(date)||!inPeriod(date,trip))))return false;
   if(item.end&&(!item.date||item.end<item.date||item.date===item.end&&item.time&&item.endTime&&item.endTime<item.time))return false;
   if(item.kind==='days'){
    if(days.has(item.date))return false;
    days.add(item.date);
   }
   if((item.route&&byId.get(item.route)?.kind!=='route')||(item.day&&byId.get(item.day)?.kind!=='days'))return false;
   if(item.expense&&!trip.refs.some(ref=>ref.kind==='finTx'&&ref.id===item.expense))return false;
   if(item.kind==='packing'&&(!Number.isInteger(item.qty)||item.qty<1||item.qty>9999))return false;
   if(reservations.includes(item.kind)&&(!Object.hasOwn(statuses,item.status)||
      item.cost!=null&&(!Number.isSafeInteger(item.cost)||item.cost<0)))return false;
  }
  return true;
 }
 function finances(items,expenses,posted,planned=[]){
  const totals=new Map();
  const add=(cur,kind,amount)=>{
   if(!cur||!Number.isSafeInteger(amount))return;
   if(!totals.has(cur))totals.set(cur,{plan:0n,actual:0n});
   totals.get(cur)[kind]+=BigInt(amount);
  };
  for(const row of planned)add(row.cur,'plan',row.amount);
  for(const item of items)if(item.status!=='cancelled'&&item.cost!=null)add(item.cur,'plan',item.cost);
  const trusted=new Map(expenses.filter(posted).map(tx=>[tx.id,tx]));
  for(const tx of trusted.values()){
   if(tx.type==='expense')add(tx.cur,'actual',tx.amount);
   if(tx.type==='refund'&&trusted.get(tx.refundOf)?.type==='expense')add(tx.cur,'actual',-tx.amount);
  }
  return totals;
 }
 const api={kinds,reservations,references,statuses,inPeriod,valid,finances};
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.MPTravel=api;
})(globalThis);
