// Standalone PRODUCTION backend. Use a new project. Preserve existing backends.
const DP_BOOK_NAME='Wedding-Wall-Drive-Production';
const DP_ORIGINAL_FOLDER='Wedding-Wall-Originals-Production';
const DP_PREVIEW_FOLDER='Wedding-Wall-Display-Production';
const DP_PHOTO_HEADERS=['id','name','caption','timestamp','driveFileId','driveUrl','thumbnailUrl','status','moderatedAt','mediaType','mimeType'];
function dpFailure_(message, retryable) { return { success: false, uploadProtocol: 4, error: message, retryable: !!retryable }; }


function dpLocked_(operation) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw new Error('BUSY');
  try { return operation(); } finally { try { SpreadsheetApp.flush(); } finally { lock.releaseLock(); } }
}


function dpRow_(sheet, id) {
  if (sheet.getLastRow() < 2) return null;
  const match = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).createTextFinder(id).matchEntireCell(true).findNext();
  return match ? match.getRow() : null;
}


function dpDigest_(value, algorithm) {
  return Utilities.computeDigest(algorithm || Utilities.DigestAlgorithm.SHA_1, value, Utilities.Charset.UTF_8)
    .map(byte => ('0' + ((byte + 256) % 256).toString(16)).slice(-2)).join('');
}


function dpList_(context, all) {
  const photos = context.photos.getDataRange().getValues().slice(1)
    .filter(row => all ? row[7] !== 'archived' : row[7] === 'approved')
    .map(row => Object.fromEntries(DP_PHOTO_HEADERS.map((header, i) => [header, row[i]])));
  if (all) photos.reverse();
  return { success: true, photos: photos };
}


function dpModerate_(context, payload) {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(payload.id || '')) return dpFailure_('INVALID_ID', false);
  return dpLocked_(function () {
    const index = dpRow_(context.photos, payload.id);
    if (!index) return dpFailure_('ENTRY_NOT_FOUND', false);
    const row = context.photos.getRange(index, 1, 1, 11).getValues()[0];
    if (payload.action === 'delete') {
      // Archive reversibly. Never destroy an original as a moderation side effect.
      // Tombstone first so a partial failure cannot let a late commit resurrect it.
      const journalIndex = dpRow_(context.requests, payload.id);
      if (journalIndex) context.requests.getRange(journalIndex, 5).setValue('archived');
      row[7] = 'archived';
    } else if (row[7] === 'archived') return dpFailure_('SUBMISSION_ARCHIVED', false);
    else if (payload.action === 'moderate') {
      if (!['approved', 'pending', 'rejected'].includes(payload.status)) return dpFailure_('INVALID_STATUS', false);
      row[7] = payload.status; row[8] = new Date().toISOString();
    } else {
      if (typeof payload.caption !== 'string' || payload.caption.length > 2000) return dpFailure_('INVALID_CAPTION', false);
      row[2] = dpSafeCell_(payload.caption);
    }
    context.photos.getRange(index, 1, 1, 11).setValues([row]);
    return { success: true, archived: payload.action === 'delete' };
  });
}


function dpAudit_(context, payload) {
  const ids = String(payload.ids || '').split(',').filter(Boolean);
  if (!ids.length || ids.length > 100 || ids.some(id => !/^[A-Za-z0-9_-]{16,80}$/.test(id))) return dpFailure_('INVALID_IDS', false);
  const wanted = new Set(ids);
  const rows = context.photos.getDataRange().getValues().slice(1).filter(row => wanted.has(String(row[0])));
  const journal = context.requests.getDataRange().getValues().slice(1).filter(row => wanted.has(String(row[0])));
  return { success: true, isolatedTest: false, expected: ids.length, rows: rows.length,
    uniqueSubmissions: new Set(rows.map(row => row[0])).size,
    uniqueOriginalUrls: new Set(rows.map(row => row[5])).size,
    completedReceipts: journal.filter(row => !!row[3]).length };
}



function dpSafeCell_(value) {
  const text = String(value || '');
  return /^[=+@-]/.test(text) ? "'" + text : text;
}


