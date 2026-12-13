// «Новости Hypixel» на сервере: новые посты с вики → черновик → правка и публикация владельцем → /api/news.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createHypixelNewsJob, mountHypixelNewsRoutes } from '../src/hypixel-news.js';
import { mountNewsRoutes } from '../src/mount/news.js';

const WIKI = n => `{{Update Link|post=${n}|title=[December 4] Pet Growth Alpha Testing|ahn=true|description=x}}\n* Increased Cretan Urn from +22.5 -> +30 Pet Growth`;
const fetchJson = async url => {
  const u = new URL(url);
  if (u.searchParams.get('list') === 'allpages') return { query: { allpages: [{ title: 'Changelog/2026/December 4' }] } };
  return { parse: { wikitext: { '*': WIKI(77) } } };
};
const body = (title, top) => ({ title, lead: 'Правки теста.', top, sections: [] });
const reply = j => ({ stop_reason: 'end_turn', model: 'm', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify(j) }] });
const good = { skyblock: true, stage: 'alpha', ru: body('Pet Growth: быстрее', ['Cretan Urn: +30 вместо +22,5.']), en: body('Pet Growth: faster', ['Cretan Urn: +30, was +22.5.']) };

function make({ answer = good, ai = true, autoPublish = false, extra = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-hn-'));
  let now = Date.UTC(2026, 11, 6), calls = 0;
  const client = { messages: { create: async () => { calls++; return reply(answer); } } };
  const mk = () => createHypixelNewsJob({ dataDir: dir, fetchJson, client: async () => (ai ? client : null), pages: () => [{ path: 'guides/taming', title: 'гайд Taming' }], clock: () => now, log: () => {}, autoPublish, ...extra });
  return { job: mk(), mk, dir, calls: () => calls, tick: ms => { now += ms; } };
}

test('новый пост получает черновик, но на сайт не попадает до публикации', async () => {
  const { job, mk, calls } = make();
  assert.equal(await job.check(), 1);
  const s = await job.status();
  assert.equal(s.posts.length, 1);
  assert.equal(s.posts[0].status, 'draft');
  assert.equal(s.posts[0].stage, 'alpha');
  assert.deepEqual(s.posts[0].warnings, []);
  assert.match(s.posts[0].ruText, /^# Pet Growth: быстрее/);
  assert.deepEqual(job.published('ru'), []);
  assert.equal(await job.check(), 0, 'повторная проверка не заводит пост заново');
  assert.equal(calls(), 1, 'и не пишет черновик второй раз');
  job.setStatus('2026-12-04-77', 'published');
  assert.equal(job.published('ru')[0].title, 'Pet Growth: быстрее');
  assert.equal(job.published('en')[0].title, 'Pet Growth: faster');
  assert.equal(job.published('ru')[0].source, 'https://hypixel.net/threads/77/');
  assert.equal(mk().published('ru').length, 1, 'пост переживает перезапуск');
});

test('без ключа Claude пост ждёт; без пересказа опубликовать нельзя; пост не про SkyBlock уходит в пропущенные', async () => {
  const a = make({ ai: false });
  await a.job.check();
  assert.equal((await a.job.status()).posts[0].status, 'new');
  assert.equal((await a.job.status()).ai, false);
  assert.throws(() => a.job.setStatus('2026-12-04-77', 'published'), /нет пересказа/);
  await assert.rejects(a.job.draft('2026-12-04-77'), /ANTHROPIC_API_KEY/);
  const b = make({ answer: { ...good, skyblock: false } });
  await b.job.check();
  assert.equal((await b.job.status()).posts[0].status, 'skipped');
});

test('проверка по расписанию — раз в 3 часа; число не из оригинала видно владельцу', async () => {
  const { job, tick, calls } = make({ answer: { ...good, ru: body('Pet Growth', ['Cretan Urn: +35.']) } });
  await job.tick();
  assert.equal(calls(), 1);
  tick(3600_000);
  assert.equal(job.tick(), null);
  assert.match((await job.status()).posts[0].warnings.join('\n'), /числа «35» нет в оригинале/);
  const p = job.edit('2026-12-04-77', { ru: '# Pet Growth\nПравки.\n- Cretan Urn: +30. См. [гайд](guides/taming) и [нет](guides/nope).', stage: 'live' });
  assert.equal(p.stage, 'live');
  assert.equal(p.ru.top[0], 'Cretan Urn: +30. См. [гайд](guides/taming) и нет.');
  assert.ok(!p.warnings.some(w => w.startsWith('русский')), p.warnings.join('\n'));
});

test('адреса: только владельцу; публикация видна в /api/news', async () => {
  const { job } = make();
  const app = express();
  let admin = false;
  mountHypixelNewsRoutes(app, { express, job, requireAdmin: (req, res, next) => (admin ? next() : res.status(403).json({ error: 'нет' })) });
  mountNewsRoutes(app, { hypixelNews: () => job.published('ru') });
  const srv = app.listen(0);
  const call = (m, p, b) => fetch(`http://127.0.0.1:${srv.address().port}${p}`, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }).then(async r => ({ status: r.status, json: await r.json() }));
  try {
    assert.equal((await call('GET', '/api/admin/hypixel-news')).status, 403);
    assert.equal((await call('POST', '/api/admin/hypixel-news/check')).status, 403);
    admin = true;
    const checked = await call('POST', '/api/admin/hypixel-news/check');
    assert.equal(checked.json.posts[0].status, 'draft');
    assert.deepEqual((await call('GET', '/api/news')).json.hypixel, []);
    const id = checked.json.posts[0].id;
    assert.equal((await call('PUT', `/api/admin/hypixel-news/${id}`, { ru: '# Новый заголовок\nВступление.\n- Cretan Urn: +30.' })).json.post.ru.title, 'Новый заголовок');
    assert.equal((await call('POST', `/api/admin/hypixel-news/${id}/publish`)).json.post.status, 'published');
    const news = (await call('GET', '/api/news')).json;
    assert.equal(news.hypixel[0].title, 'Новый заголовок');
    assert.ok(!('text' in news.hypixel[0]), 'оригинал поста наружу не отдаётся');
    assert.equal((await call('POST', `/api/admin/hypixel-news/${id}/unpublish`)).json.post.status, 'draft');
    assert.equal((await call('POST', `/api/admin/hypixel-news/${id}/skip`)).json.post.status, 'skipped');
    assert.equal((await call('POST', '/api/admin/hypixel-news/nope/publish')).status, 404);
  } finally { srv.close(); }
});

test('пересказ без замечаний выходит сам, с замечаниями ждёт кнопки', async () => {
  const a = make({ autoPublish: true });
  await a.job.check();
  const p = (await a.job.status()).posts[0];
  assert.equal(p.status, 'published');
  assert.equal(p.autoPublished, true);
  const b = make({ autoPublish: true, answer: { ...good, ru: body('Pet Growth', ['Cretan Urn: +35.']) } });
  await b.job.check();
  assert.equal((await b.job.status()).posts[0].status, 'draft');
});

test('Claude по расписанию: без ключа пост в очереди, пересказ приходит через submit; сводка «что затронуто» у поста', async () => {
  const { job } = make({ ai: true, autoPublish: true, extra: { touched: p => ({ have: [{ id: 'CRETAN_URN', name: 'Cretan Urn' }], missing: [], guides: [] }), review: () => [{ id: 'CRETAN_URN|stats|x', status: 'unchecked' }] } });
  job.setAi('schedule');
  await job.check();
  let s = await job.status();
  assert.equal(s.aiMode, 'schedule');
  assert.equal(s.waitingClaude, 1, 'ключ есть, но режим «по расписанию» — сервер сам не пишет');
  assert.equal(s.posts[0].touched.have[0].id, 'CRETAN_URN');
  assert.equal(s.posts[0].review.length, 1);
  const q = job.queue();
  assert.equal(q.length, 1);
  assert.match(q[0].text, /Cretan Urn/);
  assert.throws(() => job.submit(q[0].id, { ru: '' }), /Пустой пересказ/);
  const p = job.submit(q[0].id, { ru: '# Pet Growth: быстрее\nПравки теста.\n- Cretan Urn: +30 вместо +22,5.', en: '# Pet Growth: faster\nTest changes.\n- Cretan Urn: +30, was +22.5.', stage: 'alpha' });
  assert.equal(p.status, 'published');
  assert.equal(job.queue().length, 0);
  assert.throws(() => job.setAi('x'), /key или schedule/);
});
