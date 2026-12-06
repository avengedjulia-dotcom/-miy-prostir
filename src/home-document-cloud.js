// Imported explicitly only by a future, independently accepted deployment.
export function documentCloud(client,{enabled=false,verify}={}){
 if(!enabled||typeof verify!=='function')throw new Error('Document cloud is disabled');
 const storage=client.storage.from('mp-home-documents');
 const result=response=>{if(response.error)throw response.error;return response.data};
 return {
  async upload({household,document,shared,title,file,info,links}){
   const row=result(await client.rpc('mp_document_begin',{
    h:household,doc:document,shared,caption:title,n:info.size,m:info.mime,hash:info.hash,refs:links
   }));
   result(await storage.upload(row.object_path,file,{contentType:info.mime,upsert:false}));
   await verify(row.id);
   return row.id;
  },
  async requestDelete(id){result(await client.rpc('mp_document_request_delete',{file_id:id}))},
  async download(id){
   const row=result(await client.from('mp_document_files').select('object_path').eq('id',id).eq('state','ready').single());
   return result(await storage.download(row.object_path));
  }
 };
}
