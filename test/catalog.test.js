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
    keys: { check: () => ({ ok: false, code: 'BAD_KEY' }) }, clientIp: () => '127.0.0.1', open: () => true, openPerMin: 1000,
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

// «Было → Стало» и категории правок (core catalog/watch-diff.js): реальный модуль core, не подделка
test('слежение: категории, «Было → Стало», косметика отдельно, полные данные правки', async () => {
  const core = await import('@sky-guide/core/catalog/index.js');
  const watch = { watchDiff: core.watchDiff, holdUnreviewed: core.holdUnreviewed, annotate: core.annotate, FIELD_LABEL: core.FIELD_LABEL };
  const ab = (name, desc) => [{ kind: 'ability', name, trigger: 'RIGHT CLICK', button: 'right', desc }];
  let edit = null;
  const build = a => { const c = buildCatalog(a); if (edit) edit(c); return c; };
  const { job, tick } = makeJob({ watch, build });
  edit = c => { const h = c.items.HYPERION; h.abilities = ab('Wither Impact', 'Teleports 10 blocks.'); h.effects = ['Deals +10% damage.', 'Right-click to equip!']; h.from = { ...h.from, abilities: 'neu', effects: 'neu' }; };
  await job.run();
  edit = c => { const h = c.items.HYPERION; h.abilities = ab('Shadow Fury', 'Rapidly teleports.'); h.effects = ['Deals +10% damage.']; h.from = { ...h.from, abilities: 'neu', effects: 'neu' }; };
  tick(1000);
  await job.run();
  const w = job.watchView();
  const row = w.other.find(r => r.field === 'abilities');
  assert.equal(row.category, 'critical');
  assert.ok(!row.text.includes('[object Object]') && !row.text.includes('порядок'), row.text);
  assert.match(row.text, /Wither Impact.*→.*Shadow Fury/);
  assert.ok(row.diff[0].words.some(x => x.t === 'add'));
  assert.equal(row.title, 'Hyperion · способности');
  assert.equal(w.cosmetic.length, 1, 'Right-click — косметика, вне очереди');
  assert.equal(w.other.filter(r => r.field === 'effects').length, 0);
  assert.deepEqual(w.categories, { critical: 1 });
  assert.equal(job.item('HYPERION').abilities[0].name, 'Wither Impact', 'до «Принять» — прошлое значение');
  assert.deepEqual(job.item('HYPERION').effects, ['Deals +10% damage.'], 'косметика входит сразу');
  assert.ok(job.queue().every(c => c.category !== 'cosmetic'));
  assert.equal(job.queue()[0].category, 'critical');
  const d = job.detail(row.id);
  assert.equal(d.before[0].name, 'Wither Impact');
  assert.equal(d.after[0].name, 'Shadow Fury');
  assert.equal(d.card.name, 'Hyperion');
  assert.match(d.source, /NotEnoughUpdates-REPO\/blob\/master\/items\/HYPERION\.json/);
  assert.throws(() => job.detail('nope'), /не найдена/);
  // косметику можно отклонить: вернётся прежнее значение, в следующей сборке она придержана
  job.decide(w.cosmetic[0].id, 'reject');
  assert.deepEqual(job.item('HYPERION').effects, ['Deals +10% damage.', 'Right-click to equip!']);
  assert.equal(job.watchView().cosmetic[0].status, 'rejected');
});

// Ревью Codex 15.12: защита от исчезновения, новая версия core, пропавшая вещь
test('слежение: обрезанные данные источника — сборка отклонена, сайт на прошлой версии', async () => {
  const core = await import('@sky-guide/core/catalog/index.js');
  const watch = { watchDiff: core.watchDiff, watchGuard: core.watchGuard, holdUnreviewed: core.holdUnreviewed, annotate: core.annotate, FIELD_LABEL: core.FIELD_LABEL };
  let cut = false;
  const build = a => { const c = buildCatalog(a); if (cut) c.edges = c.edges.slice(0, Math.floor(c.edges.length / 2)); return c; };
  const { job, tick } = makeJob({ watch, build });
  await job.run();
  const v = job.get().version;
  cut = true; tick(1000);
  await assert.rejects(job.run(), /отклонена защитой: пропало связей графа/);
  assert.equal(job.get().version, v, 'прошлый справочник остаётся');
  assert.ok(job.status().lastError.guard);
  assert.match(job.watchView()?.guard?.reasons?.[0] || job.status().lastError.message, /связей графа/);
  assert.equal(await job.checkHypixel(), null, 'после отказа — не чаще раза в час');
  // владелец принял сборку: защита пропускает одну
  job.acceptGuard(job.watchView().guard.hash);
  tick(1000);
  await job.run();
  assert.notEqual(job.get().version, v);
  assert.equal(job.watchView().guard, null);
  assert.throws(() => job.acceptGuard(), /ничего не держит/);
});

