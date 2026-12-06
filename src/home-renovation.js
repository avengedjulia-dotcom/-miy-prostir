(window=>{
 'use strict';
 const units=['шт','м','м²','л','кг','упак.'];
 const remaining=row=>Math.max(0,Math.round((Number(row.need)-Number(row.bought||0))*1e6)/1e6);
 const stages=row=>row.renovation.stages||[];
 const ids=row=>new Set([...(row.taskIds||[]),...stages(row).flatMap(stage=>stage.taskIds||[])]);
 const txIds=row=>new Set([...(row.txIds||[]),...stages(row).flatMap(stage=>stage.txIds||[]),...(row.renovation.materials||[]).flatMap(material=>material.txIds||[])]);
 function blocked(stage,stages){
  return (stage.dependencies||[]).some(id=>stages.find(candidate=>candidate.id===id)?.status!=='Завершено');
 }
 function cycle(rows,id,deps){
  return window.MPProductivity.hasCycle(rows,id,deps);
 }
 function progress(row,tasks){
  const weights=stages(row).map(stage=>{
   const linked=tasks.filter(task=>stage.taskIds?.includes(task.id));
   const weight=Number(stage.weight)||1;
   return [weight,stage.status==='Завершено'?1:linked.length?linked.filter(task=>task.done).length/linked.length:0];
  });
  if(!weights.length){
   const linked=tasks.filter(task=>ids(row).has(task.id));
   return linked.length?Math.round(100*linked.filter(task=>task.done).length/linked.length):null;
  }
  return Math.round(100*weights.reduce((sum,[weight,done])=>sum+weight*done,0)/weights.reduce((sum,[weight])=>sum+weight,0));
 }
 function budget(row,operations,peers,convert){
  const linked=txIds(row),shared=new Set(peers.filter(peer=>peer.id!==row.id).flatMap(peer=>[...txIds(peer)]));
  let actual=0,missing=0,ambiguous=0;
  const categories={};
  for(const tx of operations){
   if(!linked.delete(tx.id)||!['expense','refund','fee'].includes(tx.type)||!window.MPFinanceLedger.posted(tx))continue;
   if(shared.has(tx.id)){ambiguous++;continue}
   const amount=convert(tx,row.renovation.currency);
   if(!Number.isSafeInteger(amount)||!Number.isSafeInteger(actual+amount)){missing++;continue}
   const value=tx.type==='refund'?-amount:amount;
   actual+=value;
   const category=tx.catId||'other';
   categories[category]=(categories[category]||0)+value;
  }
  const plan=row.renovation.budget||0;
  return {actual,plan,available:plan-actual,missing,ambiguous,categories};
 }
 window.MPRenovation={units,remaining,stages,ids,txIds,blocked,cycle,progress,budget};
})(window);
