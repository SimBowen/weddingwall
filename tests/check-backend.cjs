const fs = require('node:fs'), vm = require('node:vm'), crypto = require('node:crypto'), assert = require('node:assert/strict');
const path = require('node:path');
function backend() {
  const properties = { DIRECT_SPREADSHEET_ID: 'test-sheet', DIRECT_UPLOAD_KEY: 'test-key', DIRECT_UPLOADS_ENABLED: 'true',
    DIRECT_ENVIRONMENT: 'production', DIRECT_ADMIN_PASSCODE_HASH: crypto.createHash('sha256').update('owner-passcode').digest('hex'), DIRECT_CLOUD_NAME: 'test-cloud', DIRECT_CLOUD_API_KEY: 'public-key', DIRECT_CLOUD_API_SECRET: 'server-secret' };
  const cache = new Map();
  const control = { failure: '', name: 'Wedding-Wall-Cloudinary-Production' }, sheets = new Map();
  class Range {
    constructor(sheet, row, col, rows = 1, cols = 1) { Object.assign(this, { sheet, row, col, rows, cols }); }
    getValues() { return Array.from({ length: this.rows }, (_, r) => Array.from({ length: this.cols }, (_, c) => this.sheet.data[this.row + r - 1]?.[this.col + c - 1] ?? '')); }
    setValue(value) { this.setValues([[value]]); }
    setValues(values) {
      if (control.failure === 'receipt' && this.sheet.name === 'direct_requests_v3' && values[0][3]) { control.failure = ''; throw Error('Journal failure'); }
      values.forEach((row, r) => row.forEach((value, c) => { this.sheet.data[this.row + r - 1] ||= []; this.sheet.data[this.row + r - 1][this.col + c - 1] = value; }));
    }
    createTextFinder(value) { return { matchEntireCell: () => ({ findNext: () => {
      for (let r = this.row; r < this.row + this.rows; r++) if (String(this.sheet.data[r - 1]?.[this.col - 1]) === value) return { getRow: () => r };
      return null;
    } }) }; }
  }
  class Sheet {
    constructor(name) { this.name = name; this.data = []; }
    appendRow(row) { this.data.push([...row]); if (this.name === 'photos' && control.failure === 'append-after') { control.failure = ''; throw Error('Response lost'); } }
    getLastRow() { return this.data.length; }
    getRange(...args) { return new Range(this, ...args); }
    getDataRange() { return new Range(this, 1, 1, this.data.length, this.data[0]?.length || 1); }
    setFrozenRows() {}
  }
  const book = { getName: () => control.name, getId: () => 'test-sheet', getUrl: () => 'https://example.test/sheet',
    getSheetByName: name => sheets.get(name), insertSheet(name) { const s = new Sheet(name); sheets.set(name, s); return s; } };
  const context = vm.createContext({ PropertiesService: { getScriptProperties: () => ({ getProperties: () => ({ ...properties }),
    getProperty: key => properties[key], setProperty: (key, value) => properties[key] = value }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    SpreadsheetApp: { openById: () => book, flush() {} },
    Utilities: { getUuid: crypto.randomUUID, DigestAlgorithm: { SHA_1: 'sha1', SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (algorithm, value) => [...crypto.createHash(algorithm).update(value).digest()] },
    CacheService: { getScriptCache: () => ({ get: key => cache.get(key), put: (key, value) => cache.set(key, value), remove: key => cache.delete(key) }) },
    Logger: { log() {} }, ContentService: { MimeType: { JSON: 'json' }, createTextOutput: text => ({ setMimeType: () => JSON.parse(text) }) } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8'), context);
  context.setupProductionBackend();
  const login = context.directDispatch_({ action: 'adminLogin', passcode: 'owner-passcode' });
  const call = payload => context.doPost({ postData: { contents: JSON.stringify({ uploadProtocol: 3, uploadKey: 'test-key', adminToken: login.adminToken, ...payload }) } });
  return { call, properties, control, sheets, context };
}
const sign = asset => crypto.createHash('sha1').update(`public_id=${asset.public_id}&version=${asset.version}server-secret`).digest('hex');
function assetFor(id) { const asset = { public_id: `weddingwall-live-20261202/${id}`, resource_type: 'image', format: 'jpg', bytes: 10, version: 123 }; return { ...asset, signature: sign(asset) }; }
const payload = id => ({ action: 'uploadIntent', requestId: id || crypto.randomUUID(), name: 'Guest', caption: 'Message',
  timestamp: '2026-12-02T00:00:00.000Z', bytes: 10, mediaType: 'photo', mimeType: 'image/jpeg' });
async function main() {
  const b = backend(), p = payload();
  assert.equal(b.call({ action: 'uploadCapabilities' }).ready, true);
  assert.equal(b.call({ action: 'uploadCapabilities', uploadKey: 'wrong' }).success, false);
  assert.equal(b.context.doGet({parameter:{action:'moderate',id:p.requestId,status:'approved'}}).error,'POST_REQUIRED');
  const intent = b.call(p);
  assert.equal(intent.params.overwrite, 'false');
  assert.equal(intent.params.signature, crypto.createHash('sha1').update(`overwrite=false&public_id=${intent.params.public_id}&timestamp=${intent.params.timestamp}server-secret`).digest('hex'));
  assert.ok(!JSON.stringify(intent).includes('server-secret'));
  assert.equal(b.call({ ...p, caption: 'changed' }).error, 'SUBMISSION_ID_CONFLICT');
  assert.equal(b.call({ action: 'uploadCommit', requestId: p.requestId, asset: { ...assetFor(p.requestId), signature: 'forged' } }).success, false);
  for (const failure of ['append-after', 'receipt']) {
    const job = payload(); b.call(job); b.control.failure = failure;
    const commit = { action: 'uploadCommit', requestId: job.requestId, asset: assetFor(job.requestId) };
    assert.equal(b.call(commit).success, false);
    assert.equal(b.call(commit).success, true);
    assert.equal(b.sheets.get('photos').data.filter(row => row[0] === job.requestId).length, 1);
  }
  const commit = { action: 'uploadCommit', requestId: p.requestId, asset: assetFor(p.requestId) };
  const receipt = b.call(commit);
  assert.equal(receipt.success, true); assert.ok(receipt.thumbnailUrl.includes('w_1200,h_1200,q_auto,f_auto/'));
  assert.ok(!receipt.driveUrl.includes('q_auto')); assert.deepEqual(b.call(commit), receipt);
  assert.equal(b.call(p).receipt.id, p.requestId);
  b.call({ action: 'moderate', id: p.requestId, status: 'approved' });
  assert.equal(b.call({ action: 'wall' }).photos.length, 1);
  b.call({ action: 'delete', id: p.requestId });
  assert.equal(b.call({ action: 'wall' }).photos.length, 0); assert.equal(b.call(commit).error, 'SUBMISSION_ARCHIVED');
  assert.equal(b.call(p).error, 'SUBMISSION_ARCHIVED');
  const pending = payload(); b.call(pending); b.context.disableProductionUploads();
  assert.equal(b.call(payload()).error, 'UPLOADS_DISABLED');
  assert.equal(b.call({ action: 'uploadCommit', requestId: pending.requestId, asset: assetFor(pending.requestId) }).success, true);
  assert.equal(b.context.doPost({ postData: { contents: 'x'.repeat(32769) } }).error, 'METADATA_ONLY');
  b.control.name = 'Production'; assert.equal(b.call({ action: 'uploadCapabilities' }).success, false);
  console.log('PASS: production guards, signed originals, forged receipt rejection, ID conflicts, append/journal recovery, reversible archive, and rollback disable with pending completion');

  const server = backend(), assets = new Map(), sent = [], blob = new Blob(['0123456789'], { type: 'image/jpeg' });
  let loseCommit = true, loseAsset = true;
  const factory = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../direct-upload-client.js'), 'utf8') + '\ncreateDirectUploadClient;',
    { crypto: crypto.webcrypto, AbortController, FormData, setTimeout, clearTimeout });
  const client = () => factory({ endpoint: 'https://script.google.com/macros/s/TEST/exec', uploadKey: 'test-key', cloudName: 'test-cloud', assetPrefix: 'weddingwall-live-20261202', initialSpreadMs: 0, sleep: async () => {},
    fetch: async (url, init) => {
      if (url.includes('api.cloudinary.com')) {
        const id = init.body.get('public_id').split('/').at(-1);
        assert.equal(init.body.get('file').size, blob.size);
        assert.equal(await init.body.get('file').text(), await blob.text());
        if (!assets.has(id)) assets.set(id, assetFor(id));
        if (loseAsset) { loseAsset = false; throw Error('Lost asset response'); }
        return { ok: true, json: async () => assets.get(id) };
      }
      const body = JSON.parse(init.body); sent.push(body);
      assert.ok(!('imageData' in body)); assert.ok(init.body.length < 32768);
      const result = server.call(body);
      if (body.action === 'uploadCommit' && result.success && loseCommit) { loseCommit = false; throw Error('Lost commit response'); }
      return { ok: true, json: async () => result };
    } });
  const results = await Promise.all(Array.from({ length: 40 }, async () => { const c = client(), job = c.createJob({ blob }, { name: 'Guest', caption: '' }); await c.upload(job); await c.upload(job); return job; }));
  assert.equal(assets.size, 40); assert.equal(server.sheets.get('photos').data.length, 41);
  const first = results[0], newClient = client();
  await newClient.upload({ ...first, status: 'pending', asset: null });
  assert.equal(assets.size, 40);
  assert.equal(server.call({ action: 'uploadAudit', ids: results.map(job => job.requestId).join(',') }).completedReceipts, 40);
  console.log('PASS: 40 mocked direct original uploads, lost asset/commit responses, retry deduplication, no image bytes through Apps Script, and completed-ID replay');
  let metadataAttempts = 0;
  const busyClient = factory({ endpoint: 'https://script.google.com/macros/s/TEST/exec', uploadKey: 'test-key', cloudName: 'test-cloud', assetPrefix: 'weddingwall-live-20261202', initialSpreadMs: 0, sleep: async () => {},
    fetch: async () => { metadataAttempts++; return { ok: true, json: async () => ({ success: false, retryable: true, error: 'BUSY' }) }; } });
  await assert.rejects(busyClient.ensureReady()); assert.equal(metadataAttempts, 10);
  const pendingServer = backend(); let blockCommit = true, transferCount = 0, intentCount = 0;
  const pendingClient = factory({ endpoint: 'https://script.google.com/macros/s/TEST/exec', uploadKey: 'test-key', cloudName: 'test-cloud', assetPrefix: 'weddingwall-live-20261202', initialSpreadMs: 0, sleep: async () => {},
    fetch: async (url, init) => {
      if (url.includes('api.cloudinary.com')) { transferCount++; return { ok: true, json: async () => assetFor(init.body.get('public_id').split('/').at(-1)) }; }
      const body = JSON.parse(init.body); if (body.action === 'uploadIntent') intentCount++;
      const result = body.action === 'uploadCommit' && blockCommit ? { success: false, retryable: true, error: 'BUSY' } : pendingServer.call(body);
      return { ok: true, json: async () => result };
    } });
  const pendingJob = pendingClient.createJob({ blob }, { name: 'Guest', caption: '' });
  await assert.rejects(pendingClient.upload(pendingJob)); assert.ok(pendingJob.asset);
  pendingServer.context.disableProductionUploads(); blockCommit = false;
  await pendingClient.upload(pendingJob); assert.equal(transferCount, 1); assert.equal(intentCount, 1);
  console.log('PASS: metadata retries stop after 10 attempts; cached original registration retries after disabling new intents without another media transfer');
  assert.equal(server.call({ action: 'list', adminToken: '' }).error, 'ADMIN_AUTH_REQUIRED');
  assert.equal(server.call({ action: 'moderate', id: first.requestId, status: 'approved', adminToken: '' }).error, 'ADMIN_AUTH_REQUIRED');
  assert.equal(server.call({ action: 'uploadAudit', ids: first.requestId, adminToken: '' }).error, 'ADMIN_AUTH_REQUIRED');
  assert.equal(server.call({ action: 'adminLogin', passcode: 'wrong' }).success, false);
  assert.ok(server.call({ action: 'adminLogin', passcode: 'owner-passcode' }).adminToken);
  console.log('PASS: guest upload key cannot list pending media, audit, or moderate; correct server passcode issues an admin session');
  const migration = backend();
  const oldPhotos = Array.from({length: 52}, (_, i) => ({id:crypto.randomUUID(),name:'Existing guest',caption:'Keep this',timestamp:'2026-12-01',
    driveFileId:'drive-'+i,driveUrl:'https://drive.google.com/uc?id=drive-'+i,thumbnailUrl:'https://drive.google.com/thumbnail?id=drive-'+i,
    status:i%2?'pending':'approved',mediaType:'photo',mimeType:'image/jpeg'}));
  migration.properties.LEGACY_BACKEND_URL = 'https://script.google.com/macros/s/OLD/exec';
  migration.context.UrlFetchApp = {fetch: () => ({getContentText:()=>JSON.stringify({success:true,photos:oldPhotos})})};
  migration.context.importLegacyPhotos(); assert.equal(migration.sheets.get('photos').data.length,51);
  migration.context.importLegacyPhotos(); migration.context.importLegacyPhotos(); assert.equal(migration.sheets.get('photos').data.length,53);
  assert.equal(migration.sheets.get('photos').data[1][5],oldPhotos[0].driveUrl);
  assert.equal(migration.call(payload(oldPhotos[0].id)).error,'LEGACY_ID_RESERVED');
  console.log('PASS: bounded idempotent legacy import preserves original URLs and reserves imported IDs');

}
main().catch(error => { console.error(error); process.exitCode = 1; });
