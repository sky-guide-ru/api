// Коннектор Claude (/mcp): вход OAuth только аккаунту владельца сайта (DCR + PKCE S256), других аккаунтов и ключей нет, адреса возврата только Claude,
// протокол MCP (initialize, tools/list, tools/call), инструменты отвечают из справочника и /v1 с источником, без входа — 401 с подсказкой.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createMcp } from '../src/mcp/index.js';
import { allowedRedirect } from '../src/mcp/oauth.js';
import { siteLink, createTools } from '../src/mcp/tools.js';

const CAT = {
  version: 'test-1', builtAt: Date.UTC(2026, 11, 12, 18, 43),
  items: {
    SUMMONING_EYE: { id: 'SUMMONING_EYE', name: 'Summoning Eye', rarity: 'EPIC', kind: 'material', sources: ['drop:EYE'], labels: { stage: { from: 'mid' }, path: { how: 'drop', via: 'drop:EYE', gate: 'mid', hours: 0, why: [] } }, wiki: 'https://hypixelskyblock.minecraft.wiki/w/Summoning_Eye', from: { name: 'hypixel' } },
  },
  sources: { 'drop:EYE': { kind: 'drop', output: 'SUMMONING_EYE', count: 1, by: 'ZEALOT_MONSTER', chance: 0.0005, chanceText: '0.05%', from: 'neu', id: 'drop:EYE' } },
  nodes: { 'mob:ZEALOT_MONSTER': { id: 'mob:ZEALOT_MONSTER', kind: 'mob', title: 'Zealot' }, 'island:the_end': { id: 'island:the_end', kind: 'island', title: 'The End' } },
  edges: [{ from: 'mob:ZEALOT_MONSTER', to: 'island:the_end', type: 'located_in' }, { from: 'mob:ZEALOT_MONSTER', to: 'item:SUMMONING_EYE', type: 'drops', via: 'drop:EYE', chance: 0.0005 }],
};
const OWNER = { name: 'Owner', owner: true, admin: true };

// Как auth.claudeRights: права есть только у владельца сайта, у остальных аккаунтов — null (вход закрыт)
const RIGHTS = { Owner: { admin: true, players: true } };
async function setup({ me = OWNER, oauthPerMin } = {}) {
  const rights = { ...RIGHTS };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-mcp-'));
  const calls = [];
  let who = me;
  const mcp = createMcp({
    oauthPerMin, dataDir: dir, identity: () => who, origin: () => 'https://sky-guide.test', rights: by => rights[by.name] || null, version: () => '0.0.0', log: () => {},
    tools: {
      site: () => 'https://sky-guide.test', catalog: () => CAT, meta: () => ({ version: CAT.version, builtAt: CAT.builtAt }), price: id => ({ id, npc: 10 }),
      v1: async (p, q, o) => {
        calls.push({ p, q, o });
        if (p.startsWith('/v1/players/Hidden')) return { status: 404, body: { error: 'Игрок попросил не показывать его профиль', code: 'HIDDEN' } };
        if (p === '/v1/guides/fishing') return { status: 200, body: { id: 'fishing', title: 'Fishing', sections: [{ type: 'text', title: 'Начало', text: 'Удочка у Fisherman.' }] } };
        return { status: 200, body: { path: p, query: q } };
      },
    },
  });
  const app = express();
  app.use(mcp.router);
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, mcp, calls, dir, rights, setMe: m => { who = m; }, close: () => server.close() };
}
const rpc = (base, token, body, headers = {}) => fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(body) });

