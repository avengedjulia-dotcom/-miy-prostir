const {test}=require('node:test');
const assert=require('node:assert/strict');
const archive=require('../src/family-archive.js');

test('explicit reminders have one stable ID and carry no card metadata',()=>{
 const row={id:'a',title:'Private title',private:true,familyArchive:{note:'Private note',expires:'2028-03-15'}};
 assert.equal(archive.event(row),null);
 row.familyArchive.reminder='2028-03-16';
 const first=archive.event(row);
 assert.deepEqual(first,{id:'family-archive:a',title:'Нагадування сімейного архіву',type:'meet',
  date:'2028-03-16',allDay:true,private:true,familyArchiveId:'a'});
 row.familyArchive.reminder='2028-03-17';
 assert.deepEqual(archive.event(row),{...first,date:'2028-03-17'});
 assert.equal(archive.event({...row,archived:true}),null);
});

test('unknown dates stay optional and invalid dates fail the supplied calendar check',()=>{
 const dateValid=date=>date==='2028-02-29';
 assert.ok(archive.validDates({expires:'',date:'2028-02-29'},dateValid));
 assert.ok(!archive.validDates({date:'2027-02-29'},dateValid));
 assert.ok(!archive.validDates({reminder:'tomorrow'},dateValid));
});
