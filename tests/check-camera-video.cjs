const {setup}=require('./check-camera.cjs'),assert=require('node:assert/strict'),vm=require('node:vm');
let recorder;
class Recorder{
 static isTypeSupported(type){return type==='video/webm';}
 constructor(){recorder=this;this.mimeType='video/webm;codecs=vp9';this.state='inactive';}
 start(){this.state='recording';}
 stop(){this.state='inactive';}
 finish(){this.ondataavailable({data:new Blob(['final recorded bytes'],{type:this.mimeType})});this.onstop();}
}
async function main(){
 const {get,context}=setup({globals:{MediaRecorder:Recorder,Blob,setInterval:()=>0,clearInterval(){},setTimeout:()=>0}});
 get('videoEl').videoWidth=1280;get('videoEl').videoHeight=720;
 await get('recordBtn').handlers.click();await get('recordBtn').handlers.click();
 assert.equal(recorder.state,'recording');await get('recordBtn').handlers.click();
 assert.equal(vm.runInContext('capturedFiles.length',context),0,'Submit must wait for the asynchronous final recording bytes');
 assert.equal(get('submitScreen').classList.contains('active'),false);
 recorder.finish();
 assert.equal(vm.runInContext('capturedFiles[0].blob.size',context),20);
 assert.equal(vm.runInContext('capturedFiles[0].blob.type',context),'video/webm;codecs=vp9');
 assert.equal(get('previewVideo').controls,true);assert.equal(get('previewVideo').src,'blob:test');
 assert.equal(get('submitScreen').classList.contains('active'),true);
 get('retakeBtn').handlers.click();assert.equal(get('previewVideo').tagName,'DIV','Retake removes the video player');
 console.log('PASS: delayed recorder finalization, preserved recorded bytes, playable video controls and retake cleanup');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
