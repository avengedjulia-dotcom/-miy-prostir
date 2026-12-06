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
  return {...row.mark,status,category,scheduled:row.scheduled,time:row.time,
   completedOn:clock.date,completedAt:clock.now,completedBy:clock.actor,performer:clock.person,
   ...(status==='moved'?{date:input.date}:{}),soil:input.soil||'',water:input.water||'',method:input.method||'',
   comment:input.comment||'',...(input.used&&status==='done'?{use:input.used}:{})};
 }
 function remaining(item,roots){
  const marks=roots.flatMap(root=>Object.entries(root.choreMarks||{}).filter(([index])=>!root.chore.plantCorrections?.[index]).map(([,mark])=>mark))
   .filter(mark=>mark.use?.id===item.id&&mark.completedAt>(item.since||''))
   .map(mark=>({...mark,dose:mark.use.amount,doseUnit:mark.use.unit}));
  return global.MPPets.stock(item,marks);
 }
 function mixture(parts,mode){
  const entries=parts.split('\n').map(line=>line.trim()).filter(Boolean).map(line=>{
   const [name,value]=line.split(';').map(part=>part.trim());return {name,value};
  });
  if(!entries.length||entries.some(row=>!row.name||!global.MPPets.rational(row.value)))return null;
  if(mode==='percent'){
   let n=0n,d=1n;
   for(const row of entries){const v=global.MPPets.rational(row.value);n=n*v.d+v.n*d;d*=v.d}
   if(n!==100n*d)return null;
  }
  return entries;
 }
 global.MPPlants={active,last,planMark,remaining,mixture};
})(typeof window==='undefined'?globalThis:window);
