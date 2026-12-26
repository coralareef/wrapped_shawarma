// ESC/POS receipt encoder for 58 mm and 80 mm thermal printers.
// Pure functions (no DOM), so the same code runs in the till and in the tests.
import qrcode from './vendor/qrcode.js';

export const PAPER = {
  58: { cols: 32, dots: 384, logoDots: 224, qrDots: 192 },
  80: { cols: 48, dots: 576, logoDots: 288, qrDots: 240 },
};

const ESC = 0x1b;
const GS = 0x1d;

/** Thermal printers only reliably print ASCII: turn smart quotes, accents and emoji into plain text. */
export function toAscii(input) {
  return String(input ?? '')
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/[×]/g, 'x')
    .replace(/·/g, '-')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '');
}

export function money(cents) {
  const neg = cents < 0;
  return `${neg ? '-' : ''}B$${(Math.abs(cents) / 100).toFixed(2)}`;
}

/** Word-wrap to a column width (long words are split). */
export function wrapText(text, cols) {
  const words = toAscii(text).split(' ').filter(Boolean);
  const lines = [];
  let cur = '';
  for (let w of words) {
    while (w.length > cols) {
      if (cur) (lines.push(cur), (cur = ''));
      lines.push(w.slice(0, cols));
      w = w.slice(cols);
    }
    if (!w) continue;
    if (!cur) cur = w;
    else if (cur.length + 1 + w.length <= cols) cur += ` ${w}`;
    else (lines.push(cur), (cur = w));
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

/** Left text (wrapped) with a right-aligned value on the first line. */
export function twoCol(left, right, cols) {
  const r = toAscii(right);
  const room = Math.max(cols - r.length - 1, 8);
  const lines = wrapText(left, room);
  const first = lines[0];
  const out = [first + ' '.repeat(Math.max(cols - first.length - r.length, 1)) + r];
  for (const l of lines.slice(1)) out.push(l);
  return out;
}

/** 1-bit image packed MSB-first, rows padded to whole bytes. */
export function packBits(width, height, isDark) {
  const bpr = Math.ceil(width / 8);
  const bytes = new Uint8Array(bpr * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (isDark(x, y)) bytes[y * bpr + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return { width: bpr * 8, height, bytes };
}

/** RGBA pixels (e.g. from a canvas) to a dithered 1-bit image. Transparent counts as white paper. */
export function rasterFromRgba(rgba, width, height, { dither = true, threshold = 128 } = {}) {
  const lum = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const a = rgba[i * 4 + 3] / 255;
    const l = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
    lum[i] = l * a + 255 * (1 - a);
  }
  const dark = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const old = lum[i];
      const v = old < threshold ? 0 : 255;
      dark[i] = v === 0 ? 1 : 0;
      if (!dither) continue;
      const err = old - v;
      if (x + 1 < width) lum[i + 1] += (err * 7) / 16;
      if (y + 1 < height) {
        if (x > 0) lum[i + width - 1] += (err * 3) / 16;
        lum[i + width] += (err * 5) / 16;
        if (x + 1 < width) lum[i + width + 1] += err / 16;
      }
    }
  }
  return packBits(width, height, (x, y) => dark[y * width + x] === 1);
}

/** A QR code as a 1-bit image about `targetDots` wide (printed as an image, so it works on printers without QR support). */
export function qrRaster(text, targetDots = 192) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const margin = 2;
  const scale = Math.max(1, Math.floor(targetDots / (n + margin * 2)));
  const size = (n + margin * 2) * scale;
  return packBits(size, size, (x, y) => {
    const r = Math.floor(y / scale) - margin;
    const c = Math.floor(x / scale) - margin;
    return r >= 0 && c >= 0 && r < n && c < n && qr.isDark(r, c);
  });
}