/** Весь путь Claude: 401 → метаданные → регистрация → согласие владельца → код → токен */
async function connect(t, { redirect = 'https://claude.ai/api/mcp/auth_callback' } = {}) {
  const reg = await fetch(`${t.base}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [redirect] }) });
  assert.equal(reg.status, 201);
  const { client_id } = await reg.json();
  const verifier = crypto.randomBytes(40).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'st1', scope: 'skyguide', resource: 'https://sky-guide.test/mcp' });
  const page = await fetch(`${t.base}/oauth/authorize?${q}`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Подключить Claude к Sky Guide\?/);
  const nonce = /name="nonce" value="([^"]+)"/.exec(html)[1];
  const allow = await fetch(`${t.base}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...Object.fromEntries(q), nonce, decision: 'allow' }) });
  assert.equal(allow.status, 302);
  const back = new URL(allow.headers.get('location'));
  assert.equal(back.searchParams.get('state'), 'st1');
  const code = back.searchParams.get('code');
  const tok = await fetch(`${t.base}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id, redirect_uri: redirect, code_verifier: verifier }) });
  assert.equal(tok.status, 200);
  return { ...(await tok.json()), client_id, code, verifier, redirect };
}

test('без входа: 401 с адресом метаданных, метаданные по правилам claude.ai', async () => {
  const t = await setup();
  try {
    const r = await rpc(t.base, null, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(r.status, 401);
    assert.match(r.headers.get('www-authenticate'), /resource_metadata="https:\/\/sky-guide\.test\/\.well-known\/oauth-protected-resource\/mcp"/);
    const pr = await (await fetch(`${t.base}/.well-known/oauth-protected-resource/mcp`)).json();
    assert.equal(pr.resource, 'https://sky-guide.test/mcp');
    assert.deepEqual(pr.authorization_servers, ['https://sky-guide.test']);
    const as = await (await fetch(`${t.base}/.well-known/oauth-authorization-server`)).json();
    assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
    assert.ok(as.registration_endpoint.endsWith('/oauth/register'));
    assert.ok(as.token_endpoint_auth_methods_supported.includes('none'));
    // неверный токен — тоже 401
    assert.equal((await rpc(t.base, 'sgm_nope', { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
  } finally { t.close(); }
});

test('регистрация: только адреса возврата Claude', async () => {
  assert.ok(allowedRedirect('https://claude.ai/api/mcp/auth_callback'));
  assert.ok(allowedRedirect('http://localhost:3118/callback'));
  assert.ok(allowedRedirect('http://127.0.0.1:50000/callback'));
  for (const bad of ['https://evil.example/cb', 'https://claude.ai/api/mcp/auth_callback/x', 'http://claude.ai/api/mcp/auth_callback', 'http://localhost:3000/steal', 'javascript:alert(1)']) assert.equal(allowedRedirect(bad), false, bad);
  const t = await setup();
  try {
    const r = await fetch(`${t.base}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://evil.example/cb'] }) });
    assert.equal(r.status, 400);
  } finally { t.close(); }
});

