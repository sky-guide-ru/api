import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mountAccessoryRoutes, accMechanics } from '../src/mount/accessories.js';

test('механика аксессуаров: гостю — те же вкладки без личных подсказок', () => {
  const g = accMechanics(null, {}, { priceOf: () => 0 });
  assert.deepEqual(g.tabs.map(t => t.id), ['powers', 'tuning', 'slots', 'rules']);
  assert.equal(g.guest, true);
  assert.deepEqual(g.tips, []);
  assert.ok(g.sections.every(s => g.tabs.some(t => t.id === s.tab)));
});

test('GET /api/accessories/mechanics: игрок и гость', async () => {
  const app = express();
  const member = { magicalPower: 500, selectedPower: null, unlockedPowers: [], inv: {}, skills: { combat: { level: 30 } } };
  mountAccessoryRoutes(app, { getView: async req => (req.query.guest ? null : { member, analysis: {} }), deps: { priceOf: () => 0 } });
  const srv = app.listen(0);
  try {
    const base = `http://127.0.0.1:${srv.address().port}/api/accessories/mechanics`;
    const mine = await (await fetch(base)).json();
    assert.equal(mine.guest, false);
    assert.ok(mine.tips.some(t => t.tab === 'powers'), 'Power не выбрана — подсказка');
    assert.equal((await (await fetch(`${base}?guest=1`)).json()).guest, true);
  } finally { srv.close(); }
});
