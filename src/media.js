/* Модель записів і особистого прогресу медіатеки. */
((root)=>{
 'use strict';
 const types={book:'Книги',film:'Фільми',series:'Серіали',video:'Відеоігри',board:'Настільні ігри'};
 const current={book:'Читаю',film:'Дивлюся',series:'Дивлюся',video:'Граю',board:'Граю'};
 const statuses=type=>({wanted:'Хочу',active:current[type],done:'Завершено',later:'Відкладено'});
 const progressFields={
  book:[['page','Поточна сторінка',0],['pages','Усього сторінок',1]],
  film:[['minute','Переглянуто, хв',0],['minutes','Тривалість, хв',1]],
  series:[['season','Сезон',1],['seasons','Усього сезонів',1],['episode','Серія в сезоні',1],['episodes','Усього серій у цьому сезоні',1]],
  video:[],board:[]
 };
 function personal(type,values,old,today){
  if(!Object.hasOwn(types,type)||!Object.hasOwn(statuses(type),values.status))return null;
  const result={status:values.status,rating:null,review:String(values.review||'').trim(),completed:null};
  if(result.review.length>2000)return null;
  for(const [key,min,max] of [['rating',1,5],...progressFields[type].map(([key,,min])=>[key,min,1000000])]){
   const raw=String(values[key]??'').trim();
   const value=raw===''?null:Number(raw);
   if(value!==null&&(!/^\d+$/.test(raw)||!Number.isSafeInteger(value)||value<min||value>max))return null;
   result[key]=value;
  }
  for(const [part,total] of [['page','pages'],['minute','minutes'],['season','seasons'],['episode','episodes']])
   if(result[part]!=null&&result[total]!=null&&result[part]>result[total])return null;
  if(type==='series'&&(result.episode!=null||result.episodes!=null)&&result.season==null)return null;
  if(result.status==='done')result.completed=values.completed||old?.completed||today;
  return result;
 }
 function matches(row,record,filters){
  const {type,category,genre}=row.media;
  return (!filters.type||type===filters.type)&&(!filters.category||category===filters.category)&&
   (!filters.genre||genre===filters.genre)&&(!filters.status||(record?.status||'wanted')===filters.status)&&
   (!filters.rating||Number(filters.rating)===record?.rating);
 }
 const api={types,statuses,progressFields,personal,matches};
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.MPMedia=api;
})(globalThis);
