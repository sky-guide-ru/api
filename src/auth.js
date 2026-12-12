// Вход на сайт: ник Minecraft + пароль ОТ ЭТОГО САЙТА (аккаунты — server/users.js).
//
// Нет ни одного пароля (нет SITE_PASSWORD и аккаунтов с паролем) → сайт открыт только на этом ПК,
//   запросы через туннель/прокси блокируются (чтобы случайно не открыть профиль и ключи всему миру).
// Пароли есть → все страницы и /api требуют входа. С самого ПК (localhost без прокси) пускает
//   как владельца без пароля, если AUTH_LOCAL не равен 0.
//
// Открытый просмотр (PUBLIC_VIEW, по умолчанию включён; PUBLIC_VIEW=0 — выключить): гость без входа
//   вводит ник и смотрит любой профиль, как на SkyCrypt. Гостю можно только читать (GET) и обновить профиль;
//   советчик (/api/live), отметки, /account и всё, что тратит деньги или меняет данные, — только после входа.
//
// Владелец (PLAYER) — администратор: на /account создаёт аккаунты друзьям и выдаёт им пароли.
// Каждый друг после входа видит СВОЙ профиль как «свой сайт».
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { createRoleStore, PERMS, COLORS, SECTIONS, OWNER_ONLY, permSummary, SERVER_VIEW } from './roles.js';

import { createUserStore, generatePassword, MIN_PASSWORD, validNick, fixNick, cleanPastedPassword } from './users.js';
import { isEn } from '@sky-guide/core/i18n/lang.js';
import { tx } from '@sky-guide/core/i18n/msg.js';
import { DEFAULT_KEY_PER_MIN, DEFAULT_HYPIXEL_CAP } from './v1/keys.js';

const COOKIE = 'sb_auth';
const ME_COOKIE = 'sb_me';   // кто вошёл — для интерфейса (не секрет, без него вход не работает)
const DAYS = 30;
const RENEW_AFTER = 86400_000; // вход продлевается сам (не чаще раза в сутки), пока человек заходит на сайт
const MAX_FAILS = 10;        // с одного IP
const MAX_NAME_FAILS = 30;   // на один ник со всех IP (подбор с разных адресов)
const FAIL_WINDOW = 15 * 60_000;

// Свой прокси: тот же компьютер или частная сеть (Docker, домашняя сеть). TRUST_PROXY=0 — не верить никому
export function trustedPeer(addr, env = process.env) {
  if (env.TRUST_PROXY === '0') return false;
  const a = String(addr || '').replace(/^::ffff:/, '');
  return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a) || a === '::1' || /^f[cd][0-9a-f]{2}:/i.test(a);
}

function loadSecret(env, dataDir) {
  if (env.SESSION_SECRET) return crypto.createHash('sha256').update(`v2:${env.SESSION_SECRET}`).digest();
  if (dataDir) {
    const f = path.join(dataDir, 'session-secret');
    try { const b = Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'base64'); if (b.length >= 32) return b; } catch { /* создадим */ }
    const b = crypto.randomBytes(32);
    try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(f, b.toString('base64'), { mode: 0o600 }); } catch (e) { console.warn('[вход] секрет сессий не сохранён, после перезапуска придётся войти заново:', e.message); }
    return b;
  }
  return crypto.randomBytes(32);
}

/**
 * @param {Object} [env]
 * @param {{ dataDir?: string|null, users?: ReturnType<typeof createUserStore>, clock?: () => number }} [o]
 */
export function createAuth(env = process.env, o = {}) {
  let publicAccounts = null;
  let mcpGrants = null; // подключения Claude к /mcp (src/mcp/oauth.js): список и «Отозвать» на /account
  const dataDir = o.dataDir ?? null;
  const clock = o.clock || (() => Date.now());
  const apiKeys = o.apiKeys || null; // ключи /v1 для своих бота и мода (src/v1/keys.js): выдаёт владелец на /account
  const sitePassword = String(env.SITE_PASSWORD || '');
  const users = o.users || createUserStore({ file: dataDir ? path.join(dataDir, 'users.json') : null, ownerName: (env.PLAYER || 'Steve').trim(), sitePassword });
  // Роли доступа (название, цвет, права) — src/roles.js; выдача хранится в аккаунтах
  const roles = o.roles || createRoleStore({ file: dataDir ? path.join(dataDir, 'roles.json') : null });
  const localBypass = env.AUTH_LOCAL !== '0';
  const publicView = env.PUBLIC_VIEW !== '0';
  const secret = loadSecret(env, dataDir);
  // Cookie старого входа «только пароль»: пускаем владельца, пока он не сменил пароль, и тихо меняем на новую
  const legacySecret = sitePassword ? crypto.createHmac('sha256', String(env.SESSION_SECRET || 'skyblock-tracker')).update(sitePassword).digest() : null;
  const ipFails = new Map(), nameFails = new Map(); // ключ → { n, until }
  const flashes = new Map(); // одноразовые сообщения для /account (выданный пароль показываем один раз)

  const b64 = s => Buffer.from(s, 'utf8').toString('base64url');
  const unb64 = s => { try { return Buffer.from(s, 'base64url').toString('utf8'); } catch { return ''; } };
  const hmac = (key, s) => crypto.createHmac('sha256', key).update(s).digest('base64url');
  const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

  // Поколение входа: версия (растёт при смене пароля и «выйти везде») + sid аккаунта (новый у пересозданного)
  const gen = u => `${u.ver || 1}-${u.sid || ''}`;
  function makeToken(u, now = clock()) {
    const body = `${b64(u.name)}.${gen(u)}.${now + DAYS * 86400_000}`;
    return `v2.${body}.${hmac(secret, body)}`;
  }
  function userFromToken(tok, now = clock()) {
    const parts = String(tok || '').split('.');
    if (parts[0] === 'v2' && parts.length === 5) {
      const [, n, ver, exp, sig] = parts;
      if (Number(exp) < now || !eq(sig, hmac(secret, `${n}.${ver}.${exp}`))) return null;
      const u = users.get(unb64(n));
      return u && eq(gen(u), ver) ? { u, exp: Number(exp) } : null;
    }
    if (parts.length === 2 && legacySecret) {
      const [exp, sig] = parts;
      const owner = users.get(users.ownerName());
      if (!owner?.legacy || Number(exp) < now || !eq(sig, hmac(legacySecret, String(exp)))) return null;
      return { u: owner, legacy: true };
    }
    return null;
  }

  const proxied = req => !!(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers['x-real-ip']);
  // Адрес посетителя из заголовков прокси верим, только если запрос пришёл от своего прокси: туннель на этом ПК
  // (127.0.0.1) или Caddy в сети Docker (частный адрес). Иначе любой подставил бы «X-Forwarded-For: 1.2.3.4»
  // и обходил лимиты попыток входа и ников, каждый раз притворяясь новым адресом
  const clientIp = req => {
    const peer = String(req.socket?.remoteAddress || '');
    if (!trustedPeer(peer)) return peer;
    return String(req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0] || peer).trim();
  };
  const isLocal = req => !proxied(req) && /^(127\.|::1$|::ffff:127\.)/.test(req.socket.remoteAddress || '');
  const isHttps = req => req.secure || req.headers['x-forwarded-proto'] === 'https';
  function readCookie(req, name = COOKIE) {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === name) { try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; } }
    }
    return null;
  }
  const safeNext = n => (typeof n === 'string' && /^\/(?!\/)/.test(n) && !/^\/(login|logout)/.test(n) && !n.includes('\\') ? n : '/');
  const enabled = () => users.anyPassword();

  function cookieParts(req, name, value, { httpOnly = true, maxAge = DAYS * 86400 } = {}) {
    const p = [`${name}=${value}`, 'Path=/', 'SameSite=Lax', `Max-Age=${maxAge}`];
    if (httpOnly) p.push('HttpOnly');
    if (isHttps(req)) p.push('Secure');
    return p.join('; ');
  }
  // l: 1 — вход с самого ПК без пароля: в интерфейсе «Выйти» там ничего не делает, поэтому его прячем