test('слежение: «Принять сборку» привязано к содержимому — другая обрезанная сборка снова отклоняется', async () => {
  // сценарий владельца 15.12: 174 связи → пропала половина → «Принять» → пришла другая сборка без трёх четвертей → прошла
  const core = await import('@sky-guide/core/catalog/index.js');
  const watch = { watchDiff: core.watchDiff, watchGuard: core.watchGuard, holdUnreviewed: core.holdUnreviewed, annotate: core.annotate, FIELD_LABEL: core.FIELD_LABEL };
  let keep = 1;
  const build = a => { const c = buildCatalog(a); c.edges = c.edges.slice(0, Math.floor(c.edges.length * keep)); return c; };
  const { job, tick } = makeJob({ watch, build });
  await job.run();
  const v = job.get().version, all = job.get().edges.length;
  keep = 0.5; tick(1000);
  await assert.rejects(job.run(), /отклонена защитой/);
  const h1 = job.watchView().guard.hash;
  assert.ok(h1, 'у отклонённой сборки есть отпечаток');
  job.acceptGuard(h1);
  assert.equal(job.watchView().guard.accepted, true);
  keep = 0.25; tick(1000);
  await assert.rejects(job.run(), /отклонена защитой/, 'другая сборка — подтверждение не действует');
  assert.equal(job.get().version, v, 'сайт на прошлой версии');
  assert.notEqual(job.watchView().guard.hash, h1);
  assert.equal(job.watchView().guard.accepted, false, 'нужно новое подтверждение');
  // подтверждена именно эта сборка — проходит одна, ровно она
  job.acceptGuard(job.watchView().guard.hash);
  tick(1000);
  await job.run();
  assert.equal(job.get().edges.length, Math.floor(all * 0.25));
  assert.ok(job.watchView().graph.lost.edges > 0, 'сколько связей пропало — видно на странице');
  assert.equal(job.watchView().guard, null);
});

test('слежение: устаревшая вкладка — «Принять» с отпечатком другой сборки отклоняется (409)', async () => {
  const core = await import('@sky-guide/core/catalog/index.js');
  const watch = { watchDiff: core.watchDiff, watchGuard: core.watchGuard, holdUnreviewed: core.holdUnreviewed, annotate: core.annotate, FIELD_LABEL: core.FIELD_LABEL };
  let keep = 1;
  const build = a => { const c = buildCatalog(a); c.edges = c.edges.slice(0, Math.floor(c.edges.length * keep)); return c; };
  const { job, tick } = makeJob({ watch, build });
  await job.run();
  const v = job.get().version;
  keep = 0.5; tick(1000);
  await assert.rejects(job.run(), /отклонена защитой/);
  const seen = job.watchView().guard.hash; // владелец открыл страницу со сборкой A
  keep = 0.25; tick(1000);
  await assert.rejects(job.run(), /отклонена защитой/); // сервер уже отклонил B
  assert.throws(() => job.acceptGuard(seen), e => e.status === 409 && /другую сборку/.test(e.message));
  assert.throws(() => job.acceptGuard(''), e => e.status === 409, 'без отпечатка не принимается');
  assert.equal(job.watchView().guard.accepted, false);
  tick(1000);
  await assert.rejects(job.run(), /отклонена защитой/, 'B не подтверждена');
  assert.equal(job.get().version, v);
});

