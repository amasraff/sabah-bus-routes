'use strict';
// Light / dark look. The choice (Auto, Light, Dark) is kept on this phone and set on the About page; Auto follows the phone.
// Loaded in the head of every page (not deferred) so the page never flashes light first.
(function () {
  const KEY = 'sabah-bus:theme';
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function choice() { try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'auto'; } catch (e) { return 'auto'; } }
  function apply() {
    const c = choice();
    const dark = c === 'dark' || (c === 'auto' && mq && mq.matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  }
  apply();
  if (mq && mq.addEventListener) mq.addEventListener('change', apply);
  window.addEventListener('storage', apply);
  window.sabahTheme = {
    get: choice,
    set(v) { try { if (v === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, v); } catch (e) { /* ignore */ } apply(); },
  };
})();
