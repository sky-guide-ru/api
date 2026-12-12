// Справочник на сервере: сборка по расписанию, сохранение, ошибки источников, отчёт владельцу, ручки /v1/catalog.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { buildCatalog, priceCard } from '@sky-guide/core/catalog/index.js';
import { createCatalogJob, mountCatalogRoutes } from '../src/catalog.js';
import { itemPage, wikiHome, itemSection, mobList, mobPage } from '@sky-guide/core/wiki/index.js';
import { createV1 } from '../src/v1/index.js';
import { createKeyStore } from '../src/v1/keys.js';

const hyItems = { lastUpdated: 1, items: [{ id: 'HYPERION', name: 'Hyperion', tier: 'LEGENDARY', category: 'SWORD', stats: { DAMAGE: 260 } }, { id: 'ENCHANTED_DIAMOND', name: 'Enchanted Diamond', tier: 'UNCOMMON' }] };
const neu = { items: new Map([['HYPERION', { id: 'HYPERION', name: 'Hyperion', lore: [], recipes: [], recipe: { A1: 'ENCHANTED_DIAMOND:8' } }]]), constants: {} };
const fetchOk = { items: async () => hyItems, skills: async () => ({ skills: {} }), collections: async () => ({ collections: {} }), election: async () => null, bingo: async () => null };

function makeJob(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-cat-'));
  let now = Date.UTC(2026, 11, 3);
  const job = createCatalogJob({ dataDir: dir, fetch: fetchOk, neu: () => neu, loadSkyhanni: async () => ({ constants: {}, islandGraphs: {} }), build: buildCatalog, clock: () => now, log: () => {}, ...over });
  return { job, dir, tick: ms => { now += ms; } };
}

test('первая сборка сразу, следующая — через сутки; файл переживает перезапуск', async () => {
  const { job, dir, tick } = makeJob();
  assert.equal(job.due(), true);
  await job.tick();
  assert.equal(job.item('HYPERION').stats.damage, 260);
  assert.ok(fs.existsSync(path.join(dir, 'catalog', 'catalog.json.gz')));
  assert.equal(job.due(), false);
  tick(23 * 3600_000); assert.equal(job.due(), false);
  tick(3600_000); assert.equal(job.due(), true);
  await job.run();
  assert.ok(fs.existsSync(path.join(dir, 'catalog', 'catalog-prev.json.gz')));
  assert.equal(job.status().history.length, 2);
  assert.equal(job.report().diff.addedCount, 0, 'вторая сборка сравнивается с первой');
  const again = createCatalogJob({ dataDir: dir, fetch: fetchOk, neu: () => neu, loadSkyhanni: async () => ({}), build: buildCatalog, log: () => {} });
  assert.equal(again.meta().version, job.meta().version);
  assert.equal(again.status().history.length, 2);
});

test('после обновления core справочник пересобирается сразу, а не через сутки', async () => {
  // часы те же, что у первой сборки: иначе через сутки после даты теста «пора» станет правдой само
  const { job, dir } = makeJob({ coreVersion: '0.4.0' });
  const clock = () => job.meta().builtAt + 60_000;
  await job.run();
  assert.equal(job.meta().core, '0.4.0');
  assert.equal(job.due(), false);
  const same = createCatalogJob({ dataDir: dir, coreVersion: '0.4.0', clock, fetch: fetchOk, neu: () => neu, loadSkyhanni: async () => ({}), build: buildCatalog, log: () => {} });
  assert.equal(same.due(), false, 'та же версия — ждём суток');
  const fresh = createCatalogJob({ dataDir: dir, coreVersion: '0.4.5', clock, fetch: fetchOk, neu: () => neu, loadSkyhanni: async () => ({}), build: buildCatalog, log: () => {} });
  assert.equal(fresh.due(), true, 'новая версия core — пересобрать');
  await fresh.tick();
  assert.equal(fresh.meta().core, '0.4.5');
  assert.equal(fresh.status().history[0].reason, 'новая версия core');
  assert.equal(fresh.due(), false);
});