test('слежение: подтверждение сгорает после обычной успешной сборки — вернувшаяся A снова ждёт', async () => {
  const core = await import('@sky-guide/core/catalog/index.js');
  const watch = { watchDiff: core.watchDiff, watchGuard: core.watchGuard, holdUnreviewed: core.holdUnreviewed, annotate: core.annotate, FIELD_LABEL: core.FIELD_LABEL };
  let keep = 1;
  const build = a => { const c = buildCatalog(a); c.edges = c.edges.slice(0, Math.floor(c.edges.length * keep)); return c; };
  const { job, tick } = makeJob({ watch, build });
  await job.run();
  keep = 0.5; tick(1000);
  await assert.rejects(job.run(), /отклонена защитой/);
  job.acceptGuard(job.watchView().guard.hash); // подтверждена A
  keep = 1; tick(1000);
  await job.run(); // источник починился: обычная сборка прошла
  const v = job.get().version;
  assert.equal(job.watchView().guard, null);
  keep = 0.5; tick(1000);
  await assert.rejects(job.run(), /отклонена защитой/, 'та же A позже — снова нужно подтверждение');
  assert.equal(job.get().version, v);
});

test('слежение: новая версия core — правки кода входят, правки обновившегося источника держатся', async () => {
  const core = await import('@sky-guide/core/catalog/index.js');
  const watch = { watchDiff: core.watchDiff, watchGuard: core.watchGuard, holdUnreviewed: core.holdUnreviewed, annotate: core.annotate, FIELD_LABEL: core.FIELD_LABEL };
  let edit = null;
  const build = a => { const c = buildCatalog(a); if (edit) edit(c); return c; };
  const set = (desc, bonus, sh) => c => {
    const h = c.items.HYPERION; h.effects = [desc]; h.setBonus = bonus; h.from = { ...h.from, effects: 'neu', setBonus: 'skyhanni' };
    c.inputs = { ...c.inputs, neu: 'n1', skyhanni: sh };
  };
  const { job, dir } = makeJob({ watch, build, coreVersion: '1' });
  edit = set('Deals +10% damage.', 'Old bonus', 'k1');
  await job.run();
  edit = set('Deals +12% damage.', 'New bonus', 'k2');
  const next = createCatalogJob({ dataDir: dir, fetch: fetchOk, neu: () => neu, loadSkyhanni: async () => ({ constants: {}, islandGraphs: {} }), build, log: () => {}, watch, coreVersion: '2' });
  await next.run({ reason: 'новая версия core' });
  assert.deepEqual(next.item('HYPERION').effects, ['Deals +12% damage.'], 'NEU тот же — правка от кода core входит');
  assert.equal(next.item('HYPERION').setBonus, 'Old bonus', 'SkyHanni обновился вместе с core — правка ждёт проверки');
  const w = next.watchView();
  assert.equal(w.coreChanged, true);
  assert.deepEqual(w.code.map(r => r.field), ['effects']);
  assert.deepEqual(w.other.map(r => r.field), ['setBonus']);
  assert.ok(w.logged >= 1, 'вошедшее без проверки записано в историю');
});

test('слежение: пропавшая вещь остаётся до «Принять»', async () => {
  const core = await import('@sky-guide/core/catalog/index.js');
  const watch = { watchDiff: core.watchDiff, watchGuard: core.watchGuard, holdUnreviewed: core.holdUnreviewed, annotate: core.annotate, FIELD_LABEL: core.FIELD_LABEL };
  let drop = false;
  const build = a => { const c = buildCatalog(a); if (drop) delete c.items.HYPERION; return c; };
  const { job, tick } = makeJob({ watch, build });
  await job.run();
  drop = true; tick(1000);
  await job.run();
  assert.ok(job.item('HYPERION'), 'вещь на сайте до решения');
  const r = job.watchView().other.find(x => x.item === 'HYPERION');
  assert.equal(r.field, '*item');
  job.decide(r.id, 'accept');
  assert.equal(job.item('HYPERION'), null);
});

