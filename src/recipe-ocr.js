(global=>{
 'use strict';
 const root=new URL('./vendor/ocr/',global.location.href);
 const assets=['tesseract.min.js','worker.min.js','tesseract-core-lstm.wasm.js','eng.traineddata.gz','ukr.traineddata.gz','rus.traineddata.gz'];
 const languages={ukr:'Українська',rus:'Російська',eng:'Англійська'};
 let loading;
 function client(){
  if(global.Tesseract)return Promise.resolve(global.Tesseract);
  if(!loading)loading=new Promise((resolve,reject)=>{
   const script=document.createElement('script');
   script.src=new URL('tesseract.min.js',root);
   script.onload=()=>resolve(global.Tesseract);
   script.onerror=()=>{loading=null;script.remove();reject(Error('ocr-load'))};
   document.head.append(script);
  });
  return loading;
 }
 async function install(signal){
  const cache=global.caches?await caches.open('mp-recipe-ocr-5.1.1-tessdata-4.1.0'):null;
  if(!cache)throw Error('cache');
  for(const name of assets){
   if(signal?.aborted)throw Error('cancelled');
   const url=new URL(name,root);
   if(!await cache.match(url)){
    const response=await fetch(url,{credentials:'same-origin',signal});
    if(!response.ok)throw Error('ocr-load');
    await cache.put(url,response);
   }
  }
 }
 async function available(){
  if(!global.caches)return false;
  const cache=await caches.open('mp-recipe-ocr-5.1.1-tessdata-4.1.0');
  return (await Promise.all(assets.map(name=>cache.match(new URL(name,root))))).every(Boolean);
 }
 async function recognize(inputs,language,{signal,onProgress,onPage}={}){
  const selected=language.split('+');
  if(!selected.length||selected.some(lang=>!Object.hasOwn(languages,lang)))throw Error('language');
  const tesseract=await client();
  let worker,stopped=false;
  const cancel=()=>{stopped=true;worker?.terminate()};
  signal?.addEventListener('abort',cancel,{once:true});
  try{
   if(signal?.aborted)throw Error('cancelled');
   let page=0;
   worker=await tesseract.createWorker(selected,1,{
    workerPath:new URL('worker.min.js',root).href,corePath:new URL('tesseract-core-lstm.wasm.js',root).href,
    langPath:root.href.replace(/\/$/,''),workerBlobURL:false,gzip:true,cacheMethod:'none',
    logger:event=>{if(!stopped&&event.status==='recognizing text')onProgress?.(page,event.progress)}
   });
   if(stopped)throw Error('cancelled');
   for(page=0;page<inputs.length;page++){
    const source=await inputs[page]();
    if(stopped)throw Error('cancelled');
    // Terminating the worker can leave its request unresolved. Abort the caller's wait too.
    let abort;
    try{
     const interrupt=new Promise((_,reject)=>{
      abort=()=>reject(Error('cancelled'));
      signal?.addEventListener('abort',abort,{once:true});
      if(signal?.aborted)abort();
     });
     const result=await Promise.race([worker.recognize(source),interrupt]);
     if(!stopped)onPage?.(page,result.data.text,result.data.confidence);
    }finally{signal?.removeEventListener('abort',abort)}
   }
  }finally{signal?.removeEventListener('abort',cancel);await worker?.terminate()}
 }
 global.MPRecipeOCR={install,available,recognize,languages};
})(window);