// x — права из ролей (для меню и страниц; настоящая проверка всё равно на сервере)
const cookiePerms = u => [...roles.permsOf(u.roles)];
const meValue = (u, local = false) => encodeURIComponent(JSON.stringify({ n: u.name, r: u.role, p: u.profile || '', ...(u.role !== 'admin' && cookiePerms(u).length ? { x: cookiePerms(u) } : {}), ...(u.publicAccount ? { u: u.uuid, d: 1 } : {}), ...(local ? { l: 1 } : {}) }));
  function loginCookies(req, u) {
    return [cookieParts(req, COOKIE, makeToken(u)), cookieParts(req, ME_COOKIE, meValue(u), { httpOnly: false })];
  }
  const clearCookies = req => [cookieParts(req, COOKIE, '', { maxAge: 0 }), cookieParts(req, ME_COOKIE, '', { httpOnly: false, maxAge: 0 })];

  /** Кто делает запрос: { u, legacy?, local? } или null */
  function whoIs(req) {
    const t = userFromToken(readCookie(req));
    if (t) return t;
    const external = publicAccounts?.identity(req);
    if (external) return { u: external };
    if (isLocal(req) && (localBypass || !enabled())) return { u: users.get(users.ownerName()), local: true };
    return null;
  }
  const view = (w) => {
    // Игроку из Discord по умолчанию ролей нет; права дают только роли, которые выдал владелец («Доверенные» на /account).
    // Советчик ИИ им всё равно закрыт: лимит расходов есть только у аккаунтов сайта.
    const u = w.u, admin = u.role === 'admin', have = roles.permsOf(u.roles);
    const can = p => admin || have.has(p);
    // viewer — как раньше: смотрит только «Сервер», без советчика
    return { name: u.name, role: u.role, admin, viewer: !admin && SERVER_VIEW.some(p => have.has(p)) && !have.has('advisor.use'),
      perms: admin ? PERMS.map(p => p.id) : [...have], planEditor: can('plan.edit'), serverView: SERVER_VIEW.some(can), advisor: admin || (!u.publicAccount && have.has('advisor.use')),
      roleTags: admin ? [] : roles.list().filter(r => (u.roles || []).includes(r.id)).map(r => ({ name: r.name, color: r.color })), owner: !u.publicAccount && users.isOwner(u.name), ...(u.publicAccount ? { uuid: u.uuid, publicAccount: true } : {}), profile: u.profile || '', dailyUsd: u.dailyUsd ?? null, local: !!w.local, mustChange: !!u.mustChange && !w.local };
  };

  function tooMany(map, k, max, now) { const f = map.get(k); return f && f.n >= max && f.until > now ? f : null; }
  function fail(map, k, now) {
    const f = map.get(k);
    const cur = f && f.until > now ? f : { n: 0, until: now + FAIL_WINDOW };
    cur.n++; map.set(k, cur);
    if (map.size > 5000) for (const [kk, v] of map) if (v.until < now) map.delete(kk);
  }

  // Формы /account и /login шлются только со своего сайта: чужая страница не может нажать кнопку за тебя
  const crossSite = req => req.headers['sec-fetch-site'] === 'cross-site';

  // События аккаунтов для других модулей: 'removed' (ник), 'renamed' (старый, новый)
  const events = new EventEmitter();
  const router = express.Router();
  const form = express.urlencoded({ extended: false, limit: '8kb' });
  router.get('/healthz', (req, res) => res.type('text').send('ok'));
  // Шрифт Onest для серверных страниц (вход, /account): тот же, что на сайте, а не «какой найдётся в системе».
  // Без него браузер брал локальный Onest/Inter или системный шрифт, и у части людей кириллица (ф, Д) рисовалась чужими знаками.
  router.get('/account-fonts/:file', (req, res) => {
    const font = FONT_FILES.get(req.params.file);
    if (!font) return res.sendStatus(404);
    res.set('Cache-Control', 'public, max-age=31536000, immutable').type('font/woff2').send(font);
  });

  router.get('/login', (req, res) => {
    const w = whoIs(req);
    // С самого ПК без паролей вход не нужен: после «Выйти» не пугаем страницей «Доступ закрыт»
    if (!enabled() && !publicAccounts?.enabled()) return w?.local ? res.redirect(303, safeNext(req.query.next)) : res.status(403).type('html').send(loginPage({ blocked: true }));
    // Уже вошли (общий компьютер, закладка на /login): показываем, под кем, и даём войти под другим ником
    if (w && !w.local) return res.type('html').send(signedInPage(w.u, safeNext(req.query.next)));
    // Ошибка входа приходит сюда редиректом (POST → 303 → GET): «Назад» и «Обновить» не просят повторно отправить форму
    const name = String(req.query.name || '').trim().slice(0, 16);
    const e = String(req.query.e || '');
    // Одинаковый ответ для любого ника: по странице входа нельзя узнать, у кого на сайте есть аккаунт
    const error = e === 'bad' || e === 'nopass' ? 'Неверный ник или пароль'
      : e === 'nick' ? 'Ник пишется латиницей, как в Minecraft: буквы A–Z, цифры и _'
      : e === 'wait' ? tx`Слишком много попыток. Подожди ${Math.min(15, Math.max(1, Number(req.query.m) || 15))} мин.` : '';
    res.status(error ? (e === 'wait' ? 429 : 401) : 200).type('html').send(loginPage({ next: safeNext(req.query.next), name, error, local: !!w?.local, guest: publicView, discord: publicAccounts?.loginLink(req) }));
  });
  const loginAgain = (res, { next, name, e, m }) => {
    const q = new URLSearchParams({ e });
    if (name) q.set('name', name);
    if (next && next !== '/') q.set('next', next);
    if (m) q.set('m', String(m));
    res.redirect(303, `/login?${q}`);
  };

  router.post('/login', form, async (req, res) => {
    if (!enabled()) return res.status(403).type('html').send(loginPage({ blocked: true }));
    if (crossSite(req)) return res.status(403).type('text').send('Вход только со страницы сайта');
    const ip = clientIp(req), now = clock();
    const next = safeNext(req.body?.next);
    // Пустой ник — как раньше: только пароль владельца (старые закладки и менеджеры паролей).
    // Ник в русской раскладке («Акшутв4шл»), с @ или пробелами — понимаем как латиницу
    const name = fixNick(String(req.body?.name || '').slice(0, 40)).slice(0, 32) || users.ownerName();
    const password = String(req.body?.password || '');
    const shown = String(req.body?.name || '').trim().slice(0, 16);
    const lim = tooMany(ipFails, ip, MAX_FAILS, now) || tooMany(nameFails, name.toLowerCase(), MAX_NAME_FAILS, now);
    if (lim) {
      const min = Math.ceil((lim.until - now) / 60_000);
      return loginAgain(res, { next, name: shown, e: 'wait', m: min });
    }
    let u = validNick(name) ? await users.check(name, password) : null;
    // Временный пароль от владельца часто копируют из мессенджера с пробелом или вместе с «Пароль:»
    if (!u && validNick(name) && users.get(name)?.mustChange) {
      const clean = cleanPastedPassword(password);
      if (clean && clean !== password) u = await users.check(name, clean);
    }
    if (!u) {
      fail(ipFails, ip, now); fail(nameFails, name.toLowerCase(), now);
      return loginAgain(res, { next, name: shown, e: !validNick(name) ? 'nick' : 'bad' });
    }
    ipFails.delete(ip); nameFails.delete(name.toLowerCase());
    publicAccounts?.logout(req, res);
    users.touchLogin(u.name);
    console.log(`[вход] ${u.name} вошёл`); // адрес посетителя в журналы не пишем
    res.set('Set-Cookie', loginCookies(req, u)).redirect(303, u.mustChange ? `/account?must=1${next !== '/' ? `&next=${encodeURIComponent(next)}` : ''}` : next);
  });

  // Выход — только кнопкой (POST со своего сайта). Ссылка, картинка или закладка /logout лишь спрашивают «выйти?»
  router.get('/logout', (req, res) => {
    const w = whoIs(req);
    if (!w || w.local) return res.redirect(303, '/');
    res.set('Cache-Control', 'no-store').type('html').send(shell('Выход', tx`
      <div class="who"><img src="${head(w.u.name)}" alt=""><div><h1>Выйти из ${esc(w.u.name)}?</h1><div class="muted">На других устройствах вход останется</div></div></div>
      <form method="post" action="/logout"><button type="submit">Выйти</button></form>
      <a class="btn ghost" href="/">← Остаться на сайте</a>`));
  });
  router.post('/logout', form, (req, res) => {
    if (crossSite(req)) return res.redirect(303, '/');
    publicAccounts?.logout(req, res);
    res.append('Set-Cookie', clearCookies(req)).redirect(303, '/login');
  });

  // Что гостю можно без входа: чтение страниц и /api, кроме советчика и аккаунта; из POST — только иконки, «Обновить», отзыв и ответ на опрос
  const GUEST_POST = new Set(['/api/icons', '/api/refresh', '/api/feedback', '/api/survey/answer', '/api/progress-survey/submit']);
  function guestAllowed(req) {
    if (!publicView) return false;
    // Express сравнивает маршруты без учёта регистра (/api/Live = /api/live) — сравниваем так же
    const p = req.path.toLowerCase();
    if (p.startsWith('/account') || p.startsWith('/api/live')) return false;
    if (req.method === 'GET' || req.method === 'HEAD') return true;
    return req.method === 'POST' && GUEST_POST.has(p);
  }
  const GUEST_ME = encodeURIComponent(JSON.stringify({ g: 1 }));

  // ---------- Проверка входа для всего остального ----------
  router.use((req, res, next) => {
    const w = whoIs(req);
    if (!w && guestAllowed(req)) {
      req.sbUser = null; req.sbGuest = true;
      // Интерфейс узнаёт гостя по cookie sb_me = {g:1}: показывает поле для ника и кнопку «Войти»
      if (!req.path.startsWith('/api') && readCookie(req, ME_COOKIE) !== decodeURIComponent(GUEST_ME)) res.append('Set-Cookie', cookieParts(req, ME_COOKIE, GUEST_ME, { httpOnly: false }));
      return next();
    }
    if (!w) {
      if (!enabled()) {
        const msg = 'Доступ из сети закрыт: задай пароль (SITE_PASSWORD в .env или на странице /account с этого ПК)';
        return req.path.startsWith('/api') ? res.status(403).json({ error: msg }) : res.status(403).type('html').send(loginPage({ blocked: true }));
      }
      if (req.path.startsWith('/api')) return res.status(401).json({ error: 'Нужен вход', login: '/login' });
      return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
    }
    req.sbUser = view(w);
    if (req.sbUser.publicAccount && req.path.toLowerCase().startsWith('/account')) return res.redirect(303, '/');
    // Старая cookie владельца или устаревшая подпись интерфейса — выдаём новые без повторного входа
    const set = [];
    if (w.legacy || (w.exp && w.exp - clock() < DAYS * 86400_000 - RENEW_AFTER)) set.push(...loginCookies(req, w.u));
    else if (!req.path.startsWith('/api') && readCookie(req, ME_COOKIE) !== decodeURIComponent(meValue(w.u, w.local))) set.push(cookieParts(req, ME_COOKIE, meValue(w.u, w.local), { httpOnly: false }));
    if (set.length) res.append('Set-Cookie', set);
    // Временный пароль от владельца — сначала придумать свой
    if (req.sbUser.mustChange && !req.path.startsWith('/account')) {
      if (req.path.startsWith('/api')) return res.status(403).json({ error: 'Сначала придумай свой пароль', mustChange: true, login: '/account?must=1' });
      return res.redirect('/account?must=1');
    }
    next();
  });

  router.get('/api/me', (req, res) => {
    if (req.sbGuest) return res.json({ guest: true, name: null, admin: false, users: [] });
    const me = req.sbUser;
    // Список аккаунтов (ники друзей) — только владельцу: друзья анонимны, друг видит лишь себя
    res.json({ ...me, users: me.admin ? users.list().map(u => ({ name: u.name, profile: u.profile, role: u.role })) : [] });
  });

  // ---------- Аккаунт: смена пароля, выход; для владельца — друзья ----------
  const back = (res, msg, kind = 'ok', next = '') => {
    const id = crypto.randomBytes(9).toString('base64url');
    flashes.set(id, { msg, kind, at: clock(), next: next && next !== '/' ? next : '' });
    for (const [k, v] of flashes) if (clock() - v.at > 10 * 60_000) flashes.delete(k);
    res.redirect(303, `/account?f=${id}`);
  };
  const adminOnly = (req, res, next) => (req.sbUser?.admin ? next() : res.status(403).type('html').send(accountPage({ me: req.sbUser, flash: { kind: 'err', msg: 'Это может только владелец сайта' } })));
  const noCross = (req, res, next) => (crossSite(req) ? res.status(403).type('text').send('Запрос с чужого сайта') : next());

  router.get('/account', (req, res) => {
    const f = req.query.f && flashes.get(String(req.query.f));
    if (f) flashes.delete(String(req.query.f));
    res.set('Cache-Control', 'no-store').type('html').send(accountPage({
      me: req.sbUser, must: req.sbUser.mustChange, flash: f || null, next: f?.next || (req.query.next ? safeNext(String(req.query.next)) : ''), hasPassword: !!users.get(req.sbUser.name)?.hash,
      needConsent: !req.sbUser.owner && !users.get(req.sbUser.name)?.consentAt,
      users: req.sbUser.admin ? users.list() : null, roleList: req.sbUser.admin ? roles.list() : null, players: req.sbUser.admin ? publicAccounts?.list?.() || [] : null, keys: req.sbUser.admin && apiKeys ? apiKeys.list().map(k => ({ ...k, journal: apiKeys.journal(k.id).slice(0, 20) })) : null, claude: mcpGrants && !req.sbUser.mustChange ? mcpGrants.list(req.sbUser.admin ? null : req.sbUser.name) : null, origin: `${isHttps(req) ? 'https' : 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`,
    }));
  });

  // Смены пароля одного аккаунта идут по очереди: двойное нажатие «Сохранить» не должно выкинуть из аккаунта
  const pwQueue = new Map();
  router.post('/account/password', form, noCross, (req, res) => {
    const key = req.sbUser.name.toLowerCase();
    const run = (pwQueue.get(key) || Promise.resolve()).then(() => changePassword(req, res)).catch(e => { if (!res.headersSent) back(res, e.message, 'err'); });
    pwQueue.set(key, run);
    run.finally(() => { if (pwQueue.get(key) === run) pwQueue.delete(key); });
  });
  async function changePassword(req, res) {
    const me = req.sbUser, u = users.get(me.name);
    if (!u) return res.redirect(303, '/login');
    const { current = '', password = '', password2 = '', consent = '' } = req.body || {};
    const next = req.body?.next ? safeNext(String(req.body.next)) : '';
    // Друг даёт согласие на обработку данных (152-ФЗ, отдельный документ /consent) при первой смене пароля
    const needConsent = !me.owner && !u.consentAt;
    if (needConsent && consent !== '1') return back(res, 'Чтобы пользоваться аккаунтом, отметь согласие на обработку данных', 'err', next);
    if (password !== password2) return back(res, 'Новые пароли не совпадают', 'err', next);
    // Повтор той же формы (двойное нажатие, «Назад» и снова «Сохранить») — пароль уже такой, просто подтверждаем
    if (u.hash && !u.mustChange && u.passwordAt && clock() - u.passwordAt < 5 * 60_000 && await users.check(u.name, password)) {
      res.set('Set-Cookie', loginCookies(req, u));
      return back(res, 'Пароль сохранён. На других устройствах нужно будет войти заново.', 'ok', next);
    }
    // Временный пароль только что введён на странице входа — второй раз его не спрашиваем.
    // С самого ПК (вход без пароля) можно задать или сбросить пароль владельца, не зная старого
    const askCurrent = u.hash && !me.local && !u.mustChange;
    if (askCurrent && !(await users.check(u.name, current))) return back(res, 'Текущий пароль не подходит', 'err', next);
    if (u.hash && !me.local && (u.mustChange ? await users.check(u.name, password) : current === password)) {
      return back(res, u.mustChange ? 'Придумай новый пароль: временный от владельца не подойдёт' : 'Новый пароль должен отличаться от старого', 'err', next);
    }
    try { await users.setPassword(u.name, password); } catch (e) { return back(res, e.message, 'err', next); }
    if (needConsent) users.recordConsent(u.name);
    console.log(`[вход] ${u.name} сменил пароль`);
    res.set('Set-Cookie', loginCookies(req, users.get(u.name)));
    back(res, 'Пароль сохранён. На других устройствах нужно будет войти заново.', 'ok', next);
  }

  router.post('/account/logout-all', form, noCross, (req, res) => {
    users.bumpVersion(req.sbUser.name);
    res.set('Set-Cookie', clearCookies(req)).redirect(303, '/login');
  });

  // Профиль друга с опечаткой («Papya») раньше молча подменялся основным: сверяем со списком его профилей
  let profileLookup = null; // (ник) → Promise<string[]> — названия профилей SkyBlock игрока; подключает server/index.js
  async function checkProfile(u) {
    if (!u?.profile || !profileLookup) return { u, note: '' };
    const names = await Promise.race([profileLookup(u.name).catch(() => null), new Promise(r => setTimeout(() => r(null), 6000))]);
    if (!Array.isArray(names) || !names.length) return { u, note: '' }; // Hypixel не ответил — не мешаем сохранить
    const hit = names.find(n => n.toLowerCase() === u.profile.toLowerCase());
    if (hit) return { u: hit !== u.profile ? users.update(u.name, { profile: hit }) : u, note: '' };
    return { u, note: tx`У ${u.name} нет профиля «${u.profile}», поэтому сайт покажет основной. Его профили: ${names.join(', ')}.` };
  }

  router.post('/account/users', form, noCross, adminOnly, async (req, res) => {
    try {
      const { u, note } = await checkProfile(users.add({ name: req.body?.name, profile: req.body?.profile, roles: roles.known(req.body?.roles) }));
      back(res, tx`Аккаунт ${u.name} создан. Нажми «Выдать пароль» и отправь пароль другу.${note ? ` ⚠️ ${note}` : ''}`, note ? 'warn' : 'ok');
    } catch (e) { back(res, e.message, 'err'); }
  });
  router.post('/account/users/reset', form, noCross, adminOnly, async (req, res) => {
    const name = String(req.body?.name || '');
    if (users.isOwner(name)) return back(res, 'Свой пароль меняй в блоке «Мой пароль»', 'err');
    try {
      const pw = generatePassword();
      const u = await users.setPassword(name, pw, { mustChange: true });
      console.log(`[вход] владелец выдал новый пароль для ${u.name}`);
      back(res, { password: pw, name: u.name }, 'password');
    } catch (e) { back(res, e.message, 'err'); }
  });
  router.post('/account/users/update', form, noCross, adminOnly, async (req, res) => {
    try {
      let name = String(req.body?.name || '');
      const old = name;
      // Опечатка в нике друга: исправляем, не удаляя аккаунт (пароль тот же, войти нужно заново)
      if (req.body?.newName && String(req.body.newName).trim() !== name) { name = users.rename(name, req.body.newName).name; if (name !== old) events.emit('renamed', old, name); }
      const { u, note } = await checkProfile(users.update(name, { profile: req.body?.profile, dailyUsd: req.body?.dailyUsd, ...(req.body?.rolesForm ? { roles: roles.known(req.body?.roles) } : {}) }));
      const renamed = old !== u.name ? tx`Ник исправлен: ${old} → ${u.name}. Другу нужно войти заново с новым ником (пароль тот же). ` : '';
      back(res, note ? tx`${renamed}Сохранено, но проверь профиль. ${note}` : renamed ? renamed.trim() : tx`Сохранено: ${u.name}`, note ? 'warn' : 'ok');
    } catch (e) { back(res, e.message, 'err'); }
  });
  router.post('/account/users/delete', form, noCross, adminOnly, (req, res) => {
    try {
      const name = String(req.body?.name || '');
      users.remove(name);
      events.emit('removed', name); // вместе с аккаунтом стираем историю его чата с советчиком
      back(res, tx`Аккаунт ${name} удалён вместе с историей его чата с советчиком`);
    } catch (e) { back(res, e.message, 'err'); }
  });

  // Роли доступа: создать, изменить, удалить; выдать игроку из Discord — только владелец
  const permsFrom = b => [].concat(b?.perms ?? []);
  router.post('/account/roles', form, noCross, adminOnly, (req, res) => {
    try { const r = roles.create({ name: req.body?.name, color: req.body?.color, perms: permsFrom(req.body) }); back(res, tx`Роль «${r.name}» создана. Выдай её людям в списке выше.`); }
    catch (e) { back(res, e.message, 'err'); }
  });
  router.post('/account/roles/update', form, noCross, adminOnly, (req, res) => {
    try { const r = roles.update(String(req.body?.id || ''), { name: req.body?.name, color: req.body?.color, perms: permsFrom(req.body) }); back(res, tx`Роль «${r.name}» сохранена`); }
    catch (e) { back(res, e.message, 'err'); }
  });
  router.post('/account/roles/delete', form, noCross, adminOnly, (req, res) => {
    try {
      const r = roles.remove(String(req.body?.id || ''));
      users.dropRole(r.id); publicAccounts?.dropRole?.(r.id);
      back(res, tx`Роль «${r.name}» удалена и снята со всех`);
    } catch (e) { back(res, e.message, 'err'); }
  });
  router.post('/account/players/roles', form, noCross, adminOnly, (req, res) => {
    const a = publicAccounts?.setRoles?.(String(req.body?.id || ''), roles.known(req.body?.roles));
    back(res, a ? tx`Роли игрока ${a.name} сохранены` : 'Такого игрока нет', a ? 'ok' : 'err');
  });

  // Ключи API (/v1): выдать (ключ показывается один раз) и отозвать — только владелец
  router.post('/account/api-keys', form, noCross, adminOnly, (req, res) => {
    if (!apiKeys) return back(res, 'Ключи API на этом сервере выключены', 'err');
    try {
      // Данные игроков — только своим клиентам (свой бот, свой мод): галочка по умолчанию снята
      const k = apiKeys.create({ name: req.body?.name, who: req.body?.who, perMin: req.body?.perMin, perDay: req.body?.perDay, hypixelCap: req.body?.hypixelCap, players: req.body?.players === '1' });
      console.log(`[ключи API] владелец выдал ключ ${k.id} «${k.name}»${k.players ? ' с данными игроков' : ''}`);
      back(res, { key: k.key, name: k.name, perMin: k.perMin }, 'apikey');
    } catch (e) { back(res, e.message, 'err'); }
  });
  router.post('/account/api-keys/players', form, noCross, adminOnly, (req, res) => {
    if (!apiKeys) return back(res, 'Ключи API на этом сервере выключены', 'err');
    try {
      const k = apiKeys.setPlayers(req.body?.id, req.body?.on === '1');
      console.log(`[ключи API] владелец ${k.players ? 'открыл' : 'закрыл'} ключу ${k.id} данные игроков`);
      back(res, k.players ? tx`Ключу «${k.name}» открыты данные игроков` : tx`Ключу «${k.name}» закрыты данные игроков`);
    } catch (e) { back(res, e.message, 'err'); }
  });
  router.post('/account/api-keys/limit', form, noCross, adminOnly, (req, res) => {
    if (!apiKeys) return back(res, 'Ключи API на этом сервере выключены', 'err');
    try {
      const k = apiKeys.setLimit(req.body?.id, req.body?.perMin, { perDay: req.body?.perDay ?? null, hypixelCap: req.body?.hypixelCap ?? null });
      back(res, tx`Ключ «${k.name}»: ${k.perMin} в минуту, ${k.perDay ?? '∞'} в сутки, в Hypixel до ${k.hypixelCap} за сутки`);
    } catch (e) { back(res, e.message, 'err'); }
  });
  router.post('/account/api-keys/pause', form, noCross, adminOnly, (req, res) => {
    if (!apiKeys) return back(res, 'Ключи API на этом сервере выключены', 'err');
    try {
      const k = apiKeys.setPaused(req.body?.id, req.body?.on === '1');
      console.log(`[ключи API] владелец ${k.paused ? 'поставил на паузу' : 'включил'} ключ ${k.id}`);
      back(res, k.paused ? tx`Ключ «${k.name}» на паузе: запросы с ним не проходят, пока не включишь` : tx`Ключ «${k.name}» снова работает`);
    } catch (e) { back(res, e.message, 'err'); }
  });
  router.post('/account/api-keys/revoke', form, noCross, adminOnly, (req, res) => {
    if (!apiKeys) return back(res, 'Ключи API на этом сервере выключены', 'err');
    try {
      const k = apiKeys.revoke(req.body?.id);
      console.log(`[ключи API] владелец отозвал ключ ${k.id}`);
      back(res, tx`Ключ «${k.name}» отозван: запросы с ним больше не проходят`);
    } catch (e) { back(res, e.message, 'err'); }
  });

  // Коннектор Claude: отозвать подключение — Claude сразу теряет доступ (токены стёрты)
  router.post('/account/claude/revoke', form, noCross, (req, res) => {
    if (!mcpGrants) return back(res, 'Коннектор Claude на этом сервере выключен', 'err');
    try {
      const g = mcpGrants.revoke(req.body?.id, req.sbUser.admin ? null : req.sbUser.name); // своё — каждый, любое — владелец
      console.log(`[mcp] владелец отозвал подключение ${g.id}`);
      back(res, tx`Подключение «${g.name}» отозвано: Claude больше не читает сайт через него`);
    } catch (e) { back(res, e.message, 'err'); }
  });

  return {
    router, users, events,
    setPublicAccounts(provider) { publicAccounts = provider; },
    setMcp(grants) { mcpGrants = grants; },
    /** Права подключения Claude на момент запроса: снимок аккаунта из согласия → { admin, players } или null, если аккаунта больше нет */
    claudeRights(who) {
      if (!who?.name) return null;
      if (who.publicAccount) {
        const a = publicAccounts?.list?.().find(x => String(x.name || '').toLowerCase() === String(who.name).toLowerCase());
        return a ? { admin: false, players: roles.permsOf(a.roles).has('claude.players') } : null;
      }
      const u = users.get(who.name);
      if (!u) return null;
      if (u.role === 'admin') return { admin: true, players: true };
      return { admin: false, players: roles.permsOf(u.roles).has('claude.players') };
    },
    identity: req => { const w = whoIs(req); return w ? view(w) : null; },
    /** Откуда брать названия профилей игрока для проверки на /account */
    setProfileLookup(fn) { profileLookup = fn; },
    get enabled() { return enabled(); },
    publicView, clientIp,
    /** Запрос от владельца сайта (вошёл или открыл с самого ПК) — для служебных подсказок на открытых страницах */
    isOwnerRequest: req => { const w = whoIs(req); return !!w && !w.u.publicAccount && users.isOwner(w.u.name); },
    /** Только для владельца/админа: middleware для опасных /api-маршрутов */
    requireAdmin: (req, res, next) => (!req.sbGuest && (!req.sbUser || req.sbUser.admin) ? next() : res.status(403).json({ error: 'Это может только владелец сайта' })),
    /** Владелец или человек с любым из прав (роль на /account). Гостю — никогда */
    requirePerm: (...ps) => (req, res, next) => (!req.sbGuest && (!req.sbUser || req.sbUser.admin || ps.some(p => req.sbUser.perms?.includes(p))) ? next() : res.status(403).json({ error: 'Это действие открыто только владельцу сайта и тем, кому он выдал право' })),
    /** Есть ли у запроса право (владелец — всё; гость — ничего) */
    can: (req, p) => !req.sbGuest && (!req.sbUser || !!req.sbUser.admin || !!req.sbUser.perms?.includes(p)),
    /** Владелец или друг с ролью «просмотр сервера»: только чтение страницы «Сервер» */
    requireServerView: (req, res, next) => (!req.sbGuest && (!req.sbUser || req.sbUser.serverView) ? next() : res.status(403).json({ error: 'Эта страница открыта только владельцу сайта и тем, кому он выдал роль' })),
    /** Владелец или человек с правом «Редактор „Что делать“» (роль на странице /account) */
    requirePlanEditor: (req, res, next) => (!req.sbGuest && (!req.sbUser || req.sbUser.planEditor) ? next() : res.status(403).json({ error: 'Редактор открыт только владельцу сайта и тем, кому он выдал роль' })),
    roles,
    /** Советчик (ИИ) — не для роли «просмотр сервера» */
    noViewer: (req, res, next) => (req.sbUser && !req.sbUser.advisor ? res.status(403).json({ error: 'Советчик недоступен для этого аккаунта' }) : next()),
    /** Только для вошедших (гостю — 401 с адресом входа) */
    requireUser: (req, res, next) => (req.sbGuest ? res.status(401).json({ error: 'Нужен вход', login: '/login' }) : next()),
    _test: { makeToken, userFromToken, isLocal },
  };
}