test('споры Hypixel и NEU: список, раскрытие, решения (NEU, своё значение, отложить), показатели и поиск', async () => {
  const hy = { lastUpdated: 5, items: [{ id: 'CLOAK_X', name: 'Cloak X', tier: 'RARE', category: 'CLOAK', stats: { STRENGTH: 10 } }] };
  const nx = { items: new Map([['CLOAK_X', { id: 'CLOAK_X', name: 'Cloak X', rarity: 'EPIC', lore: ['§7Strength: §c+20', '', '§5§lEPIC CLOAK'], recipes: [] }]]), constants: {}, fetchedAt: 7 };
  const { buildCatalog: build, ...core } = await import('@sky-guide/core/catalog/index.js');
  let patchAt = null;
  const { job } = makeJob({ fetch: { ...fetchOk, items: async () => hy }, neu: () => nx, build, disputes: core, lastPatchAt: () => patchAt,
    patchesFor: id => (id === 'CLOAK_X' ? [{ id: 'p1', date: '2026-12-08', title: 'Hypixel SkyBlock 0.28', patch: true }] : []) });
  await job.run();
  const v = job.disputesView();
  assert.deepEqual(v.rows.map(r => `${r.field}${r.stat ? '.' + r.stat : ''}:${r.hypixel}/${r.neu}:${r.state}`), ['rarity:RARE/EPIC:open', 'stats.strength:10/20:open']);
  assert.equal(v.dates.neu, 7); assert.equal(v.stale, false);
  patchAt = 6; assert.equal(job.disputesView().stale, true, 'патч новее данных Hypixel');
  const [r, s] = v.rows;
  const d = job.disputeDetail(r.key);
  assert.equal(d.patches[0].title, 'Hypixel SkyBlock 0.28');
  assert.match(d.links.neu, /CLOAK_X\.json$/);
  assert.throws(() => job.decideDispute(r.key, { act: 'own', value: 'EPIC' }), /обоснован/);
  job.decideDispute(r.key, { act: 'neu' });
  job.decideDispute(s.key, { act: 'own', value: 15, reason: 'вики, ревизия 42' });
  assert.equal(job.item('CLOAK_X').rarity, 'EPIC');
  assert.equal(job.item('CLOAK_X').stats.strength, 15);
  await job.run(); // решения держатся в следующей сборке
  assert.equal(job.item('CLOAK_X').rarity, 'EPIC');
  assert.equal(job.item('CLOAK_X').stats.strength, 15);
  assert.deepEqual(job.disputesView().counts, { open: 0, deferred: 0, decided: 2 });
  job.decideDispute(r.key, { act: 'defer', reason: 'проверить в игре' });
  assert.equal(job.item('CLOAK_X').rarity, 'RARE', 'отложенный спор — пока значение Hypixel');
  assert.equal(job.disputesView().rows[0].state, 'deferred');
  assert.throws(() => job.decideDispute('нет', { act: 'neu' }), /не найден/);
  const h = job.health();
  assert.equal(h.disputes.all, 2);
  assert.ok(h.metrics.some(m => m.key === 'holes'));
  assert.equal(job.healthList('disputes').items[0].id, 'CLOAK_X');
  assert.throws(() => job.healthList('нет'), /показател/);
  assert.equal(job.find('cloak')[0].id, 'CLOAK_X');
  assert.ok(job.status().health.metrics.length > 5);
});

test('маршруты споров: решение только с правом catalog.review', async () => {
  const core = await import('@sky-guide/core/catalog/index.js');
  const { job } = makeJob({ disputes: core });
  await job.run();
  const app = express();
  const allow = new Set(['catalog.report']);
  mountCatalogRoutes(app, { job, requireAdmin: (q, s, n) => n(), need: p => (q, s, n) => (allow.has(p) ? n() : s.status(403).json({ error: 'нет права' })), json: express.json() });
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const list = await (await fetch(`${base}/api/admin/catalog/disputes`)).json();
    assert.ok(Array.isArray(list.rows));
    const r = await fetch(`${base}/api/admin/catalog/disputes/x`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"act":"neu"}' });
    assert.equal(r.status, 403);
    allow.add('catalog.review');
    const r2 = await fetch(`${base}/api/admin/catalog/disputes/x`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"act":"neu"}' });
    assert.equal(r2.status, 404);
    const r3 = await fetch(`${base}/api/admin/catalog/disputes/x`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"act":"own","value":"RARE","reason":"вики"}' });
    assert.equal(r3.status, 403, 'своё значение — только с правом «Править факты»');
    assert.ok((await (await fetch(`${base}/api/admin/catalog/health`)).json()).metrics);
    assert.deepEqual((await (await fetch(`${base}/api/admin/catalog/find?q=hyp`)).json()).items.map(x => x.id), ['HYPERION']);
  } finally { srv.close(); }
});

