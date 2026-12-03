const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');
const { webcrypto } = require('node:crypto');

const file = process.argv[2] || path.join(__dirname, '../camera.html');
const html = fs.readFileSync(file, 'utf8');
const script = fs.readFileSync(path.join(__dirname, '../direct-upload-client.js'), 'utf8') + '\n' + [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
new vm.Script(script);

function setup(options = {}) {
  const elements = new Map();
  const encodedPhotos = [];
  const requests = [];
  function element(tag = 'div') {
    const classes = new Set();
    return { style: {}, value: '', children: [], handlers: {}, tagName: tag.toUpperCase(),
      set id(value){this.elementId=value;elements.set(value,this);},get id(){return this.elementId;},
      pause(){},load(){},removeAttribute(name){delete this[name];},
      classList: { add: x => classes.add(x), remove: x => classes.delete(x), contains: x => classes.has(x) },
      addEventListener(name, fn) { this.handlers[name] = fn; },
      appendChild(child) { this.children.push(child); },
      click() { this.clicked = true; return this.handlers.click?.(); },
      remove() {if(this.id)elements.delete(this.id);},
    };
  }
  const get = id => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); };
  const context = vm.createContext({
    document: { getElementById: get, createElement: element,
      querySelectorAll: () => [...elements.values()], querySelector: get },
    window: { innerWidth: 1440, innerHeight: 900, addEventListener() {}, location: { search: '' } },
    sessionStorage: { getItem: () => '1' },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    FileReader: class {
      readAsArrayBuffer() { queueMicrotask(() => this.onload({ target: { result: new Uint8Array([0x89, 0x50, 0, 0]).buffer } })); }
      readAsDataURL(blob) {
        encodedPhotos.push(blob);
        blob.arrayBuffer().then(bytes => {
          this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`;
          this.onload();
        });
      }
    },
    Image: class {
      constructor() { this.naturalWidth = 1200; this.naturalHeight = 800; }
      set src(value) { queueMicrotask(() => options.unsupportedImage ? this.onerror() : this.onload()); }
    },
    crypto: webcrypto, AbortController, FormData,
    WeddingWallBackend: { isDirect: !!options.direct, endpoint: 'https://script.google.com/macros/s/PRODUCTION/exec', direct: { uploadKey: 'guest-key', cloudName: 'live-cloud', assetPrefix: 'weddingwall-live-20261202' } },
    setTimeout(fn, ms) { if (ms < 60000) queueMicrotask(fn); return 0; }, clearTimeout() {}, queueMicrotask,
    async fetch(url, init) {
      if (options.fetch) return options.fetch(url, init);
      if (!init.body) return { json: async () => url.includes('uploadAdmission')
        ? { success: true, uploadProtocol: 2, requestId: new URL(url).searchParams.get('requestId'), admitted: true }
        : { success: true, uploadProtocol: 2, admissionQueue: true, ready: true } };
      const payload = JSON.parse(init.body);
      requests.push(payload);
      if (options.responder) return options.responder(payload);
      return { json: async () => ({ success: true, uploadProtocol: 2, requestId: payload.requestId }) };
    },
    ...options.globals,
  });
  vm.runInContext(script, context);
  return { get, context, encodedPhotos, requests };
}

async function runChecks() {
  for (const count of [1,3]) {
    const {get,context}=setup({unsupportedImage:true});
    get('galleryInput').handlers.change({target:{files:Array.from({length:count},()=>new Blob(['unsupported'],{type:'image/heic'})),value:'selected'}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(vm.runInContext('capturedFiles.length',context),0);
    assert.match(get('toast').textContent,/JPEG/);
  }
  console.log('PASS: unsupported single and batch photos report a JPEG conversion error without hanging the picker');
  for (const count of [1, 3]) {
    const { get, context, encodedPhotos, requests } = setup();
    get('galleryBtn').click();
    assert.equal(get('galleryInput').clicked, true);
    assert.equal(vm.runInContext('typeof getIsPortrait', context), 'function', 'Image helper must be accessible to the selection handler');
    const files = Array.from({ length: count }, (_, i) => new Blob([`original photo ${i}`], { type: 'image/png' }));
    get('galleryInput').handlers.change({ target: { files, value: 'selected' } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(vm.runInContext('capturedFiles.length', context), count);
    assert.equal(get('submitScreen').classList.contains('active'), true);
    if (count > 1) assert.equal(get('thumbStrip').children.length, count);
    await get('submitBtn').handlers.click();
    assert.equal(requests.length, count);
    for (let i = 0; i < count; i++) {
      assert.equal(encodedPhotos[i], files[i], 'Upload the original selected Blob');
      assert.equal(requests[i].mimeType, 'image/png');
      assert.equal(Buffer.from(requests[i].imageData, 'base64').toString(), `original photo ${i}`);
    }
    await get('anotherBtn').handlers.click();
    assert.equal(get('cameraScreen').classList.contains('active'), true);
    console.log(`PASS: ${count} photo(s): picker → preview → original bytes uploaded → next batch`);
  }
}
module.exports = { setup };
if (require.main === module) runChecks().catch(error => { console.error(error); process.exitCode = 1; });
