import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAuth } from '../src/auth.js';
import { mountAccountLogin } from '../src/account-login.js';
import { createAccountStore } from '../src/account-store.js';
import { langMiddleware } from '@sky-guide/core/i18n/lang.js';

const UUID = 'a'.repeat(32), PROFILE = 'b'.repeat(32), USER = { id: '123456789012345678', username: 'example.user', discriminator: '0' };
const ENV = { PLAYER: 'OwnerCat', SITE_PASSWORD: 'password', AUTH_LOCAL: '0', DISCORD_APP_ID: '234567890123456789', DISCORD_CLIENT_SECRET: 'a-long-test-secret-only' };
const cookies = response => response.headers.getSetCookie().map(v => v.split(';')[0]).join('; ');
async function server({ link = 'EXAMPLE.USER', now = Date.now(), env = ENV, siteUrl } = {}) {
  const app = express(), auth = createAuth(env), store = createAccountStore();
  const calls = [];
  app.use(langMiddleware());
  const login = mountAccountLogin(app, { auth, env, store, siteUrl, clock: () => now,
    resolveUuid: async name => { calls.push('resolve'); return { uuid: UUID, name }; },
    getPlayer: async () => { calls.push('hypixel'); return { player: { socialMedia: { links: { DISCORD: link } } } }; },
    fetchFn: async (url, options) => {
      calls.push(url);
      if (url.endsWith('/oauth2/token')) return Response.json({ access_token: 'test-only-oauth-token' });
      if (url.endsWith('/users/@me')) return Response.json(USER);
      return new Response(null, { status: 204 });
    },
  });
  app.use(auth.router);
  app.get('/api/test-role', (req, res) => res.json(req.sbUser || { guest: true }));
  app.get('/api/test-admin', auth.requireAdmin, (req, res) => res.json({ ok: true }));
  app.get('/api/test-live', auth.requireUser, auth.noViewer, (req, res) => res.json({ ok: true }));
  const s = app.listen(0, '127.0.0.1'); await new Promise(r => s.once('listening', r));
  const base = `http://127.0.0.1:${s.address().port}`;
  const request = (url, options = {}) => fetch(base + url, { redirect: 'manual', ...options });
  async function flow(lang = 'ru') {
    const start = await request(`/v1/account/discord/start?lang=${lang}&next=${encodeURIComponent('/en/#/overview')}`);
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const cb = await request(`/v1/account/discord/callback?code=code&state=${state}`, { headers: { cookie: cookies(start) } });
    return { start, cb, state, cookie: cookies(cb) };
  }
  async function verify(cookie, name = 'OwnerCat') {
    const form = await request('/v1/account/discord/verify', { headers: { cookie } });
    const nonce = (await form.text()).match(/name="nonce" value="([^"]+)"/)[1];
    return request('/v1/account/discord/verify', { method: 'POST', headers: { cookie, 'Content-Type': 'application/x-www-form-urlencoded', Origin: siteUrl || base }, body: new URLSearchParams({ nonce, nick: name }) });
  }
  return { base, request, flow, verify, store, auth, calls, login, advance: delta => { now += delta; }, close: () => s.close() };
}

test('OAuth requests identify only; state is browser-bound, single-use and expires', async () => {
  const t = await server(); try {
    const f = await t.flow();
    assert.equal(new URL(f.start.headers.get('location')).searchParams.get('scope'), 'identify');
    assert.match(f.start.headers.getSetCookie()[0], /HttpOnly; SameSite=Lax/);
    assert.equal(f.cb.status, 303);
    assert.equal((await t.request(`/v1/account/discord/callback?code=code&state=${f.state}`, { headers: { cookie: cookies(f.start) } })).status, 400);
    const s = await t.request('/v1/account/discord/start');
    const state = new URL(s.headers.get('location')).searchParams.get('state');
    assert.equal((await t.request(`/v1/account/discord/callback?code=code&state=${state}`)).status, 400);
    t.advance(11 * 60_000);
    assert.equal((await t.request(`/v1/account/discord/callback?code=code&state=${state}`, { headers: { cookie: cookies(s) } })).status, 400);
    assert.ok(t.calls.some(v => v.endsWith('/oauth2/token/revoke')));
  } finally { t.close(); }
});

