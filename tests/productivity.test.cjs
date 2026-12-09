const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const context={window:{},URL,crypto:require("node:crypto").webcrypto,TextEncoder,TextDecoder,btoa,atob};
vm.runInNewContext(fs.readFileSync(require.resolve('../src/productivity.js'),'utf8'),context);
const p=context.window.MPProductivity;

test('detects indirect cycles without rejecting unrelated dependencies',()=>{
 const tasks=[{id:'b',dependencies:['c']},{id:'c',dependencies:['a']}];
 assert.equal(p.hasCycle(tasks,'a',['b']),true);
 assert.equal(p.hasCycle(tasks,'d',['b']),false);
 assert.equal(p.hasCycle(tasks,'a',['a']),true);
});
test('filters use local civil days including month boundaries and cancelled state',()=>{
 const today='2028-02-28';
 assert.equal(p.matches({due:'2028-02-29'},{period:'tomorrow'},today),true);
 assert.equal(p.matches({due:'2028-03-05'},{period:'week',smart:'weekend'},today),true);
 assert.equal(p.matches({due:'2028-03-06'},{period:'week'},today),false);
 assert.equal(p.matches({due:'2028-02-28',status:'cancelled'},{period:'today'},today),false);
 assert.equal(p.matches({planned:15},{smart:'quick'},today),true);
 assert.equal(p.matches({planned:16},{smart:'quick'},today),false);
});
test('a suspended timer accrues only during live segments and survives reload',()=>{
 const serialized=JSON.stringify({elapsed:4000,started:10000});
 assert.equal(p.elapsed(JSON.parse(serialized),18000),12000);
 assert.equal(p.elapsed({elapsed:4000,started:null},18000),4000);
 assert.equal(p.clockLabel(3661000),'01:01:01');
});

test('monthly and annual schedules clamp at the month end while keeping the original anchor',()=>{
 const monthly={type:'monthly',anchor:31};
 assert.equal(p.nextDate('2027-01-31',monthly),'2027-02-28');
 assert.equal(p.nextDate('2027-02-28',monthly),'2027-03-31');
 assert.equal(p.nextDate('2028-01-31',monthly),'2028-02-29');
 assert.equal(p.nextDate('2028-02-29',{type:'yearly',anchor:29}),'2029-02-28');
 assert.equal(p.nextDate('2026-10-24',{type:'daily'}),'2026-10-25');
 assert.equal(p.nextDate('2026-10-25',{type:'daily'}),'2026-10-26');
});
test('recurrence is deterministic and capped, including weekends and selected days',()=>{
 const task={series:{id:'series',index:0,scheduled:'2026-12-04',rule:{type:'weekends',limit:2}}};
 const next=p.nextTaskInstance(task,'2026-12-04');
 assert.equal(next.id,'series:occ:1');
 assert.equal(next.due,'2026-12-05');
 assert.equal(p.nextTaskInstance(next,'2026-12-05'),null);
 assert.equal(p.nextDate('2026-12-04',{type:'selected',days:[1]}),'2026-12-07');
 assert.equal(p.nextTaskInstance({series:{...task.series,rule:{type:'after',interval:2}}},'2026-12-07').due,'2026-12-09');
});
test('ICS import preserves date-only intervals and rejects unsupported recurrence exceptions',()=>{
 const csv=['BEGIN:VCALENDAR','BEGIN:VEVENT','DTSTART;VALUE=DATE:20280228','DTEND;VALUE=DATE:20280301','SUMMARY:Подія\\, Київ','UID:test','END:VEVENT',
  'BEGIN:VEVENT','DTSTART:20280301T120000Z','SUMMARY:Інша','EXDATE:20280302T120000Z','END:VEVENT','END:VCALENDAR'].join('\r\n');
 const parsed=p.parseIcs(csv);
 assert.equal(parsed.events.length,1);
 assert.equal(parsed.events[0].title,'Подія, Київ');
 assert.equal(parsed.events[0].endDate,'2028-02-29');
 assert.equal(parsed.rejected.length,1);
});

test('a schedule revision does not rewrite previously scheduled days',()=>{
 const habit={kind:'quantity',target:3,schedule:'selected',days:[4],start:'2026-12-01',log:{'2026-12-02':2,'2026-12-03':'missed'},
  versions:[{from:'2026-12-01',kind:'quantity',target:2,schedule:'daily'},{from:'2026-12-03',kind:'quantity',target:3,schedule:'selected',days:[4]}]};
 assert.equal(p.habitPlan(habit,'2026-12-02','2026-12-03'),'done');
 assert.equal(p.habitPlan(habit,'2026-12-03','2026-12-03'),'missed');
 assert.equal(p.habitPlan(habit,'2026-12-04','2026-12-03'),'rest');
});
test('weekly quotas count qualifying days, and pauses do not break the series',()=>{
 const habit={kind:'binary',target:1,schedule:'weekQuota',quota:2,start:'2026-11-23',
  breaks:[{from:'2026-11-30',to:'2026-12-06'}],log:{'2026-11-24':1,'2026-11-26':1,'2026-12-07':1}};
 const result=p.habitStats(habit,'2026-12-08');
 assert.equal(result.done,1);
 assert.equal(result.streak,1);
 assert.equal(result.count,1);
 assert.equal(p.habitPlan(habit,'2026-12-03','2026-12-08'),'rest');
});
test('avoidance distinguishes a recorded zero and an empty day',()=>{
 const habit={kind:'avoid',target:0,schedule:'daily',start:'2026-12-01',log:{'2026-12-02':0}};
 assert.equal(p.habitPlan(habit,'2026-12-01','2026-12-02'),'empty');
 assert.equal(p.habitPlan(habit,'2026-12-02','2026-12-02'),'done');
 assert.equal(p.habitPlan(habit,'2026-12-03','2026-12-02'),'future');
});

test('rich notes escape HTML, reject non-HTTP links and preserve formatting',()=>{
 const html=p.noteMarkup('## План\n**Важливо**\n*Ідея*\n<script>alert(1)</script>\n[Небезпечно](javascript:alert)\n[Посилання](https://example.test/)\n\n1. Список');
 assert.match(html,/<h4>План<\/h4>/);
 assert.match(html,/<strong>Важливо<\/strong>/);
 assert.match(html,/<em>Ідея<\/em>/);
 assert.match(html,/&lt;script&gt;/);
 assert.doesNotMatch(html,/<script|href="javascript:/);
 assert.match(html,/href="https:\/\/example.test\//);
 assert.match(html,/<ol><li>Список<\/li><\/ol>/);
});

test('private backup is encrypted and rejects a wrong password or schema version',async()=>{
 const payload={schema:1,scope:'guest',note:'текст для приватної перевірки'};
 const encrypted=await p.encodeBackup(payload,'example-only-password');
 assert.ok(!encrypted.includes(payload.note));
 assert.deepEqual(JSON.parse(JSON.stringify(await p.decodeBackup(encrypted,'example-only-password'))),payload);
 await assert.rejects(p.decodeBackup(encrypted,'another-password-2'));
 const damaged=JSON.parse(encrypted);
 damaged.data=(damaged.data[0]==='A'?'B':'A')+damaged.data.slice(1);
 await assert.rejects(p.decodeBackup(JSON.stringify(damaged),'example-only-password'));
 assert.deepEqual(JSON.parse(JSON.stringify(await p.decodeBackup(encrypted,'example-only-password'))),payload);
 const future={...JSON.parse(encrypted),version:50};
 await assert.rejects(p.decodeBackup(JSON.stringify(future),'example-only-password'));
});