test('после второй сборки пересчёт профилей идёт в фоне, итог — в строку истории', async () => {
  let job;
  const impact = { runs: [], run(j) { this.runs.push(j); setImmediate(() => j.done({ total: 3, problems: 0, cycles: 0, sameInputs: true, profiles: [] })); return Promise.resolve(); }, status: () => ({ running: false }), latest: () => ({ total: 3 }), report: () => null };
  ({ job } = makeJob({ impact }));
  await job.run();
  assert.equal(impact.runs.length, 0, 'первой сборке сравнивать не с чем');
  await job.run({ reason: 'вручную' });
  assert.equal(impact.runs.length, 1);
  await new Promise(r => setImmediate(r));
  assert.equal(job.status().history[0].impact.total, 3);
  assert.equal(job.impactView().report.total, 3);
  job.rerunImpact();
  assert.equal(impact.runs.length, 2);
});

// Очередь 24.12: 869 правок по одной — 869 записей справочника на диск и 869 нажатий. Одно решение на группу
test('слежение: одинаковые правки — группой, одно решение на много правок; неизвестный ключ — отказ целиком', async () => {
  const core = await import('@sky-guide/core/catalog/index.js');
  const watch = { watchDiff: core.watchDiff, holdUnreviewed: core.holdUnreviewed, annotate: core.annotate, FIELD_LABEL: core.FIELD_LABEL, groupKey: c => `${c.field}|${c.from}|${c.category}` };
  let edit = null;
  const build = a => { const c = buildCatalog(a); if (edit) edit(c); return c; };
  const { job, tick } = makeJob({ watch, build });
  const set = txt => c => { for (const id of ['HYPERION', 'ENCHANTED_DIAMOND']) { c.items[id].effects = [txt]; c.items[id].from = { ...c.items[id].from, effects: 'neu' }; } };
  edit = set('Grants +10 Pet Growth.');
  await job.run();
  edit = set('Grants +15 Pet Growth.');
  tick(1000);
  await job.run();
  const w = job.watchView();
  assert.equal(w.pending, 2);
  assert.equal(w.groups.length, 1);
  assert.equal(w.groups[0].count, 2);
  assert.equal(w.groups[0].title, 'описание · neu');
  assert.deepEqual([...w.groups[0].keys].sort(), w.other.map(r => r.id).sort());
  // устаревшая вкладка: среди ключей неизвестный — ничего не решено
  assert.throws(() => job.decideMany([...w.groups[0].keys, 'nope'], 'accept'), e => e.status === 404 && /не найдена: nope/.test(e.message));
  assert.equal(job.watchView().pending, 2);
  assert.deepEqual(job.item('HYPERION').effects, ['Grants +10 Pet Growth.'], 'до решения — прошлое значение');
  assert.throws(() => job.decideMany([], 'accept'), e => e.status === 400);
  assert.throws(() => job.decideMany(w.groups[0].keys, 'drop'), e => e.status === 400);
  const app = express();
  mountCatalogRoutes(app, { job, requireAdmin: (req, res, next) => next(), json: express.json(), jsonMany: express.json({ limit: '128kb' }) });
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const r = await fetch(`${base}/api/admin/catalog/review-batch/accept`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ keys: w.groups[0].keys }) });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.decided, 2);
    assert.equal(j.watch.pending, 0);
    assert.equal(j.watch.groups.length, 0, 'решённые правки из групп уходят');
  } finally { srv.close(); }
  assert.deepEqual(job.item('HYPERION').effects, ['Grants +15 Pet Growth.']);
  assert.deepEqual(job.item('ENCHANTED_DIAMOND').effects, ['Grants +15 Pet Growth.']);
  // без groupKey в core (старая версия) — групп нет, остальное как было
  const old = makeJob({ watch: { ...watch, groupKey: undefined }, build });
  await old.job.run();
  assert.equal(old.job.watchView()?.groups ?? null, null);
});
