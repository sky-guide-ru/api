// Точечные права ролей: проверки на адресах владельца и что не владельцу не уходит лишнее
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createFeedback, mountFeedbackRoutes } from '../src/feedback.js';
import { mountCatalogRoutes } from '../src/catalog.js';
import { withNeeds, PERMS, SECTIONS } from '../src/roles.js';

// Кто спрашивает — в заголовке x-perms (через запятую), x-owner: 1 — владелец
function serve(mount) {
  const app = express();
  app.use((req, res, next) => { req.perms = String(req.headers['x-perms'] || '').split(',').filter(Boolean); req.owner = req.headers['x-owner'] === '1'; next(); });
  const can = (req, p) => req.owner || req.perms.includes(p);
  const need = (...ps) => (req, res, next) => (ps.some(p => can(req, p)) ? next() : res.status(403).json({ error: 'нет права' }));
  mount(app, { need, can, isOwner: req => req.owner, requireAdmin: need('__owner__') });
  return new Promise(r => { const srv = app.listen(0, '127.0.0.1', () => r(srv)); });
}

test('права: у каждого действия право чтения ставится само, старые общие раскладываются', () => {
  assert.deepEqual([...withNeeds(['feedback.delete'])].sort(), ['feedback.delete', 'feedback.read']);
  assert.deepEqual([...withNeeds(['catalog.facts'])].sort(), ['catalog.facts', 'catalog.report']);
  assert.deepEqual([...withNeeds(['server.view'])].sort(), ['server.errors', 'server.status', 'server.visits']);
  for (const p of PERMS) if (p.needs) assert.ok(SECTIONS.find(s => s.id === p.section).perms.some(x => x.id === p.needs), p.id);
  assert.equal(new Set(PERMS.map(p => p.id)).size, PERMS.length, 'id прав не повторяются');
});

test('отзывы: читать без контактов и почты; удалять — только с правом', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-perm-fb-'));
  const fb = createFeedback({ dataDir: dir, env: {} });
  const { id } = fb.add({ type: 'bug', text: 'текст', contact: 'discord: x', player: 'Steve' }, null, { user: 'Friend' });
  const srv = await serve((app, o) => mountFeedbackRoutes(app, { express, feedback: fb, ...o }));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const as = (perms, init = {}) => ({ ...init, headers: { 'x-perms': perms, ...(init.headers || {}) } });
    assert.equal((await fetch(`${base}/api/admin/feedback`, as(''))).status, 403);
    const r = await (await fetch(`${base}/api/admin/feedback`, as('feedback.read'))).json();
    assert.equal(r.mail, null); assert.equal(r.items[0].contact, undefined); assert.equal(r.items[0].user, undefined); assert.equal(r.items[0].mailError, undefined);
    const w = await (await fetch(`${base}/api/admin/feedback`, as('feedback.read,feedback.contacts'))).json();
    assert.equal(w.items[0].contact, 'discord: x'); assert.equal(w.items[0].user, 'Friend');
    assert.equal((await fetch(`${base}/api/admin/feedback/${id}/delete`, as('feedback.read,feedback.status', { method: 'POST' }))).status, 403);
    assert.equal((await fetch(`${base}/api/admin/feedback-test`, as('feedback.read,feedback.delete', { method: 'POST' }))).status, 403);
    assert.equal((await fetch(`${base}/api/admin/feedback/${id}/delete`, as('feedback.delete', { method: 'POST' }))).status, 200);
  } finally { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('справочник: отчёт и пересборка — разные права', async () => {
  let runs = 0;
  const job = { status: () => ({}), report: () => null, run: async () => { runs++; } };
  const srv = await serve((app, o) => mountCatalogRoutes(app, { job, ...o }));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/admin/catalog`, { headers: { 'x-perms': 'catalog.report' } })).status, 200);
    assert.equal((await fetch(`${base}/api/admin/catalog/rebuild`, { method: 'POST', headers: { 'x-perms': 'catalog.report' } })).status, 403);
    assert.equal((await fetch(`${base}/api/admin/catalog/rebuild`, { method: 'POST', headers: { 'x-perms': 'catalog.rebuild' } })).status, 202);
    assert.equal(runs, 1);
  } finally { srv.close(); }
});
