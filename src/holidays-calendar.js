(function(global){
 'use strict';
 const offsets=[0,1,7,14];
 const pad=n=>String(n).padStart(2,'0');
 function occurrence(birthday,year){
  const leap=year%4===0&&(year%100!==0||year%400===0);
  const day=birthday.month===2&&birthday.day===29&&!leap?28:birthday.day;
  return String(year).padStart(4,'0')+'-'+pad(birthday.month)+'-'+pad(day);
 }
 function nextBirthday(birthday,from){
  const year=Number(from.slice(0,4));
  const thisYear=occurrence(birthday,year);
  return thisYear>=from?thisYear:occurrence(birthday,year+1);
 }
 const api={offsets,occurrence,nextBirthday};
 if(typeof module==='object'&&module.exports)module.exports=api;
 else global.MPHolidaysCalendar=api;
})(globalThis);