test('полный вход владельца → MCP: initialize, tools/list, tools/call с источником', async () => {
  const t = await setup();
  try {
    const tok = await connect(t);
    assert.match(tok.access_token, /^sgm_/);
    assert.ok(tok.refresh_token && tok.expires_in === 3600);
    // код одноразовый
    const again = await fetch(`${t.base}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: tok.code, client_id: tok.client_id, redirect_uri: tok.redirect, code_verifier: tok.verifier }) });
    assert.equal(again.status, 400);
    assert.equal((await again.json()).error, 'invalid_grant');

    const init = await (await rpc(t.base, tok.access_token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', version: '1' } } })).json();
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.equal(init.result.serverInfo.name, 'sky-guide');
    assert.match(init.result.instructions, /search → fact/);
    assert.equal((await rpc(t.base, tok.access_token, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);

    const list = await (await rpc(t.base, tok.access_token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
    const names = list.result.tools.map(x => x.name);
    for (const n of ['search', 'fact', 'requirements', 'mechanic', 'wiki', 'guide', 'market', 'events', 'player', 'api_get']) assert.ok(names.includes(n), n);
    assert.ok(list.result.tools.every(x => x.annotations.readOnlyHint === true && x.inputSchema.type === 'object'));

    const call = async (name, args) => (await (await rpc(t.base, tok.access_token, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } })).json()).result;
    const fact = await call('fact', { query: 'Summoning Eye' });
    assert.equal(fact.isError, false);
    assert.match(fact.content[0].text, /шанс 0\.05%/);
    assert.match(fact.content[0].text, /Источник: Sky Guide https:\/\/sky-guide\.test · справочник test-1, собран 2026-12-12 18:43 UTC · id SUMMONING_EYE · https:\/\/sky-guide\.test\/item\/SUMMONING_EYE/);
    assert.match(fact.content[0].text, /Живая цена/);
    assert.match((await call('search', { query: 'zealot' })).content[0].text, /mob:ZEALOT_MONSTER/);
    assert.match((await call('requirements', { query: 'SUMMONING_EYE' })).content[0].text, /с Zealot/);
    const miss = await call('fact', { query: 'совсем-нет-такого' });
    assert.equal(miss.isError, true);
    assert.match(miss.content[0].text, /ничего не нашлось/);
    assert.match((await call('mechanic', { query: 'Double Hook' })).content[0].text, /Sea Creature/);
    // по-русски словарь знает мало: просьба английского названия, а не «такого нет»
    assert.match((await call('mechanic', { query: 'Абракадабра' })).content[0].text, /^По-русски «Абракадабра» в словаре не нашлось: повтори mechanic с английским названием/);

    // ручки /v1 — через тот же API; игрок, гайд, рынок
    assert.match((await call('player', { name: 'Steve', section: 'accessories/missing' })).content[0].text, /\/v1\/players\/Steve\/profiles\/selected\/accessories\/missing/);
    assert.match((await call('player', { name: 'Hidden' })).content[0].text, /HIDDEN/);
    assert.equal((await call('player', { name: 'bad nick!' })).content[0].text, 'Ник Minecraft: латиница, цифры и _, до 16 символов');
    assert.match((await call('guide', { id: 'fishing' })).content[0].text, /# Fishing/);
    const m = await call('market', { what: 'trend', id: 'HYPERION', lang: 'en' });
    assert.match(m.content[0].text, /\/v1\/market\/trend\/HYPERION/);
    assert.equal(t.calls.at(-1).o.lang, 'en');
    assert.equal(t.calls.at(-1).o.access, 'admin');
    assert.match((await call('api_get', { path: '/v1/account/preferences' })).content[0].text, /без \/v1\/account/);
    assert.match((await call('api_get', { path: '/v1/../api/admin' })).content[0].text, /адрес вида/);

    // продление: новый токен, старый токен продления больше не работает
    const ref = await (await fetch(`${t.base}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: tok.client_id }) })).json();
    assert.ok(ref.access_token && ref.access_token !== tok.access_token);
    const stale = await fetch(`${t.base}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.refresh_token }) });
    assert.equal(stale.status, 400);
    assert.equal((await rpc(t.base, tok.access_token, { jsonrpc: '2.0', id: 9, method: 'ping' })).status, 401);
    assert.equal((await rpc(t.base, ref.access_token, { jsonrpc: '2.0', id: 9, method: 'ping' })).status, 200);

    // «Отозвать» на /account — доступ пропадает сразу
    const g = t.mcp.oauth.list()[0];
    assert.equal(g.uses > 0, true);
    t.mcp.oauth.revoke(g.id);
    assert.equal((await rpc(t.base, ref.access_token, { jsonrpc: '2.0', id: 10, method: 'ping' })).status, 401);
    // хранятся только хеши
    t.mcp.oauth.flush();
    const saved = fs.readFileSync(path.join(t.dir, 'mcp-oauth.json'), 'utf8');
    assert.ok(!saved.includes(ref.access_token) && !saved.includes(ref.refresh_token));
  } finally { t.close(); }
});

test('Claude Code: локальный адрес возврата с любым портом', async () => {
  const t = await setup();
  try { assert.ok((await connect(t, { redirect: 'http://localhost:3118/callback' })).access_token); } finally { t.close(); }
});

test('согласие: только владелец, другой аккаунт — «Коннектор закрыт», гость — на вход, PKCE обязателен, отказ возвращает access_denied', async () => {
  const t = await setup();
  try {
    const reg = await (await fetch(`${t.base}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }) })).json();
    const base = { response_type: 'code', client_id: reg.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', state: 's' };
    const ch = crypto.createHash('sha256').update('x'.repeat(43)).digest('base64url');
    // без PKCE — ошибка обратно в Claude
    const noPkce = await fetch(`${t.base}/oauth/authorize?${new URLSearchParams(base)}`, { redirect: 'manual' });
    assert.equal(noPkce.status, 302);
    assert.equal(new URL(noPkce.headers.get('location')).searchParams.get('error'), 'invalid_request');
    // чужой адрес возврата — ошибка на странице, без перехода
    assert.equal((await fetch(`${t.base}/oauth/authorize?${new URLSearchParams({ ...base, redirect_uri: 'https://evil.example/cb', code_challenge: ch, code_challenge_method: 'S256' })}`, { redirect: 'manual' })).status, 400);
    const q = new URLSearchParams({ ...base, code_challenge: ch, code_challenge_method: 'S256' });
    t.setMe(null);
    const guest = await fetch(`${t.base}/oauth/authorize?${q}`, { redirect: 'manual' });
    assert.equal(guest.status, 302);
    assert.match(guest.headers.get('location'), /^\/login\?next=%2Foauth%2Fauthorize/);
    // любой другой аккаунт — «Коннектор закрыт», без кнопки «Разрешить»
    t.setMe({ name: 'Friend' });
    const fr = await fetch(`${t.base}/oauth/authorize?${q}`);
    assert.equal(fr.status, 403);
    const fp = await fr.text();
    assert.match(fp, /только у владельца сайта/);
    assert.doesNotMatch(fp, /name="nonce"/);
    // отметка страницы владельца не подходит другому аккаунту
    t.setMe(OWNER);
    const op = await (await fetch(`${t.base}/oauth/authorize?${q}`)).text();
    assert.match(op, /профили игроков/);
    const nonce = /name="nonce" value="([^"]+)"/.exec(op)[1];
    t.setMe({ name: 'Friend' });
    assert.equal((await fetch(`${t.base}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...Object.fromEntries(q), nonce, decision: 'allow' }) })).status, 403);
    // права пропали между страницей и «Разрешить» — кода нет
    t.setMe(OWNER);
    const nr = /name="nonce" value="([^"]+)"/.exec(await (await fetch(`${t.base}/oauth/authorize?${q}`)).text())[1];
    const saved = t.rights.Owner; delete t.rights.Owner;
    assert.equal((await fetch(`${t.base}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...Object.fromEntries(q), nonce: nr, decision: 'allow' }) })).status, 403);
    t.rights.Owner = saved;
    const n2 = /name="nonce" value="([^"]+)"/.exec(await (await fetch(`${t.base}/oauth/authorize?${q}`)).text())[1];
    const deny = await fetch(`${t.base}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...Object.fromEntries(q), nonce: n2, decision: 'deny' }) });
    assert.equal(new URL(deny.headers.get('location')).searchParams.get('error'), 'access_denied');
    // чужой сайт не нажмёт «Разрешить»
    const n3 = /name="nonce" value="([^"]+)"/.exec(await (await fetch(`${t.base}/oauth/authorize?${q}`)).text())[1];
    assert.equal((await fetch(`${t.base}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Sec-Fetch-Site': 'cross-site' }, body: new URLSearchParams({ ...Object.fromEntries(q), nonce: n3, decision: 'allow' }) })).status, 403);
  } finally { t.close(); }
});