function dpIsAdmin_(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9-]{64,100}$/.test(token)) return false;
  return CacheService.getScriptCache().get('dp-admin:' + dpDigest_(token)) === '1';
}


function dpAdminLogin_(context, payload) {
  const expected = context.properties.DP_ADMIN_PASSCODE_HASH;
  if (!/^[a-f0-9]{64}$/.test(expected || '') || typeof payload.passcode !== 'string' || payload.passcode.length > 256) return dpFailure_('ADMIN_LOGIN_FAILED', false);
  return dpLocked_(function () {
    const cache = CacheService.getScriptCache();
    const failures = Number(cache.get('admin-login-failures') || '0');
    if (failures >= 15) return dpFailure_('TOO_MANY_LOGIN_ATTEMPTS', false);
    if (dpDigest_(payload.passcode, Utilities.DigestAlgorithm.SHA_256) !== expected) {
      cache.put('admin-login-failures', String(failures + 1), 600);
      return dpFailure_('ADMIN_LOGIN_FAILED', false);
    }
    cache.remove('admin-login-failures');
    const token = Utilities.getUuid() + Utilities.getUuid();
    cache.put('dp-admin:' + dpDigest_(token), '1', 21600);
    return { success: true, adminToken: token, expiresInSeconds: 21600 };
  });
}

