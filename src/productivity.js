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
 function dateValid(value){
  return /^\d{4}-\d\d-\d\d$/.test(value)&&Number.isFinite(dayNumber(value))&&dayString(dayNumber(value))===value;
 }
 function monthStep(date,count,anchor){
  const [year,month]=date.split('-').map(Number);
  const first=new Date(Date.UTC(year,month-1+count,1));
  const last=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
  first.setUTCDate(Math.min(anchor||Number(date.slice(-2)),last));
  return first.toISOString().slice(0,10);
 }
 function nextDate(date,rule){
  const number=dayNumber(date), interval=Math.max(1,Math.min(366,Number(rule.interval)||1));
  if(rule.type==='monthly'||rule.type==='yearly'||rule.type==='custom'&&rule.unit==='month'){
   const months=rule.type==='yearly'?12:rule.type==='monthly'?1:interval;
   return monthStep(date,months,rule.anchor);
  }
  if(rule.type==='weekdays'||rule.type==='weekends'||rule.type==='selected'){
   const days=rule.type==='weekdays'?[1,2,3,4,5]:rule.type==='weekends'?[0,6]:rule.days;
   for(let jump=1;jump<=7;jump++)if(days?.includes(weekday(dayString(number+jump))))return dayString(number+jump);
   return null;
  }
  const count=rule.type==='weekly'?7:rule.type==='daily'?1:interval*(rule.unit==='week'?7:1);
  return dayString(number+count);
 }
 function nextTaskInstance(task,completedOn){
  const series=task.series;
  if(!series?.rule?.type)return null;
  const rule=series.rule,index=series.index+1;
  if(rule.limit&&index>=rule.limit)return null;
  const basis=rule.type==='after'?completedOn:series.scheduled;
  if(!dateValid(basis))return null;
  const due=nextDate(basis,rule);
  if(!due||(rule.until&&due>rule.until))return null;
  return {id:series.id+':occ:'+index,due,series:{...series,index,scheduled:due}};
 }
 function parseIcs(source){
  const events=[],rejected=[];
  const lines=source.replace(/\r?\n[ \t]/g,'').split(/\r?\n/);
  const decode=value=>value.replace(/\\([nN,;\\])/g,(_,character)=>/[nN]/.test(character)?'\n':character);
  const stamp=(raw,zone)=>{
   const match=/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/.exec(raw||'');
   if(!match)return null;
   const [,year,month,day,hour,minute,second,utc]=match,date=[year,month,day].join('-');
   if(!dateValid(date)||Number(hour)>23||Number(minute)>59||Number(second)>59)return null;
   if(!hour)return {date,time:''};
   if(zone&&!utc&&zone!==Intl.DateTimeFormat().resolvedOptions().timeZone)return null;
   if(!utc)return {date,time:hour+':'+minute};
   const instant=new Date(date+'T'+hour+':'+minute+':'+second+'Z');
   const f=value=>String(value).padStart(2,'0');
   return {date:[instant.getFullYear(),f(instant.getMonth()+1),f(instant.getDate())].join('-'),time:f(instant.getHours())+':'+f(instant.getMinutes())};
  };
  let component=null,nested=0;
  for(const line of lines){
   if(line==='BEGIN:VEVENT'){component={};nested=0;continue}
   if(!component)continue;
   if(line==='END:VEVENT'){
    const title=decode(component.SUMMARY?.value||'').trim().slice(0,140);
    const start=stamp(component.DTSTART?.value,component.DTSTART?.zone),end=component.DTEND?stamp(component.DTEND.value,component.DTEND.zone):null;
    if(!title||!start||component.DTEND&&!end||component.DURATION||component.RDATE||component.EXDATE||component['RECURRENCE-ID']||
      component.RRULE&&!/^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(?:;INTERVAL=[1-9]\d{0,2})?(?:;COUNT=[1-9]\d{0,2})?$/.test(component.RRULE.value)){
     rejected.push(title||'Без назви');component=null;continue;
    }
    const recurrence=Object.fromEntries((component.RRULE?.value||'').split(';').filter(Boolean).map(part=>part.split('=')));
    events.push({title,date:start.date,time:start.time,endDate:end?(!start.time?dayString(dayNumber(end.date)-1):end.date):start.date,
     endTime:end?.time||'',note:decode(component.DESCRIPTION?.value||'').slice(0,500),
     place:decode(component.LOCATION?.value||'').slice(0,150),
     importId:component.UID?.value.slice(0,300)||'',frequency:recurrence.FREQ?.toLowerCase()||'',
     interval:Number(recurrence.INTERVAL)||1,limit:Number(recurrence.COUNT)||0});
    component=null;continue;
   }
   if(line.startsWith('BEGIN:')){nested++;continue}
   if(line.startsWith('END:')){nested--;continue}
   if(nested)continue;
   const at=line.indexOf(':');if(at<0)continue;
   const [name,...parameters]=line.slice(0,at).split(';');
   component[name]={value:line.slice(at+1),zone:parameters.find(part=>part.startsWith('TZID='))?.slice(5)};
  }
  return {events,rejected};
 }
 function habitRule(habit,date){
  const rule=habit.versions?.filter(version=>version.from<=date).at(-1);
  return rule?{...habit,...rule}:habit;
 }
 const habitSuccess=(habit,value)=>typeof value==='number'&&(
  habit.kind==='limit'||habit.kind==='avoid'?value<=habit.target:value>=habit.target);
 function habitPlan(habit,date,today){
  if(date<habit.start)return 'rest';
  if(habit.breaks?.some(period=>date>=period.from&&(!period.to||date<=period.to)))return 'rest';
  const rule=habitRule(habit,date),gap=dayNumber(date)-dayNumber(rule.from||habit.start);
  if(rule.schedule==='selected'&&!rule.days?.includes(weekday(date)))return 'rest';
  if(rule.schedule==='interval'&&gap%Math.max(1,rule.interval||1)!==0)return 'rest';
  if(date>today)return 'future';
  const value=habit.log?.[date];
  if(value==='missed')return 'missed';
  if(value===undefined)return 'empty';
  return habitSuccess(rule,value)?'done':'partial';
 }
 function habitPeriod(date,schedule){
  if(schedule==='monthQuota')return date.slice(0,7)+'-01';
  return dayString(dayNumber(date)-(weekday(date)+6)%7);
 }
 function habitStats(habit,today){
  const start=Math.max(dayNumber(habit.start),dayNumber(today)-1095),end=dayNumber(today),units=new Map();
  for(let day=start;day<=end;day++){
   const date=dayString(day),state=habitPlan(habit,date,today),rule=habitRule(habit,date);
   if(['rest','future'].includes(state))continue;
   const quota=rule.schedule==='weekQuota'||rule.schedule==='monthQuota';
   const key=quota?habitPeriod(date,rule.schedule)+':'+rule.schedule+':'+(rule.from||''):date;
   const unit=units.get(key)||{successes:0,target:quota?Math.max(1,rule.quota||1):1,current:false};
   if(state==='done')unit.successes++;
   unit.current=date===today;units.set(key,unit);
  }
  let count=0,done=0,best=0,streak=0;
  for(const unit of units.values()){
   const completed=unit.successes>=unit.target;
   if(!completed&&unit.current)continue;
   count++;
   if(completed){done++;streak++;best=Math.max(best,streak)}else streak=0;
  }
  return {count,done,best,streak,percent:count?Math.round(done/count*100):null};
 }
 function noteMarkup(source){
  const escape=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const inline=text=>{
   const pattern=/\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;
   let out='',cursor=0;
   for(const match of text.matchAll(pattern)){
    out+=escape(text.slice(cursor,match.index));
    cursor=match.index+match[0].length;
    if(match[1]){
     let url;
     try{url=new URL(match[2])}catch(_){}
     out+=url&&['https:','http:'].includes(url.protocol)?'<a href="'+escape(url.href)+'" target="_blank" rel="noopener noreferrer">'+escape(match[1])+'</a>':escape(match[0]);
    }else if(match[3])out+='<strong>'+escape(match[3])+'</strong>';
    else out+='<em>'+escape(match[4])+'</em>';
   }
   return out+escape(text.slice(cursor));
  };
  const lines=String(source||'').split('\n'),result=[];
  let list='';
  function closeList(){if(list){result.push('</'+list+'>');list=''}}
  for(const raw of lines){
   const line=raw.trim(),check=/^(?:[-*]\s*)?\[([ xх])\]\s*(.*)$/i.exec(line);
   const item=/^([-•]|\d+\.)\s+(.*)$/.exec(line);
   if(item&&!check){
    const tag=/\d/.test(item[1])?'ol':'ul';
    if(list!==tag){closeList();list=tag;result.push('<'+tag+'>')}
    result.push('<li>'+inline(item[2])+'</li>');continue;
   }
   closeList();
   const heading=/^(#{1,3})\s+(.*)$/.exec(line);
   if(check) result.push('<p>'+ (check[1]===' '?'☐ ':'☑ ')+inline(check[2])+'</p>');
   else if(heading)result.push('<h'+(heading[1].length+2)+'>'+inline(heading[2])+'</h'+(heading[1].length+2)+'>');
   else if(line==='---')result.push('<hr>');
   else if(line.startsWith('> '))result.push('<blockquote>'+inline(line.slice(2))+'</blockquote>');
   else if(line)result.push('<p>'+inline(line)+'</p>');
  }
  closeList();return result.join('');
 }
 const backupAAD='miy-prostir:local-backup:1';
 async function backupKey(password,salt){
  const secret=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:250000},secret,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
 }
 function base64(bytes){
  let binary='';
  for(let offset=0;offset<bytes.length;offset+=8192)binary+=String.fromCharCode(...bytes.subarray(offset,offset+8192));
  return btoa(binary);
 }
 const bytes=value=>Uint8Array.from(atob(value),char=>char.charCodeAt(0));
 async function encodeBackup(state,password){
  const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12)),key=await backupKey(password,salt);
  const data=new TextEncoder().encode(JSON.stringify(state));
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(backupAAD)},key,data);
  return JSON.stringify({app:'miy-prostir',format:'local-backup',version:1,salt:base64(salt),iv:base64(iv),data:base64(new Uint8Array(ciphertext))});
 }
 async function decodeBackup(serialized,password){
  const pack=JSON.parse(serialized);
  if(pack?.app!=='miy-prostir'||pack.format!=='local-backup'||pack.version!==1||
   typeof pack.salt!=='string'||typeof pack.iv!=='string'||typeof pack.data!=='string')throw new Error('Unsupported local backup');
  const salt=bytes(pack.salt),iv=bytes(pack.iv);
  if(salt.length!==16||iv.length!==12||pack.data.length>12000000)throw new Error('Invalid local backup');
  const key=await backupKey(password,salt);
  const payload=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(backupAAD)},key,bytes(pack.data));
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(payload));
 }
 window.MPProductivity={categories,presets,dayNumber,dayString,weekday,hasCycle,matches,elapsed,clockLabel,dateValid,monthStep,nextDate,nextTaskInstance,parseIcs,habitPlan,habitSuccess,habitPeriod,habitStats,habitRule,noteMarkup,encodeBackup,decodeBackup};
})();