test('права: только владелец; аккаунт без прав — 401; ключ /v1 в заголовке не пускает', async () => {
  const t = await setup();
  try {
    const tok = await connect(t);
    const call = async (name, args) => (await (await rpc(t.base, tok.access_token, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } })).json()).result;
    await call('player', { name: 'Steve' });
    assert.equal(t.calls.at(-1).o.access, 'admin');
    // права пропали (аккаунт больше не владелец или удалён) — подключение сразу перестаёт работать
    delete t.rights.Owner;
    assert.equal((await rpc(t.base, tok.access_token, { jsonrpc: '2.0', id: 4, method: 'ping' })).status, 401);
    // ключей для коннектора нет: заголовок X-API-Key не даёт входа
    assert.equal((await rpc(t.base, null, { jsonrpc: '2.0', id: 1, method: 'ping' }, { 'X-API-Key': 'sg_AAAAAAAAAA_' + 'x'.repeat(32) })).status, 401);
  } finally { t.close(); }
});

test('ссылки на страницы сайта', () => {
  assert.equal(siteLink('https://s', 'HYPERION'), 'https://s/item/HYPERION');
  assert.equal(siteLink('https://s', 'mob:ZEALOT_MONSTER'), 'https://s/#/wiki/mob/ZEALOT_MONSTER');
  assert.equal(siteLink('https://s', 'island:the_end'), 'https://s/#/wiki/island/the_end');
});