// Owner-run, read-only import from the retained backend. Originals stay in place.
function dpMetadata_(p){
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

function dpPhotoIntent_(context,payload){
  const quota=dpQuota_();
  const metadata=dpMetadata_(payload);if(!metadata)return dpFailure_('INVALID_METADATA',false);
  const id=payload.requestId,fingerprint=dpDigest_(JSON.stringify(metadata),Utilities.DigestAlgorithm.SHA_256);
  const folders=dpFolders_(context);
  // ID allocation is network I/O. Keep it outside the shared journal lock.
  // Unused preallocated IDs create no Drive files; the locked reservation picks one pair.
  const candidateIds=!dpRow_(context.requests,id)&&context.properties.DP_UPLOADS_ENABLED==='true'
    ?JSON.parse(dpDriveFetch_('drive/v3/files/generateIds?count=2&space=drive&type=files').getContentText()).ids:null;
  const reservation=dpLocked_(function(){
    const row=dpRow_(context.requests,id);
    if(row){
      const existing=context.requests.getRange(row,1,1,10).getValues()[0];
      if(existing[1]!==fingerprint)return {error:'SUBMISSION_ID_CONFLICT'};
      if(existing[4]==='archived')return {error:'SUBMISSION_ARCHIVED'};
      if(existing[3])return {receipt:JSON.parse(existing[3])};
      if(context.properties.DP_UPLOADS_ENABLED!=='true')return {error:'UPLOADS_DISABLED'};
      if(existing[8])return {sessions:JSON.parse(existing[8]),originalId:existing[6],previewId:existing[7]};
      if(Date.now()-Number(existing[9])<120000)return {error:'BUSY',retryable:true};
      context.requests.getRange(row,10).setValue(Date.now());
      return {originalId:existing[6],previewId:existing[7]};
    }
    if(context.properties.DP_UPLOADS_ENABLED!=='true')return {error:'UPLOADS_DISABLED'};
    if(quota.limit&&quota.limit-quota.usage<metadata.bytes+metadata.previewBytes+100*1024*1024)return {error:'STORAGE_CAPACITY_REACHED'};
    // Generate file IDs before creating sessions so all retries use the same files.
    const ids=candidateIds;
    if(!ids)return {error:'BUSY',retryable:true};
    context.requests.appendRow([id,fingerprint,JSON.stringify(metadata),'','',new Date().toISOString(),ids[0],ids[1],'',Date.now()]);
    return {originalId:ids[0],previewId:ids[1]};
  });
  if(reservation.error)return dpFailure_(reservation.error,reservation.retryable);
  if(reservation.receipt)return {success:true,uploadProtocol:4,requestId:id,receipt:reservation.receipt};
  if(!reservation.sessions){
    try{
      const token='Bearer '+ScriptApp.getOAuthToken();
      const files=[{id:reservation.originalId,bytes:metadata.bytes,mime:metadata.mimeType,folder:folders.original,name:'ORIGINAL_'+id},
        {id:reservation.previewId,bytes:metadata.previewBytes,mime:'image/jpeg',folder:folders.preview,name:'DISPLAY_'+id+'.jpg'}];
      const responses=UrlFetchApp.fetchAll(files.map(file=>({url:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id',
        method:'post',contentType:'application/json',headers:{Authorization:token,'X-Upload-Content-Type':file.mime,'X-Upload-Content-Length':String(file.bytes)},
        payload:JSON.stringify({id:file.id,name:file.name,mimeType:file.mime,parents:[file.folder]}),muteHttpExceptions:true,followRedirects:false})));
      reservation.sessions=responses.map(response=>{
        if(response.getResponseCode()!==200)throw Error('SESSION_UNAVAILABLE');
        const headers=response.getAllHeaders(),url=headers.Location||headers.location;
        if(!/^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files\?/.test(url||''))throw Error('SESSION_UNAVAILABLE');return url;
      });
      // Reservation owns these stable rows/IDs. Publishing this row's session URLs
      // must not queue behind unrelated submissions and leave its lease stuck.
      const row=dpRow_(context.requests,id);
      context.requests.getRange(row,9).setValue(JSON.stringify(reservation.sessions));SpreadsheetApp.flush();
    }catch(error){const row=dpRow_(context.requests,id);context.requests.getRange(row,10).setValue(0);SpreadsheetApp.flush();return dpFailure_('SESSION_UNAVAILABLE',true);}
  }
  return {success:true,uploadProtocol:4,requestId:id,original:{fileId:reservation.originalId,url:reservation.sessions[0]},preview:{fileId:reservation.previewId,url:reservation.sessions[1]}};
}

function dpJournal_(context,payload){
  if(!/^[A-Za-z0-9_-]{16,80}$/.test(payload.requestId||''))return null;
  const index=dpRow_(context.requests,payload.requestId);if(!index)return null;
  const row=context.requests.getRange(index,1,1,10).getValues()[0];return {index:index,row:row,metadata:JSON.parse(row[2])};
}

function dpPhotoStatus_(context,payload){
  const journal=dpJournal_(context,payload);if(!journal)return dpFailure_('INTENT_REQUIRED',false);
  if(journal.row[4]==='archived')return dpFailure_('SUBMISSION_ARCHIVED',false);
  const metadata=journal.metadata,folders=dpFolders_(context),ids=[journal.row[6],journal.row[7]];
  const responses=UrlFetchApp.fetchAll(ids.map(id=>({url:'https://www.googleapis.com/drive/v3/files/'+id+'?fields=id,size,md5Checksum,mimeType,parents,trashed,imageMediaMetadata(width,height)',
    headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken()},muteHttpExceptions:true})));
  const results=responses.map((response,i)=>{
    const code=response.getResponseCode();if(code!==200)return {verified:false,state:code===404||code===429||code>=500?'pending':'rejected'};
    const actual=JSON.parse(response.getContentText());
    const verified=actual.id===ids[i]&&!actual.trashed&&Array.isArray(actual.parents)&&actual.parents.includes(i?folders.preview:folders.original)&&
      Number(actual.size)===(i?metadata.previewBytes:metadata.bytes)&&actual.md5Checksum===(i?metadata.previewMd5:metadata.md5)&&
      actual.mimeType===(i?'image/jpeg':metadata.mimeType)&&(!i||(actual.imageMediaMetadata?.width===metadata.width&&actual.imageMediaMetadata?.height===metadata.height));
    return {verified:verified,state:verified?'verified':'rejected',bytes:Number(actual.size),md5:actual.md5Checksum};
  });
  return {success:true,uploadProtocol:4,requestId:payload.requestId,original:results[0],preview:results[1]};
}

