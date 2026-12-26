import { html, raw } from 'hono/html';
import type { HtmlEscapedString } from 'hono/utils/html';

type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

export const CAT_LOGO = raw('<img class="logo" src="/brand/cat-wrap.png" width="454" height="374" alt="">');
export const CAT_HERO = raw('<img class="hero-cat" src="/brand/cat-wrap.png" width="454" height="374" alt="">');

const ASSET_VERSION = '7';

export function page(opts: {
  title: string;
  body: Html;
  scripts?: string[];
  /** ES modules (type="module"), e.g. the till and the printer code. */
  modules?: string[];
  noindex?: boolean;
  /** Picture chat apps show under a shared link (full URL). */
  ogImage?: string;
  bodyClass?: string;
  /** Link the web app manifest so the page can be added to the tablet's home screen. */
  manifest?: boolean;
}) {
  const v = ASSET_VERSION;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#c92c10">
${opts.noindex ? raw('<meta name="robots" content="noindex, nofollow">') : ''}
<title>${opts.title}</title>
${opts.ogImage ? html`<meta property="og:title" content="${opts.title}"><meta property="og:image" content="${opts.ogImage}">` : ''}
<link rel="icon" type="image/png" href="/brand/favicon.png">
<link rel="apple-touch-icon" href="/brand/icon-192.png">
${opts.manifest ? raw('<link rel="manifest" href="/manifest.webmanifest">') : ''}
<link rel="preload" href="/fonts/cooper-variable.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/montserrat-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/app.css?v=${v}">
</head>
<body class="${opts.bodyClass ?? ''}">
${opts.body}
${raw((opts.scripts ?? []).map((s) => `<script src="${s}?v=${v}" defer></script>`).join('\n'))}
${raw((opts.modules ?? []).map((s) => `<script type="module" src="${s}?v=${v}"></script>`).join('\n'))}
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
