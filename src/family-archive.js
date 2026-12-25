/* Безпечні картки сімейного архіву та керовані події календаря. */
((root)=>{
 'use strict';
 const categories={warranty:'Гарантії',receipt:'Чеки',manual:'Інструкції',contact:'Важливі контакти',document:'Документи'};
 const title='Нагадування сімейного архіву';
 const eventId=id=>'family-archive:'+id;
 function event(row){
  if(row.archived||!row.familyArchive.reminder)return null;
  return {id:eventId(row.id),title,type:'meet',date:row.familyArchive.reminder,allDay:true,private:row.private,familyArchiveId:row.id};
 }
 function validDates(record,validDate){
  return [record.date,record.expires,record.reminder].every(date=>!date||validDate(date));
 }
 const api={categories,title,eventId,event,validDates};
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.MPFamilyArchive=api;
})(globalThis);
