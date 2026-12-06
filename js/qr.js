'use strict';

// "Share this site" popup with a QR code.
(() => {
  const dialog = document.getElementById('qrDialog');
  document.getElementById('qrBtn').addEventListener('click', () => dialog.showModal());
  document.getElementById('qrCloseBtn').addEventListener('click', () => dialog.close());
  // a tap on the dimmed area lands on the dialog element itself, outside its box
  dialog.addEventListener('click', e => {
    if (e.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) dialog.close();
  });
})();

// "Support this project" popup (voluntary donation QR)
(() => {
  const dialog = document.getElementById('supportDialog');
  const link = document.getElementById('supportLink');
  if (!dialog || !link) return;
  link.addEventListener('click', e => { e.preventDefault(); dialog.showModal(); });
  document.getElementById('supportCloseBtn').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', e => {
    if (e.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) dialog.close();
  });
})();
