// Standalone production project. Create a NEW Apps Script project; retain the old one.
const DIRECT_PRODUCTION_SHEET = 'Wedding-Wall-Cloudinary-Production';
const DIRECT_PRODUCTION_PREFIX = 'weddingwall-live-20261202';
const DIRECT_PHOTO_HEADERS = ['id', 'name', 'caption', 'timestamp', 'driveFileId', 'driveUrl',
  'thumbnailUrl', 'status', 'moderatedAt', 'mediaType', 'mimeType'];

function setupProductionBackend() {
  const properties = PropertiesService.getScriptProperties();
  let id = properties.getProperty('DIRECT_SPREADSHEET_ID');
  let book;
  if (id) book = SpreadsheetApp.openById(id);
  else {
    book = SpreadsheetApp.create(DIRECT_PRODUCTION_SHEET);
    properties.setProperty('DIRECT_SPREADSHEET_ID', book.getId());
  }
  if (book.getName() !== DIRECT_PRODUCTION_SHEET) throw new Error('Separate production spreadsheet required.');
  let photos = book.getSheetByName('photos');
  if (!photos) { photos = book.insertSheet('photos'); photos.appendRow(DIRECT_PHOTO_HEADERS); photos.setFrozenRows(1); }
  let requests = book.getSheetByName('direct_requests_v3');
  if (!requests) {
    requests = book.insertSheet('direct_requests_v3');
    requests.appendRow(['requestId', 'fingerprint', 'metadata', 'receipt', 'archived', 'updatedAt']);
    requests.setFrozenRows(1);
  }
  if (!properties.getProperty('DIRECT_UPLOAD_KEY')) properties.setProperty('DIRECT_UPLOAD_KEY', Utilities.getUuid() + Utilities.getUuid());
  if (!properties.getProperty('DIRECT_UPLOADS_ENABLED')) properties.setProperty('DIRECT_UPLOADS_ENABLED', 'false');
  properties.setProperty('DIRECT_ENVIRONMENT', 'production');
  SpreadsheetApp.flush();
  Logger.log('Separate production spreadsheet: ' + book.getUrl());
  Logger.log('Configure Cloudinary credentials and DIRECT_ADMIN_PASSCODE_HASH in Script Properties before enabling uploads.');
}