test('a pending Discord identity cannot read preferences; mismatch explains verification and caches Hypixel', async () => {
  const t = await server({ link: 'different.user' }); try {
    assert.equal((await t.request('/v1/account/preferences')).status, 401);
    const f = await t.flow();
    assert.equal((await t.request('/v1/account/preferences', { headers: { cookie: f.cookie } })).status, 401);
    const first = await t.verify(f.cookie), second = await t.verify(f.cookie);
    assert.equal(first.status, 409); assert.equal(second.status, 409);
    assert.match(await first.text(), /My Profile → Social Media → Discord/);
    assert.equal(t.calls.filter(v => v === 'hypixel').length, 1);
    assert.equal(t.store.byDiscord(USER.id), null);
  } finally { t.close(); }
});

test('matching username, case-insensitive, signs in as player even when Minecraft name is the owner', async () => {
  const t = await server(); try {
    const verified = await t.verify((await t.flow()).cookie), cookie = cookies(verified);
    assert.equal(verified.status, 303); assert.equal(verified.headers.get('location'), '/en/#/overview');
    assert.match(verified.headers.getSetCookie().find(v => v.startsWith('sb_public=')), /HttpOnly; SameSite=Lax/);
    const role = await (await t.request('/api/test-role', { headers: { cookie } })).json();
    assert.equal(role.role, 'player'); assert.equal(role.admin, false); assert.equal(role.owner, false); assert.equal(role.uuid, UUID);
    assert.equal((await t.request('/api/test-admin', { headers: { cookie } })).status, 403);
    assert.equal((await t.request('/api/test-live', { headers: { cookie } })).status, 403);
    assert.equal((await t.request('/v1/account/discord/settings', { headers: { cookie } })).status, 403);
    const nextFlow = await t.flow(); assert.ok(cookies(nextFlow.cb).includes('sb_public='), 'linked Discord signs in without repeating verification');
    await t.request('/logout', { method: 'POST', headers: { cookie } });
    assert.equal((await t.request('/v1/account/preferences', { headers: { cookie } })).status, 401);
  } finally { t.close(); }
});

test('import is idempotent, merges disjoint marks and preserves removals and profile isolation', () => {
  const store = createAccountStore();
  const fairy = `profile/${PROFILE}/sb-fairy-marks/one`, daily = `profile/${PROFILE}/sb-daily-marks/fetchur`, another = `profile/${'c'.repeat(32)}/sb-fairy-marks/one`;
  store.write(UUID, { importing: true, entries: { [fairy]: true, [daily]: 123, [another]: false } });
  store.write(UUID, { revision: 1, entries: { [fairy]: null } });
  const doc = store.write(UUID, { importing: true, entries: { [fairy]: true, 'global/sb-favorites/one': 'item' } });
  assert.equal(doc.entries[fairy], null); assert.equal(doc.entries[daily], 123); assert.equal(doc.entries[another], false);
  assert.equal(Object.keys(doc.entries).length, 4);
  assert.equal(store.write(UUID, { importing: true, entries: {}, legacyProfile: PROFILE }).legacySoulsProfile, PROFILE);
  assert.equal(store.write(UUID, { importing: true, entries: {}, legacyProfile: 'c'.repeat(32) }).legacySoulsProfile, PROFILE, 'legacy UUID-only marks are assigned to exactly one profile across devices');
  assert.equal(store.write(UUID, { revision: 0, entries: { [fairy]: true } }), null);
  assert.deepEqual(store.read('d'.repeat(32)).entries, {});
  assert.throws(() => store.write(UUID, { importing: true, entries: { '__proto__/polluted': true } }));
  assert.equal({}.polluted, undefined);
});

