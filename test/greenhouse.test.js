// Адреса раздела «Greenhouse»: данные, список посадки, прибыль, проверка и подбор, отметки только в своём профиле
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { config } from '@sky-guide/core/config.js';
import { _resetGreenhouseState } from '@sky-guide/core/greenhouse/state.js';
import { mountGreenhouseRoutes, greenhousePublic } from '../src/mount/greenhouse.js';

const item = (id, name, kind = 'mutation') => ({ id, name, kind, rarity: 'COMMON' });
const CAT = {
  items: { WHEAT: item('WHEAT', 'Wheat', 'material'), ALPHA: item('ALPHA', 'Alpha'), RING: item('RING', 'Ring') },
  sources: {
    a: { kind: 'mutation', output: 'ALPHA', inputs: [{ id: 'WHEAT', count: 2 }], surface: 'Farmland', stages: 4, chance: 25, spreads: 8, drops: [{ id: 'WHEAT', count: 100 }] },
    r: { kind: 'mutation', output: 'RING', inputs: [{ id: 'ALPHA', count: 8 }], surface: 'Farmland', stages: 8, chance: 20, spreads: 6, drops: [] },
  },
};

async function withApp(o, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-api-'));
  const was = config.dataDir; config.dataDir = dir; _resetGreenhouseState();
  const app = express();
  let ready = true;
  mountGreenhouseRoutes(app, {
    getView: async req => ({ member: { uuid: 'u1', garden: { upgrades: { GROWTH_SPEED: 3 } }, inv: { sacks: {} } }, self: req.headers['x-self'] === '1' }),
    isGuest: req => req.headers['x-guest'] === '1',
    catalog: () => (ready ? CAT : null), price: id => ({ WHEAT: 2, ALPHA: 500 }[id] || 0), cost: id => ({ ALPHA: 600 }[id] || 0), planEveryMs: o.planEveryMs ?? 0,
  });
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (url, body, headers = {}) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try { await fn({ base, post, off: () => { ready = false; } }); }
  finally { srv.close(); config.dataDir = was; _resetGreenhouseState(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('данные раздела: игрок, гость, справочник не готов', () => withApp({}, async ({ base, off }) => {
  const me = await (await fetch(`${base}/api/greenhouse`, { headers: { 'x-self': '1' } })).json();
  assert.equal(me.mutations.length, 2);
  assert.equal(me.personal.speed, 3);
  assert.equal(me.canSave, true);
  assert.deepEqual(me.prices, { ALPHA: 500, WHEAT: 2 });
  const friend = await (await fetch(`${base}/api/greenhouse`)).json();
  assert.equal(friend.canSave, false);
  const guest = await (await fetch(`${base}/api/greenhouse`, { headers: { 'x-guest': '1' } })).json();
  assert.equal(guest.personal.guest, true);
  assert.equal(greenhousePublic({ catalog: CAT, price: () => 0 }).personal, undefined);
  off();
  assert.equal((await fetch(`${base}/api/greenhouse`)).status, 503);
}));

test('список посадки и прибыль', () => withApp({}, async ({ base }) => {
  const list = await (await fetch(`${base}/api/greenhouse/list?target=RING&have=bad%20id`)).json();
  assert.deepEqual(list.steps.map(s => s.id), ['ALPHA', 'RING']);
  assert.equal((await fetch(`${base}/api/greenhouse/list?target=NOPE`)).status, 404);
  const p = await (await fetch(`${base}/api/greenhouse/profit?ff=100&speed=9&unique=99`)).json();
  assert.equal(p.unique, 10);
  assert.equal(p.rows.find(r => r.id === 'RING').wear, 600 * 8 / 8);
}));

test('проверка и подбор посадки', () => withApp({}, async ({ post }) => {
  const chk = await (await post('/api/greenhouse/check', { cells: { 0: 'WHEAT', 2: 'WHEAT', 9: '<script>' }, target: 'ALPHA' })).json();
  assert.equal(chk.target.spots.length, 2);
  assert.equal(chk.used, 2);
  // песочница: кадры по циклам и среднее по прогонам; пустая сетка — отказ
  const sim = await (await post('/api/greenhouse/sim', { cells: { 0: 'WHEAT', 2: 'WHEAT' }, cycles: 20 })).json();
  assert.equal(sim.frames.length, 21);
  assert.ok(sim.average.some(a => a.id === 'ALPHA'));
  await new Promise(r => setTimeout(r, 750));
  assert.equal((await post('/api/greenhouse/sim', { cells: {} })).status, 400);
  await new Promise(r => setTimeout(r, 750));
  const open = []; for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) open.push(y * 10 + x);
  const plan = await (await post('/api/greenhouse/plan', { targets: ['RING'], open })).json();
  assert.deepEqual(plan.targets[0].spots, [[1, 1]]);
  assert.equal(Object.keys(plan.cells).length, 8);
  assert.equal((await post('/api/greenhouse/plan', { targets: ['NOPE'] })).status, 400);
  // путь по этапам: соседи-мутации раньше цели, запас из Sacks пропускает этап
  const path = await (await post('/api/greenhouse/stages', { target: 'RING' })).json();
  assert.equal(path.stages[0].id, 'ALPHA');
  assert.equal(path.stages.at(-1).id, 'RING');
  assert.ok(path.stages.at(-1).spots >= 1 && Object.keys(path.stages.at(-1).cells).length > 0);
  const rich = await (await post('/api/greenhouse/stages', { target: 'RING', stock: { ALPHA: 99, 'bad id': 5 } })).json();
  assert.equal(rich.stages.find(x => x.id === 'ALPHA').skip, true);
  assert.equal((await post('/api/greenhouse/stages', { target: 'NOPE' })).status, 404);
}));

test('подбор: не чаще одного запроса с адреса за раз, повтор отдаётся из памяти', () => withApp({ planEveryMs: 60_000 }, async ({ post }) => {
  assert.equal((await post('/api/greenhouse/plan', { targets: ['ALPHA'], open: [0, 1, 2] })).status, 200);
  assert.equal((await post('/api/greenhouse/plan', { targets: ['ALPHA'], open: [0, 1, 2] })).status, 200);
  assert.equal((await post('/api/greenhouse/plan', { targets: ['ALPHA'], open: [0, 1, 2, 3] })).status, 429);
}));

test('отметки сохраняются только в своём профиле', () => withApp({}, async ({ base, post }) => {
  assert.equal((await post('/api/greenhouse/state', { known: ['ALPHA'] })).status, 403);
  assert.equal((await post('/api/greenhouse/state', { known: ['ALPHA'] }, { 'x-guest': '1', 'x-self': '1' })).status, 403);
  const saved = await (await post('/api/greenhouse/state', { known: ['ALPHA', 'bad id'], open: [1, 2, 500] }, { 'x-self': '1' })).json();
  assert.deepEqual(saved, { known: ['ALPHA'], open: [1, 2], cells: null });
  const me = await (await fetch(`${base}/api/greenhouse`, { headers: { 'x-self': '1' } })).json();
  assert.deepEqual(me.state.known, ['ALPHA']);
  assert.deepEqual(me.state.open, [1, 2]);
}));
