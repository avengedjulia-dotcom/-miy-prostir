(window=>{
 'use strict';
 const scale=1000000n;
 function quantity(value){
  const match=/^(\d{1,9})(?:[.,](\d{1,6}))?$/.exec(String(value??'').trim());
  return match?BigInt(match[1])*scale+BigInt((match[2]||'').padEnd(6,'0')):null;
 }
 function display(value){
  const fraction=String(value%scale).padStart(6,'0').replace(/0+$/,'');
  return String(value/scale)+(fraction?','+fraction:'');
 }
 function history(meter,zone){
  const all=(meter.readings||[]).filter(r=>r.zone===zone&&r.status!=='Чернетка');
  const old=new Set(all.map(r=>r.corrects).filter(Boolean));
  return all.filter(r=>!old.has(r.id)).sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
 }
 function consumption(previous,current,coefficient='1'){
  const a=quantity(previous?.value),b=quantity(current.value),k=quantity(coefficient);
  if(a===null||b===null||k===null||k===0n)return null;
  let amount=b-a;
  if(amount<0n){
   if(current.transition==='reset')return null;
   const limit=quantity(current.limit);
   if(current.transition!=='rollover'||limit===null||limit<=a||limit<=b)return null;
   amount=limit-a+b;
  }
  return (amount*k+scale/2n)/scale;
 }
 function cost(service,from,to){
  const tariffs=service.tariffs||[],parts=[],warnings=[];
  const active=(zone,date)=>tariffs.filter(t=>t.zone===zone&&t.start<=date&&(!t.end||t.end>=date)).sort((a,b)=>b.start.localeCompare(a.start))[0];
  for(const meter of service.meters||[])for(const zone of meter.zones||[]){
   const values=history(meter,zone);
   const relevant=values.filter(row=>row.date>=from&&row.date<=to);
   if((!relevant.length||values.length<2)&&meter.status==='Активний')warnings.push('Бракує показань · '+meter.title+' · '+zone);
   for(let i=1;i<values.length;i++){
    const before=values[i-1],after=values[i];
    if(after.date<=from||after.date>to)continue;
    if(before.date<from){warnings.push('Потрібне показання на початок періоду · '+zone);continue}
    const amount=consumption(before,after,meter.coefficient);
    if(amount===null){warnings.push('Перехід або помилка показання · '+zone);continue}
    const tariff=active(zone,before.date)||active(zone,after.date);
    if(!tariff||tariff.currency!==service.currency||tariff.start>before.date||tariff.end&&window.MPProductivity.dayNumber(tariff.end)+1<window.MPProductivity.dayNumber(after.date)||
      tariffs.some(t=>t.zone===zone&&t.start>before.date&&t.start<after.date)){
     warnings.push('Потрібне показання на межі тарифу · '+zone);continue;
    }
    const rate=quantity(tariff.price),tax=quantity(tariff.tax||'0');
    if(rate===null||tax===null){warnings.push('Некоректний тариф · '+zone);continue}
    const extra=window.MPFinanceLedger.digits(service.currency),den=scale*scale*scale*100n;
    const num=amount*rate*(100n*scale+tax)*10n**BigInt(extra);
    const minor=(num+den/2n)/den;
    parts.push({meter:meter.id,zone,unit:meter.unit,amount:display(amount),minor});
   }
  }
  const fixed=active('',to);
  if(fixed&&fixed.currency!==service.currency)warnings.push('Валюта абонплати відрізняється');
  const fixedMinor=fixed&&fixed.currency===service.currency?BigInt(fixed.fixed||0):0n;
  const sum=parts.reduce((total,part)=>total+part.minor,fixedMinor);
  return {total:sum,parts,warnings:[...new Set(warnings)]};
 }
 function billState(bill,operations,today){
  const map=new Map(operations.map(tx=>[tx.id,tx]));
  let paid=0;
  for(const [id,amount] of Object.entries(bill.allocations||{})){
   const tx=map.get(id);
   if(tx&&window.MPFinanceLedger.posted(tx)&&tx.cur===bill.currency&&['expense','refund'].includes(tx.type))paid+=tx.type==='refund'?-amount:amount;
  }
  const outstanding=bill.official==null?null:bill.official-paid;
  const status=['Оскаржується','Скасовано'].includes(bill.status)?bill.status:outstanding===null?
   (bill.estimate==null?'Очікується':'Розраховано'):outstanding<=0?'Сплачено':
   paid>0?'Частково сплачено':bill.due&&bill.due<today?'Прострочено':'Нараховано';
  return {paid,outstanding,status,credit:outstanding===null?0:Math.max(0,-outstanding)};
 }
 function csv(value){
  const text=String(value??'');
  return '"'+(/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(text)?"'"+text:text).replaceAll('"','""')+'"';
 }
 window.MPUtilities={quantity,display,history,consumption,cost,billState,csv};
})(window);