function directContext_() {
  const properties = PropertiesService.getScriptProperties().getProperties();
  if (!properties.DIRECT_SPREADSHEET_ID) throw new Error('SETUP_REQUIRED');
  const book = SpreadsheetApp.openById(properties.DIRECT_SPREADSHEET_ID);
  if (properties.DIRECT_ENVIRONMENT !== 'production' || book.getName() !== DIRECT_PRODUCTION_SHEET) throw new Error('PRODUCTION_PROJECT_REQUIRED');
  const photos = book.getSheetByName('photos'), requests = book.getSheetByName('direct_requests_v3');
  if (!photos || !requests) throw new Error('SETUP_REQUIRED');
  return { properties, photos, requests };
}
function directJson_(result) { return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON); }
function directFailure_(message, retryable) { return { success: false, uploadProtocol: 3, error: message, retryable: !!retryable }; }
function directLocked_(operation) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error('BUSY');
  try { return operation(); } finally { try { SpreadsheetApp.flush(); } finally { lock.releaseLock(); } }
}
function directRow_(sheet, id) {
  if (sheet.getLastRow() < 2) return null;
  const match = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).createTextFinder(id).matchEntireCell(true).findNext();
  return match ? match.getRow() : null;
}
function directDigest_(value, algorithm) {
  return Utilities.computeDigest(algorithm || Utilities.DigestAlgorithm.SHA_1, value, Utilities.Charset.UTF_8)
    .map(byte => ('0' + ((byte + 256) % 256).toString(16)).slice(-2)).join('');
}
function directSign_(parameters, secret) {
  return directDigest_(Object.keys(parameters).sort().map(key => key + '=' + parameters[key]).join('&') + secret);
}
function directConfigured_(context) {
  const p = context.properties;
  return /^[a-z0-9_-]+$/.test(p.DIRECT_CLOUD_NAME || '') && !!p.DIRECT_CLOUD_API_KEY && !!p.DIRECT_CLOUD_API_SECRET
    && /^[a-f0-9]{64}$/.test(p.DIRECT_ADMIN_PASSCODE_HASH || '');
}
function directCapabilities_(context) {
  return { success: true, uploadProtocol: 3, transport: 'cloudinary-direct', isolatedTest: false, environment: 'production',
    ready: directConfigured_(context) && context.properties.DIRECT_UPLOADS_ENABLED === 'true',
    assetPrefix: DIRECT_PRODUCTION_PREFIX, cloudName: context.properties.DIRECT_CLOUD_NAME };
}
function directDispatch_(payload) {
  const context = directContext_();
  if (payload.action === 'adminLogin') return directAdminLogin_(context, payload);
  const adminOnly = ['list', 'moderate', 'updateCaption', 'delete', 'uploadAudit'].includes(payload.action);
  if (adminOnly) {
    if (!directIsAdmin_(payload.adminToken)) return directFailure_('ADMIN_AUTH_REQUIRED', false);
  } else if (!payload.uploadKey || payload.uploadKey !== context.properties.DIRECT_UPLOAD_KEY) return directFailure_('GUEST_ACCESS_REQUIRED', false);
  switch (payload.action) {
    case 'uploadCapabilities': return directCapabilities_(context);
    case 'uploadIntent': return directIntent_(context, payload);
    case 'uploadCommit': return directCommit_(context, payload);
    case 'wall': return directList_(context, false);
    case 'list': return directList_(context, true);
    case 'moderate': case 'updateCaption': case 'delete': return directModerate_(context, payload);
    case 'uploadAudit': return directAudit_(context, payload);
    default: return directFailure_('UNKNOWN_ACTION', false);
  }
}
function doGet(e) {
  try {
    const parameters = e.parameter || {};
    if (!['wall', 'uploadCapabilities'].includes(parameters.action)) return directJson_(directFailure_('POST_REQUIRED', false));
    return directJson_(directDispatch_(parameters));
  }
  catch (error) { return directJson_(directFailure_('BACKEND_UNAVAILABLE', true)); }
}
function doPost(e) {
  try {
    if (!e.postData || e.postData.contents.length > 32768) return directJson_(directFailure_('METADATA_ONLY', false));
    return directJson_(directDispatch_(JSON.parse(e.postData.contents)));
  } catch (error) { return directJson_(directFailure_('BACKEND_UNAVAILABLE', true)); }
}
function directMetadata_(p) {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(p.requestId || '') || p.uploadProtocol !== 3
    || typeof p.name !== 'string' || !p.name.trim() || p.name.length > 100
    || typeof p.caption !== 'string' || p.caption.length > 2000
    || !Number.isInteger(p.bytes) || p.bytes < 1 || p.bytes > 100 * 1024 * 1024
    || !['photo', 'video'].includes(p.mediaType)
    || !(p.mediaType === 'photo' ? /^image\/[A-Za-z0-9.+-]+$/ : /^video\/[A-Za-z0-9.+-]+$/).test(p.mimeType || '')
    || typeof p.timestamp !== 'string' || !Number.isFinite(Date.parse(p.timestamp))) return null;
  return { name: p.name, caption: p.caption, timestamp: p.timestamp, mimeType: p.mimeType,
    bytes: p.bytes, mediaType: p.mediaType };
}
function directIntent_(context, payload) {
  const metadata = directMetadata_(payload);
  if (!metadata) return directFailure_('INVALID_METADATA', false);
  const id = payload.requestId;
  const fingerprint = directDigest_(JSON.stringify(metadata), Utilities.DigestAlgorithm.SHA_256);
  return directLocked_(function () {
    let row = directRow_(context.requests, id);
    const existing = row ? context.requests.getRange(row, 1, 1, 6).getValues()[0] : null;
    if (existing && existing[1] !== fingerprint) return directFailure_('SUBMISSION_ID_CONFLICT', false);
    if (existing && existing[4] === 'archived') return directFailure_('SUBMISSION_ARCHIVED', false);
    if (existing && existing[3]) return { success: true, uploadProtocol: 3, requestId: id, receipt: JSON.parse(existing[3]) };
    if (!directConfigured_(context) || context.properties.DIRECT_UPLOADS_ENABLED !== 'true') return directFailure_('UPLOADS_DISABLED', false);
    if (!row && directRow_(context.photos, id)) return directFailure_('LEGACY_ID_RESERVED', false);
    if (!row) context.requests.appendRow([id, fingerprint, JSON.stringify(metadata), '', '', new Date().toISOString()]);
    const params = { overwrite: 'false', public_id: DIRECT_PRODUCTION_PREFIX + '/' + id, timestamp: Math.floor(Date.now() / 1000) };
    const signature = directSign_(params, context.properties.DIRECT_CLOUD_API_SECRET);
    return { success: true, uploadProtocol: 3, requestId: id, assetPrefix: DIRECT_PRODUCTION_PREFIX,
      cloudName: context.properties.DIRECT_CLOUD_NAME, resourceType: metadata.mediaType === 'video' ? 'video' : 'image',
      params: Object.assign(params, { signature: signature, api_key: context.properties.DIRECT_CLOUD_API_KEY }) };
  });
}
function directCommit_(context, payload) {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(payload.requestId || '') || payload.uploadProtocol !== 3) return directFailure_('INVALID_ID', false);
  return directLocked_(function () {
    const index = directRow_(context.requests, payload.requestId);
    if (!index) return directFailure_('INTENT_REQUIRED', false);
    const journal = context.requests.getRange(index, 1, 1, 6).getValues()[0];
    if (journal[4] === 'archived') return directFailure_('SUBMISSION_ARCHIVED', false);
    if (journal[3]) return JSON.parse(journal[3]);
    const metadata = JSON.parse(journal[2]), asset = payload.asset || {};
    const resourceType = metadata.mediaType === 'video' ? 'video' : 'image';
    if (!directConfigured_(context) || asset.public_id !== DIRECT_PRODUCTION_PREFIX + '/' + payload.requestId
      || asset.resource_type !== resourceType || !/^[a-z0-9]{1,12}$/.test(asset.format || '')
      || !Number.isSafeInteger(Number(asset.version)) || Number(asset.version) < 1
      || typeof asset.signature !== 'string'
      || asset.signature !== directSign_({ public_id: asset.public_id, version: asset.version }, context.properties.DIRECT_CLOUD_API_SECRET)) {
      return directFailure_('INVALID_ASSET_RECEIPT', false);
    }
    const base = 'https://res.cloudinary.com/' + context.properties.DIRECT_CLOUD_NAME + '/' + resourceType + '/upload/';
    const path = 'v' + asset.version + '/' + asset.public_id + '.' + asset.format;
    const original = base + path;
    const thumbnail = resourceType === 'image' ? base + 'c_limit,w_1200,h_1200,q_auto,f_auto/' + path : original;
    // Recover append-success/journal-failure without creating another row.
    const existing = directRow_(context.photos, payload.requestId);
    if (!existing) context.photos.appendRow([payload.requestId, directSafeCell_(metadata.name), directSafeCell_(metadata.caption), metadata.timestamp,
      '', original, thumbnail, 'pending', '', metadata.mediaType, metadata.mimeType]);
    const receipt = { success: true, uploadProtocol: 3, requestId: payload.requestId, id: payload.requestId,
      driveUrl: original, thumbnailUrl: thumbnail, mediaType: metadata.mediaType, mimeType: metadata.mimeType };
    journal[3] = JSON.stringify(receipt); journal[5] = new Date().toISOString();
    context.requests.getRange(index, 1, 1, 6).setValues([journal]);
    return receipt;
  });
}
function directList_(context, all) {
  const photos = context.photos.getDataRange().getValues().slice(1)
    .filter(row => all ? row[7] !== 'archived' : row[7] === 'approved')
    .map(row => Object.fromEntries(DIRECT_PHOTO_HEADERS.map((header, i) => [header, row[i]])));
  if (all) photos.reverse();
  return { success: true, photos: photos };
}
function directModerate_(context, payload) {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(payload.id || '')) return directFailure_('INVALID_ID', false);
  return directLocked_(function () {
    const index = directRow_(context.photos, payload.id);
    if (!index) return directFailure_('ENTRY_NOT_FOUND', false);
    const row = context.photos.getRange(index, 1, 1, 11).getValues()[0];
    if (payload.action === 'delete') {
      // Archive reversibly. Never destroy an original as a moderation side effect.
      // Tombstone first so a partial failure cannot let a late commit resurrect it.
      const journalIndex = directRow_(context.requests, payload.id);
      if (journalIndex) context.requests.getRange(journalIndex, 5).setValue('archived');
      row[7] = 'archived';
    } else if (row[7] === 'archived') return directFailure_('SUBMISSION_ARCHIVED', false);
    else if (payload.action === 'moderate') {
      if (!['approved', 'pending', 'rejected'].includes(payload.status)) return directFailure_('INVALID_STATUS', false);
      row[7] = payload.status; row[8] = new Date().toISOString();
    } else {
      if (typeof payload.caption !== 'string' || payload.caption.length > 2000) return directFailure_('INVALID_CAPTION', false);
      row[2] = directSafeCell_(payload.caption);
    }
    context.photos.getRange(index, 1, 1, 11).setValues([row]);
    return { success: true, archived: payload.action === 'delete' };
  });
}
function directAudit_(context, payload) {
  const ids = String(payload.ids || '').split(',').filter(Boolean);
  if (!ids.length || ids.length > 100 || ids.some(id => !/^[A-Za-z0-9_-]{16,80}$/.test(id))) return directFailure_('INVALID_IDS', false);
  const wanted = new Set(ids);
  const rows = context.photos.getDataRange().getValues().slice(1).filter(row => wanted.has(String(row[0])));
  const journal = context.requests.getDataRange().getValues().slice(1).filter(row => wanted.has(String(row[0])));
  return { success: true, isolatedTest: false, expected: ids.length, rows: rows.length,
    uniqueSubmissions: new Set(rows.map(row => row[0])).size,
    uniqueOriginalUrls: new Set(rows.map(row => row[5])).size,
    completedReceipts: journal.filter(row => !!row[3]).length };
}

