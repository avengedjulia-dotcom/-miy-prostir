/* Хронологія спогадів. */
((root)=>{
 'use strict';
 const categories={date:'Важливі дати',event:'Події',achievement:'Досягнення',tradition:'Традиції',anniversary:'Річниці',travel:'Подорожі'};
 function timeline(rows,{category,from,to}={}){
  return rows.filter(({memory})=>(!category||category===memory.category)&&(!from||memory.date>=from)&&(!to||memory.date<=to))
   .sort((a,b)=>b.memory.date.localeCompare(a.memory.date)||a.id.localeCompare(b.id));
 }
 const api={categories,timeline};
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.MPMemories=api;
})(globalThis);
