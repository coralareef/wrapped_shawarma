// Lets the dashboard print a receipt on the printer set up in the Till (same tablet/browser).
import { printReceipts, reconnect } from './printer.js';

reconnect();
window.WrappedPrinter = {
  async printOrder(id) {
    const r = await fetch(`/api/admin/orders/${id}/receipt.json`, { headers: { 'X-Requested-With': 'wrapped-admin' }, cache: 'no-store' });
    if (!r.ok) throw new Error('Could not load the receipt.');
    const { receipt } = await r.json();
    await printReceipts([{ receipt }]);
  },
};
