import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createAuth } from '../src/auth.js';
import { createRoleStore, PRESETS } from '../src/roles.js';
import { createUserStore } from '../src/users.js';
import { createAccountStore } from '../src/account-store.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sb-roles-'));
const viaTunnel = { 'cf-connecting-ip': '203.0.113.5', 'x-forwarded-for': '203.0.113.5' };

test('роли: готовые заведены сразу, друга и просмотр удалить нельзя, права складываются', () => {
  const dir = tmp(), file = path.join(dir, 'roles.json');
  const store = createRoleStore({ file });
  assert.deepEqual(store.list().map(r => r.id), PRESETS.map(r => r.id));
  assert.deepEqual([...store.permsOf(['friend', 'plan-editor'])].sort(), ['advisor.use', 'plan.edit', 'plan.view']);
  // Старое общее право раскладывается на точечные, у действия сразу есть право чтения
  assert.deepEqual([...store.permsOf([store.create({ name: 'Старая', perms: ['server.view'] }).id])].sort(), ['server.errors', 'server.status', 'server.visits']);
  assert.deepEqual(store.create({ name: 'Публикатор', perms: ['hnews.publish'] }).perms, ['hnews.publish', 'hnews.read']);
  assert.throws(() => store.remove('friend'), /нельзя/);
  const r = store.create({ name: 'Модератор', color: '#112233', perms: ['server.view'] });
  assert.throws(() => store.create({ name: 'модератор' }), /уже есть/);
  assert.throws(() => store.create({ name: 'X', perms: ['root'] }), /право/);
  assert.throws(() => store.create({ name: 'X', color: 'red' }), /Цвет/);
  store.update(r.id, { name: 'Мод', perms: [] });
  assert.equal(createRoleStore({ file }).get(r.id).name, 'Мод'); // лежит в файле
  store.remove('plan-editor');
  assert.equal(createRoleStore({ file }).has('plan-editor'), false); // готовую «Редактор графа» можно убрать, она не вернётся
});

test('друзья из прежних ролей: friend и viewer переезжают в roles, владелец вне ролей', () => {
  const dir = tmp(), file = path.join(dir, 'users.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, users: [
    { name: 'OwnerCat', role: 'admin', sid: 'a', ver: 1 }, { name: 'Pal', role: 'friend', sid: 'b', ver: 1 }, { name: 'Watcher', role: 'viewer', sid: 'c', ver: 1 }] }));
  const s = createUserStore({ file, ownerName: 'OwnerCat' });
  assert.deepEqual(s.get('Pal').roles, ['friend']);
  assert.deepEqual(s.get('Watcher').roles, ['viewer']);
  assert.deepEqual(s.get('OwnerCat').roles, []);
  const u = s.update('Pal', { roles: ['viewer', 'plan-editor', 'viewer'] });
  assert.deepEqual(u.roles, ['viewer', 'plan-editor']);
  assert.equal(s.get('Pal').role, 'viewer'); // старое поле role остаётся для отката
  assert.equal(s.update('OwnerCat', { roles: ['friend'] }).roles.length, 0);
  assert.equal(s.dropRole('viewer'), 2);
  assert.deepEqual(s.get('Pal').roles, ['plan-editor']);
});

test('игрок из Discord: роли не теряются при повторном входе и снимаются вместе с ролью', () => {
  const store = createAccountStore();
  const user = { id: '123456789012345678', username: 'dark' }, mc = { uuid: 'a'.repeat(32), name: 'DarkMiner' };
  store.bind(user, mc);
  assert.equal(store.setRoles(user.id, ['plan-editor']).roles[0], 'plan-editor');
  assert.deepEqual(store.bind(user, mc).roles, ['plan-editor']);
  assert.equal(store.list()[0].name, 'DarkMiner');
  assert.equal(store.dropRole('plan-editor'), 1);
  assert.equal(store.byDiscord(user.id).roles, undefined);
});