function disableProductionUploads() {
  PropertiesService.getScriptProperties().setProperty('DIRECT_UPLOADS_ENABLED', 'false');
  Logger.log('New production upload intents disabled. Pending commits can still finish. The old backend is untouched.');
}

function directSafeCell_(value) {
  const text = String(value || '');
  return /^[=+@-]/.test(text) ? "'" + text : text;
}
function directIsAdmin_(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9-]{64,100}$/.test(token)) return false;
  return CacheService.getScriptCache().get('admin:' + directDigest_(token)) === '1';
}
function directAdminLogin_(context, payload) {
  const expected = context.properties.DIRECT_ADMIN_PASSCODE_HASH;
  if (!/^[a-f0-9]{64}$/.test(expected || '') || typeof payload.passcode !== 'string' || payload.passcode.length > 256) return directFailure_('ADMIN_LOGIN_FAILED', false);
  return directLocked_(function () {
    const cache = CacheService.getScriptCache();
    const failures = Number(cache.get('admin-login-failures') || '0');
    if (failures >= 15) return directFailure_('TOO_MANY_LOGIN_ATTEMPTS', false);
    if (directDigest_(payload.passcode, Utilities.DigestAlgorithm.SHA_256) !== expected) {
      cache.put('admin-login-failures', String(failures + 1), 600);
      return directFailure_('ADMIN_LOGIN_FAILED', false);
    }
    cache.remove('admin-login-failures');
    const token = Utilities.getUuid() + Utilities.getUuid();
    cache.put('admin:' + directDigest_(token), '1', 21600);
    return { success: true, adminToken: token, expiresInSeconds: 21600 };
  });
}

