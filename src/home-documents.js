((global)=>{
 'use strict';
 const maxFile=8*1024*1024,maxVault=32*1024*1024,schema=1;
 const encode=new TextEncoder(),decode=new TextDecoder('utf-8',{fatal:true});
 const typeByExt={pdf:'application/pdf',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',txt:'text/plain'};
 const hex=bytes=>Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
 const digest=async bytes=>hex(new Uint8Array(await global.crypto.subtle.digest('SHA-256',bytes)));
 const rng=n=>global.crypto.getRandomValues(new Uint8Array(n));
 const bytesToB64=bytes=>{
  let value='';
  for(let index=0;index<bytes.length;index+=16384)value+=String.fromCharCode(...bytes.subarray(index,index+16384));
  return btoa(value);
 };
 const b64ToBytes=value=>Uint8Array.from(atob(value),letter=>letter.charCodeAt(0));
 async function fileData(file){
  if(!file.size||file.size>maxFile)throw Error('size');
  const ext=file.name.split('.').at(-1).toLowerCase(),mime=typeByExt[ext];
  if(!mime||file.type&&file.type!=='application/octet-stream'&&file.type!==mime)throw Error('format');
  const bytes=new Uint8Array(await file.arrayBuffer()),signature=(start,values)=>values.every((v,i)=>bytes[start+i]===v);
  const valid=mime==='application/pdf'?signature(0,[37,80,68,70,45]):
   mime==='image/jpeg'?signature(0,[255,216,255]):
   mime==='image/png'?signature(0,[137,80,78,71,13,10,26,10]):
   mime==='image/webp'?signature(0,[82,73,70,70])&&signature(8,[87,69,66,80]):!bytes.includes(0);
  if(!valid)throw Error('format');
  if(mime==='text/plain')decode.decode(bytes);
  return {bytes,mime,size:bytes.length,hash:await digest(bytes),name:file.name.replace(/[\u0000-\u001f/\\]/g,'_').slice(0,200)};
 }
 async function derive(password,salt){
  const base=await global.crypto.subtle.importKey('raw',encode.encode(password),'PBKDF2',false,['deriveKey']);
  return global.crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},base,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
 }
 const aad=(profile,record)=>encode.encode(JSON.stringify(['mp-vault',schema,profile,record]));
 async function seal(key,profile,record,bytes){
  const iv=rng(12);
  const data=await global.crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(profile,record)},key,bytes);
  return {iv,data:new Uint8Array(data)};
 }
 async function open(key,profile,record,entry){
  return new Uint8Array(await global.crypto.subtle.decrypt({name:'AES-GCM',iv:entry.iv,additionalData:aad(profile,record)},key,entry.data));
 }
 const readJSON=bytes=>JSON.parse(decode.decode(bytes));
 const manifest=(key,profile,store)=>open(key,profile,'manifest:'+store.revision,store.manifest).then(readJSON);
 function validate(docs,files){
  if(!Array.isArray(docs)||docs.length>1000)throw Error('integrity');
  const ids=new Set(),expected=new Set();
  for(const doc of docs){
   if(!doc||typeof doc.id!=='string'||ids.has(doc.id)||typeof doc.title!=='string'||!Array.isArray(doc.versions)||!Array.isArray(doc.links))throw Error('integrity');
   ids.add(doc.id);
   for(const v of doc.versions){
    if(!v||typeof v.id!=='string'||!/^\w[\w-]{0,100}$/.test(v.id)||!Number.isSafeInteger(v.size)||v.size<1||v.size>maxFile||
     !Object.values(typeByExt).includes(v.mime)||!/^\p{ASCII}{1,64}$/u.test(v.hash)||!(/^[0-9a-f]{64}$/.test(v.hash))||expected.has(v.id)||!Object.hasOwn(files,v.id))throw Error('integrity');
    expected.add(v.id);
   }
   if(doc.active&&!doc.versions.some(v=>v.id===doc.active))throw Error('integrity');
  }
  if(Object.keys(files).length!==expected.size)throw Error('integrity');
  return docs;
 }
 function database(){
  return new Promise((resolve,reject)=>{
   const request=global.indexedDB.open('mp-document-vault',1);
   request.onupgradeneeded=()=>request.result.createObjectStore('profiles');
   request.onerror=()=>reject(request.error);
   request.onsuccess=()=>resolve(request.result);
  });
 }
 async function read(profile){
  const db=await database();
  try{return await new Promise((resolve,reject)=>{
   const request=db.transaction('profiles').objectStore('profiles').get(profile);
   request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
  })}finally{db.close()}
 }
 async function write(profile,revision,value){
  const db=await database();
  try{await new Promise((resolve,reject)=>{
   const tx=db.transaction('profiles','readwrite'),store=tx.objectStore('profiles'),request=store.get(profile);
   let failure;
   request.onsuccess=()=>{
    if((request.result?.revision||0)!==revision){failure=Error('conflict');tx.abort();return}
    store.put(value,profile);
   };
   tx.oncomplete=resolve;
   tx.onabort=()=>reject(failure||tx.error||Error('write'));
   tx.onerror=()=>reject(tx.error||Error('write'));
  })}finally{db.close()}
 }
 async function save(profile,key,store,docs,files){
  validate(docs,files);
  if(Object.values(files).reduce((sum,file)=>sum+file.data.length,0)>maxVault)throw Error('size');
  const revision=(store.revision||0)+1;
  const next={schema,revision,salt:store.salt,files,manifest:await seal(key,profile,'manifest:'+revision,encode.encode(JSON.stringify(docs)))};
  await write(profile,revision-1,next);
  return next;
 }
 async function unlock(profile,password){
  if(password.length<12)throw Error('password');
  const store=await read(profile)||{schema,salt:rng(16),revision:0,files:{}};
  if(store.schema!==schema)throw Error('format');
  const key=await derive(password,store.salt);
  const docs=store.revision?validate(await manifest(key,profile,store),store.files):[];
  return {profile,key,store,docs};
 }
 async function readFile(session,v,store=session.store){
  const bytes=await open(session.key,session.profile,'file:'+v.id,store.files[v.id]);
  if(bytes.length!==v.size||await digest(bytes)!==v.hash)throw Error('integrity');
  return bytes;
 }
 function archive(session){
  const pack=entry=>({iv:bytesToB64(entry.iv),data:bytesToB64(entry.data)});
  const {schema,revision,salt,files,manifest}=session.store;
  if(!revision)throw Error('format');
  return JSON.stringify({format:'mp-document-vault',schema,profile:session.profile,revision,salt:bytesToB64(salt),
   manifest:pack(manifest),files:Object.fromEntries(Object.entries(files).map(([id,entry])=>[id,pack(entry)]))});
 }
 async function restore(session,json,password,allowed){
  const pack=JSON.parse(json);
  if(pack.format!=='mp-document-vault'||pack.schema!==schema||pack.profile!==session.profile||
   !Number.isSafeInteger(pack.revision)||pack.revision<1||!pack.files||Object.keys(pack.files).length>4000)throw Error('format');
  const unpack=entry=>({iv:b64ToBytes(entry.iv),data:b64ToBytes(entry.data)});
  const salt=b64ToBytes(pack.salt);
  if(salt.length!==16||password.length<12)throw Error('password');
  const source={profile:session.profile,key:await derive(password,salt),
   store:{revision:pack.revision,manifest:unpack(pack.manifest),files:Object.fromEntries(Object.entries(pack.files).map(([id,entry])=>[id,unpack(entry)]))}};
  const docs=validate(await manifest(source.key,source.profile,source.store),source.store.files);
  if(docs.some(doc=>!allowed(doc)))throw Error('links');
  const files={...session.store.files},next=structuredClone(session.docs);
  for(const doc of docs){
   const prior=next.find(row=>row.id===doc.id);
   if(prior&&JSON.stringify(prior)!==JSON.stringify(doc))throw Error('conflict');
   for(const v of doc.versions){
    const bytes=await readFile(source,v);
    if(!prior){
     if(Object.hasOwn(files,v.id))throw Error('conflict');
     files[v.id]=await seal(session.key,session.profile,'file:'+v.id,bytes);
    }
   }
   if(!prior)next.push(doc);
  }
  return {docs:next,files};
 }
 global.MPDocumentVault={maxFile,maxVault,read,fileData,derive,digest,seal,open,save,unlock,readFile,archive,restore};
})(typeof window==='undefined'?globalThis:window);
