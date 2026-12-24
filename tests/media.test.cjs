const {test}=require('node:test');
const assert=require('node:assert/strict');
const media=require('../src/media');

test('progress respects the type and optional upper limits',()=>{
 const read=(type,values)=>media.personal(type,{status:'active',...values},null,'2027-04-10');
 assert.equal(read('book',{page:'90',pages:'90'}).page,90);
 assert.equal(read('book',{page:'91',pages:'90'}),null);
 assert.equal(read('book',{page:'0'}).pages,null);
 assert.equal(read('film',{}).minutes,null);
 assert.equal(read('series',{episode:'1'}),null);
 assert.equal(read('series',{season:'2',episode:'3',episodes:'2'}),null);
 assert.equal(read('series',{season:'2',episode:'3'}).episode,3);
 for(const type of ['video','board'])assert.equal(read(type,{}).status,'active');
 assert.equal(read('book',{rating:'6'}),null);
});

test('completion retains one date and filters use the viewer’s own status and rating',()=>{
 const completed=media.personal('video',{status:'done',rating:'4'},null,'2027-04-10');
 assert.equal(media.personal('video',{status:'done'},completed,'2027-04-11').completed,completed.completed);
 assert.equal(media.personal('video',{status:'later'},completed,'2027-04-11').completed,null);
 const row={media:{type:'video',category:'Пазли',genre:'Пригоди'}};
 const filters={type:'video',category:'Пазли',genre:'Пригоди',status:'done',rating:'4'};
 assert.equal(media.matches(row,completed,filters),true);
 for(const key of Object.keys(filters))assert.equal(media.matches(row,completed,{...filters,[key]:'bad'}),false);
 assert.equal(media.matches(row,undefined,filters),false);
});
