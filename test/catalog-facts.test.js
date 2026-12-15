// Правки фактов справочника владельцем: проверка, сохранение, откат, переживание перезапуска
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateFacts, applyFacts, edgeKey, edgeFingerprint } from '@sky-guide/core/catalog/index.js';
import { createFactsLayer } from '../src/catalog-facts.js';

const base = () => ({ items: { SWORD: { name: 'Sword' } }, nodes: { 'skill:combat:10': { title: 'Combat 10' }, 'skill:combat:15': { title: 'Combat 15' } }, edges: [{ from: 'skill:combat:15', to: 'item:SWORD', type: 'requires', src: 'вики', checked: '2026-12-01' }] });
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-facts-')), 'facts-overlay.json');
const K = 'skill:combat:15>item:SWORD>requires';
const op = (extra = {}) => ({ op: 'disable', kind: 'facts', key: K, why: 'на вики Combat 10', src: 'вики, Sword', checked: '2026-12-12', ...extra });
function make(file = tmp()) {
  let cat = base(); const seen = []; let rebuilds = 0;
  const layer = createFactsLayer({ file, facts: { validateFacts, applyFacts, edgeKey, edgeFingerprint }, getCatalog: () => cat, onChange: e => { cat = e; seen.push(e); }, rebuild: () => { rebuilds++; }, clock: () => Date.parse('2026-12-12T05:00:00Z') });
  return { file, layer, seen, get rebuilds() { return rebuilds; }, get cat() { return cat; } };
}

test('сохранение: слой ложится на справочник сразу, пересборка запрошена, автор и дата проставлены', () => {
  const m = make();
  const r = m.layer.save([op()], { by: 'владелец', note: 'неверный уровень' });
  assert.equal(r.ok, true, r.errors?.join());
  assert.equal(r.snapshot.ops[0].by, 'владелец');
  assert.equal(r.snapshot.ops[0].at, '2026-12-12T05:00:00.000Z');
  assert.ok(!m.cat.edges.some(e => edgeKey(e) === K));
  assert.equal(m.rebuilds, 1);
});

test('без причины, источника и даты, чужой вид и несуществующее ребро не сохраняются', () => {
  const m = make();
  assert.match(m.layer.save([op({ why: '' })]).errors.join(), /неверно|why/);
  assert.match(m.layer.save([op({ src: '' })]).errors.join(), /источник/);
  assert.match(m.layer.save([op({ checked: 'вчера' })]).errors.join(), /дата/);
  assert.match(m.layer.save([op({ key: 'a>b>requires' })]).errors.join(), /нет в справочнике/);
  assert.equal(m.layer.snapshot().rev, 0);
  assert.equal(m.rebuilds, 0);
});

test('устаревшая страница получает 409; откат возвращает слой и сам попадает в историю', () => {
  const m = make();
  m.layer.save([op()], { rev: 0 });
  assert.equal(m.layer.save([], { rev: 0 }).status, 409);
  m.layer.save([], { note: 'сброс' });
  const r = m.layer.rollback(1);
  assert.equal(r.ok, true);
  assert.equal(r.snapshot.ops.length, 1);
  assert.deepEqual(r.snapshot.history.map(h => h.kind), ['rollback', 'save', 'save']);
  assert.equal(m.layer.rollback(99).status, 404);
});

test('слой переживает перезапуск, а повторное применение к собранному справочнику не ломает проверку', () => {
  const m = make();
  m.layer.save([op()]);
  const again = createFactsLayer({ file: m.file, facts: { validateFacts, applyFacts, edgeKey, edgeFingerprint }, getCatalog: () => m.cat });
  assert.equal(again.snapshot().rev, 1);
  assert.equal(again.save([op()]).ok, true);
});

test('карточка узла: входящие рёбра с источником и датой, удалённые — отдельно; поиск узлов', () => {
  const m = make();
  const f = m.layer.nodeFacts('item:SWORD');
  assert.equal(f.edges[0].fromTitle, 'Combat 15'); assert.equal(f.edges[0].src, 'вики');
  m.layer.save([op()]);
  const g = m.layer.nodeFacts('item:SWORD');
  assert.equal(g.edges.length, 0); assert.equal(g.gone[0].from, 'skill:combat:15');
  assert.deepEqual(m.layer.search('combat 1').map(x => x.id).sort(), ['skill:combat:10', 'skill:combat:15']);
});

test('пересборка: правка владельца остаётся, а если источник изменил то же ребро — это видно в drifted', () => {
  let cat = base();
  const layer = createFactsLayer({ file: tmp(), facts: { validateFacts, applyFacts, edgeKey, edgeFingerprint }, getCatalog: () => cat, onChange: e => { cat = e; }, clock: () => Date.parse('2026-12-12T05:00:00Z') });
  const r = layer.save([{ op: 'edit', kind: 'facts', key: K, value: { note: 'нужно 10' }, why: 'на вики Combat 10', src: 'вики, Sword', checked: '2026-12-12' }]);
  assert.equal(r.ok, true, r.errors?.join());
  assert.ok(r.snapshot.ops[0].was, 'отпечаток исходного ребра записан при правке');
  // «Пересборка»: чистые рёбра из источников, слой тот же
  cat = base();
  assert.equal(layer.effective().edges[0].note, 'нужно 10');
  assert.deepEqual(layer.effective().facts.drifted, []);
  // Источник изменил это ребро
  cat = base(); cat.edges[0] = { ...cat.edges[0], note: 'Combat 20' };
  const eff = layer.effective();
  assert.equal(eff.edges[0].note, 'нужно 10', 'ручная правка не затёрта');
  assert.equal(eff.facts.drifted.length, 1);
  // Повторное сохранение того же слоя из редактора не затирает отпечаток
  const again = layer.save(layer.snapshot().ops.map(({ was, ...o }) => o));
  assert.equal(again.ok, true, again.errors?.join());
  assert.equal(again.snapshot.ops[0].was, r.snapshot.ops[0].was);
});
