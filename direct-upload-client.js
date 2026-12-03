function createDirectUploadClient(options) {
  const request = options.fetch || fetch;
  const uuid = options.uuid || (() => crypto.randomUUID());
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const random = options.random || Math.random;
  let readyPromise;
  function error(message, retryable = true) { return Object.assign(new Error(message), { retryable }); }
  async function retry(task, onStatus, limit = 10) {
    for (let attempt = 0; ; attempt++) {
      try { return await task(); }
      catch (failure) {
        if (failure.retryable === false || attempt >= limit - 1) throw failure;
        const delay = Math.min(30000, 1500 * 2 ** attempt) * (0.5 + random());
        onStatus?.(`Connection busy — retrying in ${Math.ceil(delay / 1000)}s…`);
        await sleep(delay);
      }
    }
  }
  async function json(url, init = {}, cloud = false) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 120000);
    try {
      const response = await request(url, { ...init, signal: controller.signal });
      let data;
      try { data = await response.json(); }
      catch { throw error('The upload service returned an unreadable response.'); }
      if (!response.ok || (!cloud && !data.success) || data.error) {
        const retryable = data.retryable !== undefined ? data.retryable
          : response.status === 408 || response.status === 429 || response.status >= 500;
        throw error(typeof data.error === 'string' ? data.error : data.error?.message || 'Upload failed.', retryable);
      }
      return data;
    } finally { clearTimeout(timeout); }
  }
  function post(action, payload) {
    // A simple text/plain POST avoids a CORS preflight on Apps Script.
    return json(options.endpoint, { method: 'POST', body: JSON.stringify({ ...payload,
      action, uploadProtocol: 3, uploadKey: options.uploadKey }) });
  }
  function ensureReady(onStatus) {
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(options.endpoint || '') || !options.uploadKey) {
      return Promise.reject(error('Configure the production upload service first.', false));
    }
    if (!readyPromise) readyPromise = retry(async () => {
      const result = await post('uploadCapabilities', {});
      if (!result.ready || result.uploadProtocol !== 3 || result.isolatedTest || result.environment !== 'production' || result.transport !== 'cloudinary-direct') {
        throw error('The production uploader is not configured or is disabled.', false);
      }
      return result;
    }, onStatus).catch(failure => { readyPromise = null; throw failure; });
    return readyPromise;
  }
  function createJob(entry, metadata) {
    return { requestId: uuid(), blob: entry.blob, isVideo: !!entry.isVideo,
      metadata: { name: metadata.name, caption: metadata.caption || '', timestamp: new Date().toISOString() },
      status: 'pending', asset: null };
  }
  async function upload(job, onStatus) {
    if (job.status === 'uploaded') return job.receipt;
    try {
      await ensureReady(onStatus);
      job.status = 'uploading';
      if (!job.started) { job.started = true; await sleep(options.initialSpreadMs === 0 ? 0 : random() * 2000); }
      const metadata = { requestId: job.requestId, ...job.metadata,
        mimeType: job.blob.type || (job.isVideo ? 'video/mp4' : 'image/jpeg'),
        bytes: job.blob.size, mediaType: job.isVideo ? 'video' : 'photo' };
      // Intent deduplicates and freezes metadata; the original NEVER enters this request.
      if (!job.asset) {
        const intent = await retry(() => post('uploadIntent', metadata), onStatus);
        if (intent.receipt) {
          if (intent.receipt.requestId !== job.requestId || intent.receipt.uploadProtocol !== 3) throw error('Unexpected registration response.', false);
          job.status = 'uploaded'; job.receipt = intent.receipt; return intent.receipt;
        }
        const expectedType = job.isVideo ? 'video' : 'image';
        const expectedId = `${intent.assetPrefix}/${job.requestId}`;
        if (intent.requestId !== job.requestId || intent.resourceType !== expectedType
          || intent.assetPrefix !== options.assetPrefix || intent.cloudName !== options.cloudName
          || intent.params?.public_id !== expectedId || !/^[a-z0-9_-]+$/.test(intent.cloudName)) {
          throw error('Unexpected upload destination.', false);
        }
        onStatus?.('Uploading your original directly — please keep this page open…');
        job.asset = await retry(async () => {
          const form = new FormData();
          form.append('file', job.blob); // Same original Blob; no base64, resizing, or recompression.
          for (const [key, value] of Object.entries(intent.params)) form.append(key, String(value));
          const asset = await json(`https://api.cloudinary.com/v1_1/${intent.cloudName}/${expectedType}/upload`,
            { method: 'POST', body: form }, true);
          if (asset.public_id !== expectedId || asset.resource_type !== expectedType
            || !asset.signature || !Number.isInteger(Number(asset.version))) {
            throw error('The original upload could not be verified.', false);
          }
          return { public_id: asset.public_id, version: asset.version, signature: asset.signature,
            format: asset.format, bytes: asset.bytes, resource_type: asset.resource_type };
        }, onStatus, 6);
      }
      onStatus?.('Original uploaded — saving your message…');
      const receipt = await retry(() => post('uploadCommit', { requestId: job.requestId, asset: job.asset }), onStatus);
      if (receipt.requestId !== job.requestId || receipt.uploadProtocol !== 3) throw error('Unexpected registration response.', false);
      job.status = 'uploaded'; job.receipt = receipt;
      return receipt;
    } catch (failure) { job.status = 'failed'; job.error = failure.message; throw failure; }
  }
  return { ensureReady, createJob, upload };
}
