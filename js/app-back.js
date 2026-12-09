'use strict';
// Inside the Android app: when a page was opened from the app's ⋮ menu, its Back button goes back to that menu
// (not to the main screen). Elsewhere the Back link works as a normal link.
document.addEventListener('click', function (e) {
  var link = e.target.closest ? e.target.closest('.back-link') : null;
  if (!link) return;
  try { if (window.AndroidApp && window.AndroidApp.backToMenu && window.AndroidApp.backToMenu()) e.preventDefault(); } catch (err) { /* normal link */ }
});