// Owner-run, read-only import from the retained backend. Originals stay in place.
function importLegacyPhotos() {
  const context = directContext_();
  const url = context.properties.LEGACY_BACKEND_URL;
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url || '')) throw new Error('Configure LEGACY_BACKEND_URL first.');
  const response = UrlFetchApp.fetch(url + '?action=list');
  const result = JSON.parse(response.getContentText());
  if (!result.success || !Array.isArray(result.photos)) throw new Error('Legacy photo list unavailable.');
  let imported = 0;
  directLocked_(function () {
    const existingIds = new Set(context.photos.getDataRange().getValues().slice(1).map(row => String(row[0])));
    result.photos.filter(photo => !existingIds.has(String(photo.id))).slice(0, 50).forEach(function (photo) {
      if (typeof photo.id !== 'string' || !/^[A-Za-z0-9_-]{16,80}$/.test(photo.id)) throw new Error('Invalid legacy ID; import stopped safely.');
      if (!/^https:\/\//.test(photo.driveUrl || '') || !['approved', 'pending', 'rejected'].includes(photo.status)) throw new Error('Invalid legacy record; import stopped safely.');
      context.photos.appendRow([photo.id, directSafeCell_(photo.name), directSafeCell_(photo.caption), String(photo.timestamp || ''),
        photo.driveFileId || '', photo.driveUrl, photo.thumbnailUrl || '', photo.status,
        String(photo.moderatedAt || ''), photo.mediaType || 'photo', photo.mimeType || '']);
      imported++;
    });
  });
  Logger.log('Imported ' + imported + ' missing records (at most 50 per run). Repeat until zero. Existing records and original media were retained.');
}