function dpPhotoCommit_(context,payload){
  const checked=dpPhotoStatus_(context,payload);if(!checked.success)return checked;
  if(checked.original.state==='rejected'||checked.preview.state==='rejected')return dpFailure_('MEDIA_VERIFICATION_FAILED',false);
  if(!checked.original.verified||!checked.preview.verified)return dpFailure_('MEDIA_NOT_CONFIRMED',true);
  const journal=dpJournal_(context,payload),previewId=journal.row[7];
  // Only the small verified display copy becomes publicly readable; the original stays private.
  const permissions=JSON.parse(dpDriveFetch_('drive/v3/files/'+previewId+'/permissions?fields=permissions(type,role)').getContentText()).permissions||[];
  if(!permissions.some(p=>p.type==='anyone'&&p.role==='reader'))dpDriveFetch_('drive/v3/files/'+previewId+'/permissions',{method:'post',contentType:'application/json',payload:JSON.stringify({type:'anyone',role:'reader',allowFileDiscovery:false}),headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken()}});
  return dpLocked_(function(){
    const current=dpJournal_(context,payload),row=current.row,m=current.metadata;
    if(row[4]==='archived')return dpFailure_('SUBMISSION_ARCHIVED',false);
    if(row[3])return JSON.parse(row[3]);
    const original='https://drive.google.com/file/d/'+row[6]+'/view',thumbnail='https://drive.google.com/thumbnail?id='+row[7]+'&sz=w1200';
    if(!dpRow_(context.photos,payload.requestId))context.photos.appendRow([payload.requestId,dpSafeCell_(m.name),dpSafeCell_(m.caption),m.timestamp,row[6],original,thumbnail,'pending','','photo',m.mimeType]);
    const receipt={success:true,uploadProtocol:4,requestId:payload.requestId,id:payload.requestId,driveUrl:original,thumbnailUrl:thumbnail,mediaType:'photo',mimeType:m.mimeType};
    context.requests.getRange(current.index,4).setValue(JSON.stringify(receipt));return receipt;
  });
}

