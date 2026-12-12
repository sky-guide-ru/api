import crypto from 'node:crypto';
import express from 'express';
import { shell, esc } from './auth.js';
import { sameDiscord } from './discord-link.js';
import { createRateLimiter } from './lib/guard.js';
import { jsonStore, createAccountStore, normalizeUuid } from './account-store.js';
import { tx } from '@sky-guide/core/i18n/msg.js';
import { isEn } from '@sky-guide/core/i18n/lang.js';

const BASE = '/v1/account';
const SESSION = 'sb_public', FLOW = 'sb_oauth', PENDING = 'sb_verify';
const TTL = 10 * 60_000;
const cookieOf = (req, name) => String(req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(`${name}=`))?.slice(name.length + 1) || '';
const safeNext = value => typeof value === 'string' && /^\/(?!\/)/.test(value) && !/[\\\r\n]/.test(value) && !/^\/(?:v1\/account|login|logout|account)(?:[/?#]|$)/i.test(value) ? value : '/';

export function mountAccountLogin(app, { auth, env = process.env, siteUrl, resolveUuid, resolveName, getPlayer,
  store = createAccountStore(), verifiedOf = () => null, settingsFile = null, fetchFn = globalThis.fetch, clock = Date.now } = {}) {
  const saved = jsonStore(settingsFile, {});
  const config = () => ({ clientId: saved.get().clientId || env.DISCORD_CLIENT_ID || env.DISCORD_APP_ID || '', secret: saved.get().secret || env.DISCORD_CLIENT_SECRET || '' });
  const enabled = () => /^[0-9]{16,22}$/.test(config().clientId) && config().secret.length >= 16;
  const origin = req => String(siteUrl || `${req.secure ? 'https' : 'http'}://${req.get('host')}`).replace(/\/$/, '');
  const redirectUri = req => `${origin(req)}${BASE}/discord/callback`;
  const cookie = (req, name, value, age = 600) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${origin(req).startsWith('https:') ? '; Secure' : ''}`;
  const clear = (req, res, name) => res.append('Set-Cookie', cookie(req, name, '', 0));
  const flows = new Map(), pending = new Map(), players = new Map(), names = new Map();
  const writes = createRateLimiter({ max: 120, windowMs: 60_000, clock });
  const limiter = createRateLimiter({ max: 12, windowMs: TTL, clock });
  const clean = () => { for (const map of [flows, pending, players, names]) for (const [key, value] of map) if (value.expires <= clock()) map.delete(key); };
  const limited = (req, res) => {
    clean(); const wait = limiter.hit(auth.clientIp(req));
    if (!wait) return false;
    res.status(429).set('Retry-After', String(wait)).type('html').send(page('Слишком много попыток. Попробуйте позже.')); return true;
  };
  const page = (message, body = '') => shell('Войти через Discord', tx`<h1>Войти через Discord</h1><p role="alert">${esc(message)}</p>${body}<p><a href="${isEn() ? '/en/' : '/'}">← Остаться на сайте</a></p>`);
  const sameSite = (req, res, next) => {
    if (req.get('Sec-Fetch-Site') === 'cross-site' || (req.get('Origin') && req.get('Origin') !== origin(req))) return res.sendStatus(403);
    next();
  };
  const identity = req => auth.identity(req);
  const requireUser = (req, res, next) => {
    const user = identity(req);
    if (!user) return res.status(401).json({ error: 'Нужен вход' });
    req.accountUser = user; next();
  };
  const requireAdmin = (req, res, next) => requireUser(req, res, () => req.accountUser.admin ? next() : res.sendStatus(403));
  const uuidFor = async req => req.accountUser.uuid || (await cached(names, req.accountUser.name.toLowerCase(), () => resolveUuid(req.accountUser.name))).uuid;
  async function cached(map, key, load) {
    clean();
    if (map.has(key)) return map.get(key).value;
    const value = await load();
    if (value) { if (map.size >= 1000) map.delete(map.keys().next().value); map.set(key, { value, expires: clock() + 60_000 }); }
    return value;
  }
  const external = {
    enabled,
    identity(req) {
      const account = store.identity(cookieOf(req, SESSION));
      return account ? { ...account, role: 'player', profile: '', publicAccount: true } : null;
    },
    // verified — тот же Discord подтвердил ник ещё и на сервере Discord (/discord, роль Verified)
    list: () => store.list().map(a => ({ ...a, verified: !!verifiedOf(a.discordId) })),
    setRoles: (discordId, roles) => store.setRoles(discordId, roles),
    dropRole: id => store.dropRole(id),
    logout(req, res) { store.revoke(cookieOf(req, SESSION)); clear(req, res, SESSION); },
    loginLink: req => `${BASE}/discord/start?next=${encodeURIComponent(safeNext(req.query.next))}&lang=${isEn() ? 'en' : 'ru'}`,
  };
  auth.setPublicAccounts(external);

  app.get(`${BASE}/discord/start`, (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (limited(req, res)) return;
    if (!enabled()) return res.status(503).type('html').send(page('Вход через Discord пока не настроен.'));
    const nonce = crypto.randomBytes(32).toString('base64url');
    flows.set(nonce, { next: safeNext(req.query.next), lang: req.query.lang === 'en' ? 'en' : 'ru', expires: clock() + TTL });
    res.append('Set-Cookie', cookie(req, FLOW, nonce));
    const query = new URLSearchParams({ response_type: 'code', client_id: config().clientId, redirect_uri: redirectUri(req), scope: 'identify', state: nonce });
    res.redirect(303, `https://discord.com/oauth2/authorize?${query}`);
  });
  async function discord(path, form, token) {
    const response = await fetchFn(`https://discord.com/api/v10${path}`, {
      method: form ? 'POST' : 'GET', signal: AbortSignal.timeout(15_000),
      headers: form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : { Authorization: `Bearer ${token}` },
      ...(form ? { body: new URLSearchParams(form) } : {}),
    });
    if (!response.ok) throw new Error('Discord request failed');
    return response.status === 204 ? {} : response.json();
  }
  function login(req, res, account, next) {
    // Public OAuth must never inherit a password account's role or cookie, even for the same Minecraft name.
    res.append('Set-Cookie', cookie(req, 'sb_auth', '', 0));
    res.append('Set-Cookie', cookie(req, SESSION, store.session(account), 30 * 86400));
    res.append('Set-Cookie', `sb_me=${encodeURIComponent(JSON.stringify({ n: account.name, r: 'player', u: account.uuid, d: 1 }))}; Path=/; SameSite=Lax; Max-Age=${30 * 86400}${origin(req).startsWith('https:') ? '; Secure' : ''}`);
    clear(req, res, PENDING); res.redirect(303, next);
  }
  app.get(`${BASE}/discord/callback`, async (req, res) => {
    res.set('Cache-Control', 'no-store'); clean();
    const state = String(req.query.state || ''), flow = flows.get(state);
    if (!flow || cookieOf(req, FLOW) !== state) return res.status(400).type('html').send(page('Сеанс входа истёк. Начните вход заново.'));
    req.sbLang = flow.lang;
    flows.delete(state); clear(req, res, FLOW);
    if (limited(req, res)) return;
    if (req.query.error) return res.status(400).type('html').send(page('Вход через Discord отменён.'));
    let token;
    try {
      const c = config();
      const result = await discord('/oauth2/token', { client_id: c.clientId, client_secret: c.secret, grant_type: 'authorization_code', code: String(req.query.code || ''), redirect_uri: redirectUri(req) });
      token = result.access_token;
      if (!token) throw new Error('No token');
      const user = await discord('/users/@me', null, token);
      if (!/^[0-9]{16,22}$/.test(user.id) || typeof user.username !== 'string') throw new Error('Invalid user');
      const existing = store.byDiscord(user.id);
      if (existing) {
        const current = resolveName ? await cached(names, `uuid:${existing.uuid}`, () => resolveName(existing.uuid)).catch(() => null) : null;
        const account = store.bind(user, { uuid: existing.uuid, name: current?.name || existing.name });
        return login(req, res, account, flow.next);
      }
      const nonce = crypto.randomBytes(32).toString('base64url');
      pending.set(nonce, { user: { id: user.id, username: user.username, discriminator: user.discriminator }, next: flow.next, lang: flow.lang, expires: clock() + TTL });
      res.append('Set-Cookie', cookie(req, PENDING, nonce));
      res.redirect(303, `${BASE}/discord/verify?lang=${flow.lang}`);
    } catch { res.status(502).type('html').send(page('Не удалось войти через Discord. Повторите попытку.')); }
    finally {
      if (token) {
        const c = config();
        await discord('/oauth2/token/revoke', { client_id: c.clientId, client_secret: c.secret, token }).catch(() => {});
      }
    }
  });
  const verification = (req, message = '') => {
    const nonce = cookieOf(req, PENDING), p = pending.get(nonce);
    if (p) req.sbLang = p.lang;
    if (!p || p.expires <= clock()) return page('Сеанс входа истёк. Начните вход заново.');
    return page(message, tx`<h2>Подтвердить ник Minecraft</h2><p>Ваш аккаунт Discord: <b>${esc(p.user.username)}</b></p>
      <form method="post" action="${BASE}/discord/verify?lang=${p.lang}"><input type="hidden" name="nonce" value="${esc(nonce)}">
      <label for="nick">Ник Minecraft</label><input id="nick" name="nick" required maxlength="16" pattern="[A-Za-z0-9_]{1,16}" autocomplete="username">
      <button type="submit">Подтвердить и войти</button></form>
      <p>В игре откройте My Profile → Social Media → Discord и укажите свой Discord username. Затем повторите проверку.</p>
      <p>Используйте username Discord, а не отображаемое имя.</p>`);
  };
  app.get(`${BASE}/discord/verify`, (req, res) => { clean(); res.set('Cache-Control', 'no-store').type('html').send(verification(req)); });
  app.post(`${BASE}/discord/verify`, sameSite, express.urlencoded({ extended: false, limit: '2kb' }), async (req, res) => {
    res.set('Cache-Control', 'no-store'); if (limited(req, res)) return;
    const nonce = cookieOf(req, PENDING), p = pending.get(nonce);
    if (!p || p.expires <= clock() || req.body.nonce !== nonce) return res.status(400).type('html').send(page('Сеанс входа истёк. Начните вход заново.'));
    const nick = String(req.body.nick || '').trim();
    if (!/^[A-Za-z0-9_]{1,16}$/.test(nick)) return res.status(400).type('html').send(verification(req, 'Игрок не найден. Проверьте ник Minecraft.'));
    try {
      const mc = await cached(names, nick.toLowerCase(), () => resolveUuid(nick));
      if (!mc?.uuid) return res.status(400).type('html').send(verification(req, 'Игрок не найден. Проверьте ник Minecraft.'));
      const result = await cached(players, normalizeUuid(mc.uuid), () => getPlayer(mc.uuid));
      if (!result?.player) return res.status(503).type('html').send(verification(req, 'Не удалось проверить профиль Hypixel. Попробуйте позже.'));
      if (!sameDiscord(result.player.socialMedia?.links?.DISCORD, p.user)) return res.status(409).type('html').send(verification(req, 'Discord в Hypixel не совпадает с вашим аккаунтом.'));
      const account = store.bind(p.user, mc);
      if (!account) return res.status(409).type('html').send(verification(req, 'Ник уже связан с другим аккаунтом Discord.'));
      pending.delete(nonce); login(req, res, account, p.next);
    } catch { res.status(503).type('html').send(verification(req, 'Не удалось проверить профиль Hypixel. Попробуйте позже.')); }
  });

  app.use(`${BASE}/preferences`, (req, res, next) => { res.sbNoTranslate = true; next(); });
  app.get(`${BASE}/preferences`, requireUser, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { res.json(store.read(await uuidFor(req))); } catch { res.status(503).json({ error: 'Не удалось загрузить сохранённые отметки.' }); }
  });
  app.put(`${BASE}/preferences`, sameSite, requireUser, express.json({ limit: '1500kb', type: 'application/json' }), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!req.is('application/json')) return res.sendStatus(415);
    const wait = writes.hit(req.accountUser.uuid || req.accountUser.name);
    if (wait) return res.status(429).set('Retry-After', String(wait)).json({ error: 'Слишком много попыток. Попробуйте позже.' });
    try {
      const uuid = await uuidFor(req), doc = store.write(uuid, req.body || {});
      res.status(doc ? 200 : 409).json(doc || store.read(uuid));
    } catch { res.status(400).json({ error: 'Размер данных превышает лимит.' }); }
  });
  app.get(`${BASE}/discord/settings`, requireAdmin, (req, res) => res.set('Cache-Control', 'no-store').json({ clientId: config().clientId, secretSet: !!config().secret, redirectUri: redirectUri(req) }));
  app.put(`${BASE}/discord/settings`, sameSite, requireAdmin, express.json({ limit: '4kb' }), (req, res) => {
    const clientId = String(req.body?.clientId || '').trim(), secret = String(req.body?.secret || '').trim() || config().secret;
    if (!/^[0-9]{16,22}$/.test(clientId) || secret.length < 16 || secret.length > 256) return res.status(400).json({ error: 'Неверные настройки входа через Discord.' });
    try { saved.set({ clientId, secret }); res.json({ ok: true }); } catch { res.status(500).json({ error: 'Не удалось сохранить настройки входа.' }); }
  });
  app.use(BASE, (error, req, res, next) => {
    if (error.status >= 400 && error.status < 500) return res.status(error.status).json({ error: 'Неверные настройки входа через Discord.' });
    next(error);
  });
  return { store, external };
}
