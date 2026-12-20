// Вход Claude в коннектор Sky Guide (/mcp) — OAuth 2.1 по правилам MCP и claude.ai:
//   /.well-known/oauth-protected-resource[/mcp] → где сервер входа; /.well-known/oauth-authorization-server → его адреса;
//   POST /oauth/register — Claude сам регистрируется (Dynamic Client Registration, RFC 7591);
//   GET /oauth/authorize — страница «Разрешить Claude читать Sky Guide?» (только аккаунт владельца сайта после входа);
//   POST /oauth/token — код (с PKCE S256) → токен на час + токен продления (меняется при каждом продлении).
// Права подключения считаются на каждом запросе по аккаунту (rights): коннектор только для владельца сайта, любой другой аккаунт
// получает отказ ещё на странице согласия (правила Hypixel: данные их API — только своим инструментам, не сторонним разработчикам).
// Хранятся только sha256 токенов (data/mcp-oauth.json). Список подключений и «Отозвать» — на /account.
// Пускаем только адреса возврата Claude: https://claude.ai/api/mcp/auth_callback и локальный адрес Claude Code (http://localhost|127.0.0.1:<порт>/callback).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { apiRateLimit } from '../lib/guard.js';

const HOUR = 3600_000;
const ACCESS_TTL = HOUR;
const REFRESH_TTL = 180 * 24 * HOUR; // продление сдвигает срок: пока Claude пользуется, вход не слетает
const CODE_TTL = 5 * 60_000;
const MAX_CLIENTS = 200; // DCR: Claude регистрируется на каждое новое подключение — старые незанятые чистим
export const SCOPE = 'skyguide';
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const rnd = (n = 32) => crypto.randomBytes(n).toString('base64url');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Адрес возврата, которому можно отдать код: только Claude (claude.ai и Claude Code на своём компьютере) */
export function allowedRedirect(uri) {
  let u;
  try { u = new URL(String(uri)); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  if (u.href === 'https://claude.ai/api/mcp/auth_callback') return true;
  return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && u.pathname === '/callback';
}
// Claude Code меняет порт каждый раз: сравниваем без порта (RFC 8252 7.3)
const sameRedirect = (a, b) => {
  if (a === b) return true;
  try { const x = new URL(a), y = new URL(b); return x.protocol === 'http:' && x.hostname === y.hostname && x.pathname === y.pathname && x.search === y.search && y.protocol === 'http:'; } catch { return false; }
};
const pkceOk = (verifier, challenge) => typeof verifier === 'string' && /^[A-Za-z0-9._~-]{43,128}$/.test(verifier)
  && crypto.createHash('sha256').update(verifier).digest('base64url') === challenge;

/**
 * @param {{ dataDir: string|null, identity: (req) => ({ name: string, admin?: boolean, publicAccount?: boolean, local?: boolean }|null), origin: (req) => string,
 *   rights?: (by: { name, publicAccount }) => ({ admin: boolean, players: boolean }|null), clock?: () => number, log?: Function }} o
 */
export function createOAuth(o) {
  const clock = o.clock || Date.now;
  const log = o.log || console.log;
  const file = o.dataDir ? path.join(o.dataDir, 'mcp-oauth.json') : null;
  let db = { clients: {}, grants: {} };
  if (file) { try { db = { clients: {}, grants: {}, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* нет файла — пусто */ } }
  let dirty = null;
  const save = () => {
    if (!file || dirty) return;
    dirty = setTimeout(() => { dirty = null; try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(db)); fs.renameSync(file + '.tmp', file); } catch (e) { console.warn('[mcp] не сохранил подключения:', e.message); } }, 50);
    dirty.unref?.();
  };
  // Снимок аккаунта для прав: ник и вид входа (пароль или Discord). Права — на каждом запросе: снял роль — доступ пропал сразу
  const snap = me => ({ name: me.name, publicAccount: !!me.publicAccount });
  const rightsOf = by => (o.rights ? o.rights(by) : null); // нет проверки прав — вход закрыт
  const codes = new Map();  // код → { clientId, redirectUri, challenge, resource, exp }
  const nonces = new Map(); // одноразовая отметка страницы согласия → { exp, owner }

  const resourceOf = req => `${o.origin(req)}/mcp`;
  function metaResource(req) {
    return { resource: resourceOf(req), authorization_servers: [o.origin(req)], scopes_supported: [SCOPE], bearer_methods_supported: ['header'], resource_name: 'Sky Guide' };
  }
  function metaServer(req) {
    const b = o.origin(req);
    return {
      issuer: b, authorization_endpoint: `${b}/oauth/authorize`, token_endpoint: `${b}/oauth/token`, registration_endpoint: `${b}/oauth/register`,
      revocation_endpoint: `${b}/oauth/revoke`, scopes_supported: [SCOPE], response_types_supported: ['code'], response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
    };
  }

  function pruneClients() {
    const ids = Object.keys(db.clients);
    if (ids.length <= MAX_CLIENTS) return;
    const used = new Set(Object.values(db.grants).filter(g => !g.revokedAt).map(g => g.clientId));
    ids.filter(id => !used.has(id)).sort((a, b) => db.clients[a].createdAt - db.clients[b].createdAt).slice(0, ids.length - MAX_CLIENTS).forEach(id => delete db.clients[id]);
  }
  function issue(g) {
    const access = `sgm_${rnd()}`, refresh = `sgr_${rnd()}`;
    g.accessHash = sha(access); g.accessExp = clock() + ACCESS_TTL;
    g.refreshHash = sha(refresh); g.refreshExp = clock() + REFRESH_TTL;
    save();
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope: SCOPE };
  }
  const tokenError = (res, status, error, description) => res.status(status).set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' }).json({ error, error_description: description });

  const page = (title, body) => `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · Sky Guide</title>
<style>body{margin:0;background:#0b0b0c;color:#eee;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;display:grid;place-items:center;min-height:100vh}main{max-width:440px;margin:24px;padding:28px;border:1px solid #3a3220;border-radius:16px;background:#141310}h1{font-size:22px;margin:0 0 12px;color:#f1c75b}ul{padding-left:20px;color:#cfcfcf}.muted{color:#9a9a9a;font-size:14px}.row{display:flex;gap:10px;margin-top:20px;flex-wrap:wrap}button{font:inherit;padding:10px 18px;border-radius:10px;border:1px solid #f1c75b;cursor:pointer}.ok{background:#f1c75b;color:#141310;font-weight:600}.no{background:transparent;color:#eee;border-color:#555}code{color:#f1c75b}</style></head><body><main>${body}</main></body></html>`;

  const r = express.Router();
  // вход и выдача токенов: не больше perMin (60) запросов в минуту с адреса
  const limit = apiRateLimit({ clientIp: o.clientIp || (req => req.ip || ''), max: o.perMin || 60 });
  r.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (req, res) => res.set('Access-Control-Allow-Origin', '*').json(metaResource(req)));
  r.get(['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp'], (req, res) => res.set('Access-Control-Allow-Origin', '*').json(metaServer(req)));

  // Регистрация клиента (RFC 7591): только адреса возврата Claude, публичный клиент с PKCE
  r.post('/oauth/register', limit, express.json({ limit: '16kb' }), (req, res) => {
    const b = req.body || {};
    const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(String).slice(0, 5) : [];
    if (!uris.length || !uris.every(allowedRedirect)) return res.status(400).json({ error: 'invalid_redirect_uri', error_description: 'Подключать Sky Guide можно только из Claude' });
    const id = `sgc_${rnd(16)}`;
    const name = String(b.client_name || 'Claude').slice(0, 60);
    db.clients[id] = { name, redirectUris: uris, createdAt: clock() };
    pruneClients(); save();
    res.status(201).json({ client_id: id, client_id_issued_at: Math.floor(clock() / 1000), client_name: name, redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: SCOPE });
  });

  function checkAuthorize(q) {
    const c = db.clients[String(q.client_id || '')];
    if (!c) return { fatal: 'Неизвестное приложение. Удали коннектор в Claude и добавь заново.' };
    const ru = String(q.redirect_uri || '');
    if (!ru || !allowedRedirect(ru) || !c.redirectUris.some(x => sameRedirect(x, ru))) return { fatal: 'Неверный адрес возврата: подключать можно только из Claude.' };
    if (q.response_type !== 'code') return { c, ru, error: 'unsupported_response_type' };
    if (!q.code_challenge || q.code_challenge_method !== 'S256') return { c, ru, error: 'invalid_request', desc: 'PKCE S256 обязателен' };
    return { c, ru };
  }
  const back = (res, ru, params) => { const u = new URL(ru); for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, v); res.redirect(302, u.href); };
  const FIELDS = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'];

  r.get('/oauth/authorize', limit, (req, res) => {
    res.set('Cache-Control', 'no-store');
    const q = req.query;
    const chk = checkAuthorize(q);
    if (chk.fatal) return res.status(400).type('html').send(page('Ошибка подключения', `<h1>Не получилось подключить</h1><p>${esc(chk.fatal)}</p>`));
    if (chk.error) return back(res, chk.ru, { error: chk.error, error_description: chk.desc, state: q.state, iss: o.origin(req) });
    const me = o.identity(req);
    if (!me || me.local) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
    const rights = rightsOf(snap(me));
    if (!rights) return res.status(403).type('html').send(page('Доступ закрыт', '<h1>Коннектор закрыт</h1><p>Коннектор Sky Guide для Claude работает только у владельца сайта.</p>'));
    const players = !!rights.players;
    const nonce = rnd(18);
    nonces.set(nonce, { exp: clock() + 15 * 60_000, by: me.name });
    for (const [k, v] of nonces) if (v.exp < clock()) nonces.delete(k);
    const hidden = FIELDS.map(k => (q[k] != null ? `<input type="hidden" name="${k}" value="${esc(String(q[k]))}">` : '')).join('');
    const host = new URL(chk.ru).hostname;
    res.type('html').send(page('Подключить Claude', `<h1>Подключить Claude к Sky Guide?</h1>
<p>Аккаунт <b>${esc(me.name)}</b>. <b>${esc(chk.c.name)}</b> (${esc(host)}) получит доступ только на чтение:</p>
<ul><li>справочник и вики: предметы, мобы, NPC, острова, гайды, механики;</li><li>рынок: цены Bazaar и Auction House, флипы, тренды;</li><li>события: мэр, календарь, новости;</li>${players ? '<li>профили игроков по нику — так же, как видишь их ты на сайте.</li>' : ''}</ul>
<p class="muted">Менять что-либо на сайте Claude не сможет. Отозвать доступ можно на странице <a href="/account" style="color:#f1c75b">Аккаунт</a> → «Подключения Claude».</p>
<form method="post" action="/oauth/authorize">${hidden}<input type="hidden" name="nonce" value="${nonce}">
<div class="row"><button class="ok" type="submit" name="decision" value="allow">Разрешить</button><button class="no" type="submit" name="decision" value="deny">Отмена</button></div></form>`));
  });

  r.post('/oauth/authorize', limit, express.urlencoded({ extended: false, limit: '8kb' }), (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (req.headers['sec-fetch-site'] === 'cross-site') return res.status(403).type('text').send('Запрос с чужого сайта');
    const b = req.body || {};
    const n = nonces.get(String(b.nonce || ''));
    nonces.delete(String(b.nonce || ''));
    const me = o.identity(req);
    if (!n || n.exp < clock() || !me || me.local || me.name !== n.by) return res.status(403).type('html').send(page('Устарело', '<h1>Страница устарела</h1><p>Вернись в Claude и нажми «Подключить» ещё раз.</p>'));
    if (!rightsOf(snap(me))) return res.status(403).type('html').send(page('Доступ закрыт', '<h1>Коннектор закрыт</h1><p>Коннектор Sky Guide для Claude работает только у владельца сайта.</p>'));
    const chk = checkAuthorize(b);
    if (chk.fatal) return res.status(400).type('html').send(page('Ошибка подключения', `<h1>Не получилось подключить</h1><p>${esc(chk.fatal)}</p>`));
    if (chk.error) return back(res, chk.ru, { error: chk.error, error_description: chk.desc, state: b.state, iss: o.origin(req) });
    if (b.decision !== 'allow') return back(res, chk.ru, { error: 'access_denied', state: b.state, iss: o.origin(req) });
    const code = rnd();
    codes.set(sha(code), { clientId: b.client_id, redirectUri: chk.ru, challenge: String(b.code_challenge), resource: b.resource ? String(b.resource) : null, by: snap(me), exp: clock() + CODE_TTL });
    for (const [k, v] of codes) if (v.exp < clock()) codes.delete(k);
    back(res, chk.ru, { code, state: b.state, iss: o.origin(req) });
  });

  r.post('/oauth/token', limit, express.urlencoded({ extended: false, limit: '8kb' }), express.json({ limit: '8kb' }), (req, res) => {
    const b = req.body || {};
    if (b.grant_type === 'authorization_code') {
      const k = sha(String(b.code || ''));
      const c = codes.get(k);
      codes.delete(k); // код одноразовый
      if (!c || c.exp < clock()) return tokenError(res, 400, 'invalid_grant', 'Код устарел или уже использован');
      if (String(b.client_id || '') !== c.clientId || !db.clients[c.clientId]) return tokenError(res, 400, 'invalid_grant', 'Код выдан другому приложению');
      if (!sameRedirect(c.redirectUri, String(b.redirect_uri || ''))) return tokenError(res, 400, 'invalid_grant', 'Неверный адрес возврата');
      if (!pkceOk(b.code_verifier, c.challenge)) return tokenError(res, 400, 'invalid_grant', 'PKCE не сошёлся');
      const id = rnd(9);
      const g = { id, clientId: c.clientId, name: db.clients[c.clientId].name, by: c.by, createdAt: clock(), lastUsedAt: null, uses: 0, revokedAt: null };
      db.grants[id] = g;
      log(`[mcp] новое подключение ${g.name} (${id})`); // ник в журнал не пишем
      return res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' }).json(issue(g));
    }
    if (b.grant_type === 'refresh_token') {
      const h = sha(String(b.refresh_token || ''));
      const g = Object.values(db.grants).find(x => x.refreshHash === h);
      if (!g || g.revokedAt || g.refreshExp < clock() || (b.client_id && String(b.client_id) !== g.clientId)) return tokenError(res, 400, 'invalid_grant', 'Подключение отозвано или устарело');
      return res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' }).json(issue(g));
    }
    return tokenError(res, 400, 'unsupported_grant_type', 'Только authorization_code и refresh_token');
  });

  // RFC 7009: Claude может сам отозвать токен при удалении коннектора
  r.post('/oauth/revoke', limit, express.urlencoded({ extended: false, limit: '8kb' }), (req, res) => {
    const h = sha(String(req.body?.token || ''));
    const g = Object.values(db.grants).find(x => x.refreshHash === h || x.accessHash === h);
    if (g && !g.revokedAt) { g.revokedAt = clock(); save(); log(`[mcp] подключение ${g.id} отозвано из Claude`); }
    res.status(200).end();
  });

  return {
    router: r,
    resourceOf,
    /** Заголовок для 401 на /mcp: где искать сервер входа */
    challenge: req => `Bearer resource_metadata="${o.origin(req)}/.well-known/oauth-protected-resource/mcp", scope="${SCOPE}"`,
    /** Токен из заголовка Authorization → подключение или null */
    verify(header) {
      const m = /^Bearer\s+(\S+)$/i.exec(String(header || ''));
      if (!m) return null;
      const h = sha(m[1]);
      const g = Object.values(db.grants).find(x => x.accessHash === h);
      if (!g || g.revokedAt || g.accessExp < clock()) return null;
      const rights = rightsOf(g.by);
      if (!rights) return null; // аккаунт удалён — подключение больше не работает
      g.lastUsedAt = clock(); g.uses = (g.uses || 0) + 1;
      if (g.uses % 20 === 1) save();
      return { id: g.id, name: g.name, by: g.by?.name || '', ...rights };
    },
    /** Для /account: подключения (все — владельцу, свои — остальным), новые сверху */
    list: (by = null) => Object.values(db.grants).filter(g => !by || g.by?.name === by).sort((a, b) => b.createdAt - a.createdAt).map(g => ({ id: g.id, name: g.name, by: g.by?.name || '', createdAt: g.createdAt, lastUsedAt: g.lastUsedAt, uses: g.uses || 0, revokedAt: g.revokedAt })),
    revoke(id, by = null) {
      const g = db.grants[String(id)];
      if (!g || (by && g.by?.name !== by)) throw new Error('Нет такого подключения');
      if (!g.revokedAt) { g.revokedAt = clock(); g.accessHash = null; g.refreshHash = null; save(); }
      return { id: g.id, name: g.name };
    },
    flush() { if (dirty) { clearTimeout(dirty); dirty = null; } if (file) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(db)); } },
  };
}
