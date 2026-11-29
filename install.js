'use strict';

// "Add to Home Screen" button in the share popup.
(() => {
  const button = document.getElementById('installBtn');
  const steps  = document.getElementById('installSteps');
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac, so also check for touch
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(ua);
  const openedFromIcon = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (openedFromIcon) return;

  let installPrompt = null;
  let installed = false;
  const update = () => { button.hidden = installed || !(installPrompt || isIOS || isAndroid); };

  // Only some browsers send this, and not on every visit
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    installPrompt = e;
    installed = false;
    steps.hidden = true;
    update();
  });
  window.addEventListener('appinstalled', () => {
    installed = true;
    installPrompt = null;
    steps.hidden = true;
    update();
  });

  function showSteps() {
    steps.textContent = isIOS
      ? 'In Safari, tap the Share button, then "Add to Home Screen", and confirm. Opened this from another app? Open the site in Safari first.'
      : 'In Chrome, tap the ⋮ menu, then "Add to Home screen" or "Install app", and confirm. Other browsers have a similar option in their menu. Opened this from another app? Open the site in your browser first.';
    steps.hidden = false;
    steps.scrollIntoView({ block: 'nearest' });
  }

  button.addEventListener('click', async () => {
    if (!installPrompt) { showSteps(); return; }
    const prompt = installPrompt;
    installPrompt = null;          // each prompt can be used only once
    try {
      await prompt.prompt();
    } catch (err) {
      console.error('[sabah-bus] install prompt failed', err);
      showSteps();
    }
    update();
  });

  document.getElementById('qrDialog').addEventListener('close', () => { steps.hidden = true; });
  update();
})();
