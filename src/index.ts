import { Hono } from 'hono';
import type { AppEnv } from './env';
import { adminConfigured } from './routes/auth';
import { adminRoutes } from './routes/admin';
import { publicRoutes } from './routes/public';
import { serviceRoutes } from './routes/service';

const app = new Hono<AppEnv>();

// Security headers for every worker response.
app.use('*', async (c, next) => {
  await next();
  const h = c.res.headers;
  h.set('X-Content-Type-Options', 'nosniff');
  // Order pages carry a secret token in the URL: never leak it via Referer.
  h.set('Referrer-Policy', 'no-referrer');
  h.set('X-Frame-Options', 'DENY');
  if (!h.has('Content-Security-Policy')) {
    h.set(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
  }
});

/** Readiness check: shows which settings are present, never their values. */
app.get('/health', async (c) => {
  let db = false;
  try {
    db = (await c.env.DB.prepare('SELECT COUNT(*) AS n FROM menu_items').first<{ n: number }>())!.n > 0;
  } catch {
    db = false;
  }
  const config = {
    admin_token: adminConfigured(c.env.ADMIN_TOKEN),
    bank_details: !!c.env.BANK_ACCOUNT_DETAILS,
    business_whatsapp: !!c.env.BUSINESS_WHATSAPP,
    pickup_location: !!(c.env.PICKUP_LOCATION_TEXT && c.env.PICKUP_MAPS_URL),
  };
  const ok = db && Object.values(config).every(Boolean);
  return c.json({ ok, db, config }, ok ? 200 : 503);
});

app.route('/', publicRoutes);
app.route('/', adminRoutes);
app.route('/', serviceRoutes);

app.notFound((c) => c.text('Not found', 404));
app.onError((err, c) => {
  console.error('Unhandled', err);
  return c.text('Something went wrong.', 500);
});

export default app;