export class EscPos {
  constructor(paper = 58) {
    this.paper = PAPER[paper] ?? PAPER[58];
    this.cols = this.paper.cols;
    this.out = [];
    this.raw([ESC, 0x40]); // initialise
    this.raw([ESC, 0x74, 0x00]); // code page 437 (we only send ASCII anyway)
  }
  raw(bytes) {
    for (const b of bytes) this.out.push(b & 0xff);
    return this;
  }
  text(s) {
    const a = toAscii(s);
    for (let i = 0; i < a.length; i++) this.out.push(a.charCodeAt(i));
    return this;
  }
  line(s = '') {
    return this.text(s).raw([0x0a]);
  }
  lines(arr) {
    for (const l of arr) this.line(l);
    return this;
  }
  align(where) {
    return this.raw([ESC, 0x61, where === 'center' ? 1 : where === 'right' ? 2 : 0]);
  }
  bold(on) {
    return this.raw([ESC, 0x45, on ? 1 : 0]);
  }
  invert(on) {
    return this.raw([GS, 0x42, on ? 1 : 0]);
  }
  /** Character size multipliers 1..2. */
  size(w = 1, h = 1) {
    return this.raw([GS, 0x21, ((w - 1) << 4) | (h - 1)]);
  }
  rule(ch = '-') {
    return this.line(ch.repeat(this.cols));
  }
  feed(n = 1) {
    return this.raw([ESC, 0x64, n]);
  }
  /** GS v 0 raster image, sent in bands so small printer buffers cope. */
  image(img) {
    const bpr = img.width / 8;
    const BAND = 96;
    for (let y0 = 0; y0 < img.height; y0 += BAND) {
      const h = Math.min(BAND, img.height - y0);
      this.raw([GS, 0x76, 0x30, 0x00, bpr & 0xff, (bpr >> 8) & 0xff, h & 0xff, (h >> 8) & 0xff]);
      const slice = img.bytes.subarray(y0 * bpr, (y0 + h) * bpr);
      for (let i = 0; i < slice.length; i++) this.out.push(slice[i]);
    }
    return this;
  }
  cut() {
    return this.feed(4).raw([GS, 0x56, 0x42, 0x00]); // feed + partial cut (ignored by printers without a cutter)
  }
  /** Cash drawer kick on pin 2 (only if a drawer is wired to the printer). */
  drawer() {
    return this.raw([ESC, 0x70, 0x00, 0x19, 0xfa]);
  }
  bytes() {
    return Uint8Array.from(this.out);
  }
}

/**
 * Builds one receipt from the server's receipt model.
 * opts: { paper: 58|80, logo: 1-bit image|null, qr: boolean, banner: string, staffNote: string, openDrawer: boolean }
 */
export function buildReceipt(r, opts = {}) {
  const p = new EscPos(opts.paper ?? 58);
  const cols = p.cols;
  p.align('center');
  if (opts.logo) p.image(opts.logo).feed(1);
  // Plain printer font throughout (no stretched double-height text), bold where it matters.
  p.bold(true).line('WRAPPED').bold(false);
  p.line(`Brunei Shawarma - @${r.instagram || 'shawarma.bn'}`);
  if (opts.banner) p.feed(1).invert(true).bold(true).line(` ${opts.banner} `).invert(false).bold(false);
  p.align('left').rule('=');
  // What people ask for at the table comes first: code, then name. The order number is only a small reference.
  if (r.pickup_code && r.status !== 'COLLECTED' && r.status !== 'CANCELLED') {
    p.align('center').line('PICKUP CODE').bold(true).size(2, 2).line(r.pickup_code).size(1, 1).bold(false).align('left');
  }
  if (r.walk_in) p.bold(true).line(`Order ${r.order_no}`).bold(false);
  p.line(r.heading);
  p.lines(wrapText(r.when_label, cols));
  if (r.customer_name && !(r.walk_in && r.customer_name === 'Walk-in')) p.lines(wrapText(`Name: ${r.customer_name}`, cols));
  if (r.phone) p.line(`Tel: ${r.phone}`);
  if (r.collector) p.lines(wrapText(`Collector: ${r.collector}`, cols));
  p.rule();
  for (const l of r.lines) {
    p.bold(true).lines(twoCol(`${l.qty} x ${l.name}`, money(l.total_cents), cols)).bold(false);
    if (l.detail) p.lines(wrapText(l.detail, cols - 3).map((s) => `   ${s}`));
    if (l.comment) p.lines(wrapText(`"${toAscii(l.comment).trim()}"`, cols - 3).map((s) => `   ${s}`));
  }
  p.rule();
  p.bold(true).lines(twoCol('TOTAL', money(r.total_cents), cols)).bold(false);
  if (r.cash_tendered_cents != null) {
    p.lines(twoCol('Cash', money(r.cash_tendered_cents), cols));
    p.bold(true).lines(twoCol('Change', money(r.change_cents ?? 0), cols)).bold(false);
  }
  if (r.paid) p.line(r.payment_label);
  else p.bold(true).invert(true).line(` ${r.payment_label} `).invert(false).bold(false);
  if (!r.walk_in) p.line(`Bags: ${r.bags}`);
  if (!r.walk_in && !r.paid && !r.pickup_code && r.status !== 'CANCELLED') {
    p.line('Pickup code: after payment');
  }
  if (opts.staffNote) p.feed(1).bold(true).lines(wrapText(`STAFF NOTE: ${opts.staffNote}`, cols)).bold(false);
  if (r.note) p.feed(1).lines(wrapText(`Note: ${r.note}`, cols));
  p.rule();
  p.align('center');
  if (opts.qr !== false && r.url) {
    p.image(qrRaster(r.url, p.paper.qrDots));
    p.line(r.walk_in ? 'Scan for your e-receipt' : 'Scan to see the order');
  }
  p.feed(1).line('Thank you! See you next run :)');
  if (!r.walk_in) p.line(`Ref ${r.order_no}`);
  p.line(r.created_label);
  p.align('left');
  if (opts.openDrawer) p.drawer();
  return p.cut().bytes();
}

