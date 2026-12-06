(global=>{
 'use strict';
 const live=new Set(['Активна','На карантині','На відновленні','У періоді спокою']);
 const active=row=>!!row&&live.has(row.plant?.status);
 function last(roots,category){
  return roots.flatMap(root=>Object.values(root.choreMarks||{}))
   .filter(mark=>mark.status==='done'&&mark.category===category)
   .sort((a,b)=>(b.completedAt||'').localeCompare(a.completedAt||''))[0];
 }
 function planMark(row,input,clock){
  if(!row||['done','skipped','cancelled'].includes(row.status))return null;
  const status={complete:'done',delay:'moved',skip:'skipped'}[input.action];
  if(!status||status==='moved'&&!global.MPProductivity.dateValid(input.date))return null;
  const category=row.rule.category||'Інше';
  const nextCheck=input.wetNext&&input.soil==='Вологий'&&status==='done'&&category==='Перевірка вологості ґрунту';
  if(nextCheck&&(!global.MPProductivity.dateValid(input.date)||input.date<=clock.date))return null;
  return {...row.mark,status,category,scheduled:row.scheduled,time:row.time,
   completedOn:clock.date,completedAt:clock.now,completedBy:clock.actor,performer:clock.person,
   ...(status==='moved'?{date:input.date}:{}),...(nextCheck?{nextCheck:input.date}:{}),soil:input.soil||'',water:input.water||'',method:input.method||'',
   comment:input.comment||'',...(input.used&&status==='done'?{use:input.used}:{})};
 }
 function materialMarks(item,roots){
  return roots.flatMap(root=>Object.entries(root.choreMarks||{}).filter(([index])=>!root.chore.plantCorrections?.[index]).map(([,mark])=>mark))
   .filter(mark=>mark.status==='done'&&mark.use?.id===item.id&&mark.use.unit===item.unit&&mark.completedAt>(item.since||''));
 }
 function remaining(item,roots){
  return global.MPPets.stock(item,materialMarks(item,roots).map(mark=>({...mark,dose:mark.use.amount,doseUnit:mark.use.unit})));
 }
 function numeric(value){
  const fraction=global.MPPets.rational(value);
  return fraction?Number(fraction.n)/Number(fraction.d):NaN;
 }
 function daysLeft(item,roots,today){
  const marks=materialMarks(item,roots),days=[...new Set(marks.map(mark=>mark.completedOn))].sort();
  if(days.length<2)return null;
  const span=(Date.parse(today)-Date.parse(days[0]))/86400000;
  const used=marks.reduce((total,mark)=>total+numeric(mark.use.amount),0),balance=remaining(item,roots);
  const quantity=balance?.startsWith('-')?0:numeric(balance);
  return span>0&&used>0&&Number.isFinite(quantity)?Math.ceil(quantity*span/used):null;
 }
 function mixture(parts,mode){
  const entries=parts.split('\n').map(line=>line.trim()).filter(Boolean).map(line=>{
   const [name,value]=line.split(';').map(part=>part.trim());return {name,value};
  });
  if(!entries.length||entries.some(row=>!row.name||!(global.MPPets.rational(row.value)?.n>0n)))return null;
  if(mode==='percent'){
   let n=0n,d=1n;
   for(const row of entries){const v=global.MPPets.rational(row.value);n=n*v.d+v.n*d;d*=v.d}
   if(n!==100n*d)return null;
  }
  return entries;
 }
 global.MPPlants={active,last,planMark,remaining,numeric,daysLeft,mixture};
})(typeof window==='undefined'?globalThis:window);