// ---------- Страницы ----------
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const head = id => `/api/head/${encodeURIComponent(id || 'MHF_Steve')}?size=64`;

// Onest из @fontsource: кириллица и латиница, начертания 400–700 (как на сайте, web/src/styles.css)
const FONT_DIR = path.dirname(createRequire(import.meta.url).resolve('@fontsource/onest/files/onest-latin-400-normal.woff2'));
const FONT_RANGES = { cyrillic: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116', latin: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD' };
const FONT_FILES = new Map(); // имя → содержимое: 8 файлов по ~20 КБ читаются один раз при запуске
const FONT_FACES = Object.entries(FONT_RANGES).flatMap(([sub, range]) => [400, 500, 600, 700].map(w => {
  const file = `onest-${sub}-${w}-normal.woff2`; FONT_FILES.set(file, fs.readFileSync(path.join(FONT_DIR, file)));
  return `@font-face{font-family:'Onest';font-style:normal;font-weight:${w};font-display:swap;src:url(/account-fonts/${file}) format('woff2');unicode-range:${range}}`;
})).join('');

const CSS = FONT_FACES + `
  :root{--bg:#0a0a0a;--card:#141414;--card2:#1a1a1a;--card-b:#262626;--line2:#363636;--text:#ededed;--text2:#c8c8c8;--muted:#8f8f8f;--accent:#62d14b;--accent-d:#3fa437;--on-accent:#0a1a07;--gold:#ffd25a;--link:#f2cf6e;--red:#ff7d6b;color-scheme:dark}
  *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:'Onest','Inter',system-ui,-apple-system,"Segoe UI",sans-serif;font-size:14px;
  background:var(--bg);color:var(--text);padding:24px 0}
  .card{width:min(94vw,420px);padding:24px 22px;border-radius:16px;background:var(--card);border:1px solid var(--card-b);box-shadow:0 10px 30px rgba(0,0,0,.25)}
  .wide{width:min(96vw,1240px);background:transparent;border:0;box-shadow:none;padding:6px 0}
  body:has(.wide){align-content:start;place-items:start center}
  .cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:28px;align-items:start}.cols>div>h2:first-child{margin-top:20px}.cols>*{align-self:start}
  @media(min-width:981px){.cols{grid-template-rows:auto 1fr}.cols>:nth-child(1){grid-column:1;grid-row:1/span 2}.cols>:nth-child(2){grid-column:2;grid-row:1}.cols>:nth-child(3){grid-column:2;grid-row:2}}
  @media(max-width:980px){.cols{grid-template-columns:1fr}}
  @media(max-width:560px){.actions{flex-direction:column;align-items:stretch}.actions>*,.actions form{width:100%}.actions button{width:100%}.actions .end{margin-left:0}}
  h1{margin:0 0 4px;font-size:20px;color:var(--gold)}
  h2{margin:28px 0 10px;font-size:15px;color:var(--text);letter-spacing:.2px}
  p{margin:0 0 16px;color:var(--muted);line-height:1.5}code{color:var(--gold);background:rgba(255,255,255,.07);padding:1px 6px;border-radius:6px;font-size:12px}
  label{display:block;font-size:12px;color:var(--muted);margin:12px 0 6px;font-weight:600}
  input,select{width:100%;padding:10px 12px;font:inherit;font-size:14px;border-radius:10px;border:1px solid var(--line2);background:#0e0e0e;color:var(--text);outline:none}
  input:focus,select:focus{border-color:#8f8f8f}
  input[type=color]{padding:2px;height:38px;width:60px;cursor:pointer}
  button,.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;text-align:center;text-decoration:none;width:100%;margin-top:14px;padding:8px 16px;font:inherit;font-size:14px;font-weight:600;line-height:1.25;border:0;border-radius:10px;cursor:pointer;color:#fff;background:linear-gradient(135deg,var(--accent),var(--accent-d));transition:transform .15s,box-shadow .2s,background-color .15s}
  button:hover,.btn:hover{transform:translateY(-1px);box-shadow:0 6px 20px rgba(214,214,214,.45)}button:active,.btn:active{transform:scale(.98);box-shadow:none}
  .ghost{background:rgba(255,255,255,.06);color:#fff;border:1px solid var(--card-b)}.ghost:hover{background:rgba(255,255,255,.1);box-shadow:none}
  .danger{background:transparent;color:var(--red);border:1px solid #5a2f2a}.danger:hover{background:rgba(255,125,107,.08);box-shadow:none}
  .err{margin-top:10px;color:var(--red);font-size:14px}
  .note{margin-top:14px;padding:10px 12px;border-radius:10px;background:var(--card2);border:1px solid var(--card-b);color:var(--text2);font-size:13px;line-height:1.45}
  .note b{color:var(--gold)}
  .who{display:flex;align-items:center;gap:12px;margin-bottom:10px}
  .who img{width:44px;height:44px;border-radius:8px;image-rendering:pixelated;background:#0e0e0e}
  .flash{padding:12px 14px;border-radius:10px;margin:0 0 14px;font-size:14px;line-height:1.45}
  .flash.ok{background:rgba(98,209,75,.1);border:1px solid rgba(98,209,75,.4);color:#c5f2bb}.flash.err{background:rgba(255,125,107,.1);border:1px solid rgba(255,125,107,.4);color:#ffc7bf}
  .flash.warn,.flash.password{background:rgba(255,210,90,.08);border:1px solid rgba(255,210,90,.35);color:#ffe7a8}
  .pw{font:600 22px ui-monospace,Menlo,Consolas,monospace;letter-spacing:1px;color:#fff;background:#0e0e0e;border-radius:8px;padding:10px 12px;margin:8px 0;user-select:all;display:block}
  .users{display:grid;gap:8px}
  .u{display:grid;grid-template-columns:44px 1fr;gap:12px;padding:14px;border-radius:12px;background:var(--card2);border:1px solid var(--card-b)}
  .u img{width:44px;height:44px;border-radius:8px;image-rendering:pixelated}
  .u .row{display:flex;flex-wrap:wrap;gap:8px;align-items:end}
  .u .row>*{flex:1 1 140px}.u .row button{flex:0 0 auto;width:auto;padding:10px 14px;margin-top:0}
  .u label{margin:6px 0 4px}.u input{padding:9px 10px;font-size:14px}
  details.p{border-radius:12px;background:var(--card2);border:1px solid var(--card-b)}
  details.p[open]{border-color:var(--line2)}
  details.p>summary{display:grid;grid-template-columns:40px 1fr auto;gap:12px;align-items:center;padding:10px 12px;cursor:pointer;list-style:none;border-radius:12px}
  details.p>summary::-webkit-details-marker{display:none}
  details.p>summary:hover{background:rgba(255,255,255,.04)}
  details.p>summary>img,details.p>summary>.dot{width:36px;height:36px;border-radius:8px;image-rendering:pixelated;background:#0e0e0e}
  details.p>summary>.dot{display:grid;place-items:center;border:1px solid var(--line2);font-size:16px;color:var(--c)}
  details.p>.in{padding:2px 14px 14px;border-top:1px solid var(--card-b)}
  .pills{display:flex;flex-wrap:wrap;gap:6px;margin-top:4px}
  .pill{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;padding:2px 9px;border-radius:99px;background:rgba(255,255,255,.05);border:1px solid var(--line2);color:var(--text)}
  .pill:before{content:'';width:9px;height:9px;border-radius:50%;background:var(--c,#9aa0a6)}
  .opts{display:grid;gap:8px;margin-top:8px}
  label.opt{display:flex;gap:12px;align-items:flex-start;margin:0;padding:10px 12px;border:1px solid var(--card-b);border-radius:10px;background:var(--card);cursor:pointer;font-size:14px;color:var(--text);font-weight:600}
  label.opt:hover{border-color:var(--line2)}label.opt input{width:auto;margin-top:3px;flex:none;accent-color:var(--accent)}
  label.opt small{display:block;color:var(--muted);font-size:12px;font-weight:400;margin-top:2px}
  .psec-list{display:grid;gap:6px;margin-top:6px}
  .psec{border:1px solid var(--card-b);border-radius:10px;background:var(--card)}
  .psec>summary,.psum{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;cursor:pointer;list-style:none;font-size:14px}
  .psec>summary::-webkit-details-marker{display:none}.psec>summary b::before{content:'▸';display:inline-block;width:14px;color:var(--muted);transition:transform .15s}.psec[open]>summary b::before{transform:rotate(90deg)}
  .pcount{font-size:12px;color:var(--muted);white-space:nowrap}.pcount.on{color:var(--accent)}
  .prows{border-top:1px solid var(--card-b);padding:4px 0}
  .prow{display:flex;gap:10px;align-items:flex-start;margin:0;padding:7px 12px 7px 26px;cursor:pointer;font-size:13.5px;color:var(--text);font-weight:600}
  .prow:hover{background:rgba(255,255,255,.025)}.prow input{width:17px;height:17px;margin:2px 0 0;flex:none;accent-color:var(--accent)}
  .prow small{display:block;color:var(--muted);font-size:12px;font-weight:400;margin-top:1px;line-height:1.35}
  .prow.lock{cursor:default;opacity:.75}.prow.lock:hover{background:none}.plock{width:17px;flex:none;text-align:center;font-size:12px;margin-top:1px}
  .prow.lock b{font-weight:500}.prow.lock small{color:var(--gold)}
  .owner-all .psum{cursor:default}.owner-all .prow.lock{opacity:.8}
  .chip{display:inline-block;font-size:11px;padding:2px 8px;border-radius:99px;margin-left:6px;background:rgba(255,255,255,.07);color:var(--text2)}
  .chip.ok{background:rgba(98,209,75,.15);color:#b7efab}.chip.wait{background:rgba(255,210,90,.14);color:var(--gold)}.chip.admin{background:rgba(255,210,90,.18);color:var(--gold)}
  .muted{color:var(--muted);font-size:12px}
  .links{display:flex;gap:10px;flex-wrap:wrap}.links>*{flex:1 1 160px}
  .actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:14px}.actions>*,.actions form{flex:0 0 auto;margin:0}.actions button{width:auto;margin-top:0;min-height:36px}.actions .end{margin-left:auto}
  label.check{display:flex;gap:10px;align-items:flex-start;line-height:1.45;margin-top:14px}label.check input{width:auto;margin-top:3px;flex:none}
  a{color:var(--link)}.legal{margin-top:16px;font-size:12px;color:var(--muted);text-align:center}.legal a{color:var(--muted)}
  form.inline{display:inline}
  .panel{padding:2px 16px 16px;border:1px solid var(--card-b);border-radius:12px;background:var(--card2)}.panel h2{margin-top:14px}
  @media(max-width:560px){.card{padding:18px 14px}details.p>summary{grid-template-columns:36px 1fr}details.p>summary>.muted{display:none}}
`;