/**
 * A list to tick with a pen (pickup checklist, kitchen sheet, prep list) on receipt paper.
 * slip: { title, sub, groups: [{ title, sub?, rows: [{ head, done?, strong?: string[], lines?: string[], alert? }] }] }
 */
export function buildSlip(slip, opts = {}) {
  const p = new EscPos(opts.paper ?? 58);
  const cols = p.cols;
  const indented = (s) => wrapText(s, cols - 4).map((l) => `    ${l}`);
  p.align('center').bold(true).lines(wrapText(slip.title, cols)).bold(false).lines(wrapText(slip.sub, cols)).align('left');
  for (const g of slip.groups) {
    p.rule('=');
    if (g.title) p.bold(true).lines(wrapText(g.title, cols)).bold(false);
    if (g.sub) p.lines(wrapText(g.sub, cols));
    g.rows.forEach((r, i) => {
      if (i === 0 || r.lines || r.strong) p.rule();
      const [first, ...rest] = wrapText(r.head, cols - 4);
      p.bold(true).line(`${r.done ? '[x]' : '[ ]'} ${first}`).lines(rest.map((l) => `    ${l}`));
      for (const s of r.strong ?? []) p.lines(indented(s));
      p.bold(false);
      for (const s of r.lines ?? []) p.lines(indented(s));
      if (r.alert) p.text('    ').bold(true).invert(true).text(` ${r.alert} `).invert(false).bold(false).line();
    });
  }
  return p.rule('=').cut().bytes();
}

export function buildTestPage(opts = {}) {
  const p = new EscPos(opts.paper ?? 58);
  p.align('center');
  if (opts.logo) p.image(opts.logo).feed(1);
  p.bold(true).line('WRAPPED').bold(false);
  p.line('Printer test - it works!');
  p.align('left').rule('=');
  p.line('0123456789'.repeat(Math.ceil(p.cols / 10)).slice(0, p.cols));
  p.lines(twoCol('2 x Classic Shawarma', 'B$10.00', p.cols));
  p.bold(true).line('Bold text').bold(false);
  p.size(1, 2).line('Tall text').size(1, 1);
  p.size(2, 2).line('Big').size(1, 1);
  p.rule();
  p.align('center').image(qrRaster('https://instagram.com/shawarma.bn', p.paper.qrDots)).line('@shawarma.bn').align('left');
  return p.cut().bytes();
}

export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  return btoa(s);
}
