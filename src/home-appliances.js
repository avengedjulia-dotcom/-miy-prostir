(window=>{
 'use strict';
 const statuses=['Працює','Потребує обслуговування','Потребує ремонту','У ремонті','Не використовується','Замінено','Продано','Списано','В архіві'];
 const categories=['Кухонна техніка','Холодильники та морозильники','Пральні та сушильні машини','Посудомийні машини','Кліматична техніка','Опалення','Водонагрівачі','Пилососи','Електроніка','Комп’ютери','Телевізори','Мережеве обладнання','Освітлення','Дрібна побутова техніка','Інструменти','Інше'];
 const kinds={warranties:'Гарантії',supplies:'Витратні матеріали',faults:'Несправності',repairs:'Ремонти'};
 const inactive=row=>!row||!window.MPHome.active(row)||statuses.slice(5).includes(row.appliance?.status);
 function warranty(row,today,threshold=14){
  const {dateValid,dayNumber}=window.MPProductivity;
  if(!dateValid(row.end)||row.start>today)return 'Не вказано';
  const days=dayNumber(row.end)-dayNumber(today);
  return days<0?'Завершилась':days<=threshold?'Скоро завершиться':'Діє';
 }
 function refs(row){
  return [...new Set([...(row.txIds||[]),...['faults','repairs','supplies','service'].flatMap(kind=>(row.appliance?.[kind]||[]).flatMap(entry=>entry.txIds||[]))])];
 }
 function expenses(rows,operations,{from='',to=''}={}){
  return window.MPHome.totals(rows.map(row=>({...row,txIds:refs(row)})),operations.filter(tx=>(!from||tx.date>=from)&&(!to||tx.date<=to)));
 }
 function upsert(rows,record){
  return rows.some(row=>row.id===record.id)?rows.map(row=>row.id===record.id?record:row):[...rows,record];
 }
 function history(row,service=[]){
  const data=row.appliance;
  return [
   ...(row.acquired?[{id:row.id+':purchase',date:row.acquired,title:'Придбання'}]:[]),
   ...(data.start?[{id:row.id+':start',date:data.start,title:'Початок експлуатації'}]:[]),
   ...(row.moves||[]).map((move,index)=>({id:row.id+':move:'+index,date:new Date(move.at).toISOString().slice(0,10),title:'Переміщення',roomId:move.roomId})),
   ...(data.events||[]),...service
  ].sort((a,b)=>b.date.localeCompare(a.date)||b.id.localeCompare(a.id));
 }
 window.MPAppliances={statuses,categories,kinds,inactive,warranty,refs,expenses,upsert,history};
})(window);