// Кнопка формы нажимается один раз: двойной клик не отправляет форму дважды
const ONCE = `document.addEventListener('change',e=>{const t=e.target;if(!t.matches('.psec-list input'))return;const f=t.closest('.psec-list');if(t.checked&&t.dataset.needs){const b=f.querySelector('input[value="'+t.dataset.needs+'"]');if(b)b.checked=true}if(!t.checked)f.querySelectorAll('input[data-needs="'+t.value+'"]').forEach(x=>{x.checked=false});f.querySelectorAll('.psec').forEach(d=>{const all=d.querySelectorAll('input').length,n=d.querySelectorAll('input:checked').length,c=d.querySelector('.pcount');if(c&&all){c.textContent=n?n+' из '+all:'нет прав';c.classList.toggle('on',!!n)}})});document.addEventListener('submit',e=>{const b=e.target.querySelector('button[type=submit]');if(e.defaultPrevented||!b)return;if(b.dataset.sent){e.preventDefault();return}b.dataset.sent=1;setTimeout(()=>{b.style.opacity='.6'},0);setTimeout(()=>{delete b.dataset.sent;b.style.opacity=''},8000)});`;

export function shell(title, body, { wide = false, script = '' } = {}) {
  return tx`<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} · SkyBlock Трекер</title><style>${CSS}</style></head>
<body><main class="card${wide ? ' wide' : ''}">${body}<div class="legal"><a href="${isEn() ? '/en' : ''}/privacy">Конфиденциальность</a> · <a href="${isEn() ? '/en' : ''}/terms">Условия</a> · <a href="${isEn() ? '/en' : ''}/legal">Правовая информация</a></div></main><script>${ONCE}${script}</script></body></html>`;
}

