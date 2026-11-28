import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import express from 'express';

const cookieName = 'golfboyz_session';
const sessionMs = 7 * 24 * 60 * 60 * 1000;
const loginWindowMs = 60 * 1000;
const maxAttempts = 10;

function digest(value) {
  return createHash('sha256').update(value).digest();
}

function loginPage(error = '') {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>GolfBoyz sign in</title>
<style>
body{font:16px system-ui,sans-serif;background:#fbfcfa;color:#17241c;max-width:24rem;margin:12vh auto;padding:0 1rem}
label,input,button{display:block}input,button{box-sizing:border-box;width:100%;font:inherit;padding:.75rem;border-radius:6px}
input{border:1px solid #727e75;margin:.4rem 0 1rem}button{background:#205b3e;color:white;border:0;cursor:pointer}
p{color:#9b2727}
</style>
<main>
  <h1>GolfBoyz</h1>
  ${error ? `<p role="alert">${error}</p>` : ''}
  <form action="/login" method="post">
    <label for="password">Shared password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
    <button type="submit">Sign in</button>
  </form>
</main>
</html>`;
}

export function installAccessGate(app, {
  password = process.env.GOLFBOYZ_ACCESS_PASSWORD,
  hosted = process.env.RENDER === 'true' || process.env.NODE_ENV === 'production',
} = {}) {
  if (!password?.trim()) {
    if (hosted) {
      app.use((_req, res) => res.status(503).send('GolfBoyz access is not configured.'));
    }
    return;
  }

  const passwordDigest = digest(password);
  const signingKey = randomBytes(32);
  const attempts = new Map();
  const sign = expiry => createHmac('sha256', signingKey).update(expiry).digest('hex');
  const cookieOptions = { httpOnly: true, secure: hosted, sameSite: 'lax', path: '/' };

  if (hosted) app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  app.get('/login', (_req, res) => res.send(loginPage()));
  app.post('/login', express.urlencoded({ extended: false, limit: '1kb' }), (req, res) => {
    const now = Date.now();
    for (const [ip, attempt] of attempts) {
      if (attempt.until <= now) attempts.delete(ip);
    }
    const attempt = attempts.get(req.ip);
    if (attempt?.count >= maxAttempts) {
      return res.set('Retry-After', String(Math.ceil((attempt.until - now) / 1000)))
        .status(429).send(loginPage('Too many attempts. Try again in a minute.'));
    }
    const candidate = req.body?.password;
    if (typeof candidate !== 'string' || !timingSafeEqual(digest(candidate), passwordDigest)) {
      attempts.set(req.ip, { count: (attempt?.count ?? 0) + 1, until: attempt?.until ?? now + loginWindowMs });
      return res.status(401).send(loginPage('That password did not match.'));
    }
    attempts.delete(req.ip);
    const expiry = String(now + sessionMs);
    res.cookie(cookieName, `${expiry}.${sign(expiry)}`, { ...cookieOptions, maxAge: sessionMs });
    return res.redirect(303, '/');
  });

  app.use((req, res, next) => {
    const cookie = req.headers.cookie?.match(/(?:^|;\s*)golfboyz_session=(\d+)\.([0-9a-f]{64})(?:;|$)/);
    if (cookie && Number(cookie[1]) > Date.now()
      && timingSafeEqual(Buffer.from(cookie[2], 'hex'), Buffer.from(sign(cookie[1]), 'hex'))) {
      return next();
    }
    if (req.path.startsWith('/api/') || req.path.startsWith('/data/')) {
      return res.status(401).json({ error: 'Sign in to GolfBoyz first.' });
    }
    return res.redirect('/login');
  });

  app.post('/logout', (_req, res) => {
    res.clearCookie(cookieName, cookieOptions).redirect(303, '/login');
  });
}
