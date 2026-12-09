'use strict';
// Light / dark look. Two separate choices, each Auto, Light or Dark, kept on this phone and set on the Appearance page:
//   screen (the pages)  key sabah-bus:theme  -> <html data-theme>
//   map                 key sabah-bus:map    -> <html data-map>   (Auto = same as the screen)
// "Auto" for the screen follows the phone. Loaded in the head of every page (not deferred) so there is no light flash.
(function () {
  const KEYS = { theme: 'sabah-bus:theme', map: 'sabah-bus:map' };
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function choice(which) { try { const v = localStorage.getItem(KEYS[which]); return v === 'light' || v === 'dark' ? v : 'auto'; } catch (e) { return 'auto'; } }
  function apply() {
    const t = choice('theme'), m = choice('map');
    const dark = t === 'dark' || (t === 'auto' && mq && mq.matches);
    const mapDark = m === 'dark' || (m === 'auto' && dark);
    const root = document.documentElement;
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    root.setAttribute('data-map', mapDark ? 'dark' : 'light');
    // The Android app draws its own Menu and About screens: tell it which look to use
    try { if (window.AndroidApp && window.AndroidApp.setTheme) window.AndroidApp.setTheme(t); } catch (e) { /* ignore */ }
  }
  apply();
  if (mq && mq.addEventListener) mq.addEventListener('change', apply);
  window.addEventListener('storage', apply);
  window.sabahTheme = {
    get: () => choice('theme'),
    getMap: () => choice('map'),
    set(v) { save('theme', v); },
    setMap(v) { save('map', v); },
  };
  function save(which, v) {
    try { if (v === 'auto') localStorage.removeItem(KEYS[which]); else localStorage.setItem(KEYS[which], v); } catch (e) { /* ignore */ }
    apply();
  }
})();
