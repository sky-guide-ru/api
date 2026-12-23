import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createAccountStore } from '../src/account-store.js';
import { freePort } from './_free-port.js';

for (const hidden of [false, true]) test(`real server checks UUID before granting public profile access (hidden=${hidden})`, { timeout: 60_000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sky-account-access-'));
  const uuid = '0123456789abcdef0123456789abcdef';
  const profiles = { success: true, profiles: [{ profile_id: 'b'.repeat(32), cute_name: 'Apple', selected: true,
    members: { [uuid]: { player_data: { experience: {} }, profile: { last_save: Date.now() } } } }] };
  fs.writeFileSync(path.join(dataDir, 'fixture-profiles.json'), JSON.stringify(profiles));
  const store = createAccountStore({ file: path.join(dataDir, 'public-accounts.json') });
  const wrong = store.bind({ id: '123456789012345678', username: 'test.user' }, { uuid: 'c'.repeat(32), name: 'Steve' });
  const cookie = `sb_public=${store.session(wrong)}`;
  const port = await freePort(), base = `http://127.0.0.1:${port}`;
  const bootstrap = path.join(dataDir, 'bootstrap.mjs');
  const stateModule = pathToFileURL(createRequire(import.meta.url).resolve('@sky-guide/core/state.js')).href;
  fs.writeFileSync(bootstrap, `import { state } from ${JSON.stringify(stateModule)};
    Object.assign(state, { status: 'ok', player: { name: 'Steve', uuid: '${uuid}' }, member: { uuid: '${uuid}', profileId: '${'b'.repeat(32)}', profileName: 'Apple' }, feed: [{ type: 'private' }], history: [{ t: Date.now(), nw: 123 }] });
    await import(${JSON.stringify(new URL('../src/index.js', import.meta.url).href)});`);
  const child = spawn(process.execPath, [bootstrap], { cwd: new URL('..', import.meta.url), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), PLAYER: 'Steve', AUTH_LOCAL: '0', SITE_PASSWORD: 'test-only-password',
      HIDDEN_PLAYERS: hidden ? 'Steve' : '', HYPIXEL_API_KEY: '', ANTHROPIC_API_KEY: '', PRICE_BACKFILL: '0', DISCORD_BOT_TOKEN: '', DISCORD_ALERTS_WEBHOOK: '', DISCORD_NEWS_WEBHOOK: '', DISCORD_EVENTS_WEBHOOK: '' } });
  let log = ''; child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
  try {
    let state;
    for (let i = 0; i < 250; i++) {
      try { const response = await fetch(`${base}/api/state`, { headers: { cookie } }); state = await response.json(); if (state.member || (hidden && state.errorCode === 'HIDDEN')) break; } catch { /* starting */ }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (hidden) { assert.equal(state.errorCode, 'HIDDEN', log.slice(-1200)); assert.equal(state.member, null); }
    else assert.ok(state?.member, log.slice(-1200));
    assert.equal(state.view.owner, false, 'recycled Minecraft name is not proof of UUID ownership');
    assert.deepEqual(state.feed, []); assert.deepEqual(state.history, []);
    const write = await fetch(`${base}/api/collectibles/marks`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'fairy', id: 'hub:1,2,3', value: true }) });
    assert.equal(write.status, 403);
    assert.equal((await fetch(`${base}/v1/account/discord/settings`, { headers: { cookie } })).status, 403);
    // Игрок из Discord страницу /account не видит вовсе (там люди, роли, ключи) — его уводит на главную
    const account = await fetch(`${base}/account`, { headers: { cookie }, redirect: 'manual' });
    assert.equal(account.status, 303); assert.equal(account.headers.get('location'), '/');
    const me = await (await fetch(`${base}/api/me`, { headers: { cookie } })).json();
    assert.equal(me.admin, false); assert.deepEqual(me.users, []); assert.deepEqual(me.perms, []); assert.equal(me.advisor, false);
  } finally {
    child.kill(); await new Promise(resolve => { if (child.exitCode != null) resolve(); else child.once('exit', resolve); });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
