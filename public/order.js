/* Customer order page: compress + upload payment screenshot, copy helpers, live status. */
(() => {
  'use strict';
  const data = JSON.parse(document.getElementById('order-data').textContent);
  const form = document.getElementById('proof-form');
  const input = document.getElementById('proof-input');
  const preview = document.getElementById('proof-preview');
  const errorEl = document.getElementById('proof-error');
  const submitBtn = document.getElementById('proof-submit');
  let picked = false;

  // Copy buttons for bank details
  const bank = document.querySelector('.bank');
  if (bank && navigator.clipboard) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn sm';
    btn.textContent = 'Copy bank details';
    btn.addEventListener('click', async () => {
      await navigator.clipboard.writeText(bank.textContent.trim());
      btn.textContent = 'Copied ✓';
    });
    bank.after(btn);
  }

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('decode'));
      img.src = url;
    });
  }

  /** Shrink to max 1600px JPEG so it fits comfortably (screenshots stay readable). */
  async function compress(file) {
    if (file.size <= 900000 && /^image\/(jpeg|png|webp)$/.test(file.type)) return file;
    const img = await loadImage(file);
    for (const [max, q] of [
      [1600, 0.82],
      [1280, 0.7],
      [1000, 0.6],
    ]) {
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', q));
      if (blob && blob.size <= 1800000) return blob;
    }
    throw new Error('too-large');
  }

  if (form && input) {
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      picked = !!file;
      errorEl.hidden = true;
      if (file && preview) {
        preview.src = URL.createObjectURL(file);
        preview.hidden = false;
      }
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const file = input.files && input.files[0];
      if (!file) return;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Uploading…';
      errorEl.hidden = true;
      try {
        const blob = await compress(file);
        const r = await fetch(`/api/public/orders/${data.token}/proof`, {
          method: 'POST',
          headers: { 'Content-Type': blob.type || 'application/octet-stream' },
          body: blob,
        });
        const res = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(res.message || 'Upload failed. Please try again.');
        location.reload();
      } catch (err) {
        errorEl.textContent =
          err.message === 'decode'
            ? "Couldn't read that image. Please upload a screenshot (JPG or PNG)."
            : err.message === 'too-large'
              ? 'That image is too large. Please upload a screenshot instead.'
              : err.message;
        errorEl.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Send screenshot';
      }
    });
  }

  // Refresh when the owner updates the order (payment verified, ready, ...)
  setInterval(async () => {
    if (document.hidden || picked) return;
    try {
      const r = await fetch(`/api/public/orders/${data.token}`, { cache: 'no-store' });
      if (!r.ok) return;
      const s = await r.json();
      if (s.payment_status !== data.payment_status || s.order_status !== data.order_status) location.reload();
    } catch {}
  }, 20000);
})();
