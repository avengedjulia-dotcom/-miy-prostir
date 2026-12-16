(function(global){
 'use strict';
 const categories={family:'Родина',friends:'Друзі',colleagues:'Колеги',other:'Інші'};
 function birthday(day,month,year){
  if(day===''&&month===''&&year==='')return null;
  if(!/^\d{1,2}$/.test(day)||!/^\d{1,2}$/.test(month)||year!==''&&!/^\d{4}$/.test(year))return false;
  const d=Number(day),m=Number(month),y=year===''?null:Number(year);
  if(m<1||m>12||d<1||y!==null&&(y<1||y>9999))return false;
  const leap=y===null||y%4===0&&(y%100!==0||y%400===0);
  if(d>[31,leap?29:28,31,30,31,30,31,31,30,31,30,31][m-1])return false;
  return {day:d,month:m,year:y};
 }
 function deliveryId(wishId){return 'delivered-'+wishId}
 const api={categories,birthday,deliveryId};
 if(typeof module==='object'&&module.exports)module.exports=api;
 else global.MPPeopleGifts=api;
})(globalThis);
