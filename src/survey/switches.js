// Выключатели опросов сайта («Сервер» → «Опросы»): выключенный опрос игроки не видят, ответы остаются.
// data/survey-switches.json: { progress: true, advisor: false }. Нет записи — опрос включён.
// GET /api/admin/surveys — оба опроса с выключателем и числом ответов; PUT { id, on } — включить или выключить
import fs from 'node:fs';
import path from 'node:path';

export const SURVEYS = [
  { id: 'progress', title: 'Опрос «Этапы прогресса»', where: 'приглашение после ввода ника и страница по ссылке' },
  { id: 'advisor', title: 'Опрос «Каким быть советчику»', where: 'кнопка «Опрос» внизу слева' },
];

export function createSurveySwitches(dataDir) {
  const file = dataDir ? path.join(dataDir, 'survey-switches.json') : null;
  let data = {};
  try { if (file) data = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* ещё нет — всё включено */ }
  return {
    on: id => data[id] !== false,
    set(id, on) {
      if (!SURVEYS.some(s => s.id === id)) throw new Error('Нет такого опроса');
      data = { ...data, [id]: !!on };
      if (file) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(`${file}.tmp`, JSON.stringify(data)); fs.renameSync(`${file}.tmp`, file); }
    },
  };
}

/** @param {{ express, switches, counts: Record<string, () => number>, canView, canManage }} o */
export function mountSurveySwitchRoutes(app, { express, switches, counts, canView, canManage }) {
  const list = () => ({ surveys: SURVEYS.map(s => ({ ...s, on: switches.on(s.id), count: counts[s.id]?.() ?? 0 })) });
  app.get('/api/admin/surveys', canView, (req, res) => { res.set('Cache-Control', 'no-store'); res.json(list()); });
  app.put('/api/admin/surveys', canManage, express.json({ limit: '1kb' }), (req, res) => {
    if (req.headers['sec-fetch-site'] === 'cross-site') return res.status(403).json({ error: 'Только со страницы сайта' });
    try { switches.set(String(req.body?.id || ''), req.body?.on === true); } catch (e) { return res.status(400).json({ error: e.message }); }
    res.json(list());
  });
}
