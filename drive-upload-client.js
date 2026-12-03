function md5Bytes(bytes) {
  const length = bytes.length, padded = new Uint8Array(Math.ceil((length + 9) / 64) * 64);
  padded.set(bytes); padded[length] = 128;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, (length * 8) >>> 0, true);
  view.setUint32(padded.length - 4, Math.floor(length / 536870912), true);
  const shifts = [7,12,17,22,5,9,14,20,4,11,16,23,6,10,15,21];
  const constants = Array.from({length:64}, (_,i) => Math.floor(Math.abs(Math.sin(i+1)) * 4294967296) | 0);
  let a0=0x67452301, b0=0xefcdab89, c0=0x98badcfe, d0=0x10325476;
  for (let offset=0;offset<padded.length;offset+=64) {
    let a=a0,b=b0,c=c0,d=d0;
    for(let i=0;i<64;i++) {
      const round=i>>4;
      const f=round===0?(b&c)|(~b&d):round===1?(d&b)|(~d&c):round===2?b^c^d:c^(b|~d);
      const g=round===0?i:round===1?(5*i+1)%16:round===2?(3*i+5)%16:(7*i)%16;
      const sum=(a+f+constants[i]+view.getInt32(offset+g*4,true))|0;
      const shift=shifts[round*4+i%4], previous=d;
      d=c;c=b;b=(b+((sum<<shift)|(sum>>>(32-shift))))|0;a=previous;
    }
    a0=(a0+a)|0;b0=(b0+b)|0;c0=(c0+c)|0;d0=(d0+d)|0;
  }
  const result=new DataView(new ArrayBuffer(16));
  [a0,b0,c0,d0].forEach((value,i)=>result.setInt32(i*4,value,true));
  return Array.from(new Uint8Array(result.buffer),v=>v.toString(16).padStart(2,'0')).join('');
}

