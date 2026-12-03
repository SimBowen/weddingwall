// Isolated TEST only. Never deploy over the live backend.
const DG_TEST_SHEET = 'TEST-Direct-Drive-Guest-Integration';
const DG_PHOTO_HEADERS = ['id','name','caption','timestamp','driveFileId','driveUrl','thumbnailUrl','status','moderatedAt','mediaType','mimeType'];
function dgContext_() {
  const properties = PropertiesService.getScriptProperties().getProperties();
  if (!properties.DG_SPREADSHEET_ID) throw new Error('SETUP_REQUIRED');
  const book = SpreadsheetApp.openById(properties.DG_SPREADSHEET_ID);
  if (properties.DG_ENVIRONMENT !== 'test' || book.getName() !== DG_TEST_SHEET) throw new Error('PRODUCTION_PROJECT_REQUIRED');
  const photos = book.getSheetByName('photos'), requests = book.getSheetByName('dg_requests_v3');
  if (!photos || !requests) throw new Error('SETUP_REQUIRED');
  return { properties, photos, requests };
}

function dgFailure_(message, retryable) { return { success: false, uploadProtocol: 4, error: message, retryable: !!retryable }; }

function dgLocked_(operation) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error('BUSY');
  try { return operation(); } finally { try { SpreadsheetApp.flush(); } finally { lock.releaseLock(); } }
}

function dgRow_(sheet, id) {
  if (sheet.getLastRow() < 2) return null;
  const match = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).createTextFinder(id).matchEntireCell(true).findNext();
  return match ? match.getRow() : null;
}

function dgDigest_(value, algorithm) {
  return Utilities.computeDigest(algorithm || Utilities.DigestAlgorithm.SHA_1, value, Utilities.Charset.UTF_8)
    .map(byte => ('0' + ((byte + 256) % 256).toString(16)).slice(-2)).join('');
}

function dgDispatch_(payload) {
  const context = dgContext_();
  if (payload.action === 'adminLogin') return dgAdminLogin_(context, payload);
  const adminOnly = ['list', 'moderate', 'updateCaption', 'delete', 'uploadAudit'].includes(payload.action);
  if (adminOnly) {
    if (!dgIsAdmin_(payload.adminToken)) return dgFailure_('ADMIN_AUTH_REQUIRED', false);
  } else if (!payload.uploadKey || payload.uploadKey !== context.properties.DG_UPLOAD_KEY) return dgFailure_('GUEST_ACCESS_REQUIRED', false);
  switch (payload.action) {
    case 'uploadCapabilities': return dgCapabilities_(context);
    case 'uploadIntent': return dgIntent_(context, payload);
    case 'uploadStatus': return dgStatus_(context, payload);
    case 'uploadCommit': return dgCommit_(context, payload);
    case 'wall': return dgList_(context, false);
    case 'list': return dgList_(context, true);
    case 'moderate': case 'updateCaption': case 'delete': return dgModerate_(context, payload);
    case 'uploadAudit': return dgAudit_(context, payload);
    default: return dgFailure_('UNKNOWN_ACTION', false);
  }
}

function dgList_(context, all) {
  const photos = context.photos.getDataRange().getValues().slice(1)
    .filter(row => all ? row[7] !== 'archived' : row[7] === 'approved')
    .map(row => Object.fromEntries(DG_PHOTO_HEADERS.map((header, i) => [header, row[i]])));
  if (all) photos.reverse();
  return { success: true, photos: photos };
}

function dgModerate_(context, payload) {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(payload.id || '')) return dgFailure_('INVALID_ID', false);
  return dgLocked_(function () {
    const index = dgRow_(context.photos, payload.id);
    if (!index) return dgFailure_('ENTRY_NOT_FOUND', false);
    const row = context.photos.getRange(index, 1, 1, 11).getValues()[0];
    if (payload.action === 'delete') {
      // Archive reversibly. Never destroy an original as a moderation side effect.
      // Tombstone first so a partial failure cannot let a late commit resurrect it.
      const journalIndex = dgRow_(context.requests, payload.id);
      if (journalIndex) context.requests.getRange(journalIndex, 5).setValue('archived');
      row[7] = 'archived';
    } else if (row[7] === 'archived') return dgFailure_('SUBMISSION_ARCHIVED', false);
    else if (payload.action === 'moderate') {
      if (!['approved', 'pending', 'rejected'].includes(payload.status)) return dgFailure_('INVALID_STATUS', false);
      row[7] = payload.status; row[8] = new Date().toISOString();
    } else {
      if (typeof payload.caption !== 'string' || payload.caption.length > 2000) return dgFailure_('INVALID_CAPTION', false);
      row[2] = dgSafeCell_(payload.caption);
    }
    context.photos.getRange(index, 1, 1, 11).setValues([row]);
    return { success: true, archived: payload.action === 'delete' };
  });
}

function dgAudit_(context, payload) {
  const ids = String(payload.ids || '').split(',').filter(Boolean);
  if (!ids.length || ids.length > 100 || ids.some(id => !/^[A-Za-z0-9_-]{16,80}$/.test(id))) return dgFailure_('INVALID_IDS', false);
  const wanted = new Set(ids);
  const rows = context.photos.getDataRange().getValues().slice(1).filter(row => wanted.has(String(row[0])));
  const journal = context.requests.getDataRange().getValues().slice(1).filter(row => wanted.has(String(row[0])));
  return { success: true, isolatedTest: true, expected: ids.length, rows: rows.length,
    uniqueSubmissions: new Set(rows.map(row => row[0])).size,
    uniqueOriginalUrls: new Set(rows.map(row => row[5])).size,
    completedReceipts: journal.filter(row => !!row[3]).length };
}


function dgSafeCell_(value) {
  const text = String(value || '');
  return /^[=+@-]/.test(text) ? "'" + text : text;
}

function dgIsAdmin_(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9-]{64,100}$/.test(token)) return false;
  return CacheService.getScriptCache().get('admin:' + dgDigest_(token)) === '1';
}

function dgAdminLogin_(context, payload) {
  const expected = context.properties.DG_ADMIN_PASSCODE_HASH;
  if (!/^[a-f0-9]{64}$/.test(expected || '') || typeof payload.passcode !== 'string' || payload.passcode.length > 256) return dgFailure_('ADMIN_LOGIN_FAILED', false);
  return dgLocked_(function () {
    const cache = CacheService.getScriptCache();
    const failures = Number(cache.get('admin-login-failures') || '0');
    if (failures >= 15) return dgFailure_('TOO_MANY_LOGIN_ATTEMPTS', false);
    if (dgDigest_(payload.passcode, Utilities.DigestAlgorithm.SHA_256) !== expected) {
      cache.put('admin-login-failures', String(failures + 1), 600);
      return dgFailure_('ADMIN_LOGIN_FAILED', false);
    }
    cache.remove('admin-login-failures');
    const token = Utilities.getUuid() + Utilities.getUuid();
    cache.put('admin:' + dgDigest_(token), '1', 21600);
    return { success: true, adminToken: token, expiresInSeconds: 21600 };
  });
}

// Owner-run, read-only import from the retained backend. Originals stay in place.
