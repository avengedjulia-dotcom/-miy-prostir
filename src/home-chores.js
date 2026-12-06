(window=>{
 'use strict';
 const date=window.MPProductivity;
 const plus=(day,n)=>date.dayString(date.dayNumber(day)+n);
 const terminal=new Set(['done','skipped','cancelled']);
 const modes=new Set(['once','daily','selected','weekly','monthly','yearly','seasonal','custom','after']);
 const timeValid=value=>/^([01]\d|2[0-3]):[0-5]\d$/.test(value);
 function valid(rule){
  return !!rule&&modes.has(rule.mode)&&(rule.mode==='once'&&!rule.start||date.dateValid(rule.start))&&
   Number.isInteger(rule.every)&&rule.every>=1&&rule.every<=365&&['day','week','month'].includes(rule.unit)&&
   Array.isArray(rule.days)&&rule.days.every(day=>Number.isInteger(day)&&day>=0&&day<=6)&&
   (rule.mode!=='selected'||rule.days.length>0)&&Array.isArray(rule.times)&&rule.times.length<=12&&rule.times.every(timeValid);
 }
 function following(day,rule){
  if(rule.mode==='once')return null;
  if(rule.mode==='seasonal'||rule.mode==='after'&&rule.unit==='month')return date.monthStep(day,rule.mode==='seasonal'?3:rule.every,rule.monthDay||Number(day.slice(-2)));
  return date.nextDate(day,{type:rule.mode,interval:rule.every,unit:rule.unit,days:rule.days,anchor:rule.monthDay||Number(rule.start.slice(-2))});
 }
 function assigned(rule,index,day){
  const people=rule.people||[];
  if(rule.assign==='rotate')return people[index%people.length]||'';
  if(rule.assign==='alternate')return people[Math.floor(index/2)%people.length]||'';
  if(rule.assign==='weekday')return day?rule.weekPeople?.[date.weekday(day)]||'':'';
  return rule.assign==='any'||rule.assign==='manual'?'':rule.person||'';
 }
 const key=(id,index)=>id+':chore:'+index;
 function* instances(task,through,indexLimit=100000,includeThrough=-1){
  const segments=task?.chore?.segments,marks=task?.choreMarks||{};
  if(!Array.isArray(segments))return;
  for(let segment=0;segment<segments.length;segment++){
   const rule=segments[segment],end=segments[segment+1]?.at??indexLimit+1;
   if(!valid(rule)||!Number.isSafeInteger(rule.at)||rule.at<0)continue;
   const times=rule.times.length?rule.times:[''];
   let index=rule.at,day=rule.start,slot=0;
   if(rule.mode==='selected'&&!rule.days.includes(date.weekday(day)))day=following(day,rule);
   if(rule.mode==='monthly'&&rule.monthDay){
    const candidate=date.monthStep(day,0,rule.monthDay);
    day=candidate<day?following(candidate,rule):candidate;
   }
   while(index<end&&index<=indexLimit){
    if(rule.until&&day>rule.until)break;
    const mark=marks[index]||{},effective={...rule,...mark.override},due=mark.date??mark.scheduled??day;
    if(through&&day&&day>through&&index>includeThrough)break;
    yield {...task,rootId:task.id,id:key(task.id,index),index,scheduled:mark.scheduled??day,due,time:mark.time??times[slot],
     who:mark.who??assigned(rule,index,day),title:mark.title||effective.title||task.title,
     note:mark.note??effective.note??task.note,planned:effective.planned,prio:effective.prio,participants:effective.helpers,rule:effective,done:mark.status==='done',status:mark.status||'todo',mark};
    if(rule.mode==='once'&&slot+1>=times.length)break;
    if(rule.mode==='after'){
     if(!terminal.has(mark.status))break;
     day=task.chore.plantId&&mark.nextCheck||following(mark.status==='done'?mark.completedOn:mark.date||day,rule);
    }else if(++slot>=times.length){slot=0;day=following(day,rule)}
    if(!day||!date.dateValid(day))break;
    index++;
   }
  }
 }
 function list(task,from,to){
  const marks=task?.choreMarks||{};
  const moved=Object.entries(marks).filter(([,value])=>value.date&&value.date>=from&&value.date<=to).map(([index])=>Number(index));
  const limit=Math.max(-1,...moved);
  return Array.from(instances(task,to,100000,limit))
   .filter(row=>!row.due||row.due>=from&&row.due<=to);
 }
 function resolve(task,index){
  for(const row of instances(task,null,index))if(row.index===index)return row;
  return null;
 }
 function update(mark,change){
  if(terminal.has(mark?.status)&&terminal.has(change.status))return mark;
  return {...mark,...change};
 }
 window.MPChores={valid,timeValid,key,assigned,list,resolve,update,terminal,plus};
})(window);
