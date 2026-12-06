const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const context={window:{}};
for(const file of ['productivity','finance-ledger','home-chores','home-pets','home-plants']){
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/'+file+'.js'),'utf8'),context);
}
const {MPPlants:plants,MPChores:chores}=context.window;
function care(id,category){
 return {id,chore:{plantId:id,segments:[{at:0,start:'2026-12-10',category,mode:'after',unit:'day',every:7,times:[],days:[]}]},choreMarks:{}};
}
const clock={date:'2026-12-12',now:'2026-12-12T14:00:00Z',actor:'owner',person:'member'};
test('wet soil check retains its own task ID and leaves last watering unset',()=>{
 const soil=care('a','Перевірка вологості ґрунту'),water=care('b','Полив');
 soil.choreMarks[0]=plants.planMark(chores.resolve(soil,0),{action:'complete',soil:'Вологий',wetNext:true,date:'2026-12-15'},clock);
 assert.equal(chores.resolve(soil,1).due,'2026-12-15');
 assert.equal(chores.resolve(water,0).done,false);
 assert.equal(plants.last([soil,water],'Полив'),undefined);
});
test('late watering advances from completion, and its existing occurrence cannot be marked twice',()=>{
 const water=care('plant-a-water','Полив');
 water.choreMarks[0]=plants.planMark(chores.resolve(water,0),{action:'complete',water:'150',used:{id:'soil',amount:'1.5',unit:'l'}},clock);
 assert.equal(chores.resolve(water,1).scheduled,'2026-12-19');
 assert.equal(plants.planMark(chores.resolve(water,0),{action:'complete'},clock),null);
 const supply={id:'soil',unit:'l',quantity:'5'};
 assert.equal(plants.remaining(supply,[water]),'3,5');
 water.chore.plantCorrections={0:{reason:'manual correction'}};
 assert.equal(plants.remaining(supply,[water]),'5');
});
test('seasonal change keeps prior terminal occurrence and adds no parallel schedule',()=>{
 const water=care('season-change','Полив');
 water.choreMarks[0]=plants.planMark(chores.resolve(water,0),{action:'complete'},clock);
 water.chore.segments.push({...water.chore.segments[0],at:1,start:'2026-12-20',until:'2027-03-01',every:14});
 const next=chores.resolve(water,1);
 assert.equal(next.id,'season-change:chore:1');
 assert.equal(next.due,'2026-12-20');
 assert.equal(chores.resolve(water,0).mark.completedBy,'owner');
});
test('substrate recipes require positive quantities and exact percentage totals',()=>{
 assert.equal(plants.mixture('Кора; 75\nПерліт; 25','percent').length,2);
 assert.equal(plants.mixture('Кора; 76\nПерліт; 25','percent'),null);
 assert.equal(plants.mixture('Кора; 0','parts'),null);
 assert.equal(plants.active({plant:{status:'На карантині',quarantineEnd:'2020-01-01'}}),true);
 assert.equal(plants.active({plant:{status:'В архіві'}}),false);
});
