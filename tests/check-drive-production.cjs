const fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const properties={DP_ENVIRONMENT:'production',DP_SPREADSHEET_ID:'production',DP_UPLOAD_KEY:'guest',DP_UPLOADS_ENABLED:'true',DP_ORIGINAL_FOLDER_ID:'original',DP_PREVIEW_FOLDER_ID:'display',DP_ADMIN_PASSCODE_HASH:crypto.createHash('sha256').update('private-passcode').digest('hex')};
class Sheet{
 constructor(headers){this.data=[headers];}
 getLastRow(){return this.data.length;}
 appendRow(row){this.data.push([...row]);}
 getDataRange(){return this.getRange(1,1,this.data.length,this.data[0].length);}
 getRange(r,c,n=1,m=1){const s=this;return {
  getValues:()=>Array.from({length:n},(_,i)=>Array.from({length:m},(_,j)=>s.data[r+i-1]?.[c+j-1]??'')),
  setValue(v){s.data[r-1][c-1]=v;},setValues(v){v.forEach((row,i)=>row.forEach((value,j)=>s.data[r+i-1][c+j-1]=value));},
  createTextFinder(id){return {matchEntireCell:()=>({findNext:()=>{const i=s.data.findIndex((row,i)=>i>=r-1&&String(row[c-1])===id);return i<0?null:{getRow:()=>i+1};}})};}
 };}
}
const photos=new Sheet(['id','name','caption','timestamp','driveFileId','driveUrl','thumbnailUrl','status','moderatedAt','mediaType','mimeType']);
const requests=new Sheet(Array(10).fill('header')),cache=new Map(),files=new Map(),fetches=[];let bookName='Wedding-Wall-Drive-Production',rangeCode=206;
const response=(code,data,headers={})=>({getResponseCode:()=>code,getContentText:()=>JSON.stringify(data),getAllHeaders:()=>headers});
function drive(url){
 if(url.includes('/about?'))return response(200,{storageQuota:{limit:'100000000000',usage:'0'}});
 const id=url.match(/\/files\/([^?\/]+)/)?.[1];
 if(url.includes('/permissions'))return response(200,{permissions:[]});
 return response(files.has(id)?200:404,files.get(id)||{});
}
const c=vm.createContext({PropertiesService:{getScriptProperties:()=>({getProperties:()=>({...properties}),setProperty:(k,v)=>properties[k]=v})},
 SpreadsheetApp:{openById:()=>({getName:()=>bookName,getSheetByName:n=>n==='photos'?photos:requests}),flush(){}},
 DriveApp:{getFolderById:id=>({getName:()=>id==='original'?'Wedding-Wall-Originals-Production':'Wedding-Wall-Display-Production'})},
 ScriptApp:{getOAuthToken:()=> 'server-only'},LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
 Utilities:{getUuid:crypto.randomUUID,DigestAlgorithm:{SHA_1:'sha1',SHA_256:'sha256'},Charset:{UTF_8:'utf8'},computeDigest:(a,v)=>[...crypto.createHash(a).update(v).digest()]},
 CacheService:{getScriptCache:()=>({get:k=>cache.get(k),put:(k,v)=>cache.set(k,v),remove:k=>cache.delete(k)})},
 UrlFetchApp:{fetch(url,opts){fetches.push({url,opts});return url.startsWith('https://res.cloudinary.com/')?response(rangeCode,{}, {'Content-Range':'bytes 0-0/10','Content-Type':'video/mp4'}):drive(url);},fetchAll:jobs=>jobs.map(j=>drive(j.url))},
 ContentService:{MimeType:{JSON:'json'},createTextOutput:t=>({setMimeType:()=>JSON.parse(t)})},Logger:{log(){}}});
