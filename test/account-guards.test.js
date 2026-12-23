import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createAccountStore } from '../src/account-store.js';
import { createAuth } from '../src/auth.js';
import { freePort } from './_free-port.js';

async function server() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sky-account-guards-'));
  const uuid = '0123456789abcdef0123456789abcdef';
  const env = { PLAYER: 'Steve', SITE_PASSWORD: 'test-only-password', AUTH_LOCAL: '0', SESSION_SECRET: 'test-only-session-secret' };
  const auth = createAuth(env, { dataDir });
  const password = `sb_auth=${auth._test.makeToken(auth.users.get('Steve'))}`;
  const store = createAccountStore({ file: path.join(dataDir, 'public-accounts.json') });
  const first = store.bind({ id: '123456789012345678', username: 'test.one' }, { uuid: 'c'.repeat(32), name: 'SampleOne' });
  const second = store.bind({ id: '123456789012345679', username: 'test.two' }, { uuid: 'd'.repeat(32), name: 'SampleTwo' });
  const cookies = [first, second].map(account => `sb_public=${store.session(account)}`);
  const port = await freePort(), base = `http://127.0.0.1:${port}`;
  const stateModule = pathToFileURL(createRequire(import.meta.url).resolve('@sky-guide/core/state.js')).href;
  const bootstrap = path.join(dataDir, 'bootstrap.mjs');
  fs.writeFileSync(bootstrap, `import { state, bus } from ${JSON.stringify(stateModule)};
    Object.assign(state, { status: 'ok', player: { name: 'Steve', uuid: '${uuid}' }, member: { uuid: '${uuid}', profileId: '${'b'.repeat(32)}', profileName: 'Apple' } });
    globalThis.fetch = async () => { throw new Error('External network disabled by test fixture'); };
    setInterval(() => { bus.emit('prices'); bus.emit('live', { marker: 'private-advisor-sentinel' }); }, 20).unref();
    await import(${JSON.stringify(new URL('../src/index.js', import.meta.url).href)});`);
  const child = spawn(process.execPath, [bootstrap], { cwd: new URL('..', import.meta.url), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...env, DATA_DIR: dataDir, PORT: String(port), GUEST_PLAYERS_PER_10MIN: '2',
      HYPIXEL_API_KEY: '', ANTHROPIC_API_KEY: '', PRICE_BACKFILL: '0', DISCORD_BOT_TOKEN: '', DISCORD_ALERTS_WEBHOOK: '', DISCORD_NEWS_WEBHOOK: '', DISCORD_EVENTS_WEBHOOK: '' } });
  let log = ''; child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
  const request = (url, { cookie = cookies[0], player = 'Steve', ...options } = {}) => fetch(base + url, {
    ...options, signal: options.signal || AbortSignal.timeout(4000),
    headers: { Cookie: cookie, 'X-SB-Player': player, 'X-Forwarded-For': '203.0.113.23', ...options.headers },
  });
  const close = async () => {
    child.kill(); await new Promise(resolve => { if (child.exitCode != null) resolve(); else child.once('exit', resolve); });
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
  try {
    for (let i = 0; i < 200; i++) {
      try { if ((await request('/healthz')).ok) return { request, cookies, password, close }; } catch { /* starting */ }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(log.slice(-1200));
  } catch (error) { await close(); throw error; }
}

test('Discord, other Discord accounts and guests share the browsing quota; password accounts retain access', { timeout: 20_000 }, async () => {
  const t = await server(); try {
    for (const player of ['TargetOne', 'TargetTwo']) assert.equal((await t.request('/api/players/stats', { player })).status, 200);
    const denied = await t.request('/api/players/stats', { player: 'TargetThree' });
    assert.equal(denied.status, 429); assert.equal((await denied.json()).errorCode, 'RATE');
    assert.equal((await t.request('/api/players/stats', { player: 'TargetThree', cookie: t.cookies[1] })).status, 429);
    assert.equal((await t.request('/api/players/stats', { player: 'TargetThree', cookie: '' })).status, 429);
    assert.equal((await t.request('/api/players/stats', { player: 'targetone' })).status, 200, 'revisiting a name remains allowed');
    assert.equal((await t.request('/api/players/stats', { player: 'TargetThree', cookie: t.password })).status, 200);
    const compare = await t.request('/api/compare?p=TargetThree/Apple&p=TargetFour/Pear');
    assert.deepEqual((await compare.json()).players.map(p => p.errorCode), ['RATE', 'RATE'], 'compare cannot bypass the same quota');
  } finally { await t.close(); }
});

test('implicit Discord home views are counted by the quota', { timeout: 20_000 }, async () => {
  const t = await server(); try {
    assert.equal((await t.request('/api/players/stats', { headers: { 'X-SB-Player': '' } })).status, 200);
    assert.equal((await t.request('/api/players/stats', { player: 'TargetOne' })).status, 200);
    assert.equal((await t.request('/api/players/stats', { player: 'TargetTwo' })).status, 429);
  } finally { await t.close(); }
});

async function stream(t, cookie) {
  const controller = new AbortController();
  const response = await t.request('/api/stream', { cookie, signal: controller.signal });
  assert.equal(response.status, 200);
  const reader = response.body.getReader(), timer = setTimeout(() => controller.abort(), 300);
  let text = '';
  try {
    while (true) { const part = await reader.read(); if (part.done) break; text += new TextDecoder().decode(part.value); }
  } catch (error) { if (!controller.signal.aborted) throw error; }
  finally { clearTimeout(timer); await reader.cancel().catch(() => {}); }
  return text;
}

test('Discord and guests receive price notifications but never owner advisor events; password owner still receives them', { timeout: 20_000 }, async () => {
  const t = await server(); try {
    for (const cookie of [t.cookies[0], '']) {
      const text = await stream(t, cookie);
      assert.match(text, /event: hello/); assert.match(text, /event: prices/);
      assert.doesNotMatch(text, /event: live|private-advisor-sentinel/);
    }
    const owner = await stream(t, t.password);
    assert.match(owner, /event: live/); assert.match(owner, /private-advisor-sentinel/);
  } finally { await t.close(); }
});
