const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const factory=vm.runInNewContext(fs.readFileSync('drive-upload-client.js','utf8')+'\ncreateDriveUploadClient;',{AbortController,FormData,setTimeout,clearTimeout,crypto:crypto.webcrypto});
async function main(){
 const original=new Blob(['unchanged high-resolution original'],{type:'image/jpeg'}),preview=new Blob(['small display'],{type:'image/jpeg'});
 const objects=new Map(),calls=[],uploads=[];let commitCalls=0,loseCommit=true,reject=false;
 const client=factory({environment:'test',uuid:()=>crypto.randomUUID(),sleep:async()=>{},preview:async()=>({blob:preview,width:1200,height:800}),
  post:async(action,p)=>{
   calls.push({action,p});assert.ok(!p.imageData&&!p.blob);
   if(action==='uploadCapabilities')return {ready:true,uploadProtocol:4,transport:'drive-direct',environment:'test',isolatedTest:true};
   if(action==='uploadIntent')return {requestId:p.requestId,original:{fileId:'original',url:'https://www.googleapis.com/upload/drive/v3/files?kind=original'},preview:{fileId:'preview',url:'https://www.googleapis.com/upload/drive/v3/files?kind=preview'}};
   if(action==='uploadStatus')return {original:{verified:objects.has('original'),state:reject?'rejected':objects.has('original')?'verified':'pending'},preview:{verified:objects.has('preview'),state:objects.has('preview')?'verified':'pending'}};
   if(action==='uploadCommit'){commitCalls++;if(loseCommit){loseCommit=false;throw Error('Lost registration response');}return {success:true,uploadProtocol:4,requestId:p.requestId};}
  },
  fetch:async(url,init)=>{const kind=new URL(url).searchParams.get('kind');assert.equal(init.credentials,'omit');assert.equal(init.headers?.Authorization,undefined);uploads.push(kind);objects.set(kind,init.body);throw Error('Lost media acknowledgement');}
 });
 const job=client.createJob({blob:original},{name:'Guest',caption:'Message'});
 await client.upload(job);assert.equal(job.status,'uploaded');assert.equal(objects.get('original'),original);assert.equal(objects.get('preview'),preview);
 assert.deepEqual(uploads,['original','preview']);assert.equal(commitCalls,2);await client.upload(job);assert.equal(uploads.length,2);
 const metadata=calls.find(c=>c.action==='uploadIntent').p;
 assert.equal(metadata.md5,crypto.createHash('md5').update(await original.text()).digest('hex'));
 assert.equal(metadata.previewMd5,crypto.createHash('md5').update(await preview.text()).digest('hex'));
 reject=true;const bad=client.createJob({blob:original},{name:'Guest'});await assert.rejects(client.upload(bad));assert.equal(uploads.length,2,'Rejected stored files must not be overwritten');
 let transferred=false;
 const production=factory({environment:'production',post:async()=>({ready:true,uploadProtocol:4,transport:'drive-direct',environment:'test',isolatedTest:true}),fetch:async()=>{transferred=true;}});
 await assert.rejects(production.ensureReady());assert.equal(transferred,false);
 console.log('PASS: unchanged original, independent preview, server-confirmed lost acknowledgements, commit retry without duplicate media, checksum rejection and TEST/production isolation');
 let transfers=0,registrations=0;
 const videoBlob=new Blob(['video bytes'],{type:'video/webm;codecs=vp9'});
 const videos=factory({environment:'production',video:{cloudName:'dwp0nfaji',preset:'wedding_wall'},sleep:async()=>{},
  post:async(action,p)=>{
   if(action==='uploadCapabilities')return {ready:true,uploadProtocol:4,transport:'drive-direct',environment:'production',isolatedTest:false};
   if(action==='uploadIntent'){assert.equal(p.mediaType,'video');assert.equal(p.mimeType,'video/webm');return {requestId:p.requestId,transport:'cloudinary-legacy-video',cloudName:'dwp0nfaji',preset:'wedding_wall'};}
   if(action==='uploadCommit'){registrations++;assert.equal(p.videoAsset.publicId,'retained-video');if(registrations===1)throw Error('Lost commit');return {success:true,requestId:p.requestId,uploadProtocol:4};}
  },fetch:async(url,init)=>{transfers++;assert.equal(url,'https://api.cloudinary.com/v1_1/dwp0nfaji/video/upload');assert.equal(await init.body.get('file').text(),await videoBlob.text());assert.equal(init.body.get('upload_preset'),'wedding_wall');return {ok:true,json:async()=>({public_id:'retained-video',version:123,format:'mp4',bytes:videoBlob.size})};}
 });
 const videoJob=videos.createJob({blob:videoBlob,isVideo:true},{name:'Guest'});await videos.upload(videoJob);await videos.upload(videoJob);
 assert.equal(transfers,1);assert.equal(registrations,2);assert.equal(videoJob.status,'uploaded');
 console.log('PASS: retained Cloudinary video route, original video bytes, cached asset and idempotent registration retry');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
