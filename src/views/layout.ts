import { html, raw } from 'hono/html';
import type { HtmlEscapedString } from 'hono/utils/html';

type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

export const CAT_LOGO = raw(`<svg class="logo" viewBox="0 0 64 64" aria-hidden="true">
  <path d="M10 26 L14 6 L26 18 Q32 16 38 18 L50 6 L54 26 Q58 34 54 44 Q46 58 32 58 Q18 58 10 44 Q6 34 10 26Z" fill="#141414"/>
  <ellipse cx="23" cy="34" rx="5" ry="6" fill="#F4A940"/><ellipse cx="41" cy="34" rx="5" ry="6" fill="#F4A940"/>
  <ellipse cx="24" cy="35" rx="1.8" ry="4" fill="#141414"/><ellipse cx="42" cy="35" rx="1.8" ry="4" fill="#141414"/>
  <path d="M29 44 L35 44 L32 47Z" fill="#C92A12"/>
</svg>`);

export function page(opts: { title: string; body: Html; scripts?: string[]; noindex?: boolean; bodyClass?: string }) {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#C92A12">
${opts.noindex ? raw('<meta name="robots" content="noindex, nofollow">') : ''}
<title>${opts.title}</title>
<link rel="stylesheet" href="/app.css?v=1">
</head>
<body class="${opts.bodyClass ?? ''}">
${opts.body}
${raw((opts.scripts ?? []).map((s) => `<script src="${s}?v=1" defer></script>`).join('\n'))}
</body>
</html>`;
}

/** Embeds data for the browser script safely (no </script> breakout). */
export function jsonData(id: string, data: unknown) {
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  return raw(`<script type="application/json" id="${id}">${json}</script>`);
}

export function formatEventDate(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Brunei',
  });
}