test('requirePlanEditor и /api/me: владелец и держатель роли проходят, остальные нет', async () => {
  const dir = tmp();
  const app = express();
  const auth = createAuth({ PLAYER: 'OwnerCat', PUBLIC_VIEW: '0', SITE_PASSWORD: 'owner-pass' }, { dataDir: dir });
  app.use(auth.router);
  app.get('/api/plan', auth.requirePlanEditor, (req, res) => res.json({ ok: true, by: req.sbUser?.name }));
  const srv = app.listen(0); await new Promise(r => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const login = async (name, password) => {
    const r = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', headers: { ...viaTunnel, 'x-forwarded-proto': 'https', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ name, password }) });
    return (r.headers.getSetCookie() || []).map(c => c.split(';')[0]).filter(c => c.startsWith('sb_auth=')).join('; ');
  };
  try {
    auth.users.add({ name: 'Pal', roles: ['friend'] }); await auth.users.setPassword('Pal', 'pal-pass-1');
    const pal = await login('Pal', 'pal-pass-1'), owner = await login('OwnerCat', 'owner-pass');
    const call = (cookie, url = '/api/plan') => fetch(`${base}${url}`, { headers: { ...viaTunnel, cookie } });
    assert.equal((await call(owner)).status, 200);
    assert.equal((await call(pal)).status, 403);
    assert.equal((await (await call(pal, '/api/me')).json()).planEditor, false);
    auth.users.update('Pal', { roles: ['friend', 'plan-editor'] }); // выдали роль — вход заново не нужен
    assert.equal((await call(pal)).status, 200);
    const me = await (await call(pal, '/api/me')).json();
    assert.deepEqual([me.planEditor, me.advisor, me.serverView, me.admin], [true, true, false, false]);
    assert.deepEqual(me.roleTags.map(r => r.name), ['Друг', 'Редактор графа']);
    auth.roles.update('plan-editor', { perms: [] }); // забрали право у роли — пропало у всех
    assert.equal((await call(pal)).status, 403);
  } finally { srv.close(); }
});

test('страница /account: владелец выдаёт роли, обычный друг ролей не видит и не может их менять', async () => {
  const dir = tmp();
  const app = express();
  const auth = createAuth({ PLAYER: 'OwnerCat', PUBLIC_VIEW: '0', SITE_PASSWORD: 'owner-pass' }, { dataDir: dir });
  app.use(auth.router);
  const srv = app.listen(0); await new Promise(r => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (url, body, cookie) => fetch(`${base}${url}`, { method: 'POST', redirect: 'manual', headers: { ...viaTunnel, 'x-forwarded-proto': 'https', 'content-type': 'application/x-www-form-urlencoded', cookie }, body: new URLSearchParams(body) });
  const cookieOf = r => (r.headers.getSetCookie() || []).map(c => c.split(';')[0]).filter(c => c.startsWith('sb_auth=')).join('; ');
  try {
    const owner = cookieOf(await post('/login', { name: 'OwnerCat', password: 'owner-pass' }));
    assert.equal((await post('/account/users', { name: 'Pal', roles: 'friend' }, owner)).status, 303);
    const html = await (await fetch(`${base}/account`, { headers: { ...viaTunnel, cookie: owner } })).text();
    assert.match(html, /Редактор графа/); assert.match(html, /name="roles" value="plan-editor"/); assert.match(html, /Новая роль/);
    assert.deepEqual(auth.users.get('Pal').roles, ['friend']); // в форме по умолчанию отмечен «Друг»
    const body = new URLSearchParams({ name: 'Pal', rolesForm: '1', profile: '' }); body.append('roles', 'plan-editor'); body.append('roles', 'ghost');
    await fetch(`${base}/account/users/update`, { method: 'POST', redirect: 'manual', headers: { ...viaTunnel, 'x-forwarded-proto': 'https', 'content-type': 'application/x-www-form-urlencoded', cookie: owner }, body });
    assert.deepEqual(auth.users.get('Pal').roles, ['plan-editor']); // неизвестная роль отброшена
    await post('/account/roles', { name: 'Тестовая', color: '#abcdef', perms: 'server.view' }, owner);
    assert.ok(auth.roles.list().some(r => r.name === 'Тестовая' && r.perms.join() === 'server.status,server.visits,server.errors'));
    await auth.users.setPassword('Pal', 'pal-pass-1');
    const pal = cookieOf(await post('/login', { name: 'Pal', password: 'pal-pass-1' }));
    const mine = await (await fetch(`${base}/account`, { headers: { ...viaTunnel, cookie: pal } })).text();
    assert.doesNotMatch(mine, /Новая роль/);
    const id = auth.roles.list().find(r => r.name === 'Тестовая').id;
    await post('/account/roles/delete', { id }, pal);
    assert.ok(auth.roles.has(id)); // друг удалить не может
    await post('/account/roles/delete', { id }, owner);
    assert.equal(auth.roles.has(id), false);
  } finally { srv.close(); }
});

test('страница /account: аккаунты сайта отдельно, Discord-вход того же ника — внутри его карточки, остальные — «Игроки через Discord»', async () => {
  const dir = tmp();
  const app = express();
  const auth = createAuth({ PLAYER: 'OwnerCat', PUBLIC_VIEW: '0', SITE_PASSWORD: 'owner-pass' }, { dataDir: dir });
  const store = createAccountStore({ file: path.join(dir, 'public-accounts.json') });
  store.bind({ id: '123456789012345678', username: 'owner.discord' }, { uuid: 'a'.repeat(32), name: 'ownercat' });
  store.bind({ id: '123456789012345679', username: 'guest.discord' }, { uuid: 'b'.repeat(32), name: 'Visitor' });
  const listed = store.list();
  assert.ok(listed.every(a => a.firstAt && a.lastAt && a.uuid)); // дата первого и последнего входа пишутся
  auth.setPublicAccounts({ enabled: () => false, identity: () => null, logout() {}, loginLink: () => '', list: () => store.list().map(a => ({ ...a, verified: a.name === 'Visitor' })), setRoles: (id, r) => store.setRoles(id, r), dropRole: () => 0 });
  app.use(auth.router);
  const srv = app.listen(0); await new Promise(r => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (url, body, cookie) => fetch(`${base}${url}`, { method: 'POST', redirect: 'manual', headers: { ...viaTunnel, 'x-forwarded-proto': 'https', 'content-type': 'application/x-www-form-urlencoded', cookie }, body: new URLSearchParams(body) });
  const cookieOf = r => (r.headers.getSetCookie() || []).map(c => c.split(';')[0]).filter(c => c.startsWith('sb_auth=')).join('; ');
  try {
    const owner = cookieOf(await post('/login', { name: 'OwnerCat', password: 'owner-pass' }));
    const html = await (await fetch(`${base}/account`, { headers: { ...viaTunnel, cookie: owner } })).text();
    const site = html.slice(html.indexOf('Аккаунты сайта'), html.indexOf('Игроки через Discord'));
    const discord = html.slice(html.indexOf('Игроки через Discord'), html.indexOf('<h2>Роли</h2>'));
    assert.match(site, /owner\.discord/); // Discord-вход владельца — в его карточке
    assert.match(site, /второй способ входа/);
    assert.doesNotMatch(discord, /owner\.discord/); // и не отдельной строкой
    assert.match(discord, /Visitor/); assert.match(discord, /guest\.discord/); assert.match(discord, /подтверждён на сервере Discord/);
    assert.match(discord, /Всего: 1/);
  } finally { srv.close(); }
});
