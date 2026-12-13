// Адреса сервера для раздела «Greenhouse» (расчёты — в @sky-guide/core/greenhouse)
import express from 'express';
import { greenhousePage, greenhouseList, greenhouseProfit, greenhouseCheck, greenhousePlan, greenhouseStages, greenhouseSim, getGreenhouseState, setGreenhouseState } from '@sky-guide/core/greenhouse/index.js';

const ID = /^[A-Z0-9_:]{2,40}$/;
const num = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));

/** Общие данные раздела без игрока: для /v1/greenhouse */
export function greenhousePublic({ catalog, price }) {
  const p = greenhousePage({ catalog, price });
  return p ? { size: p.size, startCells: p.startCells, mutations: p.mutations, plants: p.plants, vine: p.vine, prices: p.prices } : null;
}

/**
 * GET  /api/greenhouse                 — мутации, цены, числа игрока и его отметки
 * GET  /api/greenhouse/list            — ?target=ID&have=A,B: что вырастить до цели
 * GET  /api/greenhouse/profit          — ?ff=&speed=&yield=&unique=: таблица прибыли
 * POST /api/greenhouse/check           — { cells, open, target }: что и где вырастет
 * POST /api/greenhouse/plan            — { targets, open }: подбор посадки
 * POST /api/greenhouse/stages          — { target, open, stock?, full? }: путь до цели по этапам, у каждого своя посадка
 * POST /api/greenhouse/sim             — { cells, open, cycles?, harvest? }: песочница, прогон расстановки по циклам роста
 * POST /api/greenhouse/state           — { known?, open?, cells? }: сохранить отметки (только свой профиль)
 * getView(req) → { member, self }; catalog() → справочник; price/cost(id) → цена продажи и покупки.
 */
export function mountGreenhouseRoutes(app, { getView, isGuest = () => false, catalog, price, cost, planEveryMs = 700, clientIp = req => req.ip } = {}) {
  const view = async req => (isGuest(req) ? null : await getView(req).catch(() => null));
  const cat = (res) => { const c = catalog(); if (!c) res.status(503).json({ error: 'Справочник ещё собирается, попробуй через минуту' }); return c; };
  const json = express.json({ limit: '20kb' });

  app.get('/api/greenhouse', async (req, res) => {
    const c = cat(res); if (!c) return;
    const v = await view(req);
    const member = v?.member || null;
    const out = greenhousePage({ catalog: c, member, state: member?.uuid ? getGreenhouseState(member.uuid) : null, price });
    res.json({ ...out, canSave: !!(v?.self && member?.uuid) });
  });
  app.get('/api/greenhouse/list', (req, res) => {
    const c = cat(res); if (!c) return;
    const have = String(req.query.have || '').split(',').filter(x => ID.test(x)).slice(0, 80);
    const out = greenhouseList({ catalog: c, target: String(req.query.target || ''), have });
    if (!out) return res.status(404).json({ error: 'Такой мутации нет' });
    res.json(out);
  });
  app.get('/api/greenhouse/profit', (req, res) => {
    const c = cat(res); if (!c) return;
    res.json(greenhouseProfit({ catalog: c, price, cost, ff: num(req.query.ff), speed: num(req.query.speed), yieldLvl: num(req.query.yield), unique: num(req.query.unique) }));
  });
  app.post('/api/greenhouse/check', json, (req, res) => {
    const c = cat(res); if (!c) return;
    res.json(greenhouseCheck({ catalog: c, cells: req.body?.cells, open: req.body?.open, target: String(req.body?.target || '') }));
  });
  // Подбор считает до полусекунды: один запрос с адреса за раз, одинаковые запросы — из памяти
  const last = new Map(), memo = new Map();
  app.post('/api/greenhouse/plan', json, (req, res) => {
    const c = cat(res); if (!c) return;
    const key = JSON.stringify([req.body?.targets, req.body?.open]);
    if (memo.get(key)?.cat === c) return res.json(memo.get(key).out);
    const ip = clientIp(req), now = Date.now();
    if (now - (last.get(ip) || 0) < planEveryMs) return res.status(429).json({ error: 'Подбор уже считается, подожди секунду' });
    if (last.size > 5000) last.clear();
    last.set(ip, now);
    const out = greenhousePlan({ catalog: c, targets: req.body?.targets, open: req.body?.open });
    if (!out) return res.status(400).json({ error: 'Выбери мутацию, которая растёт от соседей' });
    if (memo.size > 200) memo.clear();
    memo.set(key, { cat: c, out });
    res.json(out);
  });
  app.post('/api/greenhouse/stages', json, (req, res) => {
    const c = cat(res); if (!c) return;
    const b = req.body || {};
    const stock = {};
    if (b.stock && typeof b.stock === 'object') for (const [k, v] of Object.entries(b.stock).slice(0, 80)) if (ID.test(k) && Number(v) > 0) stock[k] = Math.min(1e6, Math.floor(Number(v)));
    const key = JSON.stringify(['stages', b.target, b.open, stock, !!b.full]);
    if (memo.get(key)?.cat === c) return res.json(memo.get(key).out);
    if (b.full) { // последний этап на всю сетку считает подбор: та же очередь, что у /plan
      const ip = clientIp(req), now = Date.now();
      if (now - (last.get(ip) || 0) < planEveryMs) return res.status(429).json({ error: 'Подбор уже считается, подожди секунду' });
      last.set(ip, now);
    }
    const out = greenhouseStages({ catalog: c, target: String(b.target || ''), open: b.open, stock, full: !!b.full });
    if (!out) return res.status(404).json({ error: 'Такой мутации нет' });
    if (memo.size > 200) memo.clear();
    memo.set(key, { cat: c, out });
    res.json(out);
  });
  // Песочница считает несколько прогонов: та же очередь по адресу, что у подбора
  app.post('/api/greenhouse/sim', json, (req, res) => {
    const c = cat(res); if (!c) return;
    const b = req.body || {};
    const key = JSON.stringify(['sim', b.cells, b.open, b.cycles, b.harvest !== false, b.speed]);
    if (memo.get(key)?.cat === c) return res.json(memo.get(key).out);
    const ip = clientIp(req), now = Date.now();
    if (now - (last.get(ip) || 0) < planEveryMs) return res.status(429).json({ error: 'Подбор уже считается, подожди секунду' });
    last.set(ip, now);
    const out = greenhouseSim({ catalog: c, cells: b.cells, open: b.open, cycles: Math.min(120, Number(b.cycles) || 60), harvest: b.harvest !== false, speed: num(b.speed) });
    if (!out) return res.status(400).json({ error: 'Сначала посади что-нибудь на сетку' });
    if (memo.size > 200) memo.clear();
    memo.set(key, { cat: c, out });
    res.json(out);
  });
  app.post('/api/greenhouse/state', json, async (req, res) => {
    const v = await view(req);
    if (!v?.self || !v.member?.uuid) return res.status(403).json({ error: 'Сохранять можно только в своём профиле' });
    try { res.json(setGreenhouseState(v.member.uuid, req.body || {})); } catch (e) { res.status(400).json({ error: e.message }); }
  });
}
