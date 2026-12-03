(() => {
  const config = window.WeddingWallConfig || {};
  const isDirect = config.mode !== 'legacy';
  const isDrive = config.mode === 'drive';
  const selected = (isDrive ? config.drive : isDirect ? config.direct : config.legacy) || {};
  const endpoint = selected.endpoint || '';
  const sessionKey = `weddingwall_admin_v3:${endpoint}`;
  function configured() {
    if (!['legacy', 'direct', 'drive'].includes(config.mode) || !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(endpoint)) throw new Error('The upload service is not configured.');
    if (isDrive && (!selected.uploadKey || !['production','test'].includes(selected.environment))) throw new Error('The Drive upload service is not configured.');
    if (isDirect && !isDrive && (!selected.uploadKey || !selected.cloudName || !/^weddingwall-live-[A-Za-z0-9_-]+$/.test(selected.assetPrefix || ''))) throw new Error('The production upload service is not configured.');
  }
  function hasSession() { return !!sessionStorage.getItem(sessionKey); }
  function clearSession() {
    sessionStorage.removeItem(sessionKey);
    window.dispatchEvent(new Event('weddingwall-auth-expired'));
  }
  async function request(action, payload = {}) {
    configured();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const body = { ...payload, action, uploadKey: selected.uploadKey,
        uploadProtocol: isDrive ? 4 : 3, adminToken: sessionStorage.getItem(sessionKey) || '' };
      let result;
      if (isDrive && selected.environment === 'test' && window.WeddingWallBridge) result = await window.WeddingWallBridge(body);
      else {
        const response = await fetch(endpoint, { method: 'POST', signal: controller.signal, body: JSON.stringify(body) });
        if (!response.ok) throw new Error('Request failed.');
        result = await response.json();
      }
      if (!result.success) {
        if (result.error === 'ADMIN_AUTH_REQUIRED') clearSession();
        throw Object.assign(new Error(result.error || 'Request failed.'), { retryable: !!result.retryable });
      }
      return result;
    } finally { clearTimeout(timer); }
  }
  async function login(passcode) {
    const result = await request('adminLogin', { passcode });
    if (!result.adminToken) throw new Error('Unable to sign in.');
    sessionStorage.setItem(sessionKey, result.adminToken);
  }
  function wallUrl() {
    configured();
    return `${endpoint}?action=wall${isDirect ? `&uploadKey=${encodeURIComponent(selected.uploadKey)}` : ''}`;
  }
  window.WeddingWallBackend = { isDirect, isDrive, endpoint, direct: config.direct || {}, drive: config.drive || {}, hasSession, login, request, wallUrl };
})();