test('источник не ответил — прошлый справочник остаётся, ошибка видна, повтор не чаще раза в час', async () => {
  const { job, tick } = makeJob();
  await job.run();
  const v = job.meta().version;
  let fail = true;
  const broken = createCatalogJob({ dataDir: null, fetch: { ...fetchOk, items: async () => { if (fail) throw new Error('Hypixel 502'); return hyItems; } }, neu: () => neu, loadSkyhanni: async () => ({}), build: buildCatalog, log: () => {} });
  await assert.rejects(broken.run(), /502/);
  assert.equal(broken.status().lastError.message, 'Hypixel 502');
  assert.equal(broken.get(), null);
  assert.equal(broken.due(), false, 'сразу после ошибки не долбим Hypixel');
  assert.equal(job.meta().version, v);
  fail = false; tick(0);
  const noNeu = createCatalogJob({ dataDir: null, fetch: fetchOk, neu: () => ({ items: new Map() }), loadSkyhanni: async () => ({}), build: buildCatalog, log: () => {} });
  await assert.rejects(noNeu.run(), /NEU/);
});

test('отчёт и пересборка — только владельцу', async () => {
  const { job } = makeJob();
  await job.run();
  const app = express();
  let admin = false;
  mountCatalogRoutes(app, { job, requireAdmin: (req, res, next) => (admin ? next() : res.status(403).end()) });
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/admin/catalog`)).status, 403);
    admin = true;
    const r = await (await fetch(`${base}/api/admin/catalog`)).json();
    assert.equal(r.report.totals.items, 2);
    assert.ok(r.version && r.history.length === 1);
    const p = await fetch(`${base}/api/admin/catalog/rebuild`, { method: 'POST' });
    assert.equal(p.status, 202);
  } finally { srv.close(); }
});

test('/v1/catalog и карточка с ценами', async () => {
  const { job } = makeJob();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-cat-v1-'));
  const d = {
    keys: createKeyStore({ dataDir: dir }), clientIp: () => '127.0.0.1', open: () => true, openPerMin: 1000,
    catalog: { meta: () => job.meta(), item: id => { const c = job.item(id); return c ? { ...c, price: priceCard(c.id, job.get(), { info: () => null }) } : null; } },
    wiki: { item: id => { const c = job.item(id); return c ? itemPage(c.id, job.get(), {}) : null; }, home: () => wikiHome(job.get()), section: id => itemSection(job.get(), id), mobs: () => mobList(job.get()), mob: id => mobPage(id, job.get()) },
  };
  const app = express(); app.use('/v1', createV1(d));
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.equal((await fetch(`${base}/v1/catalog`)).status, 503, 'пока не собран — 503');
    await job.run();
    const m = await fetch(`${base}/v1/catalog`);
    assert.equal(m.headers.get('etag'), `"${job.meta().version}"`);
    const c = await (await fetch(`${base}/v1/catalog/items/HYPERION`)).json();
    assert.deepEqual(c.sources, ['craft:HYPERION']);
    assert.equal(c.price.craft, null, 'без цен на рынке себестоимость не считается');
    assert.equal((await fetch(`${base}/v1/catalog/items/NOPE`)).status, 404);
    const w = await (await fetch(`${base}/v1/wiki/items/HYPERION`)).json();
    assert.equal(w.id, 'HYPERION');
    assert.ok(Array.isArray(w.ways) && w.ways[0].kind === 'craft', 'страница вики: способ — крафт');
    assert.equal((await fetch(`${base}/v1/wiki/items/NOPE`)).status, 404);
    const h = await (await fetch(`${base}/v1/wiki`)).json();
    assert.equal(h.sections.find(s => s.id === 'weapon').count, 1, 'главная вики: Hyperion в «Оружии»');
    const s = await (await fetch(`${base}/v1/wiki/sections/weapon`)).json();
    assert.equal(s.rows[0][0], 'HYPERION');
    assert.equal((await fetch(`${base}/v1/wiki/sections/nope`)).status, 404);
    assert.equal((await fetch(`${base}/v1/wiki/mobs/bad%20id`)).status, 400);
    assert.ok(Array.isArray(await (await fetch(`${base}/v1/wiki/mobs`)).json()));
  } finally { srv.close(); }
});

test('таблицы вики идут в сборку справочника; вики не ответила — сборка без неё', async () => {
  const wikiData = { catacombs_loot: [{ entry: 'Hyperion', json: JSON.stringify({ floor: '7', chest: 'Bedrock', average_chance_no_bonuses: '0.1%' }) }] };
  const { job } = makeJob({ loadWiki: async () => ({ data: wikiData }) });
  await job.run();
  assert.ok(job.get().items.HYPERION.sources.includes('dungeon_chest:HYPERION'), 'лут сундука из вики');
  const { job: broken } = makeJob({ loadWiki: async () => { throw new Error('вики 503'); } });
  await broken.run();
  assert.ok(broken.get().items.HYPERION, 'без вики справочник всё равно собран');
});

// Слежение за Hypixel: правки не из Hypixel ждут «Принять»; обновление Hypixel → пересборка сразу
const fakeWatch = {
  watchDiff: (prev, cat) => ({ hypixel: [], other: Object.keys(cat.items).filter(id => prev.items[id] && cat.items[id].name !== prev.items[id].name).map(id => ({ id, name: cat.items[id].name, field: 'name', from: 'neu', before: prev.items[id].name, after: cat.items[id].name, key: `${id}|name|x` })) }),
  holdUnreviewed: (cat, prev, other, dec) => other.map(c => { if (dec[c.key] !== 'accepted') cat.items[c.id].name = c.before; return { ...c, status: dec[c.key] || 'wait' }; }),
};

test('слежение: правка из NEU держится до «Принять», вердикт Claude виден, lastUpdated Hypixel → пересборка', async () => {
  let hy = hyItems;
  const { job } = makeJob({ watch: fakeWatch, fetch: { ...fetchOk, items: async () => hy } });
  await job.run();
  assert.equal(await job.checkHypixel(), null, 'Hypixel не обновлялся — сборки нет');
  hy = { lastUpdated: 2, items: hyItems.items.map(i => (i.id === 'HYPERION' ? { ...i, name: 'Hyperion X' } : i)) };
  await job.checkHypixel();
  assert.equal(job.status().history.length, 2);
  assert.equal(job.status().history[0].reason, 'обновление Hypixel');
  const w = job.status().watch;
  assert.equal(w.pending, 1);
  assert.equal(job.item('HYPERION').name, 'Hyperion', 'до решения — прошлое значение');
  assert.equal(job.queue().length, 1);
  job.verdict('HYPERION|name|x', { verdict: 'ok', why: 'совпадает с игрой' });
  assert.equal(job.status().watch.other[0].status, 'checked');
  assert.equal(job.queue().length, 0);
  job.decide('HYPERION|name|x', 'accept');
  assert.equal(job.item('HYPERION').name, 'Hyperion X');
  assert.equal(job.status().watch.pending, 0);
  assert.throws(() => job.decide('nope', 'accept'), /не найдена/);
});

test('слежение: сборка новой версией core правки не держит', async () => {
  let hy = hyItems;
  const fetch = { ...fetchOk, items: async () => hy };
  const { job, dir } = makeJob({ watch: fakeWatch, coreVersion: '1', fetch });
  await job.run();
  hy = { lastUpdated: 2, items: hyItems.items.map(i => (i.id === 'HYPERION' ? { ...i, name: 'Hyperion X' } : i)) };
  const next = createCatalogJob({ dataDir: dir, fetch, neu: () => neu, loadSkyhanni: async () => ({ constants: {}, islandGraphs: {} }), build: buildCatalog, log: () => {}, watch: fakeWatch, coreVersion: '2' });
  await next.run({ reason: 'новая версия core' });
  assert.equal(next.item('HYPERION').name, 'Hyperion X');
});
