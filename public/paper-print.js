// The "Receipt printer" button on the checklist, kitchen sheet and prep list: same content, on receipt paper.
import { connect, loadSettings, printSlip, reconnect, status } from './printer.js';

const btn = document.getElementById('slip-btn');
const msg = document.getElementById('slip-msg');
const slip = JSON.parse(document.getElementById('slip').textContent);

reconnect(); // so the tap below prints straight away when a printer is already set up
btn.addEventListener('click', async () => {
  btn.disabled = true;
  msg.textContent = 'Printing…';
  try {
    if (loadSettings().connection === 'browser') throw new Error('This device is set to "Android print dialog". Choose your receipt printer in Till → Setup.');
    if (!status().connected) await connect();
    await printSlip(slip);
    msg.textContent = 'Sent to the receipt printer.';
  } catch (e) {
    msg.textContent = e.name === 'NotFoundError' ? 'No printer chosen.' : e.message; // NotFoundError = closed the picker
  }
  btn.disabled = false;
});
