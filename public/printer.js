// Receipt printer connections for the till (Galaxy Tab / any Android Chrome):
//  - Bluetooth (BLE thermal printers) via Web Bluetooth  -> prints automatically, no taps
//  - USB (cable / OTG) via WebUSB                        -> prints automatically, no taps
//  - RawBT app (classic Bluetooth printers)              -> one tap per print (Android rule)
//  - System print dialog (any printer Android can see)  -> one tap + dialog
// Settings live in this tablet's localStorage.
import { buildReceipt, buildSlip, buildTestPage, PAPER, rasterFromRgba, toBase64 } from './escpos.js';

const SETTINGS_KEY = 'wrapped.printer.settings';
const DEFAULTS = {
  connection: 'bluetooth', // bluetooth | usb | rawbt | browser
  paper: 58, // 58 | 80
  logo: true,
  qr: true,
  copies: 1,
  autoOnline: true, // print new online orders as they arrive
  autoPaid: false, // print again when a transfer is verified
  autoCounter: true, // print counter sales straight after charging
  chime: true,
  drawer: false, // kick a cash drawer wired to the printer on cash sales
  bleFast: false, // bigger Bluetooth packets (faster; try after a good test print)
};

export function loadSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}
export function saveSettings(patch) {
  const next = { ...loadSettings(), ...patch };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  emit();
  return next;
}

// Common BLE "serial" services used by cheap ESC/POS thermal printers.
const BLE_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '0000fee7-0000-1000-8000-00805f9b34fb',
  '0000ae30-0000-1000-8000-00805f9b34fb',
];

const listeners = new Set();
const emit = () => listeners.forEach((fn) => fn(status()));
export const onPrinterChange = (fn) => (listeners.add(fn), () => listeners.delete(fn));

const conn = { shared: '', kind: null, name: '', ble: null, bleDevice: null, usb: null, usbEp: 0, busy: Promise.resolve() };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- One connection for the whole device ----------
// The browser gives a printer to one tab. The other Wrapped tabs (dashboard, checklist...) hand their prints to that
// tab, so the printer is connected once, in the Till, and not again on every page.
const TAB = Math.random().toString(36).slice(2);
const bus = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('wrapped-printer');
const replies = new Map();
const own = () => !!conn.kind && conn.kind === loadSettings().connection;

