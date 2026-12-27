(function () {
  var lang = '';
  try { lang = localStorage.getItem('luke-cloud-language') || ''; } catch (e) { /* ignore */ }
  if (!lang) lang = navigator.language || '';
  if (lang.toLowerCase().indexOf('id') === 0) {
    document.documentElement.lang = 'id';
    document.getElementById('title').textContent = 'Tidak ada koneksi';
    document.getElementById('body').textContent =
      'Luke Cloud butuh internet untuk membuka file Anda. Periksa koneksi, lalu coba lagi.';
    document.getElementById('retry').textContent = 'Coba lagi';
  }
  document.getElementById('retry').addEventListener('click', function () {
    window.location.reload();
  });
})();