function createDriveUploadClient(options) {
  const post = options.post;
  const request = options.fetch || fetch;
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const uuid = options.uuid || (() => crypto.randomUUID());
  const fail = (message, retryable = false) => Object.assign(new Error(message), {retryable});
  let ready;
  async function rpc(action, payload, onStatus) {
    for(let attempt=0;;attempt++) {
      try { return await post(action,payload); }
      catch(error) {
        if(error.retryable===false || attempt===7)throw error;
        onStatus?.('Connection busy — checking the same submission again...');
        await sleep(Math.min(15000,1000*2**attempt)*(0.5+Math.random()));
      }
    }
  }
  async function ensureReady(onStatus) {
    if(!post || !['test','production'].includes(options.environment))throw fail('Drive uploads are not configured.');
    if(!ready)ready=rpc('uploadCapabilities',{},onStatus).then(result=>{
      if(!result.ready || result.uploadProtocol!==4 || result.transport!=='drive-direct' ||
          result.environment!==options.environment || result.isolatedTest!==(options.environment==='test'))throw fail('Unexpected Drive backend.');
      return result;
    }).catch(error=>{ready=null;throw error;});
    return ready;
  }
  function createJob(entry, metadata) {
    return {requestId:uuid(),blob:entry.blob,isVideo:!!entry.isVideo,status:'pending',
      metadata:{name:metadata.name,caption:metadata.caption||'',timestamp:new Date().toISOString()}};
  }
  async function preview(original) {
    let image,objectUrl;
    try { if(typeof createImageBitmap==='function')image=await createImageBitmap(original); } catch(ignored) {}
    if(!image){
      objectUrl=URL.createObjectURL(original);
      try { image=await new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(fail('This photo cannot be opened. Please export it as JPEG and try again.'));img.src=objectUrl;}); }
      catch(error){URL.revokeObjectURL(objectUrl);throw error;}
    }
    try {
      const width=image.naturalWidth||image.width,height=image.naturalHeight||image.height;
      const ratio=Math.min(1,1200/Math.max(width,height));
      const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(width*ratio));canvas.height=Math.max(1,Math.round(height*ratio));
      canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.82));
      if(!blob)throw fail('Unable to prepare a display copy.');
      const result={blob,width:canvas.width,height:canvas.height};canvas.width=canvas.height=0;return result;
    } finally { image.close?.();if(objectUrl)URL.revokeObjectURL(objectUrl); }
  }
  const hash = options.hash || (async blob=>md5Bytes(new Uint8Array(await blob.arrayBuffer())));
  async function put(part, blob) {
    if(!/^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files\?/.test(part.url||''))throw fail('Unexpected upload destination.');
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),180000);
    try {
      let offset=0;
      if(part.attempted) {
        const status=await request(part.url,{method:'PUT',credentials:'omit',signal:controller.signal,
          headers:{'Content-Range':`bytes */${blob.size}`},body:''});
        if(status.status!==308)throw fail('Upload status is uncertain. Recheck this submission before uploading again.');
        const match=(status.headers.get('Range')||'').match(/^bytes=0-(\d+)$/);
        offset=match?Number(match[1])+1:0;
        if(!Number.isSafeInteger(offset)||offset<0||offset>=blob.size)throw fail('Unexpected upload offset.');
      }
      part.attempted=true;
      const init={method:'PUT',credentials:'omit',signal:controller.signal,body:offset?blob.slice(offset):blob};
      if(offset)init.headers={'Content-Range':`bytes ${offset}-${blob.size-1}/${blob.size}`};
      // A lost final acknowledgement is resolved by the server, never by reuploading blindly.
      const response=await request(part.url,init);
      if(!response.ok)part.acknowledgementError='Media HTTP '+response.status;
    } catch(error) {part.acknowledgementError=error.message;} finally {clearTimeout(timer);}
  }
  async function status(job,onStatus) {
    return rpc('uploadStatus',{requestId:job.requestId},onStatus);
  }
  async function waitForPart(job,part,onStatus) {
    for(let attempt=0;attempt<5;attempt++) {
      if(attempt)await sleep(1000*2**(attempt-1));
      const result=await status(job,onStatus);
      if(result[part]?.state==='rejected')throw fail('The stored original or display copy failed verification.');
      if(result[part]?.verified)return result;
      onStatus?.('Confirming the stored photo — please keep this page open...');
    }
    throw fail('Upload not yet confirmed. Retry will check the same submission.');
  }
  async function upload(job,onStatus) {
    if(job.status==='uploaded')return job.receipt;
    try {
      await ensureReady(onStatus);
      if(job.isVideo)return await uploadVideo(job,onStatus);
      job.status='uploading';
      if(!job.prepared) {
        onStatus?.('Preparing a small display copy; your original will be retained...');
        const display=await (options.preview||preview)(job.blob);
        job.preview=display.blob;
        job.prepared={...job.metadata,requestId:job.requestId,uploadProtocol:4,mediaType:'photo',
          mimeType:job.blob.type||'image/jpeg',bytes:job.blob.size,md5:await hash(job.blob),
          previewBytes:display.blob.size,previewMd5:await hash(display.blob),width:display.width,height:display.height};
      }
      if(!job.intent)job.intent=await rpc('uploadIntent',job.prepared,onStatus);
      if(job.intent.receipt){
        if(job.intent.receipt.requestId!==job.requestId||job.intent.receipt.uploadProtocol!==4)throw fail('Unexpected registration response.');
        job.receipt=job.intent.receipt;job.status='uploaded';return job.receipt;
      }
      if(job.intent.requestId!==job.requestId || !job.intent.original?.fileId || !job.intent.preview?.fileId)throw fail('Unexpected upload intent.');
      let checked=await status(job,onStatus);
      for(const part of ['original','preview']) {
        if(checked[part]?.state==='rejected')throw fail('Stored media failed verification.');
        if(!checked[part]?.verified) {
          onStatus?.(part==='original'?'Uploading your original directly...':'Uploading the small display copy...');
          await put(job.intent[part],part==='original'?job.blob:job.preview);
          checked=await waitForPart(job,part,onStatus);
        }
      }
      onStatus?.('Photo verified — saving your message...');
      const receipt=await rpc('uploadCommit',{requestId:job.requestId},onStatus);
      if(receipt.requestId!==job.requestId||receipt.uploadProtocol!==4)throw fail('Unexpected registration response.');
      job.receipt=receipt;job.status='uploaded';return receipt;
    } catch(error){job.status='failed';job.error=error.message;throw error;}
  }
  async function uploadVideo(job,onStatus) {
    if(!job.blob||!job.blob.size)throw fail('Your video is not ready. Please record or select it again.');
    const video=options.video;
    if(!video?.cloudName||!video?.preset)throw fail('Video uploads are not configured.');
    job.status='uploading';
    if(!job.prepared)job.prepared={...job.metadata,requestId:job.requestId,uploadProtocol:4,mediaType:'video',
      mimeType:(job.blob.type||'video/mp4').split(';')[0].trim().toLowerCase(),bytes:job.blob.size,md5:await hash(job.blob)};
    if(!job.intent)job.intent=await rpc('uploadIntent',job.prepared,onStatus);
    if(job.intent.receipt){job.receipt=job.intent.receipt;job.status='uploaded';return job.receipt;}
    if(job.intent.requestId!==job.requestId||job.intent.transport!=='cloudinary-legacy-video'||
      job.intent.cloudName!==video.cloudName||job.intent.preset!==video.preset)throw fail('Unexpected video destination.');
    if(!job.videoAsset){
      onStatus?.('Uploading your video...');
      const form=new FormData();form.append('file',job.blob);form.append('upload_preset',video.preset);
      form.append('resource_type','video');
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),180000);
      try{
        const response=await request('https://api.cloudinary.com/v1_1/'+encodeURIComponent(video.cloudName)+'/video/upload',
          {method:'POST',credentials:'omit',body:form,signal:controller.signal});
        const asset=await response.json();
        if(!response.ok||!asset.public_id||!asset.version||!asset.format||!asset.bytes)throw fail(asset.error?.message||'Video upload failed.');
        job.videoAsset={publicId:asset.public_id,version:asset.version,format:asset.format,bytes:asset.bytes};
      }finally{clearTimeout(timer);}
    }
    onStatus?.('Video uploaded — saving your message...');
    const receipt=await rpc('uploadCommit',{requestId:job.requestId,videoAsset:job.videoAsset},onStatus);
    if(receipt.requestId!==job.requestId||receipt.uploadProtocol!==4)throw fail('Unexpected video registration response.');
    job.receipt=receipt;job.status='uploaded';return receipt;
  }
  return {ensureReady,createJob,upload};
}
