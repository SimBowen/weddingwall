// Append with shared.gs ONLY to the isolated owner-only TEST project.
function setupDriveGuestIntegration() {
  const probe=dprobeGuard_(),p=PropertiesService.getScriptProperties();
  let book=p.getProperty('DG_SPREADSHEET_ID')?SpreadsheetApp.openById(p.getProperty('DG_SPREADSHEET_ID')):null;
  if(!book){book=SpreadsheetApp.create(DG_TEST_SHEET);p.setProperty('DG_SPREADSHEET_ID',book.getId());}
  if(book.getName()!==DG_TEST_SHEET)throw Error('TEST spreadsheet required.');
  for(const [name,headers] of [['photos',DG_PHOTO_HEADERS],['dg_requests_v3',['requestId','fingerprint','metadata','receipt','archived','updatedAt','originalId','previewId','sessions','preparing']]]) {
    if(!book.getSheetByName(name)){const sheet=book.insertSheet(name);sheet.appendRow(headers);sheet.setFrozenRows(1);}
  }
  if(!p.getProperty('DG_UPLOAD_KEY'))p.setProperty('DG_UPLOAD_KEY',Utilities.getUuid()+Utilities.getUuid());
  if(!p.getProperty('DG_FOLDER_ID')){
    const folder=DriveApp.createFolder('TEST-Direct-Drive-Guest-Integration');p.setProperty('DG_FOLDER_ID',folder.getId());
  }
  p.setProperties({DG_ENVIRONMENT:'test',DG_UPLOADS_ENABLED:'true'});
  Logger.log('Isolated guest integration ready. TEST spreadsheet: '+book.getUrl());
}
function disableDriveGuestIntegration(){PropertiesService.getScriptProperties().setProperty('DG_UPLOADS_ENABLED','false');Logger.log('TEST guest uploads disabled. Existing media and records retained.');}
function dgCapabilities_(context){return {success:true,uploadProtocol:4,transport:'drive-direct',environment:'test',isolatedTest:true,ready:context.properties.DG_UPLOADS_ENABLED==='true'};}
function dgMetadata_(p){
  if(p.uploadProtocol!==4 || !/^[A-Za-z0-9_-]{16,80}$/.test(p.requestId||'') ||
    typeof p.name!=='string'||!p.name.trim()||p.name.length>100||typeof p.caption!=='string'||p.caption.length>2000||
    p.mediaType!=='photo'||!/^image\/[A-Za-z0-9.+-]+$/.test(p.mimeType||'')||
    !Number.isSafeInteger(p.bytes)||p.bytes<1||p.bytes>250*1024*1024||!Number.isSafeInteger(p.previewBytes)||p.previewBytes<1||p.previewBytes>2*1024*1024||
    !/^[a-f0-9]{32}$/.test(p.md5||'')||!/^[a-f0-9]{32}$/.test(p.previewMd5||'')||
    !Number.isInteger(p.width)||!Number.isInteger(p.height)||p.width<1||p.height<1||p.width>1200||p.height>1200||
    typeof p.timestamp!=='string'||!Number.isFinite(Date.parse(p.timestamp)))return null;
  return {name:p.name,caption:p.caption,timestamp:p.timestamp,bytes:p.bytes,mimeType:p.mimeType,mediaType:'photo',
    md5:p.md5,previewBytes:p.previewBytes,previewMd5:p.previewMd5,width:p.width,height:p.height};
}
function dgDriveFetch_(path,options){return dprobeApi_(path,options);}
function dgFolder_(context){
  const id=context.properties.DG_FOLDER_ID;
  if(!id||DriveApp.getFolderById(id).getName()!=='TEST-Direct-Drive-Guest-Integration')throw Error('TEST folder required.');
  return id;
}
function dgIntent_(context,payload){
  const metadata=dgMetadata_(payload);if(!metadata)return dgFailure_('INVALID_METADATA',false);
  const id=payload.requestId,fingerprint=dgDigest_(JSON.stringify(metadata),Utilities.DigestAlgorithm.SHA_256);
  const folder=dgFolder_(context);
  // ID allocation is network I/O. Keep it outside the shared journal lock.
  // Unused preallocated IDs create no Drive files; the locked reservation picks one pair.
  const candidateIds=!dgRow_(context.requests,id)&&context.properties.DG_UPLOADS_ENABLED==='true'
    ?JSON.parse(dgDriveFetch_('drive/v3/files/generateIds?count=2&space=drive&type=files').getContentText()).ids:null;
  const reservation=dgLocked_(function(){
    const row=dgRow_(context.requests,id);
    if(row){
      const existing=context.requests.getRange(row,1,1,10).getValues()[0];
      if(existing[1]!==fingerprint)return {error:'SUBMISSION_ID_CONFLICT'};
      if(existing[4]==='archived')return {error:'SUBMISSION_ARCHIVED'};
      if(existing[3])return {receipt:JSON.parse(existing[3])};
      if(context.properties.DG_UPLOADS_ENABLED!=='true')return {error:'UPLOADS_DISABLED'};
      if(existing[8])return {sessions:JSON.parse(existing[8]),originalId:existing[6],previewId:existing[7]};
      if(Date.now()-Number(existing[9])<120000)return {error:'BUSY',retryable:true};
      context.requests.getRange(row,10).setValue(Date.now());
      return {originalId:existing[6],previewId:existing[7]};
    }
    if(context.properties.DG_UPLOADS_ENABLED!=='true')return {error:'UPLOADS_DISABLED'};
    // Generate file IDs before creating sessions so all retries use the same files.
    const ids=candidateIds;
    if(!ids)return {error:'BUSY',retryable:true};
    context.requests.appendRow([id,fingerprint,JSON.stringify(metadata),'','',new Date().toISOString(),ids[0],ids[1],'',Date.now()]);
    return {originalId:ids[0],previewId:ids[1]};
  });
  if(reservation.error)return dgFailure_(reservation.error,reservation.retryable);
  if(reservation.receipt)return {success:true,uploadProtocol:4,requestId:id,receipt:reservation.receipt};
  if(!reservation.sessions){
    try{
      const token='Bearer '+ScriptApp.getOAuthToken();
      const files=[{id:reservation.originalId,bytes:metadata.bytes,mime:metadata.mimeType,name:'ORIGINAL_'+id},
        {id:reservation.previewId,bytes:metadata.previewBytes,mime:'image/jpeg',name:'DISPLAY_'+id+'.jpg'}];
      const responses=UrlFetchApp.fetchAll(files.map(file=>({url:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id',
        method:'post',contentType:'application/json',headers:{Authorization:token,'X-Upload-Content-Type':file.mime,'X-Upload-Content-Length':String(file.bytes)},
        payload:JSON.stringify({id:file.id,name:file.name,mimeType:file.mime,parents:[folder]}),muteHttpExceptions:true,followRedirects:false})));
      reservation.sessions=responses.map(response=>{
        if(response.getResponseCode()!==200)throw Error('SESSION_UNAVAILABLE');
        const headers=response.getAllHeaders(),url=headers.Location||headers.location;
        if(!/^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files\?/.test(url||''))throw Error('SESSION_UNAVAILABLE');return url;
      });
      // Reservation owns these stable rows/IDs. Publishing this row's session URLs
      // must not queue behind unrelated submissions and leave its lease stuck.
      const row=dgRow_(context.requests,id);
      context.requests.getRange(row,9).setValue(JSON.stringify(reservation.sessions));SpreadsheetApp.flush();
    }catch(error){const row=dgRow_(context.requests,id);context.requests.getRange(row,10).setValue(0);SpreadsheetApp.flush();return dgFailure_('SESSION_UNAVAILABLE',true);}
  }
  return {success:true,uploadProtocol:4,requestId:id,original:{fileId:reservation.originalId,url:reservation.sessions[0]},preview:{fileId:reservation.previewId,url:reservation.sessions[1]}};
}
function dgJournal_(context,payload){
  if(!/^[A-Za-z0-9_-]{16,80}$/.test(payload.requestId||''))return null;
  const index=dgRow_(context.requests,payload.requestId);if(!index)return null;
  const row=context.requests.getRange(index,1,1,10).getValues()[0];return {index:index,row:row,metadata:JSON.parse(row[2])};
}
function dgStatus_(context,payload){
  const journal=dgJournal_(context,payload);if(!journal)return dgFailure_('INTENT_REQUIRED',false);
  if(journal.row[4]==='archived')return dgFailure_('SUBMISSION_ARCHIVED',false);
  const metadata=journal.metadata,folder=dgFolder_(context),ids=[journal.row[6],journal.row[7]];
  const responses=UrlFetchApp.fetchAll(ids.map(id=>({url:'https://www.googleapis.com/drive/v3/files/'+id+'?fields=id,size,md5Checksum,mimeType,parents,trashed,imageMediaMetadata(width,height)',
    headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken()},muteHttpExceptions:true})));
  const results=responses.map((response,i)=>{
    const code=response.getResponseCode();if(code!==200)return {verified:false,state:code===404||code===429||code>=500?'pending':'rejected'};
    const actual=JSON.parse(response.getContentText());
    const verified=actual.id===ids[i]&&!actual.trashed&&Array.isArray(actual.parents)&&actual.parents.includes(folder)&&
      Number(actual.size)===(i?metadata.previewBytes:metadata.bytes)&&actual.md5Checksum===(i?metadata.previewMd5:metadata.md5)&&
      actual.mimeType===(i?'image/jpeg':metadata.mimeType)&&(!i||(actual.imageMediaMetadata?.width===metadata.width&&actual.imageMediaMetadata?.height===metadata.height));
    return {verified:verified,state:verified?'verified':'rejected',bytes:Number(actual.size),md5:actual.md5Checksum};
  });
  return {success:true,uploadProtocol:4,requestId:payload.requestId,original:results[0],preview:results[1]};
}
function dgCommit_(context,payload){
  const checked=dgStatus_(context,payload);if(!checked.success)return checked;
  if(checked.original.state==='rejected'||checked.preview.state==='rejected')return dgFailure_('MEDIA_VERIFICATION_FAILED',false);
  if(!checked.original.verified||!checked.preview.verified)return dgFailure_('MEDIA_NOT_CONFIRMED',true);
  const journal=dgJournal_(context,payload),previewId=journal.row[7];
  // Only the small verified synthetic TEST preview becomes publicly readable.
  const permissions=JSON.parse(dgDriveFetch_('drive/v3/files/'+previewId+'/permissions?fields=permissions(type,role)').getContentText()).permissions||[];
  if(!permissions.some(p=>p.type==='anyone'&&p.role==='reader'))dgDriveFetch_('drive/v3/files/'+previewId+'/permissions',{method:'post',contentType:'application/json',payload:JSON.stringify({type:'anyone',role:'reader',allowFileDiscovery:false}),headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken()}});
  return dgLocked_(function(){
    const current=dgJournal_(context,payload),row=current.row,m=current.metadata;
    if(row[4]==='archived')return dgFailure_('SUBMISSION_ARCHIVED',false);
    if(row[3])return JSON.parse(row[3]);
    const original='https://drive.google.com/file/d/'+row[6]+'/view',thumbnail='https://drive.google.com/thumbnail?id='+row[7]+'&sz=w1200';
    if(!dgRow_(context.photos,payload.requestId))context.photos.appendRow([payload.requestId,dgSafeCell_(m.name),dgSafeCell_(m.caption),m.timestamp,row[6],original,thumbnail,'pending','','photo',m.mimeType]);
    const receipt={success:true,uploadProtocol:4,requestId:payload.requestId,id:payload.requestId,driveUrl:original,thumbnailUrl:thumbnail,mediaType:'photo',mimeType:m.mimeType};
    context.requests.getRange(current.index,4).setValue(JSON.stringify(receipt));return receipt;
  });
}
function dgRpc(payload){
  try{
    if(!payload||JSON.stringify(payload).length>32768)return dgFailure_('METADATA_ONLY',false);
    return dgDispatch_(payload);
  }catch(error){return dgFailure_(error.message==='BUSY'?'BUSY':'BACKEND_UNAVAILABLE',true);}
}
function dgOwnerSession_(){
  const token=Utilities.getUuid()+Utilities.getUuid();CacheService.getScriptCache().put('admin:'+dgDigest_(token),'1',21600);return token;
}
function dgPage_(page){
  const context=dgContext_();
  if(!['camera','wall','moderate'].includes(page))throw Error('Unknown TEST page.');
  const endpoint='https://script.google.com/macros/s/AKfycbw-uD4pgPdftJ6K956vtaSMnrpx7rXoRuKkbHQku9-IEkmm2QRunHNpeNhps_wcVgjr5Q/exec';
  const config={mode:'drive',drive:{endpoint:endpoint,uploadKey:context.properties.DG_UPLOAD_KEY,environment:'test'}};
  let html=DG_TEST_PAGES[page];
  const bootstrap='window.WeddingWallConfig='+JSON.stringify(config)+';window.WeddingWallBridge=payload=>new Promise((resolve,reject)=>google.script.run.withSuccessHandler(result=>{window.lastDriveTestResult=result;resolve(result);}).withFailureHandler(reject).dgRpc(payload));sessionStorage.setItem("cam_token_ok","1");sessionStorage.setItem("wall_auth","true");'+
    (page==='moderate'?'sessionStorage.setItem('+JSON.stringify('weddingwall_admin_v3:'+endpoint)+','+JSON.stringify(dgOwnerSession_())+');':'');
  html=html.replace('/* TEST_BOOTSTRAP */',bootstrap).split('__TEST_ENDPOINT__').join(endpoint);
  return HtmlService.createHtmlOutput(html).setTitle('TEST — Wedding Wall '+page);
}
function dgOwnerAudit(){
  const context=dgContext_(),rows=context.photos.getDataRange().getValues().slice(1);
  const requests=context.requests.getDataRange().getValues().slice(1);
  return {environment:'test',enabled:context.properties.DG_UPLOADS_ENABLED==='true',photos:rows.map(row=>Object.fromEntries(DG_PHOTO_HEADERS.map((key,i)=>[key,row[i]]))),
    requests:requests.map(row=>({requestId:row[0],metadata:JSON.parse(row[2]),committed:!!row[3],archived:row[4]==='archived',originalId:row[6],previewId:row[7]})),
    rows:rows.length,uniqueIds:new Set(rows.map(row=>row[0])).size,
    guestListDenied:dgDispatch_({action:'list',uploadKey:context.properties.DG_UPLOAD_KEY}).error==='ADMIN_AUTH_REQUIRED',
    guestModerationDenied:dgDispatch_({action:'moderate',uploadKey:context.properties.DG_UPLOAD_KEY}).error==='ADMIN_AUTH_REQUIRED'};
}
function dgOwnerReplay(){
  const context=dgContext_(),first=context.requests.getDataRange().getValues().slice(1).find(row=>row[3]&&row[4]!=='archived');
  if(!first)return {success:false,error:'NO_COMMITTED_TEST_SUBMISSION'};
  const before=context.photos.getLastRow();
  const one=dgCommit_(context,{requestId:first[0]}),two=dgCommit_(context,{requestId:first[0]});
  return {success:one.success&&two.success,requestId:first[0],sameReceipt:JSON.stringify(one)===JSON.stringify(two),rowsBefore:before-1,rowsAfter:context.photos.getLastRow()-1};
}
function dgAuditPage_(){
  dgContext_();
  return HtmlService.createHtmlOutput('<h1>PRIVATE TEST integration audit</h1><button id="refresh">Refresh audit</button><button id="replay">Replay existing commit twice</button><pre id="result"></pre><script>function show(value){document.getElementById("result").textContent=JSON.stringify(value,null,2);}document.getElementById("refresh").onclick=()=>google.script.run.withSuccessHandler(show).dgOwnerAudit();document.getElementById("replay").onclick=()=>google.script.run.withSuccessHandler(show).dgOwnerReplay();document.getElementById("refresh").click();</script>').setTitle('TEST — Drive integration audit');
}
// Owner-run final verification; not exposed by the guest RPC dispatch.
function finishDriveGuestRehearsal(){
  disableDriveGuestIntegration();
  const context=dgContext_(),journal=context.requests.getDataRange().getValues().slice(1);
  const fields='id,size,md5Checksum,trashed,permissions(type,role),imageMediaMetadata(width,height)';
  const media=journal.map(row=>{
    const metadata=JSON.parse(row[2]);
    const original=JSON.parse(dgDriveFetch_('drive/v3/files/'+row[6]+'?fields='+fields).getContentText());
    const preview=JSON.parse(dgDriveFetch_('drive/v3/files/'+row[7]+'?fields='+fields).getContentText());
    return {requestId:row[0],originalId:row[6],previewId:row[7],originalBytes:Number(original.size),previewBytes:Number(preview.size),
      originalVerified:Number(original.size)===metadata.bytes&&original.md5Checksum===metadata.md5&&!original.trashed,
      previewVerified:Number(preview.size)===metadata.previewBytes&&preview.md5Checksum===metadata.previewMd5&&!preview.trashed,
      originalPrivate:!(original.permissions||[]).some(p=>p.type==='anyone'||p.type==='domain'||p.type==='group'),
      originalPermissions:(original.permissions||[]).map(p=>({type:p.type,role:p.role})),
      previewPublic:(preview.permissions||[]).some(p=>p.type==='anyone'&&p.role==='reader'),
      originalDimensions:original.imageMediaMetadata,previewDimensions:preview.imageMediaMetadata};
  });
  const archived=journal.find(row=>row[4]==='archived');
  const lateCommit=archived?dgCommit_(context,{requestId:archived[0]}):null;
  const replay=dgOwnerReplay();
  const report={date:new Date().toISOString(),environment:'test',enabled:false,media:media,
    archivedCommitRefused:!!lateCommit&&lateCommit.error==='SUBMISSION_ARCHIVED',replay:replay,audit:dgOwnerAudit()};
  PropertiesService.getScriptProperties().setProperty('DG_LAST_FINAL_AUDIT',JSON.stringify(report));
  Logger.log(JSON.stringify(report));
}
