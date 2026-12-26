import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AppEnv } from '../env';

export const ADMIN_COOKIE = 'wrapped_admin';
const SESSION_MSG = 'wrapped-admin-session-v1';

async function hmacHex(key: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time comparison via HMAC of both sides (lengths may differ). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const key = 'wrapped-compare';
  const [x, y] = await Promise.all([hmacHex(key, a), hmacHex(key, b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

/** Session cookie value derived from ADMIN_TOKEN; rotating the token logs everyone out. */
export function sessionValue(adminToken: string): Promise<string> {
  return hmacHex(adminToken, SESSION_MSG);
}

export function adminConfigured(token: string | undefined): token is string {
  return typeof token === 'string' && token.length >= 12;
}

export async function isAdmin(c: Parameters<MiddlewareHandler<AppEnv>>[0]): Promise<boolean> {
  const token = c.env.ADMIN_TOKEN;
  if (!adminConfigured(token)) return false; // fail closed
  const auth = c.req.header('authorization');
  if (auth?.startsWith('Bearer ')) return safeEqual(auth.slice(7), token);
  const cookie = getCookie(c, ADMIN_COOKIE);
  if (!cookie) return false;
  return safeEqual(cookie, await sessionValue(token));
}

/**
 * Guards /admin/* and /api/admin/*. Browser writes must also send
 * X-Requested-With (a cross-site form cannot), on top of SameSite=Strict cookies.
 */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const ok = await isAdmin(c);
  const isApi = c.req.path.startsWith('/api/');
  if (!ok) {
    if (isApi) return c.json({ error: 'UNAUTHORIZED', message: 'Please log in.' }, 401);
    return c.redirect('/admin/login', 302);
  }
  const method = c.req.method;
  if (method !== 'GET' && method !== 'HEAD' && !c.req.header('authorization')) {
    if (c.req.header('x-requested-with') !== 'wrapped-admin') {
      return c.json({ error: 'CSRF', message: 'Missing request header.' }, 403);
    }
  }
  c.header('Cache-Control', 'no-store');
  c.header('X-Robots-Tag', 'noindex');
  await next();
};

/** The name typed on this device, for the order history. A label, not a login: everyone shares one password. */
export function staffName(c: { req: { header: (name: string) => string | undefined } }): string | null {
  const v = c.req.header('x-staff-name');
  if (!v) return null;
  try {
    return decodeURIComponent(v).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 30) || null;
  } catch {
    return null;
  }
}
