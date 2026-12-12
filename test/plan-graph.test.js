// Редактор нод «Что делать»: слой правок владельца, проверка до сохранения, история и откат, предпросмотр маршрута.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as core from '@sky-guide/core/plan/index.js';
import { makeCtx } from '@sky-guide/core/advisor/lib/util.js';
import { newbieMember } from '@sky-guide/core/test/fixtures/newbie.js';
import { createPlanGraph } from '../src/plan-graph.js';

// узлы острова, HotM и Garden берутся из справочника: тесту нужен тот же маленький снимок, что и тестам core
core.setCatalog(JSON.parse(fs.readFileSync(new URL('../node_modules/@sky-guide/core/test/fixtures/plan-catalog.json', import.meta.url), 'utf8')));

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-pg-')), 'plan-overlay.json');
const T = Date.parse('2026-12-12T05:00:00Z');
const make = (file = tmp()) => ({ file, g: createPlanGraph({ file, core, makeCtx, clock: () => T }) });
const A = 'item:HARDENED_DIAMOND_HELMET', B = 'item:STRONG_DRAGON_HELMET', KEY = `${A}>${B}`;
// правка решения о маршруте: ребро «открывает» с новой причиной
const edit = (why, extra = {}) => ({ op: 'edit', kind: 'opens', key: KEY, value: { why }, why: 'проверка', ...extra });

test.afterEach(() => core.setOverlay([]));

test('сначала слоя нет: дерево = автограф, ошибок нет', () => {
  const { g } = make();
  const s = g.snapshot();
  assert.equal(s.rev, 0);
  assert.deepEqual(s.overlay, []);
  assert.deepEqual(s.errors, []);
  assert.equal(s.tree.edges.length, s.auto.tree.edges.length);
});

test('сохранение ставит автора и дату, меняет дерево и переживает перезапуск', () => {
  const { file, g } = make();
  const r = g.save([edit('новая причина')], { by: 'владелец', note: 'причина' });
  assert.equal(r.ok, true);
  assert.equal(r.snapshot.overlay[0].by, 'владелец');
  assert.equal(r.snapshot.overlay[0].at, '2026-12-12T05:00:00.000Z');
  const why = s => s.tree.edges.find(e => e.from === A && e.to === B).why;
  assert.equal(why(r.snapshot), 'новая причина');
  core.setOverlay([]);
  const again = createPlanGraph({ file, core, makeCtx });
  assert.equal(again.snapshot().rev, 1);
  assert.equal(why(again.snapshot()), 'новая причина');
});

test('правка без причины, чужой вид и цикл не сохраняются, слой остаётся прежним', () => {
  const { g } = make();
  assert.match(g.save([edit('x', { why: '' })]).errors.join(), /why|причин/);
  assert.match(g.save([{ op: 'edit', kind: 'requires', key: 'floor:F7', value: { needs: [] }, why: 'x' }]).errors.join(), /только opens/);
  const loop = g.save([{ op: 'add', kind: 'opens', key: `${B}>${A}`, value: { from: B, to: A, why: 'обратно', by: 'тест' }, why: 'x' }]);
  assert.equal(loop.ok, false);
  assert.match(loop.errors.join(), /цикл/);
  assert.equal(g.snapshot().rev, 0);
});

test('устаревшая страница получает 409, откат возвращает слой и сам попадает в историю', () => {
  const { g } = make();
  g.save([edit('первая')], { rev: 0 });
  assert.equal(g.save([], { rev: 0 }).status, 409);
  g.save([], { note: 'сброс' });
  assert.equal(g.snapshot().overlay.length, 0);
  const r = g.rollback(1);
  assert.equal(r.ok, true);
  assert.equal(r.snapshot.overlay.length, 1);
  assert.deepEqual(g.history().map(h => h.kind), ['rollback', 'save', 'save']);
  assert.equal(g.rollback(99).status, 404);
});

test('предпросмотр маршрута на профиле считается и не меняет сохранённый слой', () => {
  const { g } = make();
  const m = newbieMember();
  const r = g.preview([edit('другая причина')], { member: m, analysis: {}, player: { name: 'Новичок' } });
  assert.equal(r.ok, true);
  assert.ok(Array.isArray(r.changes.added) && Array.isArray(r.changes.removed));
  assert.equal(g.snapshot().rev, 0);
  assert.deepEqual(g.snapshot().overlay, []);
});

test('слой в файле, который не проходит проверку, не подключается: сайт работает на автографе и показывает ошибки', () => {
  const file = tmp();
  fs.writeFileSync(file, JSON.stringify({ rev: 3, overlay: [{ op: 'edit', kind: 'requires', key: 'floor:F7', value: { needs: [] } }], history: [] }));
  const g = createPlanGraph({ file, core, makeCtx });
  assert.ok(g.snapshot().errors.length > 0);
});

test('черновик: описание ноды из слоя видно до сохранения, сохранённое не меняется', () => {
  const { g } = make();
  const d = g.draft([{ op: 'add', kind: 'nodes', key: A, value: { title: 'Свой шлем', en: 'My helmet' }, why: 'проверка' }]);
  assert.equal(d.ok, true, d.errors.join());
  assert.equal(d.nodes.find(x => x.id === A).title.ru, 'Свой шлем');
  assert.equal(d.tree.nodes[A].title.ru, 'Свой шлем');
  assert.notEqual(g.snapshot().nodes.find(x => x.id === A).title.ru, 'Свой шлем');
  assert.equal(g.snapshot().rev, 0);
});

test('✓/✕ на профиле: для каждой ноды есть состояние', () => {
  const { g } = make();
  const m = newbieMember(); m.skills.combat.level = 12;
  const r = g.states(undefined, { member: m, analysis: {}, player: { name: 'Новичок' } });
  assert.equal(r.ok, true);
  assert.equal(typeof r.states[A].done, 'boolean');
});

test('дерево целей отдаётся вместе со слоем: корни, дети и условия на целях', () => {
  const { g } = make();
  const t = g.snapshot().tree;
  assert.ok(t.roots.length > 0);
  assert.ok(t.nodes[A].children.includes(B));
  assert.ok(g.draft([]).tree.edges.length > 0);
});

test('снимок отдаёт «авто» (дерево без слоя) и он не меняется от сохранённых правок', () => {
  const { g } = make();
  const before = g.snapshot().auto;
  assert.ok(before && Object.keys(before.tree.nodes).length > 0);
  g.save([edit('другая')], { by: 'владелец' });
  const after = g.snapshot();
  assert.equal(Object.keys(after.auto.tree.nodes).length, Object.keys(before.tree.nodes).length);
  assert.equal(after.auto.tree.edges.find(e => e.from === A && e.to === B).why, before.tree.edges.find(e => e.from === A && e.to === B).why);
});