// Подсказка по-русски вместо «Введите данные в указанном формате»: что не так с ником и как правильно
const LOGIN_SCRIPT = `const n=document.getElementById('name'),a=document.getElementById('av'),f=n.form;let t;
const nx=f.querySelector('[name=next]');if(location.hash.length>1&&!nx.value.includes('#'))nx.value+=location.hash;
const why=v=>{v=v.trim();if(!v)return'Впиши ник из Minecraft';if(v.includes('@'))return'Нужен ник из игры, а не почта';
if(/[А-Яа-яЁё]/.test(v))return'Ник пишется латиницей, как в игре (например, Steve)';if(/\\s/.test(v))return'В нике не бывает пробелов';
if(v.length>16)return'Ник не длиннее 16 символов';if(/[^A-Za-z0-9_]/.test(v))return'В нике только латинские буквы, цифры и _';return''};
n.addEventListener('input',()=>{n.setCustomValidity('');clearTimeout(t);t=setTimeout(()=>{const v=n.value.trim();if(/^[A-Za-z0-9_]{3,16}$/.test(v))a.src='/api/head/'+v+'?size=64'},400)});
n.addEventListener('invalid',()=>n.setCustomValidity(why(n.value)));
f.addEventListener('submit',()=>{n.value=n.value.trim();const b=f.querySelector('button[type=submit]');setTimeout(()=>{b.disabled=true;b.textContent='Вхожу…'},0)});
addEventListener('pageshow',()=>{const b=f.querySelector('button[type=submit]');b.disabled=false;b.textContent='Войти'});`;

