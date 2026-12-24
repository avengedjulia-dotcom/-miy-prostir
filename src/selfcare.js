/* Локальні календарні дати і порядок особистого догляду. */
((root)=>{
 'use strict';
 const days=['Понеділок','Вівторок','Середа','Четвер','П’ятниця','Субота','Неділя'];
 const periods={morning:'Ранковий догляд',evening:'Вечірній догляд'};
 function validDates(opened,expires,dateValid){
  return (!opened||dateValid(opened))&&(!expires||dateValid(expires))&&(!opened||!expires||opened<=expires);
 }
 function expiry(date,today){
  return !date?'Невідомо':date===today?'Сьогодні':date>today?'Майбутня дата':'Дата минула';
 }
 const rank=(row,day)=>day==null?row.care.order:row.care.dayOrder?.[day]??row.care.order;
 function ordered(rows,period,day=null){
  return rows.filter(row=>row.care.kind==='routine'&&row.care.period===period&&
   (day==null||row.care.days.includes(day))).sort((a,b)=>rank(a,day)-rank(b,day)||a.id.localeCompare(b.id));
 }
 function move(rows,id,direction,day=null){
  const index=rows.findIndex(row=>row.id===id);
  if(index<0||!rows[index+direction])return null;
  const neighbor=rank(rows[index+direction],day);
  const edge=rows[index+direction*2];
  const value=edge?neighbor+(rank(edge,day)-neighbor)/2:neighbor+direction;
  return Number.isFinite(value)&&value!==neighbor&&(!edge||value!==rank(edge,day))?value:null;
 }
 const api={days,periods,validDates,expiry,rank,ordered,move};
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.MPSelfCare=api;
})(globalThis);