function dpDriveFetch_(path,options){
  const response=UrlFetchApp.fetch('https://www.googleapis.com/'+path,Object.assign({muteHttpExceptions:true,followRedirects:false,headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken()}},options||{}));
  if(response.getResponseCode()<200||response.getResponseCode()>=300)throw Error('DRIVE_API_HTTP_'+response.getResponseCode());return response;
}
function dpQuota_(){
  const cache=CacheService.getScriptCache(),saved=cache.get('dp-quota');if(saved)return JSON.parse(saved);
  const q=JSON.parse(dpDriveFetch_('drive/v3/about?fields=storageQuota').getContentText()).storageQuota;
  const result={limit:Number(q.limit)||null,usage:Number(q.usage)||0};cache.put('dp-quota',JSON.stringify(result),30);return result;
}
function setupDriveProduction(){
  const p=PropertiesService.getScriptProperties();
  if(p.getProperty('DP_ENVIRONMENT')&&p.getProperty('DP_ENVIRONMENT')!=='production')throw Error('NEW_PRODUCTION_PROJECT_REQUIRED');
  const quota=dpQuota_();
  let book=p.getProperty('DP_SPREADSHEET_ID')?SpreadsheetApp.openById(p.getProperty('DP_SPREADSHEET_ID')):null;
  if(!book){book=SpreadsheetApp.create(DP_BOOK_NAME);p.setProperty('DP_SPREADSHEET_ID',book.getId());}
  if(book.getName()!==DP_BOOK_NAME)throw Error('PRODUCTION_SPREADSHEET_REQUIRED');
  for(const [name,headers] of [['photos',DP_PHOTO_HEADERS],['dp_requests_v4',['requestId','fingerprint','metadata','receipt','archived','updatedAt','originalId','previewId','sessions','preparing']]]){
    if(!book.getSheetByName(name)){const sheet=book.insertSheet(name);sheet.appendRow(headers);sheet.setFrozenRows(1);}
  }
  if(!p.getProperty('DP_ORIGINAL_FOLDER_ID'))p.setProperty('DP_ORIGINAL_FOLDER_ID',DriveApp.createFolder(DP_ORIGINAL_FOLDER).getId());
  if(!p.getProperty('DP_PREVIEW_FOLDER_ID'))p.setProperty('DP_PREVIEW_FOLDER_ID',DriveApp.createFolder(DP_PREVIEW_FOLDER).getId());
  if(!p.getProperty('DP_UPLOAD_KEY'))p.setProperty('DP_UPLOAD_KEY',Utilities.getUuid()+Utilities.getUuid());
  if(!p.getProperty('DP_CANARY_RUN_ID'))p.setProperty('DP_CANARY_RUN_ID',Utilities.getUuid());
  if(!p.getProperty('DP_ADMIN_PASSCODE_HASH')){
    const passcode=Utilities.getUuid().replace(/-/g,'').slice(0,20);
    p.setProperty('DP_ADMIN_PASSCODE_HASH',dpDigest_(passcode,Utilities.DigestAlgorithm.SHA_256));
    // Private root file, deliberately outside both media folders and any public repo.
    const access=DriveApp.createFile('PRIVATE-Wedding-Wall-Moderator-Access.txt','Wedding wall moderator passcode: '+passcode+'\n\nUse at https://simbowen.github.io/weddingwall/moderate.html after cutover.\nKeep this private; do not share with guests.','text/plain');
    p.setProperty('DP_ADMIN_ACCESS_FILE_ID',access.getId());
  }
  if(!p.getProperty('DP_UPLOADS_ENABLED'))p.setProperty('DP_UPLOADS_ENABLED','false');
  p.setProperties({DP_ENVIRONMENT:'production',DP_LEGACY_ENDPOINT:'https://script.google.com/macros/s/AKfycbwMTZYvLpvSGnOR-FV1KJn72fQm3eyU5QqFVrSk2ri7jPiPqYcQjqPKKm-omKPWXOKC/exec'});
  SpreadsheetApp.flush();
  Logger.log(JSON.stringify({environment:'production',isolatedTest:false,enabled:p.getProperty('DP_UPLOADS_ENABLED')==='true',spreadsheetId:book.getId(),originalFolderId:p.getProperty('DP_ORIGINAL_FOLDER_ID'),previewFolderId:p.getProperty('DP_PREVIEW_FOLDER_ID'),uploadKey:p.getProperty('DP_UPLOAD_KEY'),canaryRunId:p.getProperty('DP_CANARY_RUN_ID'),moderatorAccessFileUrl:DriveApp.getFileById(p.getProperty('DP_ADMIN_ACCESS_FILE_ID')).getUrl(),quota:quota}));
}
function dpContext_(){
  const properties=PropertiesService.getScriptProperties().getProperties();
  if(properties.DP_ENVIRONMENT!=='production'||!properties.DP_SPREADSHEET_ID)throw Error('PRODUCTION_SETUP_REQUIRED');
  const book=SpreadsheetApp.openById(properties.DP_SPREADSHEET_ID);
  if(book.getName()!==DP_BOOK_NAME)throw Error('PRODUCTION_SPREADSHEET_REQUIRED');
  const photos=book.getSheetByName('photos'),requests=book.getSheetByName('dp_requests_v4');
  if(!photos||!requests)throw Error('PRODUCTION_SETUP_REQUIRED');return {properties:properties,photos:photos,requests:requests};
}
function dpFolders_(context){
  const original=context.properties.DP_ORIGINAL_FOLDER_ID,preview=context.properties.DP_PREVIEW_FOLDER_ID;
  if(!original||!preview||original===preview||DriveApp.getFolderById(original).getName()!==DP_ORIGINAL_FOLDER||DriveApp.getFolderById(preview).getName()!==DP_PREVIEW_FOLDER)throw Error('PRODUCTION_FOLDERS_REQUIRED');
  return {original:original,preview:preview};
}
function dpCapabilities_(context){
  return {success:true,uploadProtocol:4,transport:'drive-direct',environment:'production',isolatedTest:false,
    ready:context.properties.DP_UPLOADS_ENABLED==='true'&&/^[a-f0-9]{64}$/.test(context.properties.DP_ADMIN_PASSCODE_HASH||''),maxOriginalBytes:250*1024*1024,maxPreviewBytes:2*1024*1024,supportedMediaTypes:['photo','video']};
}
function dpIntent_(c,p){
  if(dpRow_(c.photos,p.requestId)&&!dpJournal_(c,p))return dpFailure_('LEGACY_ID_RESERVED',false);
  return p.mediaType==='video'?dpVideoIntent_(c,p):dpPhotoIntent_(c,p);
}
function dpStatus_(c,p){
  const j=dpJournal_(c,p);if(j&&j.metadata.mediaType==='video')return j.row[4]==='archived'?dpFailure_('SUBMISSION_ARCHIVED',false):{success:true,uploadProtocol:4,requestId:p.requestId,receipt:j.row[3]?JSON.parse(j.row[3]):null};
  return dpPhotoStatus_(c,p);
}
function dpCommit_(c,p){const j=dpJournal_(c,p);return j&&j.metadata.mediaType==='video'?dpVideoCommit_(c,p):dpPhotoCommit_(c,p);}
function dpVideoIntent_(c,p){
  if(p.uploadProtocol!==4||!/^[A-Za-z0-9_-]{16,80}$/.test(p.requestId||'')||typeof p.name!=='string'||!p.name.trim()||p.name.length>100||
    typeof p.caption!=='string'||p.caption.length>2000||!/^video\/[A-Za-z0-9.+-]+$/.test(p.mimeType||'')||
    !Number.isSafeInteger(p.bytes)||p.bytes<1||p.bytes>100*1024*1024||!/^[a-f0-9]{32}$/.test(p.md5||'')||typeof p.timestamp!=='string'||!Number.isFinite(Date.parse(p.timestamp)))return dpFailure_('INVALID_METADATA',false);
  const m={name:p.name,caption:p.caption,timestamp:p.timestamp,bytes:p.bytes,mimeType:p.mimeType,mediaType:'video',md5:p.md5};
  const fingerprint=dpDigest_(JSON.stringify(m),Utilities.DigestAlgorithm.SHA_256);
  return dpLocked_(function(){
    const j=dpJournal_(c,p);
    if(j){if(j.row[1]!==fingerprint)return dpFailure_('SUBMISSION_ID_CONFLICT',false);if(j.row[4]==='archived')return dpFailure_('SUBMISSION_ARCHIVED',false);if(j.row[3])return {success:true,uploadProtocol:4,requestId:p.requestId,receipt:JSON.parse(j.row[3])};}
    if(c.properties.DP_UPLOADS_ENABLED!=='true')return dpFailure_('UPLOADS_DISABLED',false);
    if(!j)c.requests.appendRow([p.requestId,fingerprint,JSON.stringify(m),'','',new Date().toISOString(),'','','','']);
    return {success:true,uploadProtocol:4,requestId:p.requestId,transport:'cloudinary-legacy-video',cloudName:'dwp0nfaji',preset:'wedding_wall'};
  });
}
function dpVideoCommit_(c,p){
  const j=dpJournal_(c,p);if(!j)return dpFailure_('INTENT_REQUIRED',false);
  if(j.row[4]==='archived')return dpFailure_('SUBMISSION_ARCHIVED',false);if(j.row[3])return JSON.parse(j.row[3]);
  const a=p.videoAsset||{};
  if(typeof a.publicId!=='string'||a.publicId.length>200||!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(a.publicId)||!Number.isSafeInteger(a.version)||a.version<1||
    !['mp4','webm','mov','mkv','ogv'].includes(a.format)||!Number.isSafeInteger(a.bytes)||a.bytes<1||a.bytes>100*1024*1024)return dpFailure_('INVALID_VIDEO_ASSET',false);
  const url='https://res.cloudinary.com/dwp0nfaji/video/upload/v'+a.version+'/'+a.publicId+'.'+a.format;
  const response=UrlFetchApp.fetch(url,{headers:{Range:'bytes=0-0'},muteHttpExceptions:true,followRedirects:false});
  const h=response.getAllHeaders(),range=String(h['Content-Range']||h['content-range']||''),type=String(h['Content-Type']||h['content-type']||'');
  if(response.getResponseCode()!==206||!/^video\//i.test(type)||range!=='bytes 0-0/'+a.bytes)return dpFailure_('VIDEO_NOT_CONFIRMED',true);
  return dpLocked_(function(){
    const current=dpJournal_(c,p),m=current.metadata;if(current.row[4]==='archived')return dpFailure_('SUBMISSION_ARCHIVED',false);if(current.row[3])return JSON.parse(current.row[3]);
    const thumbnail='https://res.cloudinary.com/dwp0nfaji/video/upload/so_0,w_1200/v'+a.version+'/'+a.publicId+'.jpg';
    if(!dpRow_(c.photos,p.requestId))c.photos.appendRow([p.requestId,dpSafeCell_(m.name),dpSafeCell_(m.caption),m.timestamp,'',url,thumbnail,'pending','','video',m.mimeType]);
    const receipt={success:true,uploadProtocol:4,requestId:p.requestId,id:p.requestId,driveUrl:url,thumbnailUrl:thumbnail,mediaType:'video',mimeType:m.mimeType};
    c.requests.getRange(current.index,4).setValue(JSON.stringify(receipt));return receipt;
  });
}
function dpDispatch_(payload){
  const context=dpContext_();
  if(payload.action==='adminLogin')return dpAdminLogin_(context,payload);
  const adminOnly=['list','moderate','updateCaption','delete','uploadAudit'].includes(payload.action);
  if(adminOnly){if(!dpIsAdmin_(payload.adminToken))return dpFailure_('ADMIN_AUTH_REQUIRED',false);}
  else if(typeof payload.uploadKey!=='string'||!payload.uploadKey||payload.uploadKey!==context.properties.DP_UPLOAD_KEY)return dpFailure_('GUEST_ACCESS_REQUIRED',false);
  switch(payload.action){
    case 'uploadCapabilities':return dpCapabilities_(context);
    case 'uploadIntent':return dpIntent_(context,payload);
    case 'uploadStatus':return dpStatus_(context,payload);
    case 'uploadCommit':return dpCommit_(context,payload);
    case 'wall':return dpList_(context,false);
    case 'list':return dpList_(context,true);
    case 'moderate':case 'updateCaption':case 'delete':return dpModerate_(context,payload);
    case 'uploadAudit':return dpAudit_(context,payload);
    default:return dpFailure_('UNKNOWN_ACTION',false);
  }
}
function dpJson_(value){return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);}
function doGet(e){
  try{const p=e&&e.parameter||{};if(!['wall','uploadCapabilities'].includes(p.action))return dpJson_(dpFailure_('POST_REQUIRED',false));return dpJson_(dpDispatch_(p));}
  catch(error){return dpJson_(dpFailure_('BACKEND_UNAVAILABLE',true));}
}
function doPost(e){
  try{
    if(!e||!e.postData||typeof e.postData.contents!=='string'||e.postData.contents.length>32768)return dpJson_(dpFailure_('METADATA_ONLY',false));
    let p;try{p=JSON.parse(e.postData.contents);}catch(ignored){return dpJson_(dpFailure_('INVALID_JSON',false));}
    if(!p||typeof p!=='object'||Array.isArray(p)||typeof p.action!=='string'||'imageData' in p||'videoUrl' in p)return dpJson_(dpFailure_('METADATA_ONLY',false));
    return dpJson_(dpDispatch_(p));
  }catch(error){return dpJson_(dpFailure_(error.message==='BUSY'?'BUSY':'BACKEND_UNAVAILABLE',true));}
}
function enableDriveProduction(){const c=dpContext_();dpFolders_(c);if(!/^[a-f0-9]{64}$/.test(c.properties.DP_ADMIN_PASSCODE_HASH||''))throw Error('MODERATOR_SETUP_REQUIRED');PropertiesService.getScriptProperties().setProperty('DP_UPLOADS_ENABLED','true');Logger.log('New production Drive upload intents enabled.');}
function disableDriveProduction(){PropertiesService.getScriptProperties().setProperty('DP_UPLOADS_ENABLED','false');Logger.log('New production Drive intents disabled; existing verified submissions can still finish.');}
function importLegacyPhotosIntoDriveProduction(){
  const c=dpContext_(),url=c.properties.DP_LEGACY_ENDPOINT;
  if(!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url||''))throw Error('LEGACY_ENDPOINT_REQUIRED');
  const result=JSON.parse(UrlFetchApp.fetch(url+'?action=list').getContentText());
  if(!result.success||!Array.isArray(result.photos))throw Error('LEGACY_LIST_UNAVAILABLE');
  let imported=0;
  dpLocked_(function(){
    const existing=new Set(c.photos.getDataRange().getValues().slice(1).map(row=>String(row[0])));
    for(const photo of result.photos.filter(p=>!existing.has(String(p.id))).slice(0,50)){
      if(!/^[A-Za-z0-9_-]{16,80}$/.test(photo.id||'')||!/^https:\/\//.test(photo.driveUrl||'')||!['pending','approved','rejected'].includes(photo.status))throw Error('INVALID_LEGACY_RECORD');
      c.photos.appendRow([photo.id,dpSafeCell_(photo.name),dpSafeCell_(photo.caption),String(photo.timestamp||''),photo.driveFileId||'',photo.driveUrl,photo.thumbnailUrl||'',photo.status,String(photo.moderatedAt||''),photo.mediaType||'photo',photo.mimeType||'']);existing.add(photo.id);imported++;
    }
  });
  Logger.log(JSON.stringify({imported:imported,legacyRows:result.photos.length,productionRows:c.photos.getLastRow()-1,legacyUntouched:true}));
}
function checkDriveProductionOwner(){
  const c=dpContext_();dpFolders_(c);
  const text=DriveApp.getFileById(c.properties.DP_ADMIN_ACCESS_FILE_ID).getBlob().getDataAsString();
  const passcode=text.match(/passcode: ([a-f0-9]{20})/)[1];
  const login=dpAdminLogin_(c,{passcode:passcode});
  const wrong=dpAdminLogin_(c,{passcode:'not-the-moderator-passcode'});
  const report={environment:'production',enabled:c.properties.DP_UPLOADS_ENABLED==='true',productionFolders:true,
    moderatorLogin:login.success===true,wrongLoginDenied:wrong.success===false,guestListDenied:dpDispatch_({action:'list',uploadKey:c.properties.DP_UPLOAD_KEY}).error==='ADMIN_AUTH_REQUIRED',guestModerationDenied:dpDispatch_({action:'moderate',uploadKey:c.properties.DP_UPLOAD_KEY}).error==='ADMIN_AUTH_REQUIRED',rows:c.photos.getLastRow()-1,quota:dpQuota_()};
  Logger.log(JSON.stringify(report));
}
function finishDriveProductionCanary(){
  const c=dpContext_(),run=c.properties.DP_CANARY_RUN_ID;
  const journal=c.requests.getDataRange().getValues().slice(1).filter(row=>JSON.parse(row[2]).caption==='CANARY:'+run);
  const results=journal.map(row=>{
    if(JSON.parse(row[2]).mediaType==='video'){
      const receipt=row[3]?JSON.parse(row[3]):null,archived=dpModerate_(c,{action:'delete',id:row[0]});
      return {id:row[0],videoRegistered:!!receipt,videoRetained:!!receipt,archived:archived.success===true};
    }
    const checked=dpStatus_(c,{requestId:row[0]});
    const original=JSON.parse(dpDriveFetch_('drive/v3/files/'+row[6]+'?fields=permissions(type,role),trashed').getContentText());
    const archived=dpModerate_(c,{action:'delete',id:row[0]});
    return {id:row[0],originalVerified:!!checked.original?.verified,previewVerified:!!checked.preview?.verified,originalPrivate:!(original.permissions||[]).some(p=>p.type==='anyone'||p.type==='domain'||p.type==='group'),originalRetained:!original.trashed,archived:archived.success===true};
  });
  Logger.log(JSON.stringify({canaries:results.length,results:results,allVerified:results.length>0&&results.every(r=>r.archived&&(r.videoRegistered&&r.videoRetained||r.originalVerified&&r.previewVerified&&r.originalPrivate&&r.originalRetained))}));
}
