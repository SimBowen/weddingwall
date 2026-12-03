const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),crypto=require('node:crypto'),path=require('node:path');
const root=path.join(__dirname,'..');
let locked=false,allocations=0,publishedOutside=false;
const data=[Array(10).fill('header')];
const sheet={getLastRow:()=>data.length,appendRow:row=>{assert.ok(locked);data.push(row);},getRange:(row,col,rows=1,cols=1)=>({
 getValues:()=>[Array.from({length:cols},(_,i)=>data[row-1]?.[col+i-1]??'')],
 setValue:value=>{if(col===9){assert.equal(locked,false,'Session publication must not require the shared lock');publishedOutside=true;}data[row-1][col-1]=value;}
})};
const context=vm.createContext({Utilities:{DigestAlgorithm:{SHA_256:'sha256'}},ScriptApp:{getOAuthToken:()=> 'server-only'},
 SpreadsheetApp:{flush(){}},UrlFetchApp:{fetchAll:requests=>{assert.equal(locked,false);return requests.map((request,i)=>({getResponseCode:()=>200,getAllHeaders:()=>({Location:'https://www.googleapis.com/upload/drive/v3/files?session='+i})}));}}});
vm.runInContext(fs.readFileSync(path.join(root,'apps-script/drive-test/shared.gs'),'utf8')+'\n'+fs.readFileSync(path.join(root,'apps-script/drive-test/drive.gs'),'utf8'),context);
context.dgLocked_=task=>{assert.equal(locked,false);locked=true;try{return task();}finally{locked=false;}};
context.dgDigest_=value=>crypto.createHash('sha256').update(value).digest('hex');
context.dgFolder_=()=> 'TEST-folder';context.dgRow_=(_,id)=>{const index=data.findIndex(row=>row[0]===id);return index<0?null:index+1;};
context.dgDriveFetch_=()=>{assert.equal(locked,false,'Network ID allocation must be outside the shared lock');allocations++;return {getContentText:()=>JSON.stringify({ids:['original-id','preview-id']})};};
const env={requests:sheet,properties:{DG_UPLOADS_ENABLED:'true'}};
const payload={requestId:crypto.randomUUID(),uploadProtocol:4,name:'TEST guest',caption:'batch',timestamp:new Date().toISOString(),mediaType:'photo',mimeType:'image/jpeg',bytes:100,md5:'0'.repeat(32),previewBytes:10,previewMd5:'1'.repeat(32),width:100,height:80};
const first=context.dgIntent_(env,payload);assert.equal(first.success,true);assert.ok(publishedOutside);assert.equal(allocations,1);
const repeated=context.dgIntent_(env,payload);assert.equal(repeated.original.fileId,first.original.fileId);assert.equal(repeated.preview.fileId,first.preview.fileId);assert.equal(data.length,2);assert.equal(allocations,1);
assert.equal(context.dgIntent_(env,{...payload,caption:'changed'}).error,'SUBMISSION_ID_CONFLICT');
assert.ok(!JSON.stringify(first).includes('server-only'));
console.log('PASS: ID allocation and session publication avoid the global lock; retries reuse file IDs; conflicting metadata is refused; OAuth remains server-only.');
