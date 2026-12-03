// Change only mode to roll back. Keep credentials out of this public file.
window.WeddingWallConfig = Object.freeze({
  mode: 'legacy', // Set to 'direct' only after the separate production backend is ready.
  legacy: {
    endpoint: 'https://script.google.com/macros/s/AKfycbwMTZYvLpvSGnOR-FV1KJn72fQm3eyU5QqFVrSk2ri7jPiPqYcQjqPKKm-omKPWXOKC/exec',
  },
  direct: {
    endpoint: '', // NEW production Apps Script /exec URL; never the TEST endpoint.
    uploadKey: '', // DIRECT_UPLOAD_KEY: a public guest capability, not moderator access.
    cloudName: '',
    assetPrefix: 'weddingwall-live-20261202',
  },
  drive: {
    endpoint: '',
    uploadKey: '',
    environment: 'production', // Isolated previews inject their own explicit TEST config.
  },
});