function loginPage({ next = '/', error = '', blocked = false, name = '', local = false, guest = false, discord = '' }) {
  if (blocked) {
    return shell('Доступ закрыт', `<h1>Доступ закрыт</h1><p>Сайт открыт из интернета, но ни одного пароля ещё нет.<br>Открой <code>http://localhost:3000/account</code> на самом ПК и задай пароль владельца (или впиши <code>SITE_PASSWORD=...</code> в <code>.env</code> и перезапусти сервер).</p>`);
  }
  return shell('Вход', tx`
    <div class="who"><img id="av" src="${head(name || 'MHF_Steve')}" alt=""><div><h1>SkyBlock Трекер</h1><div class="muted">Вход на сайт</div></div></div>
    ${discord ? tx`<p><a class="btn" href="${esc(discord)}">Войти через Discord</a></p><p>После входа отметки из этого браузера перенесутся в аккаунт.</p><h2>Вход по паролю</h2>` : ''}
    <form method="post" action="/login">
      <input type="hidden" name="next" value="${esc(next)}">
      <label for="name">Ник в Minecraft</label>
      <input id="name" name="name" value="${esc(name)}" placeholder="например, Steve" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="20" title="Ник латиницей, как в игре: буквы, цифры и _, до 16 символов" required ${name ? '' : 'autofocus'}>
      <label for="password">Пароль</label>
      <input id="password" type="password" name="password" placeholder="Пароль" autocomplete="current-password" required ${name ? 'autofocus' : ''}>
      ${error ? `<div class="err">${esc(error)}</div>` : ''}
      <button type="submit">Войти</button>
    </form>
    ${local ? tx`<div class="note">На этом ПК сайт открывается и без пароля. <a href="${esc(next)}" style="color:#ffd27a">Вернуться на сайт →</a></div>` : ''}
    <div class="note">🔒 Пароль от Minecraft или Microsoft здесь не нужен — не вводи его на сторонних сайтах.</div>
    ${guest ? `<a class="btn ghost" href="/">← На сайт без входа</a>` : ''}`,
  { script: LOGIN_SCRIPT });
}

function signedInPage(u, next = '/') {
  return shell('Ты уже вошёл', tx`
    <div class="who"><img src="${head(u.name)}" alt=""><div><h1>Ты уже вошёл</h1><div class="muted">как <b>${esc(u.name)}</b></div></div></div>
    <p>Если это не ты (например, за этим компьютером сидел друг), выйди и войди под своим ником.</p>
    <div class="links"><a class="btn" href="${esc(next)}">Продолжить как ${esc(u.name)}</a>
      <form method="post" action="/logout"><button type="submit" class="ghost">Войти под другим ником</button></form></div>`);
}

