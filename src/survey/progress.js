// Опрос «Этапы прогресса» (страница /#/progress-survey): вопросы, снимок профиля и проверка ответов — в core (survey/progress.js).
// Проходится один раз: на ник (ответы хранятся по нику) и на браузер (cookie). Анкета отправляется целиком.
// GET  /api/progress-survey?nick=  → анкета под игрока (строки этажей и т. п. по его профилю), прошёл ли уже; &check=1 — только «прошёл ли»
// POST /api/progress-survey/submit → { nick, answers, seconds }
// GET  /api/progress-survey/stats | results.csv | results.json — только владелец (не друзья и не «просмотр сервера»)
import fs from 'node:fs';
import path from 'node:path';
import { tx } from '@sky-guide/core/i18n/msg.js';
import { SURVEY_ID, formFor, snapshotOf, cleanAnswers, statsOf, toCsv } from '@sky-guide/core/survey/progress.js';

const COOKIE = 'sb_psurvey';
const YEAR = 365 * 86400;
const NICK = /^[A-Za-z0-9_]{1,16}$/;
const PER_IP_DAY = 5;
const MAX_RESPONSES = 20_000;
/** Меньше стольких ответов — анкета не принимается (пустые не нужны) */
export const MIN_ANSWERS = 5;

export function createProgressSurveyStore(dataDir, { clock = () => Date.now() } = {}) {
  const file = dataDir ? path.join(dataDir, 'progress-survey.json') : null;
  let data = { id: SURVEY_ID, responses: {} };
  try { if (file) { const d = JSON.parse(fs.readFileSync(file, 'utf8')); if (d?.responses) data = d; } } catch { /* ещё нет */ }
  const save = () => {
    if (!file) return;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(data)); fs.renameSync(file + '.tmp', file); } catch (e) { console.error('[опрос прогресса] не сохранить:', e.message); }
  };
  const key = nick => String(nick || '').toLowerCase();
  return {
    has: nick => Object.hasOwn(data.responses, key(nick)),
    size: () => Object.keys(data.responses).length,
    add(rec) { data.responses[key(rec.nick)] = { ...rec, at: clock() }; save(); },
    list: () => Object.values(data.responses),
  };
}

const readCookie = (req, name) => {
  const m = String(req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(`${name}=`));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : '';
};

/**
 * @param {import('express').Express} app
 * @param {{ express, store, view: (want)=>Promise<any>, clientIp?, requireAdmin, langOf?, hidden?: (name)=>boolean }} o
 */
export function mountProgressSurveyRoutes(app, { express, store, view, clientIp = req => req.ip, requireAdmin, need = () => requireAdmin, langOf = () => 'ru', hidden = () => false, isOn = () => true }) {
  const ipHits = new Map();
  // Снимок профиля по нику; профиль скрыт или не загрузился — анкета без строк по профилю (snap = null)
  const snapOf = async nick => {
    if (hidden(nick.toLowerCase())) return { snap: null };
    try { return { snap: snapshotOf(await view({ player: nick, profile: '' })) }; } catch (e) { return { snap: null, error: e.code || 'ERROR' }; }
  };
  const doneHere = req => readCookie(req, COOKIE) === '1';

  app.get('/api/progress-survey', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const nick = String(req.query.nick || '').trim();
    if (!isOn()) return res.json({ id: SURVEY_ID, done: false, off: true });
    if (doneHere(req)) return res.json({ id: SURVEY_ID, done: true });
    if (!nick) return res.json({ id: SURVEY_ID, done: false, form: null });
    if (!NICK.test(nick)) return res.status(400).json({ error: 'Такого ника не бывает в Minecraft' });
    if (store.has(nick)) return res.json({ id: SURVEY_ID, done: true, nickDone: true });
    // Лёгкая проверка для приглашения пройти опрос: без загрузки профиля
    if (req.query.check) return res.json({ id: SURVEY_ID, done: false });
    const { snap, error } = await snapOf(nick);
    if (error === 'NOT_FOUND' || error === 'BAD_NAME') return res.status(404).json({ error: 'Игрок с таким ником не найден' });
    res.json({ id: SURVEY_ID, done: false, nick: snap?.nick || nick, profileOk: !!snap, me: snap ? { sb: snap.sb, cata: snap.cata, tier: snap.tier, mode: snap.mode } : null, form: formFor(snap) });
  });

  app.post('/api/progress-survey/submit', express.json({ limit: '32kb' }), async (req, res) => {
    if (req.headers['sec-fetch-site'] === 'cross-site') return res.status(403).json({ error: 'Только со страницы сайта' });
    if (!isOn()) return res.status(403).json({ error: 'Этот опрос сейчас закрыт.', off: true });
    const nick = String(req.body?.nick || '').trim();
    if (!NICK.test(nick)) return res.status(400).json({ error: 'Такого ника не бывает в Minecraft' });
    if (doneHere(req) || store.has(nick)) return res.status(409).json({ error: 'Опрос уже пройден', done: true });
    const ip = clientIp(req) || '?';
    const now = Date.now();
    const hits = (ipHits.get(ip) || []).filter(t => now - t < 86_400_000);
    if (hits.length >= PER_IP_DAY || store.size() >= MAX_RESPONSES) return res.status(429).json({ error: 'Слишком много анкет с этого адреса, попробуй завтра' });
    const { snap, error } = await snapOf(nick);
    if (error === 'NOT_FOUND' || error === 'BAD_NAME') return res.status(404).json({ error: 'Игрок с таким ником не найден' });
    const form = formFor(snap);
    const { answers, answered } = cleanAnswers(form, req.body?.answers);
    if (answered < MIN_ANSWERS) return res.status(400).json({ error: tx`Ответь хотя бы на ${MIN_ANSWERS} вопросов` });
    // ещё раз: пока грузился профиль, мог прийти второй запрос с тем же ником
    if (store.has(nick)) return res.status(409).json({ error: 'Опрос уже пройден', done: true });
    hits.push(now); ipHits.set(ip, hits);
    if (ipHits.size > 5000) ipHits.delete(ipHits.keys().next().value);
    const seconds = Math.max(0, Math.min(24 * 3600, Math.round(Number(req.body?.seconds) || 0)));
    store.add({ nick: snap?.nick || nick, lang: langOf(req) === 'en' ? 'en' : 'ru', snap, archetype: form.archetype, answers, answered, seconds, user: req.sbUser?.name || null });
    const secure = req.secure || String(req.headers['x-forwarded-proto'] || '').startsWith('https');
    res.append('Set-Cookie', `${COOKIE}=1; Path=/; Max-Age=${YEAR}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
    res.json({ ok: true, answered });
  });

  const stamp = () => new Date().toISOString().slice(0, 10);
  app.get('/api/progress-survey/stats', need('surveys.results'), (req, res) => { res.set('Cache-Control', 'no-store'); res.json(statsOf(store.list())); });
  app.get('/api/progress-survey/results.csv', need('surveys.export'), (req, res) => {
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="progress-survey-${stamp()}.csv"`, 'Cache-Control': 'no-store' });
    res.send(toCsv(store.list()));
  });
  app.get('/api/progress-survey/results.json', need('surveys.export'), (req, res) => {
    res.sbNoTranslate = true;
    res.set({ 'Content-Disposition': `attachment; filename="progress-survey-${stamp()}.json"`, 'Cache-Control': 'no-store' });
    res.json({ id: SURVEY_ID, exportedAt: Date.now(), responses: store.list() });
  });
}
