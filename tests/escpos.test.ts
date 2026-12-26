import { describe, expect, it } from 'vitest';
import { buildReceipt, buildSlip, buildTestPage, EscPos, money, PAPER, packBits, qrRaster, rasterFromRgba, toAscii, toBase64, twoCol, wrapText } from '../public/escpos.js';

const latin1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('');

const receipt = (over: Record<string, unknown> = {}) => ({
  order_id: 1,
  order_no: 'WR-20261220-014',
  walk_in: false,
  heading: 'Online preorder',
  when_label: 'Sun, 20 Dec 2026 - 2:00 PM - 3:00 PM',
  customer_name: 'Siti “Cat Lover” Nur’ain',
  phone: '+673 812 3456',
  collector: '',
  lines: [
    { qty: 2, name: 'Meaty Shawarma', detail: 'Extra Spicy, Extra Meat', comment: 'no onions please 🙏', total_cents: 1400 },
    { qty: 1, name: 'Party Set', detail: '5 Classic + 5 Meaty', comment: '', total_cents: 5000 },
  ],
  total_cents: 6400,
  payment_label: 'PAID - transfer',
  paid: true,
  cash_tendered_cents: null,
  change_cents: null,
  bags: 2,
  pickup_code: '4821',
  status: 'PLACED',
  note: 'Collecting at 2:15',
  url: 'https://wrapped.example/o/AbCdEfGhIjKlMnOpQrStUvWx',
  instagram: 'shawarma.bn',
  created_label: 'Sat 19 Dec, 9:12 pm',
  ...over,
});

describe('ESC/POS text helpers', () => {
  it('turns smart quotes, accents and emoji into printable ASCII', () => {
    expect(toAscii('Café “hi” – ok… 2×🌯')).toBe('Cafe "hi" - ok... 2x');
    expect(toAscii('  keep  spacing ')).toBe('  keep  spacing ');
    expect(toAscii('a\nb')).toBe('a b');
  });
  it('money is integer-cent based', () => {
    expect(money(650)).toBe('B$6.50');
    expect(money(-50)).toBe('-B$0.50');
  });
  it('wraps and right-aligns without exceeding the paper width', () => {
    for (const cols of [PAPER[58].cols, PAPER[80].cols]) {
      const lines = twoCol('12 x Shawarma Over Rice with a very long description indeed', 'B$120.00', cols);
      expect(lines[0].endsWith('B$120.00')).toBe(true);
      for (const l of lines) expect(l.length).toBeLessThanOrEqual(cols);
      for (const l of wrapText('Supercalifragilisticexpialidociousandthensome words here', 10)) expect(l.length).toBeLessThanOrEqual(10);
    }
  });
});

describe('ESC/POS images', () => {
  it('packs 1-bit rows MSB first, padded to whole bytes', () => {
    const img = packBits(10, 2, (x: number, y: number) => y === 0 && (x === 0 || x === 9));
    expect(img.width).toBe(16);
    expect(Array.from(img.bytes)).toEqual([0x80, 0x40, 0, 0]);
  });
  it('treats transparent pixels as paper and black as ink', () => {
    const w = 8, h = 2;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w; i++) rgba.set([0, 0, 0, 255], i * 4); // row 0 black, row 1 transparent
    const img = rasterFromRgba(rgba, w, h, { dither: false });
    expect(Array.from(img.bytes)).toEqual([0xff, 0x00]);
  });
  it('QR codes fit the paper and are square', () => {
    const q = qrRaster('https://wrapped.example/o/AbCdEfGhIjKlMnOpQrStUvWx', 192);
    expect(q.width % 8).toBe(0);
    expect(q.width).toBeLessThanOrEqual(200);
    expect(q.height).toBeGreaterThan(80);
  });
  it('sends raster images as GS v 0 bands with the right header', () => {
    const p = new EscPos(58);
    const start = p.bytes().length;
    p.image(packBits(16, 100, () => true));
    const b = p.bytes().subarray(start);
    expect(Array.from(b.subarray(0, 8))).toEqual([0x1d, 0x76, 0x30, 0, 2, 0, 96, 0]);
    expect(b.length).toBe(8 + 2 * 96 + 8 + 2 * 4);
  });
});