vm.runInContext(fs.readFileSync('apps-script/drive-production/Code.gs','utf8'),c);
const call=p=>c.doPost({postData:{contents:JSON.stringify({uploadProtocol:4,uploadKey:'guest',...p})}});
assert.equal(call({action:'uploadCapabilities'}).environment,'production');
assert.equal(call({action:'list'}).error,'ADMIN_AUTH_REQUIRED');
assert.equal(call({action:'moderate'}).error,'ADMIN_AUTH_REQUIRED');
assert.equal(call({action:'adminLogin',passcode:'wrong'}).success,false);
const adminToken=call({action:'adminLogin',passcode:'private-passcode'}).adminToken;assert.ok(adminToken);
assert.equal(call({action:'uploadCapabilities',uploadKey:'bad'}).error,'GUEST_ACCESS_REQUIRED');
bookName='TEST-Direct-Drive-Guest-Integration';assert.equal(call({action:'uploadCapabilities'}).success,false);bookName='Wedding-Wall-Drive-Production';
const video={action:'uploadIntent',requestId:crypto.randomUUID(),name:'Guest',caption:'Hello',timestamp:new Date().toISOString(),mediaType:'video',mimeType:'video/mp4',bytes:10,md5:'a'.repeat(32)};
assert.equal(call(video).transport,'cloudinary-legacy-video');
assert.equal(call({...video,caption:'changed'}).error,'SUBMISSION_ID_CONFLICT');
const commit={action:'uploadCommit',requestId:video.requestId,videoAsset:{publicId:'wedding/video123',version:123,format:'mp4',bytes:10}};
assert.equal(call({...commit,videoAsset:{...commit.videoAsset,publicId:'https://evil.test'}}).error,'INVALID_VIDEO_ASSET');
rangeCode=200;assert.equal(call(commit).error,'VIDEO_NOT_CONFIRMED');rangeCode=206;
const receipt=call(commit);assert.equal(receipt.success,true);assert.equal(receipt.mediaType,'video');assert.deepEqual(call(commit),receipt);assert.equal(photos.data.length,2);
assert.ok(fetches.filter(f=>f.url.includes('cloudinary')).every(f=>f.url.startsWith('https://res.cloudinary.com/dwp0nfaji/video/upload/')));
assert.equal(call({action:'wall'}).photos.length,0);
call({action:'moderate',adminToken,id:video.requestId,status:'approved'});assert.equal(call({action:'wall'}).photos.length,1);
call({action:'delete',adminToken,id:video.requestId});assert.equal(call(commit).error,'SUBMISSION_ARCHIVED');assert.equal(call({action:'wall'}).photos.length,0);
// Drive integrity checks independently bind each file to its intended folder and checksum.
const id=crypto.randomUUID(),meta={mediaType:'photo',name:'Guest',caption:'',timestamp:new Date().toISOString(),mimeType:'image/jpeg',bytes:100,md5:'b'.repeat(32),previewBytes:10,previewMd5:'c'.repeat(32),width:100,height:80};
requests.appendRow([id,'',JSON.stringify(meta),'','',meta.timestamp,'photo-original','photo-display','','']);
files.set('photo-original',{id:'photo-original',size:100,md5Checksum:meta.md5,mimeType:'image/jpeg',parents:['original'],trashed:false});
files.set('photo-display',{id:'photo-display',size:10,md5Checksum:meta.previewMd5,mimeType:'image/jpeg',parents:['display'],trashed:false,imageMediaMetadata:{width:100,height:80}});
assert.equal(call({action:'uploadStatus',requestId:id}).preview.verified,true);
files.get('photo-display').parents=['original'];assert.equal(call({action:'uploadCommit',requestId:id}).error,'MEDIA_VERIFICATION_FAILED');files.get('photo-display').parents=['display'];
assert.equal(call({action:'uploadCommit',requestId:id}).success,true);assert.equal(call({action:'uploadCommit',requestId:id}).success,true);assert.equal(photos.data.length,3);
const old=crypto.randomUUID();photos.appendRow([old,'Guest','','','','https://old.test/photo','','approved','','photo','']);assert.equal(call({...video,requestId:old}).error,'LEGACY_ID_RESERVED');
assert.equal(c.doPost({postData:{contents:JSON.stringify({action:'uploadCommit',imageData:'bytes'})}}).error,'METADATA_ONLY');
console.log('PASS: production isolation, private admin sessions, guest role restrictions, separate Drive folders/checksums, idempotent photo/video registration, CDN allowlist, reversible archive and legacy ID protection');
