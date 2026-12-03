/* Календарні дати розкладу не залежать від UTC-зсуву пристрою. */
(() => {
 'use strict';
 const DAY=86400000;
 const categories={home:'Дім',work:'Робота',personal:'Особисте',family:'Родина',health:'Здоров’я',study:'Навчання',finance:'Фінанси',shopping:'Покупки',travel:'Подорожі',hobby:'Хобі',other:'Інше'};
 const presets={quick:'До 15 хвилин',important:'Найважливіші',home:'Домашні справи',weekend:'На вихідні',waiting:'Очікують на інших',overdue:'Прострочені',low:'Низькі енерговитрати'};
 const dayNumber=date=>Date.parse(date+'T00:00:00Z')/DAY;
 const dayString=number=>new Date(number*DAY).toISOString().slice(0,10);
 const weekday=date=>new Date(dayNumber(date)*DAY).getUTCDay();
 function hasCycle(tasks,id,dependencies){
  const graph=new Map(tasks.map(task=>[task.id,task.dependencies||[]]));
  const visited=new Set(),stack=[...dependencies];
  while(stack.length){
   const next=stack.pop();
   if(next===id)return true;
   if(visited.has(next))continue;
   visited.add(next);
   stack.push(...(graph.get(next)||[]));
  }
  return false;
 }
 function matches(task,filter,today){
  const active=!task.done&&task.status!=='cancelled',delta=task.due?dayNumber(task.due)-dayNumber(today):null;
  const weekOffset=(weekday(today)+6)%7;
  const dates={today:delta===0,tomorrow:delta===1,future:delta!==null&&delta>0,
   week:delta!==null&&delta>=-weekOffset&&delta<=6-weekOffset,overdue:delta!==null&&delta<0,undated:delta===null};
  const smart={quick:task.planned>0&&task.planned<=15,important:['high','critical'].includes(task.prio),home:task.cat==='home',
   weekend:!!task.due&&[0,6].includes(weekday(task.due)),waiting:task.status==='wait',overdue:dates.overdue,low:task.energy==='low'};
  const period=filter.period;
  return (!period||period==='all'||(period==='done'?task.done:period==='open'?active:active&&dates[period]))&&
   (!filter.smart||(active&&smart[filter.smart]))&&(!filter.status||(task.done?'done':task.status||'todo')===filter.status)&&
   (!filter.cat||task.cat===filter.cat)&&(!filter.priority||task.prio===filter.priority)&&
   (!filter.who||(filter.who==='none'?!task.who:task.who===filter.who));
 }
 const elapsed=(session,now)=>Math.max(0,session.elapsed+(session.started!==null?Math.max(0,now-session.started):0));
 function clockLabel(milliseconds){
  const seconds=Math.floor(milliseconds/1000);
  return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(value=>String(value).padStart(2,'0')).join(':');
 }
 window.MPProductivity={categories,presets,dayNumber,dayString,weekday,hasCycle,matches,elapsed,clockLabel};
})();