describe('receipt', () => {
  it('starts with init, ends with a cut, and contains the key facts in ASCII', () => {
    const bytes = buildReceipt(receipt(), { paper: 58, qr: false });
    expect(Array.from(bytes.subarray(0, 2))).toEqual([0x1b, 0x40]);
    expect(Array.from(bytes.subarray(-4))).toEqual([0x1d, 0x56, 0x42, 0x00]);
    const s = latin1(bytes);
    for (const t of ['WR-20261220-014', 'B$64.00', 'Meaty Shawarma', 'Extra Spicy', '"no onions please"', 'Bags: 2', 'PICKUP CODE', '4821', 'Siti "Cat Lover" Nur\'ain']) {
      expect(s).toContain(t);
    }
    // every text line fits 32 columns (strip command bytes first)
    const text = s.replace(/\x1b[\x40\x45\x61\x64\x74][\s\S]|\x1d[\x21\x42][\s\S]|\x1d\x56\x42\x00/g, '');
    for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(32);
    expect(/[^\x00-\x7f]/.test(text)).toBe(false);
  });

  it('counter sale: change shown, no bags, no pickup code', () => {
    const s = latin1(
      buildReceipt(
        receipt({ walk_in: true, heading: 'Counter sale', customer_name: 'Walk-in', pickup_code: null, cash_tendered_cents: 10000, change_cents: 3600, status: 'COLLECTED', payment_label: 'PAID - cash' }),
        { paper: 80 },
      ),
    );
    expect(s).toContain('Change');
    expect(s).toContain('B$36.00');
    expect(s).not.toContain('Bags:');
    expect(s).not.toContain('PICKUP CODE');
    expect(s).not.toContain('Name: Walk-in');
    expect(s).toContain('Scan for your e-receipt');
    expect(s).not.toMatch(/\x1d![\x01-\xff]/); // no stretched/double-size text on a counter receipt
  });

  it('unpaid orders never print a pickup code and are flagged in reverse print', () => {
    const s = latin1(buildReceipt(receipt({ paid: false, pickup_code: null, payment_label: 'UNPAID - transfer' }), { banner: 'NEW ONLINE ORDER', qr: false }));
    expect(s).toContain('\x1dB\x01 UNPAID - transfer ');
    expect(s).toContain('NEW ONLINE ORDER');
    expect(s).not.toContain('PICKUP CODE');
  });

  it('test page and base64 helper', () => {
    const t = buildTestPage({ paper: 80 });
    expect(latin1(t)).toContain('Printer test');
    expect(toBase64(Uint8Array.from([0x1b, 0x40, 0xff]))).toBe('G0D/');
  });
});

describe('tick lists on receipt paper', () => {
  it('fits the paper, ticks collected orders and shows who has not paid in reverse print', () => {
    const slip = {
      title: 'PICKUP - Run 3',
      sub: 'Sat, 9 Jan 2027',
      groups: [
        {
          title: '12:00 PM - 1:00 PM',
          sub: '2 orders',
          rows: [
            { head: '4919 Aina', done: true, strong: ['SAME NAME: phone ends 0001'], lines: ['1× Classic Shawarma (Sauce Banjir, Extra Spicy)', 'PAID'], alert: '' },
            { head: '1601 Farid', strong: [], lines: ['5× Meaty Shawarma'], alert: 'NOT PAID B$55.00' },
          ],
        },
      ],
    };
    for (const paper of [58, 80] as const) {
      const text = latin1(buildSlip(slip, { paper }));
      expect(text).toContain('[x] 4919 Aina');
      expect(text).toContain('[ ] 1601 Farid');
      expect(text).toContain('\x1dB\x01 NOT PAID B$55.00 \x1dB\x00');
      expect(text.endsWith('\x1dVB\x00')).toBe(true);
      const plain = text.replace(/\x1b[@]|\x1b[tEad][\s\S]|\x1d[B!][\s\S]/g, '');
      for (const line of plain.split('\n').slice(0, -1)) expect(line.length).toBeLessThanOrEqual(PAPER[paper].cols);
    }
  });
});
