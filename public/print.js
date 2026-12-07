document.getElementById('print-btn')?.addEventListener('click', () => window.print());
// Opened from the till with ?autoprint=1: show the print dialog straight away.
if (new URLSearchParams(location.search).get('autoprint') === '1') {
  window.addEventListener('load', () => setTimeout(() => window.print(), 300));
}