/** Sends a message to the other tabs and waits for the first answer (null = nobody answered in time). */
function ask(msg, ms) {
  if (!bus) return Promise.resolve(null);
  const id = `${TAB}.${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve) => {
    const finish = (r) => (clearTimeout(timer), replies.delete(id), resolve(r));
    const timer = setTimeout(() => finish(null), ms);
    replies.set(id, finish);
    bus.postMessage({ ...msg, id, from: TAB });
  });
}
async function findShared() {
  const r = await ask({ type: 'who' }, 400);
  conn.shared = r ? r.name : '';
  return r;
}
/** This tab gained or lost its printer: redraw here and let the other tabs look again. */
function changed() {
  emit();
  bus?.postMessage({ type: 'changed' });
}
if (bus) {
  bus.onmessage = async ({ data: m }) => {
    if (m.type === 'who') {
      if (own()) bus.postMessage({ type: 'reply', id: m.id, tab: TAB, name: conn.name });
    } else if (m.type === 'print' && m.to === TAB) {
      let error = '';
      try {
        if (!own()) throw new Error('Printer not connected. Open the Till and connect it.');
        await writeOwn(m.bytes);
      } catch (e) {
        error = e.message;
      }
      bus.postMessage({ type: 'reply', id: m.id, error });
    } else if (m.type === 'changed') {
      if (!own()) findShared().then(emit);
    } else if (m.type === 'reply') {
      replies.get(m.id)?.(m);
    }
  };
}
/** Short waits that stay short when this tab is in the background (browsers stretch timers there to a second). */
async function pause(ms) {
  if (!document.hidden) return sleep(ms);
  const end = performance.now() + ms;
  while (performance.now() < end) {
    await new Promise((r) => {
      const c = new MessageChannel();
      c.port1.onmessage = () => (c.port1.close(), r());
      c.port2.postMessage(0);
    });
  }
}

export function support() {
  return {
    bluetooth: !!(navigator.bluetooth && navigator.bluetooth.requestDevice),
    usb: !!(navigator.usb && navigator.usb.requestDevice),
  };
}

/** What the till shows in its printer chip. */
export function status() {
  const s = loadSettings();
  if (s.connection === 'bluetooth' || s.connection === 'usb') {
    const connected = own() || !!conn.shared;
    return {
      connection: s.connection,
      connected,
      auto: connected,
      label: connected ? `${s.connection === 'usb' ? 'USB' : 'Bluetooth'}: ${(own() ? conn.name : conn.shared) || 'printer'}` : `${s.connection === 'usb' ? 'USB' : 'Bluetooth'} printer not connected`,
    };
  }
  if (s.connection === 'rawbt') return { connection: 'rawbt', connected: true, auto: false, label: 'RawBT app (tap to print)' };
  return { connection: 'browser', connected: true, auto: false, label: 'Print dialog (tap to print)' };
}

// ---------- Bluetooth ----------
async function bleAttach(device) {
  const server = await device.gatt.connect();
  let ch = null;
  for (const uuid of BLE_SERVICES) {
    try {
      const svc = await server.getPrimaryService(uuid);
      const chars = await svc.getCharacteristics();
      ch = chars.find((c) => c.properties.writeWithoutResponse) || chars.find((c) => c.properties.write);
      if (ch) break;
    } catch {
      /* not this one */
    }
  }
  if (!ch) throw new Error('Connected, but this printer has no known print service. Try the RawBT option instead.');
  conn.kind = 'bluetooth';
  conn.ble = ch;
  conn.bleDevice = device;
  conn.name = device.name || 'Bluetooth printer';
  if (!device.__wrappedListener) {
    device.__wrappedListener = true;
    device.addEventListener('gattserverdisconnected', async () => {
      if (conn.bleDevice !== device) return;
      conn.kind = null;
      conn.ble = null;
      changed();
      // Printers sleep / walk out of range: try to come back quietly.
      for (let i = 0; i < 5 && conn.bleDevice === device && !conn.ble; i++) {
        await sleep(3000 * (i + 1));
        try {
          await bleAttach(device);
          changed();
        } catch {
          /* keep trying */
        }
      }
    });
  }
}

async function bleWrite(bytes) {
  const ch = conn.ble;
  const fast = loadSettings().bleFast;
  const size = fast ? 180 : 20;
  const noResp = !!ch.properties.writeWithoutResponse;
  for (let i = 0; i < bytes.length; i += size) {
    const part = bytes.subarray(i, i + size);
    if (noResp) {
      await ch.writeValueWithoutResponse(part);
      if (!fast || i % (size * 8) === 0) await pause(fast ? 8 : 4);
    } else {
      await (ch.writeValueWithResponse ? ch.writeValueWithResponse(part) : ch.writeValue(part));
    }
  }
}

// ---------- USB ----------
async function usbAttach(device) {
  await device.open();
  if (!device.configuration) await device.selectConfiguration(1);
  let chosen = null;
  for (const iface of device.configuration.interfaces) {
    for (const alt of iface.alternates) {
      const ep = alt.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
      if (!ep) continue;
      const score = alt.interfaceClass === 7 ? 2 : 1; // 7 = printer class
      if (!chosen || score > chosen.score) chosen = { score, iface: iface.interfaceNumber, alt: alt.alternateSetting, ep: ep.endpointNumber };
    }
  }
  if (!chosen) throw new Error('This USB device has no printer output.');
  await device.claimInterface(chosen.iface);
  if (chosen.alt) await device.selectAlternateInterface(chosen.iface, chosen.alt);
  conn.kind = 'usb';
  conn.usb = device;
  conn.usbEp = chosen.ep;
  conn.name = device.productName || 'USB printer';
}

async function usbWrite(bytes) {
  for (let i = 0; i < bytes.length; i += 16384) await conn.usb.transferOut(conn.usbEp, bytes.subarray(i, i + 16384));
}

if (typeof navigator !== 'undefined' && navigator.usb) {
  navigator.usb.addEventListener('disconnect', (e) => {
    if (e.device === conn.usb) {
      conn.kind = null;
      conn.usb = null;
      changed();
    }
  });
  navigator.usb.addEventListener('connect', () => reconnect());
}

/** Needs a tap (the browser shows its device picker). */
export async function connect() {
  const s = loadSettings();
  if (await findShared()) return emit(), status(); // another Wrapped tab already has it
  if (s.connection === 'bluetooth') {
    if (!support().bluetooth) throw new Error('This browser has no Bluetooth printing. Use Chrome on Android, or choose RawBT.');
    const device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BLE_SERVICES });
    await bleAttach(device);
  } else if (s.connection === 'usb') {
    if (!support().usb) throw new Error('This browser has no USB printing. Use Chrome on Android.');
    const device = await navigator.usb.requestDevice({ filters: [] });
    await usbAttach(device);
  }
  changed();
  return status();
}

/** Quietly reconnects a printer this tablet already allowed (no tap needed where the browser supports it). */
export async function reconnect() {
  const s = loadSettings();
  if (s.connection !== 'bluetooth' && s.connection !== 'usb') return status();
  if (own() || (await findShared())) return emit(), status();
  try {
    if (s.connection === 'usb' && navigator.usb && !conn.usb) {
      const [device] = await navigator.usb.getDevices();
      if (device) await usbAttach(device);
    } else if (s.connection === 'bluetooth' && navigator.bluetooth && navigator.bluetooth.getDevices && !conn.ble) {
      const devices = await navigator.bluetooth.getDevices();
      for (const d of devices) {
        try {
          await bleAttach(d);
          break;
        } catch {
          /* next */
        }
      }
    }
  } catch {
    /* stays disconnected; the chip offers "Connect" */
  }
  if (own()) changed();
  else emit();
  return status();
}

export async function disconnect() {
  try {
    if (conn.bleDevice) {
      const d = conn.bleDevice;
      conn.bleDevice = null;
      d.gatt.disconnect();
    }
    if (conn.usb) await conn.usb.close();
  } catch {
    /* ignore */
  }
  Object.assign(conn, { shared: '', kind: null, name: '', ble: null, usb: null });
  changed();
}

// ---------- Logo ----------
const logoCache = new Map();
async function logoFor(paper) {
  if (logoCache.has(paper)) return logoCache.get(paper);
  const p = (async () => {
    const img = new Image();
    img.src = '/brand/receipt-logo.png';
    await img.decode();
    const w = PAPER[paper].logoDots;
    const h = Math.round((img.naturalHeight / img.naturalWidth) * w);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return rasterFromRgba(ctx.getImageData(0, 0, w, h).data, w, h, { dither: true, threshold: 150 });
  })().catch(() => null);
  logoCache.set(paper, p);
  return p;
}

/** ESC/POS bytes for one receipt with the current settings. */
export async function receiptBytes(receipt, { banner = '', cash = false, staffNote = '', textOnly = false } = {}) {
  const s = loadSettings();
  const logo = s.logo && !textOnly ? await logoFor(s.paper) : null;
  const one = buildReceipt(receipt, { paper: s.paper, logo, qr: s.qr && !textOnly, banner, staffNote, openDrawer: cash && s.drawer });
  const copies = Math.min(Math.max(Number(s.copies) || 1, 1), 3);
  if (copies === 1) return one;
  const out = new Uint8Array(one.length * copies);
  for (let i = 0; i < copies; i++) out.set(one, i * one.length);
  return out;
}

function openUrl(url) {
  if (typeof window.__wrappedOpenUrl === 'function') return window.__wrappedOpenUrl(url); // test hook
  window.location.href = url;
}

/** One print at a time, in order, on the printer this tab holds. */
async function writeOwn(bytes) {
  const job = conn.busy.then(() => (conn.kind === 'usb' ? usbWrite(bytes) : bleWrite(bytes)));
  conn.busy = job.catch(() => {});
  await job;
}

/** Sends raw bytes to the selected printer. RawBT/print dialog must be called from a tap. */
async function sendBytes(bytes) {
  const s = loadSettings();
  if (s.connection === 'rawbt') {
    openUrl(`rawbt:base64,${toBase64(bytes)}`);
    return;
  }
  if (s.connection === 'bluetooth' || s.connection === 'usb') {
    if (!own()) await reconnect();
    if (own()) return writeOwn(bytes);
    const holder = await findShared();
    if (!holder) throw new Error('Printer not connected. Open the Till and connect it.');
    const r = await ask({ type: 'print', to: holder.tab, bytes }, 120000);
    if (!r) throw new Error('No answer from the Till. Check the paper before you print again.');
    if (r.error) throw new Error(r.error);
    return;
  }
  throw new Error('Use the receipt page to print with the print dialog.');
}

/**
 * Prints receipts. `items` = [{ receipt, banner?, cash? }].
 * With the print dialog option it opens the printable receipt page instead.
 */
export async function printReceipts(items) {
  const s = loadSettings();
  if (!items.length) return;
  if (s.connection === 'browser') {
    for (const it of items) {
      const w = window.open(`/admin/orders/${it.receipt.order_id}/receipt?w=${s.paper}&autoprint=1`, '_blank');
      if (!w) throw new Error('Pop-up blocked: allow pop-ups for this site to print.');
    }
    return;
  }
  const parts = [];
  for (const it of items) parts.push(await receiptBytes(it.receipt, it));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const all = new Uint8Array(total);
  let o = 0;
  for (const p of parts) (all.set(p, o), (o += p.length));
  await sendBytes(all);
}

// One RawBT hand-over travels inside a link, and Android refuses very long links.
const RAWBT_MAX_BYTES = 60000;

/**
 * Prints a long list one receipt at a time, so a jam or lost connection only affects the rest.
 * Bluetooth/USB prints everything; RawBT sends as many as fit in one tap (call again for the rest).
 * onSent(item) runs after each receipt is handed to the printer. shouldStop() ends the run early.
 */
export async function printMany(items, { onSent = () => {}, shouldStop = () => false } = {}) {
  const s = loadSettings();
  if (s.connection === 'browser') throw new Error('Use the receipts page to print with the print dialog.');
  if (s.connection === 'rawbt') {
    const parts = [];
    const batch = [];
    let total = 0;
    for (const it of items) {
      const b = await receiptBytes(it.receipt, it);
      if (batch.length && total + b.length > RAWBT_MAX_BYTES) break;
      parts.push(b);
      batch.push(it);
      total += b.length;
    }
    const all = new Uint8Array(total);
    let o = 0;
    for (const p of parts) (all.set(p, o), (o += p.length));
    await sendBytes(all);
    batch.forEach(onSent);
    return;
  }
  for (const it of items) {
    if (shouldStop()) return;
    await sendBytes(await receiptBytes(it.receipt, it));
    onSent(it);
    // Cheap Bluetooth printers have a tiny memory and no "slow down" signal: let the paper catch up.
    if (s.connection === 'bluetooth') await sleep(1500);
  }
}

export async function printTestPage() {
  const s = loadSettings();
  if (s.connection === 'browser') {
    window.print();
    return;
  }
  await sendBytes(buildTestPage({ paper: s.paper, logo: s.logo ? await logoFor(s.paper) : null }));
}

/** A tick list (checklist, kitchen sheet, prep list) on receipt paper. */
export async function printSlip(slip) {
  await sendBytes(buildSlip(slip, { paper: loadSettings().paper }));
}

// ---------- Chime ----------
let audio = null;
export function unlockSound() {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch {
    /* no audio */
  }
}
export function chime() {
  if (!loadSettings().chime || !audio) return;
  const t = audio.currentTime;
  [880, 1320].forEach((f, i) => {
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t + i * 0.18);
    g.gain.exponentialRampToValueAtTime(0.4, t + i * 0.18 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 0.3);
    o.connect(g).connect(audio.destination);
    o.start(t + i * 0.18);
    o.stop(t + i * 0.18 + 0.32);
  });
}

// ---------- Auto-print station ----------
const QUEUE_KEY = 'wrapped.print.queue';
const CURSOR_KEY = 'wrapped.print.cursor';

/**
 * Polls /api/admin/print-feed. New online orders (and, if switched on, verified payments)
 * print straight away when a Bluetooth/USB printer is connected; otherwise they wait in the
 * "To print" queue for a tap. Only one tab per tablet runs the station.
 */
export function startStation({ api, onChange, intervalMs = 10000 }) {
  const state = {
    queue: (() => {
      try {
        return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
      } catch {
        return [];
      }
    })(),
    standby: false,
    lastError: '',
    lastPoll: null,
  };
  const save = () => {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(state.queue.slice(-50)));
    onChange && onChange(state);
  };

  async function handle(jobs) {
    const s = loadSettings();
    const wanted = jobs.filter((j) => (j.kind === 'new_online_order' ? s.autoOnline : s.autoPaid));
    if (!wanted.length) return;
    chime();
    const items = wanted.map((j) => ({
      id: j.event_id,
      kind: j.kind,
      order_no: j.order_no,
      receipt: j.receipt,
      banner: j.kind === 'new_online_order' ? 'NEW ONLINE ORDER' : 'PAYMENT VERIFIED',
      added_at: new Date().toISOString(),
    }));
    if (status().auto) {
      try {
        await printReceipts(items);
        return;
      } catch (e) {
        state.lastError = e.message;
      }
    }
    state.queue.push(...items);
    save();
  }

  let busy = false;
  async function poll() {
    if (busy || state.standby) return;
    busy = true;
    try {
      const cursor = localStorage.getItem(CURSOR_KEY);
      const res = await api('GET', `/api/admin/print-feed${cursor ? `?after=${encodeURIComponent(cursor)}` : ''}`);
      state.lastError = '';
      await handle(res.jobs || []);
      localStorage.setItem(CURSOR_KEY, String(res.cursor));
      state.lastPoll = new Date();
      if (res.jobs && res.jobs.length >= 20) setTimeout(poll, 500);
    } catch (e) {
      state.lastError = e.message;
    } finally {
      busy = false;
      onChange && onChange(state);
    }
  }

  async function printQueued(ids) {
    const items = state.queue.filter((q) => !ids || ids.includes(q.id));
    await printReceipts(items);
    state.queue = state.queue.filter((q) => !items.includes(q));
    save();
  }
  function dismiss(id) {
    state.queue = state.queue.filter((q) => q.id !== id);
    save();
  }
  async function retryAutoQueue() {
    if (state.queue.length && status().auto) {
      try {
        await printQueued();
      } catch (e) {
        state.lastError = e.message;
        onChange && onChange(state);
      }
    }
  }
  onPrinterChange(() => retryAutoQueue());

  const begin = () => {
    poll();
    setInterval(poll, intervalMs);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && poll());
  };
  if (navigator.locks && navigator.locks.request) {
    navigator.locks.request('wrapped-print-station', { ifAvailable: true }, (lock) => {
      if (!lock) {
        state.standby = true; // another tab on this tablet is already the print station
        onChange && onChange(state);
        return undefined;
      }
      begin();
      return new Promise(() => {}); // hold the lock while this page is open
    });
  } else {
    begin();
  }
  save();
  return { state, poll, printQueued, dismiss };
}