test('preferences use authenticated UUID, survive another device, reject CSRF and do not translate stored values', async () => {
  const t = await server(); try {
    const cookie = cookies(await t.verify((await t.flow()).cookie));
    const key = `profile/${PROFILE}/sb-daily-marks/fetchur`;
    const write = await t.request('/v1/account/preferences', { method: 'PUT', headers: { cookie, 'Content-Type': 'application/json', 'X-Lang': 'en' }, body: JSON.stringify({ uuid: 'd'.repeat(32), revision: 0, entries: { [key]: 'Войти через Discord' } }) });
    assert.equal(write.status, 200); assert.equal((await write.json()).entries[key], 'Войти через Discord');
    const second = cookies((await t.flow()).cb);
    assert.equal((await (await t.request('/v1/account/preferences', { headers: { cookie: second } })).json()).entries[key], 'Войти через Discord');
    assert.deepEqual(t.store.read('d'.repeat(32)).entries, {});
    assert.equal((await t.request('/v1/account/preferences', { method: 'PUT', headers: { cookie, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
    assert.equal((await t.request('/v1/account/preferences', { method: 'PUT', headers: { cookie, 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
  } finally { t.close(); }
});

test('bindings are unique and persistent; raw sessions and OAuth tokens are not stored', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sky-account-')), file = path.join(dir, 'accounts.json');
  try {
    const store = createAccountStore({ file }); const a = store.bind(USER, { uuid: UUID, name: 'Example' });
    const token = store.session(a);
    assert.equal(createAccountStore({ file }).identity(token).uuid, UUID);
    assert.equal(store.bind({ ...USER, id: '999999999999999999' }, { uuid: UUID, name: 'Example' }), null);
    assert.equal(store.bind(USER, { uuid: 'd'.repeat(32), name: 'Other' }), null);
    assert.ok(!fs.readFileSync(file, 'utf8').includes(token));
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    fs.writeFileSync(file, 'broken'); assert.throws(() => createAccountStore({ file }));
    fs.writeFileSync(file, '{}'); assert.throws(() => createAccountStore({ file }));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('OAuth attempts are limited; unconfigured sign-in has a friendly response', async () => {
  const t = await server({ env: { ...ENV, DISCORD_CLIENT_SECRET: '' } }); try {
    assert.equal((await t.request('/v1/account/discord/start')).status, 503);
    for (let i = 0; i < 11; i++) await t.request('/v1/account/discord/start');
    assert.equal((await t.request('/v1/account/discord/start')).status, 429);
  } finally { t.close(); }
});


test('production cookies are Secure; owner settings never return the client secret and malformed bodies are redacted', async () => {
  const t = await server({ siteUrl: 'https://sky-guide.example' }); try {
    const f = await t.flow();
    assert.match(f.start.headers.getSetCookie()[0], /; Secure/);
    const result = await t.verify(f.cookie);
    assert.match(result.headers.getSetCookie().find(v => v.startsWith('sb_public=')), /; Secure/);
    const cookie = `sb_auth=${t.auth._test.makeToken(t.auth.users.get('OwnerCat'))}`;
    const secret = 'test-only-replacement-client-secret';
    const saved = await t.request('/v1/account/discord/settings', { method: 'PUT', headers: { cookie, Origin: 'https://sky-guide.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: ENV.DISCORD_APP_ID, secret }) });
    assert.equal(saved.status, 200);
    const info = await t.request('/v1/account/discord/settings', { headers: { cookie } });
    const body = await info.text(); assert.ok(!body.includes(secret)); assert.equal(JSON.parse(body).secretSet, true);
    const malformed = await t.request('/v1/account/discord/settings', { method: 'PUT', headers: { cookie, 'Content-Type': 'application/json' }, body: '{bad:' + secret });
    assert.equal(malformed.status, 400); assert.ok(!(await malformed.text()).includes(secret));
  } finally { t.close(); }
});
