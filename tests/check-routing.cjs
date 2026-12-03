const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict');
const { setup } = require('./check-camera.cjs');
const root = path.join(__dirname, '..');
async function main() {
  const uploads = [], calls = []; let blockedId, block = true;
  const env = setup({ direct: true, fetch: async (url, init) => {
    if (url.includes('api.cloudinary.com')) {
      const id = init.body.get('public_id').split('/').at(-1);
      uploads.push(await init.body.get('file').text());
      if (uploads.length === 2) blockedId = id;
      return { ok: true, json: async () => ({ public_id: `weddingwall-live-20261202/${id}`, resource_type: 'image', format: 'png', version: 1, signature: 'mock' }) };
    }
    const body = JSON.parse(init.body); calls.push(body);
    assert.equal(body.uploadKey, 'guest-key'); assert.ok(!body.imageData);
    let result;
    if (body.action === 'uploadCapabilities') result = { success: true, uploadProtocol: 3, environment: 'production', isolatedTest: false, transport: 'cloudinary-direct', ready: true };
    if (body.action === 'uploadIntent') result = { success: true, requestId: body.requestId, cloudName: 'live-cloud', assetPrefix: 'weddingwall-live-20261202', resourceType: 'image', params: { public_id: `weddingwall-live-20261202/${body.requestId}` } };
    if (body.action === 'uploadCommit') result = body.requestId === blockedId && block ? { success: false, error: 'BUSY', retryable: true } : { success: true, uploadProtocol: 3, requestId: body.requestId };
    return { ok: true, json: async () => result };
  } });
  const { get, context } = env;
  get('galleryBtn').click(); assert.equal(get('galleryInput').clicked, true);
  get('galleryInput').handlers.change({ target: { files: [new Blob(['original one'], { type: 'image/png' }), new Blob(['original two'], { type: 'image/png' })], value: 'selected' } });
  await new Promise(resolve => setImmediate(resolve));
  await get('submitBtn').handlers.click();
  assert.equal(vm.runInContext("capturedFiles.filter(f=>f.uploadJob.status==='uploaded').length", context), 1);
  assert.equal(uploads.length, 2); assert.deepEqual(uploads, ['original one', 'original two']);
  assert.match(get('submitBtn').textContent, /Retry 1 remaining/);
  const completedId = vm.runInContext('capturedFiles[0].uploadJob.requestId', context);
  block = false; await get('submitBtn').handlers.click();
  assert.equal(uploads.length, 2, 'Retry must reuse the uploaded original');
  assert.equal(calls.filter(c=>c.action==='uploadCommit' && c.requestId===completedId).length, 1);
  assert.equal(get('successScreen').classList.contains('active'), true);
  await get('anotherBtn').handlers.click();
  assert.equal(get('cameraScreen').classList.contains('active'), true);
  console.log('PASS: direct desktop batch picker, unchanged original Blobs, failed-file-only retry, cached assets and next batch');
  let mediaAttempted = false;
  const refused = setup({ direct: true, fetch: async (url) => {
    if (url.includes('api.cloudinary.com')) mediaAttempted = true;
    return { ok: true, json: async () => ({ success: true, uploadProtocol: 3, isolatedTest: true, environment: 'test', ready: true, transport: 'cloudinary-direct' }) };
  } });
  await assert.rejects(vm.runInContext("createDirectUploadClient({endpoint:'https://script.google.com/macros/s/TEST/exec',uploadKey:'guest-key'}).ensureReady()", refused.context));
  assert.equal(mediaAttempted, false);
  console.log('PASS: production uploader rejects a TEST backend before transferring media');

  function api(mode, overrides = {}, responder = () => ({ success: true })) {
    const storage = new Map(), events = [], requests = [];
    const config = { mode, legacy: { endpoint: 'https://script.google.com/macros/s/OLD/exec' }, direct: {
      endpoint: 'https://script.google.com/macros/s/NEW/exec', uploadKey: 'guest', cloudName: 'live', assetPrefix: 'weddingwall-live-20261202', ...overrides } };
    const ctx = vm.createContext({ window: { WeddingWallConfig: config, dispatchEvent: event => events.push(event.type) },
      sessionStorage: { getItem: key=>storage.get(key), setItem: (key,value)=>storage.set(key,value), removeItem:key=>storage.delete(key) },
      AbortController, setTimeout, clearTimeout, Event,
      fetch: async (url, init) => { requests.push({url, body:JSON.parse(init.body)}); return {ok:true,json:async()=>responder(requests.at(-1).body)}; } });
    vm.runInContext(fs.readFileSync(path.join(root,'backend-api.js'),'utf8'), ctx);
    return { backend: ctx.window.WeddingWallBackend, events, requests };
  }
  assert.equal(api('legacy').backend.wallUrl(), 'https://script.google.com/macros/s/OLD/exec?action=wall');
  assert.throws(()=>api('direct',{endpoint:''}).backend.wallUrl());
  let expired = false;
  const direct = api('direct', {}, body=>body.action==='adminLogin' ? {success:true,adminToken:'owner-session'} : expired ? {success:false,error:'ADMIN_AUTH_REQUIRED'} : {success:true,photos:[]});
  await direct.backend.login('passcode'); assert.equal(direct.backend.hasSession(), true);
  await direct.backend.request('list'); assert.equal(direct.requests.at(-1).body.adminToken,'owner-session');
  assert.equal(direct.backend.wallUrl().includes('owner-session'), false);
  expired = true; await assert.rejects(direct.backend.request('list'));
  assert.equal(direct.backend.hasSession(), false); assert.deepEqual(direct.events,['weddingwall-auth-expired']);
  console.log('PASS: legacy routing, fail-closed incomplete direct config, private admin tokens and session expiry');
  for (const name of ['camera.html','wall.html','moderate.html']) {
    const html=fs.readFileSync(path.join(root,name),'utf8');
    for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) new vm.Script(match[1]);
    assert.ok(html.includes('backend-config.js')); assert.ok(html.includes('backend-api.js'));
  }
  console.log('PASS: all page scripts parse and share the backend configuration');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