const when = ts => (ts ? new Date(ts).toLocaleString('ru-RU', { timeZone: process.env.LIVE_TZ || 'Europe/Moscow', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'ни разу');

function accountPage({ me, must = false, flash = null, users = null, roleList = [], players = [], keys = null, claude = null, hasPassword = true, origin = '', next = '', needConsent = false }) {
  let fl = '';
  if (flash?.kind === 'password') {
    fl = tx`<div class="flash password">Новый пароль для <b>${esc(flash.msg.name)}</b> (показывается один раз):
      <span class="pw">${esc(flash.msg.password)}</span>
      Отправь другу: сайт <b>${esc(origin)}</b>, ник <b>${esc(flash.msg.name)}</b> и этот пароль. При первом входе сайт попросит придумать свой.
      <button type="button" class="ghost" onclick="navigator.clipboard.writeText(${esc(JSON.stringify(tx`Сайт: ${origin}\nНик: ${flash.msg.name}\nПароль: ${flash.msg.password}\n(это пароль только для сайта, не от Minecraft; после входа придумай свой)`))}).then(()=>this.textContent='Скопировано ✓')">Скопировать для друга</button></div>`;
  } else if (flash?.kind === 'apikey') {
    fl = tx`<div class="flash password">Ключ API «${esc(flash.msg.name)}» (показывается один раз, ${flash.msg.perMin} запросов в минуту):
      <span class="pw" style="font-size:15px;word-break:break-all">${esc(flash.msg.key)}</span>
      Ключ передаётся в заголовке <code>X-API-Key</code>. Храни его в настройках бота или мода, не в открытом коде.
      <button type="button" class="ghost" onclick="navigator.clipboard.writeText(${esc(JSON.stringify(flash.msg.key))}).then(()=>this.textContent='Скопировано ✓')">Скопировать ключ</button></div>`;
  } else if (flash) fl = `<div class="flash ${flash.kind === 'err' ? 'err' : flash.kind === 'warn' ? 'warn' : 'ok'}">${esc(flash.msg)}</div>`;

  const pwForm = tx`
    <h2>${must ? 'Придумай свой пароль' : hasPassword ? 'Мой пароль' : 'Задать пароль'}</h2>
    ${must ? `<p>Ты вошёл по временному паролю от владельца сайта. Придумай свой — его будешь знать только ты.</p>` : ''}
    <form method="post" action="/account/password">${next ? `<input type="hidden" name="next" value="${esc(next)}">` : ''}
      ${hasPassword && !me.local && !must ? `<label>Текущий пароль</label><input type="password" name="current" autocomplete="current-password" required>` : ''}
      <label>Новый пароль (от ${MIN_PASSWORD} символов)</label><input type="password" name="password" autocomplete="new-password" minlength="${MIN_PASSWORD}" required>
      <label>Ещё раз</label><input type="password" name="password2" autocomplete="new-password" minlength="${MIN_PASSWORD}" required>
      ${needConsent ? tx`<label class="check"><input type="checkbox" name="consent" value="1" required><span>Даю <a href="${isEn() ? '/en' : ''}/consent" target="_blank">согласие на обработку персональных данных</a> (ник, профиль, хеш пароля, история чата советчика) на условиях <a href="${isEn() ? '/en' : ''}/privacy" target="_blank">политики конфиденциальности</a>. Если мне нет 14 лет — с разрешения родителя.</span></label>` : ''}
      <button type="submit">Сохранить пароль</button>
    </form>
    <div class="note">Это пароль только для этого сайта. <b>Не используй</b> пароль от Minecraft/Microsoft.</div>`;

  roleList = roleList || []; players = players || [];
  const roleById = new Map(roleList.map(r => [r.id, r]));
  const pill = r => `<span class="pill" style="--c:${esc(r.color)}">${esc(r.name)}</span>`;
  const rolePills = ids => ((ids || []).map(id => roleById.get(id)).filter(Boolean).map(pill).join('') || '<span class="muted">без ролей: обычные возможности игрока</span>');
  const roleBoxes = (ids, name = 'roles') => `<div class="opts">${roleList.map(r => `<label class="opt"><input type="checkbox" name="${name}" value="${esc(r.id)}"${(ids || []).includes(r.id) ? ' checked' : ''}><span>${pill(r)}<small>${r.perms.length ? esc(permSummary(r.perms).join(' · ')) : 'Без особых прав'}</small></span></label>`).join('')}</div>`;
  // Права роли — по разделам, каждое на одно действие. Раздел с выданными правами открыт; внизу раздела — что только у владельца
  const permBoxes = ids => { const has = new Set(ids || []); return `<div class="psec-list">${SECTIONS.map(sec => { const n = sec.perms.filter(p => has.has(p.id)).length; return tx`<details class="psec"${n ? ' open' : ''}><summary><b>${esc(sec.title)}</b><span class="pcount${n ? ' on' : ''}">${n ? `${n} из ${sec.perms.length}` : 'нет прав'}</span></summary>
    <div class="prows">${sec.perms.map(p => `<label class="prow"><input type="checkbox" name="perms" value="${p.id}"${has.has(p.id) ? ' checked' : ''}${p.needs ? ` data-needs="${p.needs}"` : ''}><span><b>${esc(p.title)}</b><small>${esc(p.desc)}</small></span></label>`).join('')}
    ${(sec.owner || []).map(o => `<div class="prow lock"><span class="plock">🔒</span><span><b>${esc(o)}</b><small>только владелец</small></span></div>`).join('')}</div></details>`; }).join('')}
    <div class="psec owner-all"><div class="psum"><b>Только владелец</b><span class="pcount">ни одной ролью</span></div><div class="prows">${OWNER_ONLY.map(o => `<div class="prow lock"><span class="plock">🔒</span><span><b>${esc(o)}</b></span></div>`).join('')}</div></div></div>`; };

  // Discord-вход того, у кого уже есть аккаунт сайта (тот же ник Minecraft), — не отдельный человек: показываем внутри его карточки
  const linkKey = n => String(n || '').toLowerCase();
  const siteNames = new Set((users || []).map(u => linkKey(u.name)));
  const linkedOf = u => players.filter(a => linkKey(a.name) === linkKey(u.name));
  const discordOnly = players.filter(a => !siteNames.has(linkKey(a.name)));
  const discordWhen = a => tx`впервые: ${a.firstAt ? when(a.firstAt) : 'до 13 дек'} · последний вход: ${when(a.lastAt)}`;
  // Выдал роль игроку из Discord — он уже «Доверенный», отдельный блок над остальными
  const trusted = discordOnly.filter(a => (a.roles || []).length), plain = discordOnly.filter(a => !(a.roles || []).length);
  const discordCard = a => tx`
      <details class="p"><summary><img src="${head(a.name)}" alt="">
        <div><b>${esc(a.name)}</b><div class="muted" style="margin-top:2px">Discord: ${esc(a.username)}${a.verified ? ' · подтверждён на сервере Discord' : ''}</div><div class="pills">${rolePills(a.roles)}</div></div>
        <span class="muted">${when(a.lastAt)}</span></summary>
        <div class="in"><p class="muted" style="margin:12px 0 0">Вход на сайт через Discord · ${discordWhen(a)}</p>
          <form method="post" action="/account/players/roles"><input type="hidden" name="id" value="${esc(a.discordId)}">
          <label>Роли</label>${roleBoxes(a.roles)}<div class="actions"><button type="submit">Сохранить</button></div></form></div></details>`;
  const list = users ? tx`
    <div><h2>Аккаунты сайта</h2>
    <p>Свои люди с ником и паролем сайта: друг входит с паролем, который ты ему выдашь. Права дают роли: у человека их может быть несколько, права складываются.</p>
    <div class="users">${users.map((u, i) => tx`
      <details class="p"><summary><img src="${head(u.name)}" alt="">
        <div><b>${esc(u.name)}</b>${u.owner ? '' : u.hasPassword ? (u.mustChange ? '<span class="chip wait">ещё не сменил временный пароль</span>' : '') : '<span class="chip wait">ждёт пароль</span>'}${linkedOf(u).length ? '<span class="chip">+ вход через Discord</span>' : ''}
          <div class="pills">${u.owner ? '<span class="pill" style="--c:#ffd25a">Владелец</span>' : rolePills(u.roles)}</div></div>
        <span class="muted">вход: ${when(u.lastLoginAt)}</span></summary>
        <div class="in">${linkedOf(u).map(a => tx`<p class="muted" style="margin:12px 0 0">Тот же человек входит и через Discord: <b>${esc(a.username)}</b> · ${discordWhen(a)}${a.verified ? ' · подтверждён на сервере Discord' : ''}. ${u.owner ? 'Это не отдельный аккаунт, а второй способ входа.' : 'При входе через Discord действуют роли ниже, в блоке «Роли при входе через Discord».'}</p>`).join('')}${u.owner ? '<p style="margin:12px 0 0">Владелец может всё. Свой пароль меняется в блоке «Мой пароль» ниже.</p>' : tx`
          <form method="post" action="/account/users/update" id="uf${i}">
            <input type="hidden" name="name" value="${esc(u.name)}"><input type="hidden" name="rolesForm" value="1">
            <label>Роли</label>${roleBoxes(u.roles)}
            <div class="row" style="margin-top:6px">
              <div><label>Ник (если ошибся)</label><input name="newName" value="${esc(u.name)}" maxlength="20" autocapitalize="off" spellcheck="false"></div>
              <div><label>Профиль SkyBlock (пусто — тот, где играет)</label><input name="profile" value="${esc(u.profile)}" maxlength="40" placeholder="Pomegranate"></div>
              <div><label>Лимит ИИ-советчика, $/день</label><input name="dailyUsd" value="${u.dailyUsd ?? ''}" inputmode="decimal" placeholder="по умолчанию"></div>
            </div>
          </form>
          <div class="actions">
            <button type="submit" form="uf${i}">Сохранить</button>
            <form method="post" action="/account/users/reset"><input type="hidden" name="name" value="${esc(u.name)}"><button type="submit" class="ghost">${u.hasPassword ? 'Выдать новый пароль' : 'Выдать пароль'}</button></form>
            <form method="post" action="/account/users/delete" class="end" onsubmit="return confirm('Удалить аккаунт ${esc(u.name)}? Друг больше не сможет войти, история его чата с советчиком сотрётся.')"><input type="hidden" name="name" value="${esc(u.name)}"><button type="submit" class="danger">Удалить</button></form>
          </div>${linkedOf(u).map(a => tx`
          <form method="post" action="/account/players/roles" style="margin-top:10px"><input type="hidden" name="id" value="${esc(a.discordId)}">
            <label>Роли при входе через Discord</label>${roleBoxes(a.roles)}<div class="actions"><button type="submit" class="ghost">Сохранить</button></div></form>`).join('')}`}
        </div></details>`).join('')}
    </div>
    <details class="p" style="margin-top:8px"><summary><span class="dot" style="--c:#62d14b">+</span><div><b>Добавить друга</b><div class="muted">Аккаунт с ником и паролем сайта</div></div><span></span></summary>
      <div class="in"><form method="post" action="/account/users">
        <div class="row" style="display:flex;gap:8px;flex-wrap:wrap"><div style="flex:1 1 160px"><label>Ник в Minecraft</label><input name="name" required maxlength="16" pattern="[A-Za-z0-9_]{1,16}" placeholder="Ник"></div>
        <div style="flex:1 1 160px"><label>Профиль (необязательно)</label><input name="profile" maxlength="40" placeholder="тот, где играет"></div></div>
        <label>Роли</label>${roleBoxes(['friend'])}
        <div class="actions"><button type="submit">Создать</button></div>
      </form></div></details>

    <h2>Доверенные</h2>
    <p>Игроки из Discord, которым ты выдал роль. Не друзья с паролем сайта: входят через Discord, а права у них ровно те, что дают их роли. Снимешь все роли — человек вернётся в «Игроки через Discord».</p>
    ${trusted.length ? tx`<div class="users">${trusted.map(discordCard).join('')}</div>` : '<p class="muted">Пока никого. Выдай роль игроку из списка ниже — он переместится сюда.</p>'}

    <h2>Игроки через Discord</h2>
    <p>Посетители сайта, которые вошли кнопкой «Войти через Discord» и подтвердили ник в Hypixel. По умолчанию у них ничего нет, кроме своего профиля. Появляются здесь после первого входа на сайт; одна только проверка в канале Discord сюда не добавляет.</p>
    ${plain.length ? tx`<details class="p"${plain.length <= 5 ? ' open' : ''}><summary><span class="dot" style="--c:#5865f2">●</span><div><b>Всего: ${plain.length}</b><div class="muted">Ник Minecraft, имя в Discord, когда входил</div></div><span></span></summary>
      <div class="in"><div class="users">${plain.map(discordCard).join('')}
      </div></div></details>` : '<p class="muted">Пока никто не входил через Discord.</p>'}</div>

    <div><h2>Роли</h2>
    <p>Роль — название, цвет и набор прав, как на сервере Discord. Каждое право — одно действие в разделе: человек видит только те плитки, пункты меню и кнопки, на которые есть право. Секреты (ключ Hypixel, ключи API, токены, аккаунты и роли) не выдаются никакой ролью.</p>
    <div class="users">${roleList.map((r, i) => tx`
      <details class="p"><summary><span class="dot" style="--c:${esc(r.color)}">●</span>
        <div>${pill(r)}${r.builtin ? '<span class="chip">готовая</span>' : ''}<div class="muted" style="margin-top:4px">${r.perms.length ? esc(permSummary(r.perms).join(' · ')) : 'Без особых прав'}</div></div>
        <span class="muted">${users.filter(u => (u.roles || []).includes(r.id)).length + players.filter(a => (a.roles || []).includes(r.id)).length} чел.</span></summary>
        <div class="in"><form method="post" action="/account/roles/update" id="rf${i}"><input type="hidden" name="id" value="${esc(r.id)}">
          <div class="row" style="display:flex;gap:8px;align-items:end;flex-wrap:wrap"><div style="flex:1 1 200px"><label>Название</label><input name="name" value="${esc(r.name)}" maxlength="30" required></div><div><label>Цвет</label><input type="color" name="color" value="${esc(r.color)}"></div></div>
          <label>Права</label>${permBoxes(r.perms)}</form>
          <div class="actions"><button type="submit" form="rf${i}">Сохранить</button>
          ${r.builtin ? '' : tx`<form method="post" action="/account/roles/delete" class="end" onsubmit="return confirm('Удалить роль ${esc(r.name)}? Она пропадёт у всех, кому выдана.')"><input type="hidden" name="id" value="${esc(r.id)}"><button type="submit" class="danger">Удалить роль</button></form>`}</div>
        </div></details>`).join('')}
    </div>
    <details class="p" style="margin-top:8px"><summary><span class="dot" style="--c:#62d14b">+</span><div><b>Новая роль</b></div><span></span></summary>
      <div class="in"><form method="post" action="/account/roles">
        <div class="row" style="display:flex;gap:8px;align-items:end;flex-wrap:wrap"><div style="flex:1 1 200px"><label>Название</label><input name="name" maxlength="30" required placeholder="Например, Модератор"></div><div><label>Цвет</label><input type="color" name="color" value="${COLORS[2]}"></div></div>
        <label>Права</label>${permBoxes([])}
        <div class="actions"><button type="submit">Создать роль</button></div></form></div></details></div>` : '';

  // Ключи API: по ключу на человека или бота. Права — галочки, лимиты в минуту и в сутки, счётчик за сутки и 7 дней, журнал, пауза, отзыв
  const people = [...new Set([...(users || []).map(u => u.name), ...(players || []).map(a => a.name).filter(Boolean)])];
  const keyState = k => (k.revokedAt ? ['#8f8f8f', '<span class="chip wait">отозван</span>'] : k.paused ? ['#ffd25a', '<span class="chip wait">на паузе</span>'] : ['#62d14b', '<span class="chip ok">работает</span>']);
  const dayRow = d => tx`<tr><td>${esc(d.day.slice(5).split('-').reverse().join('.'))}</td><td>${d.req}</td><td>${d.hypixel}</td></tr>`;
  const keyList = keys ? tx`
    <div><h2>Ключи API</h2>
    <p>Ключ — по одному на человека или бота: свой лимит, свои права, свой счётчик. Открывает <a href="/api/docs/">API /v1</a> и коннектор Claude. «Общие данные» (справочник, вики, гайды, рынок, события) есть у каждого ключа. «Данные игроков» — разборы профилей, которые сайт собирает через твой ключ Hypixel: ставь только своим и доверенным. Правила Hypixel запрещают раздавать их API сторонним разработчикам, поэтому каждый такой ключ — под твою ответственность. Если ключ за сутки заставит сайт сходить в Hypixel больше своего лимита, данные игроков ему закроются сами и придёт тревога. Хранится только хеш: потерянный ключ можно лишь отозвать и выдать новый. Условия — <a href="/api-terms">API и правила</a>.</p>
    ${keys.length ? `<div class="users">${keys.map(k => tx`
      <details class="p"><summary><span class="dot" style="--c:${keyState(k)[0]}">⚿</span>
        <div><b>${esc(k.name)}</b>${keyState(k)[1]}${k.players ? '<span class="chip ok">данные игроков</span>' : ''}${k.autoCut ? '<span class="chip wait">закрыто автоматически</span>' : ''}<div class="muted" style="margin-top:2px">${k.who ? tx`${esc(k.who)} · ` : ''}sg_${esc(k.id)}_…</div></div>
        <span class="muted">${k.today.req} сегодня</span></summary>
        <div class="in">
          <p class="muted" style="margin:12px 0 0">Сегодня: ${k.today.req} запросов${k.perDay != null ? tx` из ${k.perDay}` : ''}, в Hypixel — ${k.today.hypixel} из ${k.hypixelCap} · ${k.perMin} в минуту · выдан ${when(k.createdAt)} · последний запрос: ${when(k.lastUsedAt)} · всего: ${k.uses}</p>
          ${k.autoCut ? tx`<p class="muted" style="color:var(--gold)">Данные игроков закрыты автоматически ${when(k.autoCut.at)}: ${k.autoCut.n} походов в Hypixel за сутки при лимите ${k.autoCut.cap}.</p>` : ''}
          ${k.days?.length ? tx`<table class="muted" style="font-size:13px;margin-top:8px;border-collapse:collapse"><tr><th style="text-align:left;padding-right:14px">День</th><th style="text-align:left;padding-right:14px">Запросов</th><th style="text-align:left">В Hypixel</th></tr>${k.days.map(dayRow).join('')}</table>` : ''}
          ${k.journal?.length ? tx`<details style="margin-top:8px"><summary class="muted">Журнал: последние ${k.journal.length} запросов</summary><div class="muted" style="font-size:13px;margin-top:6px">${k.journal.map(j => tx`${esc(when(j.at))} · ${j.status} · ${esc(j.path)} · ${j.ms} мс`).join('<br>')}</div></details>` : ''}
          ${k.revokedAt ? '' : tx`<form method="post" action="/account/api-keys/limit" style="margin-top:8px"><input type="hidden" name="id" value="${esc(k.id)}">
            <div class="row" style="display:flex;gap:8px;flex-wrap:wrap;align-items:end"><div style="flex:1 1 110px"><label>В минуту</label><input name="perMin" inputmode="numeric" value="${k.perMin}"></div>
            <div style="flex:1 1 110px"><label>В сутки</label><input name="perDay" inputmode="numeric" value="${k.perDay ?? ''}" placeholder="без лимита"></div>
            <div style="flex:1 1 130px"><label>В Hypixel за сутки</label><input name="hypixelCap" inputmode="numeric" value="${k.hypixelCap}"></div>
            <div><button type="submit" class="ghost">Сохранить лимиты</button></div></div></form>
          <div class="actions">
            <form method="post" action="/account/api-keys/players" class="inline"><input type="hidden" name="id" value="${esc(k.id)}"><input type="hidden" name="on" value="${k.players ? '0' : '1'}"><button type="submit" class="ghost">${k.players ? 'Закрыть данные игроков' : 'Открыть данные игроков'}</button></form>
            <form method="post" action="/account/api-keys/pause" class="inline"><input type="hidden" name="id" value="${esc(k.id)}"><input type="hidden" name="on" value="${k.paused ? '0' : '1'}"><button type="submit" class="ghost">${k.paused ? 'Включить' : 'Пауза'}</button></form>
            <form method="post" action="/account/api-keys/revoke" class="inline" onsubmit="return confirm('Отозвать ключ ${esc(k.name)}? Клиент с ним сразу и навсегда перестанет получать данные.')"><input type="hidden" name="id" value="${esc(k.id)}"><button type="submit" class="danger">Отозвать</button></form></div>`}
        </div></details>`).join('')}</div>` : ''}
    <details class="p" style="margin-top:8px"><summary><span class="dot" style="--c:#62d14b">+</span><div><b>Выдать ключ</b></div><span></span></summary>
      <div class="in"><form method="post" action="/account/api-keys">
        <div class="row" style="display:flex;gap:8px;flex-wrap:wrap"><div style="flex:2 1 200px"><label>Название ключа</label><input name="name" required maxlength="40" placeholder="Бот Discord, бот Telegram или мод"></div>
        <div style="flex:2 1 160px"><label>Кому (ник или имя)</label><input name="who" maxlength="40" list="kwho" placeholder="необязательно"><datalist id="kwho">${people.map(n => `<option value="${esc(n)}">`).join('')}</datalist></div></div>
        <div class="row" style="display:flex;gap:8px;flex-wrap:wrap"><div style="flex:1 1 110px"><label>В минуту</label><input name="perMin" inputmode="numeric" placeholder="${DEFAULT_KEY_PER_MIN}"></div>
        <div style="flex:1 1 110px"><label>В сутки</label><input name="perDay" inputmode="numeric" placeholder="без лимита"></div>
        <div style="flex:1 1 130px"><label>В Hypixel за сутки</label><input name="hypixelCap" inputmode="numeric" placeholder="${DEFAULT_HYPIXEL_CAP}"></div></div>
        <label>Права</label>
        <label class="opt"><input type="checkbox" checked disabled><span>Общие данные<small>Справочник, вики, гайды, рынок, события — у каждого ключа</small></span></label>
        <label class="opt" style="margin-top:8px"><input type="checkbox" name="players" value="1"><span>Данные игроков<small>Профили по нику через твой ключ Hypixel. Только своим и доверенным</small></span></label>
        <div class="actions"><button type="submit">Выдать ключ</button></div></form></div></details></div>` : '';

  const live = (claude || []).filter(g => !g.revokedAt);
  const claudeList = claude ? tx`
    <div><h2>Подключения Claude</h2>
    <p>Коннектор Sky Guide даёт Claude читать справочник, вики, гайды и рынок прямо с сайта${me.admin ? ', а владельцу и ролям с правом «Claude: профили игроков» — ещё и профили игроков' : ''}. Адрес для Claude: <code>${esc(origin)}/mcp</code> (Customize → Connectors → Add custom connector). Claude откроет этот сайт, останется нажать «Разрешить».</p>
    ${live.length ? `<div class="users">${live.map(g => tx`
      <details class="p"><summary><span class="dot" style="--c:#f1c75b">✦</span>
        <div><b>${esc(g.name)}</b><span class="chip ok">работает</span><div class="muted" style="margin-top:2px">${me.admin && g.by ? `${esc(g.by)} · ` : ''}подключено ${when(g.createdAt)}</div></div>
        <span class="muted">${g.uses} запр.</span></summary>
        <div class="in"><p class="muted" style="margin:12px 0 0">последний запрос: ${when(g.lastUsedAt)}</p>
          <div class="actions"><form method="post" action="/account/claude/revoke" class="inline" onsubmit="return confirm('Отозвать подключение ${esc(g.name)}? Claude сразу перестанет читать сайт через него.')"><input type="hidden" name="id" value="${esc(g.id)}"><button type="submit" class="danger">Отозвать</button></form></div>
        </div></details>`).join('')}</div>` : '<p class="muted">Подключений пока нет.</p>'}</div>` : '';

  return shell(must ? 'Новый пароль' : 'Аккаунт', `
    <div class="who"><img src="${head(me.name)}" alt=""><div><h1>${esc(me.name)}</h1><div class="muted">${me.admin ? 'владелец сайта' : me.roleTags?.length ? esc(me.roleTags.map(r => r.name).join(', ')) : 'друг'}${me.local ? ' · вход с этого ПК без пароля' : ''}</div></div></div>
    ${fl}
    ${must ? pwForm : users ? '' : `<div class="panel">${pwForm}</div>`}
    ${must ? `<div class="links" style="margin-top:18px"><form method="post" action="/logout"><button type="submit" class="ghost">Это не мой аккаунт — выйти</button></form></div>` : tx`<div class="links" style="margin-top:18px"><a class="btn ghost" href="${esc(next || '/')}">← На сайт</a>
      <form method="post" action="/account/logout-all"><button type="submit" class="ghost">Выйти на всех устройствах</button></form>
      ${me.local ? '' : '<form method="post" action="/logout"><button type="submit" class="ghost">Выйти</button></form>'}</div>`}
    ${must || !users ? '' : `<div class="cols">${list}${keyList}${claudeList}</div>`}
    ${!must && !users && claudeList ? `<div class="panel">${claudeList}</div>` : ''}
    ${must || !users ? '' : `<div class="panel" style="margin-top:28px">${pwForm}</div>`}`, { wide: !!users && !must });
}
