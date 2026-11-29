import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createProgressSurveyStore, mountProgressSurveyRoutes } from '../src/survey/progress.js';

// Вид игрока как у players.get: сводке для снимка хватает member и analysis
const fakeView = ({ player }) => {
  if (player.toLowerCase() === 'nobody') return Promise.reject(Object.assign(new Error('нет'), { code: 'NOT_FOUND' }));
  return Promise.resolve({ player: { name: player, uuid: 'u' }, member: { sbLevel: 150, skills: { mining: { level: 30 } }, slayers: { zombie: { level: 5 } }, dungeons: { catacombs: { level: 20 }, floors: { 3: 4, 5: 1 } } }, analysis: { gear: {} } });
};

function server({ admin = false, store = createProgressSurveyStore(null) } = {}) {
  const app = express();
  app.use((req, _res, next) => { req.sbGuest = !admin; next(); });
  mountProgressSurveyRoutes(app, { express, store, view: fakeView, clientIp: () => '1.2.3.4', requireAdmin: (req, res, next) => (req.sbGuest ? res.status(403).json({ error: 'нет' }) : next()) });
  const srv = app.listen(0);
  return { srv, store, url: p => `http://localhost:${srv.address().port}${p}` };
}
const post = (url, body, cookie = '') => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
const ANSWERS = { st_self: { o: ['mid'] }, st_branch_order: { o: ['combat'] }, dg_bypass: { o: ['mp'] }, sl_order: { o: ['zombie'] }, mp_start: { o: ['start'] }, st_stuck_free: 'долго в F5', dg_clear_gear: { f3: { armor: { o: ['dragon'] } } } };

test('опрос прогресса: анкета под ник, отправка один раз на ник и на браузер', async () => {
  const { srv, store, url } = server();
  try {
    const g = await (await fetch(url('/api/progress-survey?nick=Steve'))).json();
    assert.equal(g.done, false);
    assert.equal(g.me.tier, 2);
    assert.deepEqual(g.form.screens[1].questions.find(q => q.id === 'dg_clear_gear').rows.map(r => r[0]), ['f3', 'f5']);
    assert.equal((await fetch(url('/api/progress-survey?nick=nobody'))).status, 404);
    assert.equal((await fetch(url('/api/progress-survey?nick=bad nick!'))).status, 400);

    assert.equal((await post(url('/api/progress-survey/submit'), { nick: 'Steve', answers: { st_self: { o: ['mid'] } } })).status, 400, 'слишком мало ответов');
    const ok = await post(url('/api/progress-survey/submit'), { nick: 'Steve', answers: ANSWERS, seconds: 400 });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('set-cookie'), /sb_psurvey=1/);
    const rec = store.list()[0];
    assert.equal(rec.snap.tier, 2);
    assert.equal(rec.snap.floors.f3, 4);
    assert.equal(rec.seconds, 400);
    assert.equal((await post(url('/api/progress-survey/submit'), { nick: 'steve', answers: ANSWERS })).status, 409, 'тот же ник другим регистром');
    assert.equal((await post(url('/api/progress-survey/submit'), { nick: 'Alex', answers: ANSWERS }, 'sb_psurvey=1')).status, 409, 'тот же браузер');
    assert.equal((await (await fetch(url('/api/progress-survey?nick=Steve'))).json()).done, true);
    const chk = await (await fetch(url('/api/progress-survey?nick=Alex&check=1'))).json();
    assert.deepEqual([chk.done, chk.form], [false, undefined], 'проверка без анкеты и без профиля');
  } finally { srv.close(); }
});

test('опрос прогресса: итоги только владельцу, CSV и JSON; ответы переживают перезапуск', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psurvey-'));
  const guest = server({ store: createProgressSurveyStore(dir) });
  try {
    await post(guest.url('/api/progress-survey/submit'), { nick: 'Steve', answers: ANSWERS });
    for (const p of ['stats', 'results.csv', 'results.json']) assert.equal((await fetch(guest.url(`/api/progress-survey/${p}`))).status, 403, p);
  } finally { guest.srv.close(); }
  const owner = server({ admin: true, store: createProgressSurveyStore(dir) });
  try {
    const st = await (await fetch(owner.url('/api/progress-survey/stats'))).json();
    assert.equal(st.total, 1);
    assert.equal(st.byTier[2], 1);
    const csv = await (await fetch(owner.url('/api/progress-survey/results.csv'))).text();
    assert.match(csv, /Steve/);
    assert.match(csv, /долго в F5/);
    const j = await (await fetch(owner.url('/api/progress-survey/results.json'))).json();
    assert.equal(j.responses[0].nick, 'Steve');
  } finally { owner.srv.close(); }
});

test('опрос прогресса: не больше 5 анкет с одного адреса в сутки', async () => {
  const { srv, url } = server();
  try {
    const codes = [];
    for (let i = 0; i < 7; i++) codes.push((await post(url('/api/progress-survey/submit'), { nick: `P${i}`, answers: ANSWERS })).status);
    assert.deepEqual(codes, [200, 200, 200, 200, 200, 429, 429]);
  } finally { srv.close(); }
});
