const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const vm=require('node:vm');
const context={window:{}};
for(const file of ['productivity','home-chores'])vm.runInNewContext(fs.readFileSync(require.resolve('../src/'+file+'.js'),'utf8'),context);
const model=context.window.MPChores;
const task=(rule={},marks={})=>({id:'clean',title:'Duty',chore:{segments:[{
 at:0,start:'2026-12-10',mode:'daily',every:1,unit:'day',times:[],days:[],...rule
 }]},choreMarks:marks});
test('calendar slots have stable keys, skip and move do not shift subsequent slots',()=>{
 const root=task({times:['08:00','18:00']},{0:{status:'skipped'},1:{status:'moved',date:'2026-12-13'}});
 const result=model.list(root,'2026-12-10','2026-12-13');
 assert.equal(result[0].status,'skipped');
 assert.equal(model.resolve(root,1).due,'2026-12-13');
 assert.equal(model.resolve(root,2).due,'2026-12-11');
 assert.equal(model.resolve(root,2).id,'clean:chore:2');
});
test('after-completion scheduling advances from actual civil date exactly once',()=>{
 const root=task({mode:'after',every:7},{0:{status:'done',completedOn:'2026-12-12'}});
 assert.equal(model.resolve(root,1).due,'2026-12-19');
 assert.equal(model.resolve(root,2),null);
 const prior=root.choreMarks[0];
 assert.equal(model.update(prior,{status:'done',completedOn:'2026-12-13'}),prior);
});
test('weekly rotation survives recomputation and monthly dates clamp to short months',()=>{
 const rotating=task({mode:'weekly',assign:'rotate',people:['A','B']});
 assert.deepEqual([0,1,2].map(index=>model.resolve(rotating,index).who),['A','B','A']);
 const monthly=task({start:'2027-01-02',mode:'monthly',monthDay:31});
 assert.deepEqual([0,1,2].map(index=>model.resolve(monthly,index).due),['2027-01-31','2027-02-28','2027-03-31']);
});
test('selected weekdays, paused generators and malformed rules retain their input',()=>{
 const root=task({mode:'selected',days:[1]});
 assert.equal(model.resolve(root,0).due,'2026-12-14');
 const broken=task({start:'bad'});
 assert.equal(model.resolve(broken,0),null);
 assert.equal(broken.chore.segments[0].start,'bad');
});
