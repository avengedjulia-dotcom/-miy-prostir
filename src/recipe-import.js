(global=>{
 'use strict';
 const maxText=120000,maxFile=512*1024;
 const clean=value=>typeof value==='string'?value.trim().slice(0,4000):'';
 const key=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu,' ').trim();
 const fraction={'¼':'1/4','½':'1/2','¾':'3/4','⅓':'1/3','⅔':'2/3','⅛':'1/8','⅜':'3/8','⅝':'5/8','⅞':'7/8'};
 const units=[
  ['ст. л.',/^(?:ст\.?\s*л\.?|столов(?:ая|ые|их) лож\p{L}+|tbsp\.?|tablespoons?)(?![\p{L}])/iu],
  ['ч. л.',/^(?:ч\.?\s*л\.?|чайная ложка|tsp\.?|teaspoons?)(?![\p{L}])/iu],
  ['кг',/^(?:кг|kg)(?![\p{L}])/iu],['г',/^(?:г|гр\.?|g|grams?)(?![\p{L}])/iu],
  ['мл',/^(?:мл|ml)(?![\p{L}])/iu],['л',/^(?:л|l|lit(?:er|re)s?)(?![\p{L}])/iu],
  ['шт',/^(?:шт\.?|pcs?\.?|pieces?)(?![\p{L}])/iu],['склянка',/^(?:склян\p{L}*|стакан\p{L}*|cups?)(?![\p{L}])/iu],
  ['дрібка',/^(?:дрібк\p{L}*|щепот\p{L}*|pinch(?:es)?)(?![\p{L}])/iu],['упак.',/^(?:пачк\p{L}*|упак\.?|packs?)(?![\p{L}])/iu],
  ['мг',/^(?:мг|mg)(?![\p{L}])/iu],['унція',/^(?:oz\.?|ounces?)(?![\p{L}])/iu]
 ];
 const number='(?:\\d+\\s+\\d+\\s*[/⁄]\\s*\\d+|\\d+\\s*[/⁄]\\s*\\d+|\\d+(?:[.,]\\d+)?)';
 const leading=new RegExp('^('+number+')(?:\\s*[-–—]\\s*('+number+'))?\\s*','u');
 function parseIngredient(value,group=''){
  const raw=clean(value),line=raw.replace(/^\s*[•●*–-]\s*/,'').replace(/(\d)?[¼½¾⅓⅔⅛⅜⅝⅞]/g,(symbol,digit)=>
   digit?digit+' '+fraction[symbol.slice(-1)]:fraction[symbol]).replace(/⁄/g,'/');
  const taste=/\s*(за смаком|по вкусу|to taste)\s*$/iu;
  const explicit=/^(.+?)\s+[–—-]\s+(?=[\d¼½])/u.exec(line);
  const tail=/^(.+?)\s+(\d+(?:[.,]\d+)?(?:\s*\/\s*\d+)?\s*(?:кг|гр\.?|г|мл|л|шт\.?|g|kg|ml|tbsp\.?|tsp\.?))\s*$/iu.exec(line);
  let rest=explicit?line.slice(explicit[0].length):tail?tail[2]:line;
  const amount=leading.exec(rest),uncertain=[];
  if(/(?:^|\s)(?:[OОIІS][0-9.,/]+|[0-9.,/]+[OОIІS])(?=\s|$)/iu.test(line))uncertain.push('Сумнівний знак у кількості');
  let quantity=amount?.[1]?.replace(/\s*\/\s*/g,'/')||'',unit='',range='';
  if(amount){
   rest=rest.slice(amount[0].length);
   const matched=units.find(([,pattern])=>pattern.test(rest));
   if(matched){unit=matched[0];rest=rest.replace(matched[1],'').trim()}
   else uncertain.push('Одиницю не визначено');
   if(amount[2]){range=quantity+'–'+amount[2];quantity='';uncertain.push('Діапазон кількості')}
   if(quantity.includes(' ')){quantity='';uncertain.push('Мішаний дріб')}
  }else if(!taste.test(line))uncertain.push('Кількість не визначено');
  if(taste.test(rest)){rest=rest.replace(taste,'');unit=unit||'за смаком'}
  const name=(explicit?.[1]||tail?.[1]||rest).trim()||raw;
  return {name,quantity,unit,group,raw,note:range?'Діапазон '+range:'',uncertain};
 }
 const ingredientHeader=/^(?:інгредієнти|ингредиенты|ingredients|склад|состав)[:\s]*$/iu;
 const stepHeader=/^(?:приготування|приготовление|спосіб приготування|способ приготовления|directions|instructions|method|preparation)[:\s]*$/iu;
 const groupHeader=/^(?:для\s+.+|(?:тісто|тесто|начинка|крем|глазур|соус|dough|filling|cream|frosting|for\s+.+))[:\s]*$/iu;
 const servingsPattern=/(?:^\s*(?:порції|порцій|порции|порций|servings|serves|yield|вихід|выход)\s*[:–-]?\s*(\d+)(?![\d.,-])|^(\d+)\s*(?:порці\p{L}*|порци\p{L}*|servings?)(?=\s|$|[,.]))/iu;
 function step(text){
  const degree=/\b(\d{2,3})\s*°\s*([CFСФ])/iu.exec(text),duration=/\b(\d{1,3})\s*(?:хв\p{L}*|мин\p{L}*|min(?:utes?)?)(?!\p{L})/iu.exec(text);
  return {text,temperature:degree?degree[1]+' °'+(/[FФ]/i.test(degree[2])?'F':'C'):'',minutes:duration?Number(duration[1]):0};
 }
 function parse(text){
  if(typeof text!=='string'||text.length>maxText)throw Error('size');
  const value={title:'',serves:'',ingredients:[],steps:[],meta:{},warnings:[]};
  let section='',group='';
  for(const raw of text.split(/\r?\n/).slice(0,500)){
   const line=clean(raw);
   if(!line)continue;
   if(ingredientHeader.test(line)){section='ingredients';continue}
   if(stepHeader.test(line)){section='steps';continue}
   const yieldLine=/^(?:вихід|выход|yield)\s*:\s*(.+)$/iu.exec(line);
   if(yieldLine){
    value.meta.yield=yieldLine[1];
    const servings=/^(\d{1,3})\s*(?:порці\p{L}*|порци\p{L}*|servings?)$/iu.exec(yieldLine[1]);
    if(servings&&+servings[1]<=200)value.serves=servings[1];
    if(!servings&&!/^\d+$/.test(yieldLine[1]))continue;
   }
   const count=servingsPattern.exec(line),parsed=Number(count?.[1]||count?.[2]);
   if(parsed&&parsed<=200){value.serves=String(parsed);continue}
   if(/^(?:вихід|выход|yield)\s*:/iu.test(line)){value.meta.yield=line;continue}
   if(/(?:діаметр|диаметр|diameter|форма|pan)\D{0,14}\d+\s*(?:см|cm|in)/iu.test(line)&&section!=='steps'){value.meta.pan=line;continue}
   const equipment=/^(?:обладнання|оборудование|equipment|tools)\s*:\s*(.+)$/iu.exec(line);
   if(equipment){value.meta.equipment=equipment[1];continue}
   const note=/^(?:примітка|примечание|note)\s*:\s*(.+)$/iu.exec(line);
   if(note){value.meta.note=note[1];continue}
   if(/^(?:підготовка|подготовка|prep(?: time)?|cook time|час приготування|время приготовления)\s*:/iu.test(line)){
    const time=step(line).minutes;
    if(time)value.meta[/^(?:підготов|подготов|prep)/iu.test(line)?'prep':'cook']=time;
    continue;
   }
   if(section==='ingredients'&&groupHeader.test(line)&&line.length<85){group=line.replace(/:$/,'');continue}
   if(!value.title&&!section&&!leading.test(line)){value.title=line;continue}
   if(!section&&/^\d+\s*[.)]\s+\p{L}/u.test(line))section='steps';
   if(section==='steps'){
    const item=step(line.replace(/^\s*\d+\s*[.)]\s*/,''));
    if(value.steps.length<60)value.steps.push(item);
   }else if(value.ingredients.length<60)value.ingredients.push(parseIngredient(line,group));
  }
  if(!value.title)value.warnings.push('Уточніть назву');
  if(!value.serves)value.warnings.push('Уточніть порції');
  if(!value.ingredients.length)value.warnings.push('Інгредієнти не визначено');
  if(!value.steps.length)value.warnings.push('Кроки не визначено');
  return value;
 }
 function minutes(iso){
  const p=/^PT(?:(\d{1,3})H)?(?:(\d{1,3})M)?(?:(\d{1,3})S)?$/.exec(iso||'');
  return p?(+p[1]||0)*60+(+p[2]||0)+Math.ceil((+p[3]||0)/60):0;
 }
 function structured(value){
  const result=[];
  function visit(item,level){
   if(level>8||result.length>=20||!item)return;
   if(Array.isArray(item)){for(const entry of item.slice(0,100))visit(entry,level+1);return}
   if(typeof item!=='object')return;
   const types=Array.isArray(item['@type'])?item['@type']:[item['@type']];
   if(types.some(type=>typeof type==='string'&&/(^|\/)Recipe$/.test(type))&&clean(item.name)){
    const ins=[];
    const append=(entry,depth)=>{
     if(depth>6||ins.length>=60)return;
     if(typeof entry==='string')for(const part of entry.split(/\r?\n/).filter(Boolean).slice(0,60-ins.length))ins.push(step(clean(part)));
     else if(Array.isArray(entry))entry.slice(0,60).forEach(value=>append(value,depth+1));
     else if(entry&&typeof entry==='object'){
      if(entry.itemListElement)append(entry.itemListElement,depth+1);
      else if(clean(entry.text||entry.name))ins.push(step(clean(entry.text||entry.name)));
     }
    };
    append(item.recipeInstructions,0);
    const ys=(Array.isArray(item.recipeYield)?item.recipeYield[0]:item.recipeYield);
    const count=/^\s*(\d{1,3})(?:\s*(?:servings?|порці\p{L}*|порци\p{L}*|people))?\s*$/iu.exec(String(ys||''));
    const image=Array.isArray(item.image)?item.image[0]:item.image;
    result.push({title:clean(item.name),serves:count&&+count[1]<=200?count[1]:'',ingredients:Array.isArray(item.recipeIngredient)?
     item.recipeIngredient.filter(value=>typeof value==='string').slice(0,60).map(value=>parseIngredient(value)):[],steps:ins,
     meta:{description:clean(item.description),source:clean(item.recipeCuisine),categories:[item.recipeCategory].flat().map(clean).filter(Boolean),
      tags:[item.keywords].flat().flatMap(value=>clean(value).split(',').map(word=>word.trim())).filter(Boolean),yield:clean(ys),
      prep:minutes(item.prepTime),cook:minutes(item.cookTime),total:minutes(item.totalTime),image:clean(typeof image==='object'?image?.url:image)},warnings:[]});
   }
   for(const child of [item['@graph'],item.mainEntity,item.itemListElement])visit(child,level+1);
  }
  visit(value,0);
  return result;
 }
 function fromJSON(text){
  if(typeof text!=='string'||text.length>maxFile)throw Error('size');
  const parsed=JSON.parse(text),results=structured(parsed);
  if(!results.length&&parsed&&clean(parsed.title)&&Array.isArray(parsed.ingredients)&&Array.isArray(parsed.steps)&&
   parsed.ingredients.length<=60&&parsed.steps.length<=60&&parsed.ingredients.every(line=>line&&clean(line.name)&&
    [line.quantity,line.unit,line.raw,line.group,line.note].every(value=>value==null||typeof value==='string'))&&
   parsed.steps.every(line=>line&&clean(line.text))){
   const servings=Number(parsed.serves);
   results.push({title:clean(parsed.title),serves:Number.isInteger(servings)&&servings>0&&servings<=200?String(servings):'',
    ingredients:parsed.ingredients.map(line=>{
     const raw=clean(line.raw)||[clean(line.name),clean(line.quantity),clean(line.unit)].filter(Boolean).join(' · ');
     const quantity=clean(line.quantity),valid=/^(?:\d{1,12}(?:[.,]\d{1,12}|\/\d{1,12})?)$/.test(quantity);
     return {name:clean(line.name),quantity:valid?quantity:'',unit:clean(line.unit),group:clean(line.group),raw,
      optional:line.optional===true,note:clean(line.note),substitutes:Array.isArray(line.substitutes)?line.substitutes.map(clean).filter(Boolean).slice(0,20):[],
      uncertain:valid||!quantity?[]:['Потрібно перевірити кількість']};
    }),steps:parsed.steps.map(line=>({...step(clean(line.text)),ingredients:clean(line.ingredients),temperature:clean(line.temperature)||step(clean(line.text)).temperature,
     minutes:Number.isInteger(line.minutes)&&line.minutes>0&&line.minutes<=720?line.minutes:step(clean(line.text)).minutes,
     tip:clean(line.tip),optional:line.optional===true})),meta:{author:clean(parsed.author),description:clean(parsed.description)},warnings:[]});
  }
  if(!results.length)throw Error('format');
  return results;
 }
 function fromHTML(html,doc=global.document){
  if(typeof html!=='string'||html.length>maxFile)throw Error('size');
  const template=doc.createElement('template');
  template.innerHTML=html;
  const body=template.content,result=[];
  for(const script of Array.from(body.querySelectorAll('script[type="application/ld+json"]')).slice(0,40)){
   try{result.push(...fromJSON(script.textContent))}catch(_){}
  }
  if(result.length)return result.slice(0,20);
  for(const root of Array.from(body.querySelectorAll('[itemscope][itemtype$="/Recipe"]')).slice(0,20)){
   const values=name=>Array.from(root.querySelectorAll('[itemprop~="'+name+'"]')).slice(0,60)
    .map(node=>clean(node.getAttribute('content')||node.getAttribute('datetime')||node.textContent)).filter(Boolean);
   result.push(...structured({'@type':'Recipe',name:values('name')[0],recipeIngredient:values('recipeIngredient'),
    recipeInstructions:values('recipeInstructions'),recipeYield:values('recipeYield')[0],description:values('description')[0],
    prepTime:values('prepTime')[0],cookTime:values('cookTime')[0]}));
  }
  if(result.length)return result;
  for(const node of body.querySelectorAll('script, style, iframe, noscript, nav, footer, header, template'))node.remove();
  const article=body.querySelector('article,main,[role="main"]')||body;
  for(const node of article.querySelectorAll('br,p,li,h1,h2,h3,h4,h5,div'))node.append(doc.createTextNode('\n'));
  const text=article.textContent.trim().slice(0,maxText);
  const parsed=parse(text);
  parsed.warnings.push('Звичайний HTML · перевірте межі рецепта');
  return [parsed];
 }
 function url(input){
  let target;
  try{target=new URL(input)}catch(_){throw Error('url')}
  const host=target.hostname.toLowerCase().replace(/\.$/,'');
  const ip=host.split('.').map(Number);
  if(!['http:','https:'].includes(target.protocol)||target.username||target.password||
    target.port&&!['80','443'].includes(target.port)||!host.includes('.')||host.includes(':')||
    /(?:^|\.)(localhost|local|internal|lan|home|test|invalid|onion|arpa)$/.test(host)||
    /^\d+(?:\.\d+){3}$/.test(host)&&(ip[0]===0||ip[0]===10||ip[0]===127||ip[0]>=224||ip[0]===169&&ip[1]===254||
    ip[0]===172&&ip[1]>=16&&ip[1]<=31||ip[0]===192&&ip[1]===168||ip[0]===100&&ip[1]>=64&&ip[1]<=127||
    ip[0]===198&&[18,19].includes(ip[1])))throw Error('url');
  target.hash='';
  return target.href;
 }
 async function fetchPage(input,fetcher=global.fetch){
  const address=url(input),controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),9000);
  try{
   const res=await fetcher(address,{method:'GET',mode:'cors',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:controller.signal});
   const type=res.headers.get('content-type')||'';
   if(!res.ok||res.redirected||!(/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(type)))throw Error('network');
   if(Number(res.headers.get('content-length'))>maxFile||!res.body)throw Error('size');
   const reader=res.body.getReader(),decoder=new TextDecoder();
   let size=0,text='';
   try{
    for(;;){
     const {done,value}=await reader.read();if(done)break;
     size+=value.byteLength;if(size>maxFile){await reader.cancel();throw Error('size')}
     text+=decoder.decode(value,{stream:true});
    }
   }finally{reader.releaseLock()}
   return {url:address,text:text+decoder.decode()};
  }finally{clearTimeout(timeout)}
 }
 async function hash(text){
  if(!global.crypto?.subtle)return '';
  const bytes=await global.crypto.subtle.digest('SHA-256',new TextEncoder().encode(key(text)));
  return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
 }
 function duplicates(info,rows){
  const normalized=key(info.title),signature=lines=>lines.map(line=>key(line.name)).filter(Boolean).sort().join('|');
  const ingredients=signature(info.ingredients||[]);
  return rows.filter(row=>{
   const book=row.book||{},old=book.import||{};
   return !!(normalized&&key(row.title)===normalized||info.url&&[book.url,old.url].includes(info.url)||
    info.hash&&old.hash===info.hash||info.source&&key(book.source)===key(info.source)||
    ingredients&&ingredients.includes('|')&&ingredients===signature(book.ingredients||row.ingredients||[]));
  });
 }
 global.MPRecipeImport={key,parse,parseIngredient,structured,fromJSON,fromHTML,fetchPage,url,hash,duplicates,maxText,maxFile};
})(typeof window==='undefined'?globalThis:window);
