// Change only mode to roll back. Keep credentials out of this public file.
window.WeddingWallConfig = Object.freeze({
  mode: 'drive', // Set to 'legacy' to return to the retained original backend.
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
    endpoint: 'https://script.google.com/macros/s/AKfycbxdHSa7ddIOgafrZJJzYEIH5h7s5dCCAKbh654XHuOdNYYzF81C-M7yZpJf3SJRBj5l/exec',
    uploadKey: 'b343f554-d7c8-4600-884d-21185227f4e914bcf9e5-9814-4490-9c8e-6ebd1c4748d6', // Public guest capability; never moderator access.
    environment: 'production', // Isolated previews inject their own explicit TEST config.
  },
});
