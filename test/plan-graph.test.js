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

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-pg-')), 'plan-overlay.json');
const T = Date.parse('2026-12-12T05:00:00Z');
const make = (file = tmp()) => ({ file, g: createPlanGraph({ file, core, makeCtx, clock: () => T }) });
const edit = (value, extra = {}) => ({ op: 'edit', kind: 'requires', key: 'floor:F0', value, why: 'проверка', ...extra });

test.afterEach(() => core.setOverlay([]));

test('сначала слоя нет: граф = автограф, ошибок нет', () => {
  const { g } = make();
  const s = g.snapshot();
  assert.equal(s.rev, 0);
  assert.deepEqual(s.overlay, []);
  assert.deepEqual(s.errors, []);
  assert.equal(s.graph.requires.length, s.base.requires.length);
});

test('сохранение ставит автора и дату, меняет граф и переживает перезапуск', () => {
  const { file, g } = make();
  const r = g.save([edit({ needs: ['skill:combat:10'] })], { by: 'владелец', note: 'ниже порог' });
  assert.equal(r.ok, true);
  assert.equal(r.snapshot.overlay[0].by, 'владелец');
  assert.equal(r.snapshot.overlay[0].at, '2026-12-12T05:00:00.000Z');
  assert.deepEqual(core.requirementOf('floor:F0').needs, ['skill:combat:10']);
  core.setOverlay([]);
  const again = createPlanGraph({ file, core, makeCtx });
  assert.equal(again.snapshot().rev, 1);
  assert.deepEqual(core.requirementOf('floor:F0').needs, ['skill:combat:10']);
});

test('правка без причины и цикл не сохраняются, слой остаётся прежним', () => {
  const { g } = make();
  assert.match(g.save([edit({ needs: ['skill:combat:10'] }, { why: '' })]).errors.join(), /why|причин/);
  const loop = g.save([edit({ needs: ['floor:F1'] })]); // F1 нужен для F0, а F0 для F1
  assert.equal(loop.ok, false);
  assert.match(loop.errors.join(), /цикл/);
  assert.equal(g.snapshot().rev, 0);
});

test('устаревшая страница получает 409, откат возвращает слой и сам попадает в историю', () => {
  const { g } = make();
  g.save([edit({ needs: ['skill:combat:10'] })], { rev: 0 });
  assert.equal(g.save([], { rev: 0 }).status, 409);
  g.save([], { note: 'сброс' });
  assert.equal(g.snapshot().overlay.length, 0);
  const r = g.rollback(1);
  assert.equal(r.ok, true);
  assert.equal(r.snapshot.overlay.length, 1);
  assert.deepEqual(g.history().map(h => h.kind), ['rollback', 'save', 'save']);
  assert.equal(g.rollback(99).status, 404);
});

test('предпросмотр: Entrance открывается при Combat 10, а сохранённый слой не меняется', () => {
  const { g } = make();
  const m = newbieMember(); m.skills.combat.level = 12;
  const view = { member: m, analysis: {}, player: { name: 'Новичок' } };
  const r = g.preview([edit({ needs: ['skill:combat:10'] })], view);
  assert.equal(r.ok, true);
  assert.ok(r.after.now.some(s => s.id === 'floor:F0'));
  assert.ok(!r.before.now.some(s => s.id === 'floor:F0'));
  assert.ok(r.changes.added.includes('floor:F0'));
  assert.deepEqual(core.requirementOf('floor:F0').needs, core.BASE.requires.find(x => x.to === 'floor:F0').needs);
  assert.equal(g.snapshot().rev, 0);
});

test('сломанный слой в файле не подключается: сайт работает на автографе и показывает ошибки', () => {
  const file = tmp();
  fs.writeFileSync(file, JSON.stringify({ rev: 3, overlay: [{ op: 'edit', kind: 'requires', key: 'floor:F0', value: { needs: [] } }], history: [] }));
  const g = createPlanGraph({ file, core, makeCtx });
  assert.ok(g.snapshot().errors.length > 0);
  assert.deepEqual(core.requirementOf('floor:F0').needs, core.BASE.requires.find(x => x.to === 'floor:F0').needs);
});

test('черновик: описание ноды из слоя видно до сохранения, сохранённое не меняется', () => {
  const { g } = make();
  const d = g.draft([{ op: 'add', kind: 'nodes', key: 'floor:F0', value: { title: 'Вход в Catacombs', en: 'Dungeon entrance' }, why: 'проверка' }]);
  assert.equal(d.ok, true, d.errors.join());
  const n = d.nodes.find(x => x.id === 'floor:F0');
  assert.equal(n.title.ru, 'Вход в Catacombs');
  assert.equal(n.derived, false);
  assert.notEqual(g.snapshot().nodes.find(x => x.id === 'floor:F0').title.ru, 'Вход в Catacombs');
  assert.equal(g.snapshot().rev, 0);
});

test('✓/✕ на профиле: у новичка Combat 15 не выполнен, у ноды видно «есть 12 из 15»', () => {
  const { g } = make();
  const m = newbieMember(); m.skills.combat.level = 12;
  const r = g.states(undefined, { member: m, analysis: {}, player: { name: 'Новичок' } });
  assert.equal(r.ok, true);
  assert.deepEqual([r.states['skill:combat:15'].done, r.states['skill:combat:15'].have, r.states['skill:combat:15'].need], [false, 12, 15]);
  assert.deepEqual(r.states['floor:F0'].blockers, ['skill:combat:15']);
});

test('дерево целей отдаётся вместе с графом: корни, дети и условия на целях', () => {
  const { g } = make();
  const t = g.snapshot().tree;
  assert.ok(t.roots.length > 0);
  assert.ok(t.nodes['floor:F3'].conditions.some(c => c.id === 'catacombs:5'));
  assert.ok(!t.nodes['catacombs:5'], 'условие не нода дерева');
  assert.ok(g.draft([]).tree.edges.length > 0);
});

test('снимок отдаёт «авто» (граф без слоя) и он не меняется от сохранённых правок', () => {
  const { g } = make();
  const before = g.snapshot().auto;
  assert.ok(before && Object.keys(before.tree.nodes).length > 0);
  g.save([edit({ needs: ['skill:combat:10'] })], { by: 'владелец' });
  const after = g.snapshot();
  assert.equal(Object.keys(after.auto.tree.nodes).length, Object.keys(before.tree.nodes).length);
  assert.equal(after.auto.tree.edges.length, before.tree.edges.length);
});
