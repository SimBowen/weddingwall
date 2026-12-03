(() => {
  const key = 'weddingwall-theme';
  function readTheme() { try { return localStorage.getItem(key) === 'dark' ? 'dark' : 'light'; } catch { return 'light'; } }
  let theme = readTheme();
  const speeds = {fast: 1, medium: 0.65, slow: 0.35, paused: 0};
  function readSpeed() { try { const value = localStorage.getItem('weddingwall-scroll-speed'); return Object.hasOwn(speeds, value) ? value : 'fast'; } catch { return 'fast'; } }
  let speed = readSpeed();
  window.WeddingWallDisplaySettings = { get speedMultiplier() { return speeds[speed]; } };
  function applyTheme() { document.documentElement.dataset.theme = theme; }
  applyTheme();
  function mount() {
    const controls = document.createElement('div');
    controls.className = 'display-controls';
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', 'Display settings');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.id = 'themeToggle';
    function update() {
      applyTheme();
      toggle.textContent = theme === 'dark' ? '☀ Light' : '☾ Dark';
      toggle.setAttribute('aria-label', 'Switch to ' + (theme === 'dark' ? 'light' : 'dark') + ' mode');
      toggle.setAttribute('aria-pressed', String(theme === 'dark'));
    }
    toggle.addEventListener('click', () => {
      theme = theme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(key, theme); } catch {}
      update();
    });
    controls.appendChild(toggle);
    let speedSelect;
    if (document.body.dataset.page === 'wall') {
      const label = document.createElement('label');
      label.textContent = 'Scroll';
      speedSelect = document.createElement('select');
      speedSelect.id = 'scrollSpeed';
      speedSelect.setAttribute('aria-label', 'Scroll speed');
      for (const [value, text] of [['fast','Fast (current)'],['medium','Medium'],['slow','Slow'],['paused','Paused']]) {
        const option = document.createElement('option'); option.value = value; option.textContent = text; speedSelect.appendChild(option);
      }
      speedSelect.value = speed;
      speedSelect.addEventListener('change', () => {
        speed = Object.hasOwn(speeds, speedSelect.value) ? speedSelect.value : 'fast';
        try { localStorage.setItem('weddingwall-scroll-speed', speed); } catch {}
        window.dispatchEvent(new Event('weddingwall-speed-change'));
      });
      label.appendChild(speedSelect); controls.appendChild(label);
    }
    document.body.appendChild(controls);
    update();
    window.addEventListener('storage', event => {
      if (event.key === key) { theme = readTheme(); update(); }
      if (event.key === 'weddingwall-scroll-speed') {
        speed = readSpeed(); if (speedSelect) speedSelect.value = speed;
        window.dispatchEvent(new Event('weddingwall-speed-change'));
      }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
