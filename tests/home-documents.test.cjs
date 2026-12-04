const assert=require('node:assert/strict');
const {test}=require('node:test');
require('../src/home-documents.js');
const vault=globalThis.MPDocumentVault;
test('accepts matching signatures and rejects disguised active files and corrupted UTF-8',async()=>{
 const pdf=new File(['%PDF-1.4\n%%EOF'],'manual.pdf',{type:'application/pdf'});
 assert.equal((await vault.fileData(pdf)).hash.length,64);
 await assert.rejects(vault.fileData(new File(['<svg/>'],'image.png',{type:'image/png'})),{message:'format'});
 await assert.rejects(vault.fileData(new File(['<html>'],'report.html',{type:'text/html'})),{message:'format'});
 await assert.rejects(vault.fileData(new File([new Uint8Array([255])],'bad.txt',{type:'text/plain'})));
});
test('AES-GCM rejects tampering and binds ciphertext to both profile and version',async()=>{
 const key=await vault.derive('passphrase-for-test',new Uint8Array(16));
 const bytes=new TextEncoder().encode('private fixture');
 const entry=await vault.seal(key,'profile-a','file:v1',bytes);
 assert.deepEqual(await vault.open(key,'profile-a','file:v1',entry),bytes);
 await assert.rejects(vault.open(key,'profile-b','file:v1',entry));
 await assert.rejects(vault.open(key,'profile-a','file:v2',entry));
 entry.data[0]^=1;
 await assert.rejects(vault.open(key,'profile-a','file:v1',entry));
});
