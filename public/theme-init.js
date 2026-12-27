// Apply saved language/theme before first paint (no wrong-theme flash).
(function () {
  try {
    var theme = localStorage.getItem('luke-cloud-theme');
    var resolved = theme === 'light' || theme === 'dark'
      ? theme
      : (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved === 'light' ? '#f6f7fb' : '#0a0a1a');
    var lang = localStorage.getItem('luke-cloud-language');
    document.documentElement.lang = lang === 'id' || lang === 'en'
      ? lang
      : ((navigator.language || '').toLowerCase().indexOf('id') === 0 ? 'id' : 'en');
  } catch (e) { /* defaults apply */ }
})();