test('вход и токены: лимит запросов с одного адреса', async () => {
  const t = await setup({ oauthPerMin: 3 });
  try {
    const reg = () => fetch(`${t.base}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=refresh_token&refresh_token=nope' });
    for (let i = 0; i < 3; i++) assert.equal((await reg()).status, 400);
    const r = await reg();
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers.get('retry-after')) > 0);
    assert.equal((await fetch(`${t.base}/.well-known/oauth-authorization-server`)).status, 200, 'метаданные без лимита');
  } finally { t.close(); }
});

test('слежение за Hypixel: очередь и ответы только владельцу', async () => {
  const got = [];
  const tools = createTools({ site: () => 'https://x', catalog: () => null, meta: () => null, v1: async () => ({ status: 200, body: {} }),
    watch: { queue: () => ({ news: [{ id: 'p1' }], changes: [] }), submit: (id, b) => { got.push(['s', id, b.stage]); return { status: 'published', warnings: [] }; }, verdict: (k, b) => { got.push(['v', k, b.verdict]); return {}; } } });
  const t = n => tools.find(x => x.name === n);
  await assert.rejects(t('watch_queue').run({}, { admin: false }), /владельца/);
  assert.match(await t('watch_queue').run({}, { admin: true }), /p1/);
  assert.match(await t('watch_news_submit').run({ id: 'p1', ru: '# a', stage: 'live' }, { admin: true }), /published/);
  await t('watch_change_verdict').run({ key: 'k', verdict: 'ok' }, { admin: true });
  assert.deepEqual(got, [['s', 'p1', 'live'], ['v', 'k', 'ok']]);
  assert.equal(t('watch_news_submit').annotations.readOnlyHint, false);
});

test('статистика сервера: только владельцу, дни 1–90, только чтение', async () => {
  const asked = [];
  const tools = createTools({ site: () => 'https://x', catalog: () => null, meta: () => null, v1: async () => ({ status: 200, body: {} }),
    serverStats: n => { asked.push(n); return { visits: { days: [{ day: '2026-12-28', visitors: 9 }] }, server: { hypixel: { calls: 42, peak5m: 9, limit: 300 } } }; } });
  const t = tools.find(x => x.name === 'server_stats');
  await assert.rejects(t.run({}, { admin: false }), /владельца/);
  const out = JSON.parse(await t.run({ days: 999 }, { admin: true }));
  assert.equal(out.server.hypixel.peak5m, 9);
  await t.run({}, { admin: true });
  assert.deepEqual(asked, [90, 7]);
  assert.equal(t.annotations.readOnlyHint, true);
});

test('без статистики сервера инструмента нет', () => {
  const tools = createTools({ site: () => 'https://x', catalog: () => null, meta: () => null, v1: async () => ({ status: 200, body: {} }) });
  assert.equal(tools.find(x => x.name === 'server_stats'), undefined);
});
