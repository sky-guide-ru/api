// Справочник предметов на сервере: раз в сутки сам скачивает Hypixel resources, NEU-REPO и SkyHanni-REPO,
// (и таблицы вики Hypixel SkyBlock — только факты) пересобирает справочник и граф (core/catalog) и пишет отчёт о покрытии. Отчёт — на странице «Владельцу».
// Файлы: data/catalog/catalog.json.gz (текущий), catalog-prev.json.gz (прошлый, для «что изменилось»), history.json (последние сборки).
// Если какой-то источник не ответил, прошлый справочник остаётся, а ошибка видна владельцу.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const DAY = 24 * 3600_000;
const HISTORY = 30;

/**
 * @param {{
 *   dataDir: string|null,
 *   fetch: { items: Function, skills: Function, collections: Function, election: Function, bingo: Function },
 *   neu: () => { items: Map, constants: object },
 *   loadSkyhanni: () => Promise<{ constants: object, islandGraphs: object }>,
 *   loadWiki?: () => Promise<{ data?: object }>,
 *   build: Function, price?: Function, every?: number, clock?: () => number, log?: Function,
 *   coreVersion?: string|null, onBuilt?: (catalog: object) => void,
 *   watch?: { watchDiff: Function, holdUnreviewed: Function },
 * }} o
 * watch (core catalog/watch.js): правки из Hypixel входят сразу, из NEU/SkyHanni/вики держатся на прошлом значении до «Принять».
 * Решения и вердикты Claude — data/catalog/review.json.
 */
export function createCatalogJob(o) {
  const clock = o.clock || (() => Date.now());
  const every = o.every || DAY;
  const log = o.log || console.log;
  const dir = o.dataDir ? path.join(o.dataDir, 'catalog') : null;
  const file = n => path.join(dir, n);
  let cat = null, history = [], running = null, lastError = null, lastTry = 0, hyCheckedAt = 0;
  // review: { decisions: {key: 'accepted'|'rejected'}, verdicts: {key: {verdict:'ok'|'conflict', why, by, at}}, watch: {at, hypixel, other} }
  let review = { decisions: {}, verdicts: {}, watch: null };

  const readGz = n => { try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(file(n))).toString('utf8')); } catch { return null; } };
  const writeAtomic = (n, buf) => { fs.writeFileSync(file(n) + '.tmp', buf); fs.renameSync(file(n) + '.tmp', file(n)); };
  if (dir) {
    cat = readGz('catalog.json.gz');
    try { history = JSON.parse(fs.readFileSync(file('history.json'), 'utf8')); } catch { history = []; }
    try { review = { decisions: {}, verdicts: {}, watch: null, ...JSON.parse(fs.readFileSync(file('review.json'), 'utf8')) }; } catch { /* нет файла */ }
  }
  const saveReview = () => { if (dir) { fs.mkdirSync(dir, { recursive: true }); writeAtomic('review.json', JSON.stringify(review)); } };
  const saveCat = () => { if (dir && cat) writeAtomic('catalog.json.gz', zlib.gzipSync(JSON.stringify(cat))); };

  async function run({ reason = 'расписание', items: pre = null } = {}) {
    if (running) return running;
    lastTry = clock();
    running = (async () => {
      const t0 = clock();
      try {
        const [items, skills, collections, election, bingo] = await Promise.all([pre || o.fetch.items(), o.fetch.skills(), o.fetch.collections(), o.fetch.election().catch(() => null), o.fetch.bingo().catch(() => null)]);
        if (!items?.items?.length) throw new Error('Hypixel не отдал список предметов');
        const neu = o.neu();
        if (!neu?.items?.size) throw new Error('база NEU ещё не загружена');
        const sh = await o.loadSkyhanni();
        // вики — только факты (лут сундуков, добыча, требования островов); не ответила — собираем без неё
        const wiki = o.loadWiki ? await o.loadWiki().catch(e => { console.warn('[справочник] вики:', e.message); return {}; }) : {};
        const next = o.build({
          hypixel: { items: items.items, lastUpdated: items.lastUpdated, skills, collections, election, bingo },
          neu: { items: neu.items, constants: neu.constants },
          skyhanni: sh, wiki: wiki || {}, prev: cat, now: clock(),
        });
        // версия core, которой собран справочник: после обновления core сборка повторяется сразу, а не через сутки
        if (o.coreVersion) next.core = o.coreVersion;
        // правки не из Hypixel ждут проверки: до «Принять» в справочнике прошлое значение
        if (o.watch && cat) {
          const d = o.watch.watchDiff(cat, next);
          const other = o.watch.holdUnreviewed(next, cat, d.other, review.decisions);
          review.watch = { at: clock(), from: cat.version, hypixel: d.hypixel, other };
          saveReview();
        }
        if (dir) {
          fs.mkdirSync(dir, { recursive: true });
          if (cat) writeAtomic('catalog-prev.json.gz', zlib.gzipSync(JSON.stringify(cat)));
          writeAtomic('catalog.json.gz', zlib.gzipSync(JSON.stringify(next)));
        }
        cat = next;
        try { o.onBuilt?.(cat); } catch (e) { console.warn('[справочник] onBuilt:', e.message); }
        const r = next.report;
        history = [{ version: next.version, at: next.builtAt, ms: clock() - t0, reason, items: r.totals.items, sources: r.totals.sources, nodes: r.totals.nodes, edges: r.totals.edges, noSource: r.noSource.withoutText, unresolved: r.unresolved.count, added: r.diff?.addedCount ?? null }, ...history].slice(0, HISTORY);
        if (dir) writeAtomic('history.json', JSON.stringify(history));
        lastError = null;
        log(`[справочник] ${next.version}: ${r.totals.items} вещей, ${r.totals.edges} связей, ${clock() - t0} мс`);
        return history[0];
      } catch (e) {
        lastError = { at: clock(), message: String(e?.message || e), reason };
        console.warn('[справочник] сборка не удалась:', lastError.message);
        throw e;
      } finally { running = null; }
    })();
    return running;
  }

  /** Собран другой версией core (справочник меняется вместе с core) */
  const oldCore = () => !!(o.coreVersion && cat && cat.core !== o.coreVersion);
  /** Пора ли пересобрать: нет справочника, он старше суток или собран другой версией core (повтор после ошибки — не чаще раза в час) */
  const due = () => !running && (!cat || clock() - cat.builtAt >= every || oldCore()) && clock() - lastTry >= (lastError ? 3600_000 : 0);

  /** Hypixel обновил свои данные (lastUpdated предметов) → пересборка сразу, не дожидаясь суток */
  async function checkHypixel() {
    if (running) return null;
    const items = await o.fetch.items();
    hyCheckedAt = clock();
    if (items?.lastUpdated && cat && cat.inputs?.hypixel !== items.lastUpdated) return run({ reason: 'обновление Hypixel', items });
    return null;
  }

  /** Решение по правке: принять (значение входит сразу) или отклонить (остаётся прошлое) */
  function decide(key, act) {
    const ch = review.watch?.other?.find(c => c.key === key);
    if (!ch) throw Object.assign(new Error('Правка не найдена'), { status: 404 });
    if (!['accept', 'reject'].includes(act)) throw Object.assign(new Error('Нет такого действия'), { status: 400 });
    ch.status = review.decisions[key] = act === 'accept' ? 'accepted' : 'rejected';
    ch.decidedAt = clock();
    if (act === 'accept' && cat?.items?.[ch.id]) {
      const c = cat.items[ch.id];
      if (ch.after == null) delete c[ch.field]; else c[ch.field] = ch.after;
      if (c.from) c.from[ch.field] = ch.from;
      saveCat();
    }
    saveReview();
    return ch;
  }

  /** Вердикт Claude по правке (ключ сервера или облачная сессия по расписанию) */
  function verdict(key, { verdict: v, why = '', by = 'claude' } = {}) {
    if (!['ok', 'conflict'].includes(v)) throw Object.assign(new Error('verdict: ok или conflict'), { status: 400 });
    if (!review.watch?.other?.some(c => c.key === key)) throw Object.assign(new Error('Правка не найдена'), { status: 404 });
    review.verdicts[key] = { verdict: v, why: String(why).slice(0, 400), by: String(by).slice(0, 40), at: clock() };
    saveReview();
    return review.verdicts[key];
  }

  const FIELD_RU = { name: 'название', rarity: 'редкость', category: 'тип', stats: 'статы', tieredStats: 'статы по уровням', requires: 'требования', gemSlots: 'слоты камней',
    stars: 'звёзды', abilities: 'способности', setBonus: 'бонус сета', npcSell: 'цена у NPC', museum: 'музей', obtainment: 'как получить', slayerReq: 'требование Slayer',
    gameStage: 'этап игры', effects: 'описание' };
  const short = v => { const t = v == null ? '—' : typeof v === 'string' ? v : JSON.stringify(v); return t.length > 80 ? `${t.slice(0, 77)}…` : t; };
  const statName = k => k.split('_').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
  const clean = s => String(s).replace(/§./g, '');
  /** Разница по-человечески: «Magic Find 4 → 5», для списков строк — что убрали и что добавили */
  function delta(a, b) {
    const obj = v => v && typeof v === 'object' && !Array.isArray(v);
    if (obj(a) || obj(b)) {
      const keys = [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])].filter(k => JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k]));
      return keys.slice(0, 4).map(k => `${statName(k)} ${a?.[k] ?? '—'} → ${b?.[k] ?? '—'}`).join(', ') + (keys.length > 4 ? ` и ещё ${keys.length - 4}` : '');
    }
    if (Array.isArray(a) || Array.isArray(b)) {
      const A = (a || []).map(clean), B = (b || []).map(clean);
      const add = B.filter(x => !A.includes(x)), del = A.filter(x => !B.includes(x));
      const q = x => `«${x.length > 60 ? `${x.slice(0, 57)}…` : x}»`;
      return [add.length ? `добавлено: ${add.slice(0, 2).map(q).join(', ')}${add.length > 2 ? ` и ещё ${add.length - 2}` : ''}` : '',
        del.length ? `убрано: ${del.slice(0, 2).map(q).join(', ')}${del.length > 2 ? ` и ещё ${del.length - 2}` : ''}` : ''].filter(Boolean).join('; ') || 'изменён порядок';
    }
    return `${short(a)} → ${short(b)}`;
  }
  const row = (c, status) => ({ id: c.key, title: `${c.name} · ${FIELD_RU[c.field] || c.field}`, text: `${delta(c.before, c.after)}${review.verdicts[c.key]?.why ? ` · Claude: ${review.verdicts[c.key].why}` : ''}`, from: c.from, status });
  const stateOf = c => (c.status === 'accepted' || c.status === 'rejected' ? c.status
    : review.verdicts[c.key]?.verdict === 'ok' ? 'checked' : review.verdicts[c.key]?.verdict === 'conflict' ? 'conflict' : 'unchecked');
  /** Для страницы: правки с прошлой сборки, очередь проверки */
  function watchView() {
    const w = review.watch;
    if (!w) return null;
    const other = w.other.map(c => row(c, stateOf(c)));
    return { at: w.at, from: w.from, hypixel: w.hypixel.map(c => row(c, 'applied')), other, pending: other.filter(r => ['unchecked', 'checked'].includes(r.status)).length };
  }
  /** Очередь для Claude: правки без вердикта и решения */
  const queue = () => (review.watch?.other || []).filter(c => !c.status || c.status === 'wait').filter(c => !review.verdicts[c.key])
    .map(c => ({ key: c.key, id: c.id, name: c.name, field: c.field, from: c.from, before: c.before, after: c.after, hypixel: cat?.items?.[c.id]?.from ? Object.fromEntries(Object.entries(cat.items[c.id]).filter(([f]) => cat.items[c.id].from?.[f] === 'hypixel')) : null }));

  return {
    run, due, checkHypixel, decide, verdict, queue, watchView,
    tick: () => (due() ? run({ reason: oldCore() ? 'новая версия core' : 'расписание' }).catch(() => null) : null),
    get: () => cat,
    /** Подменить справочник в памяти (правка фактов владельца легла сразу, до пересборки); на диск не пишется */
    live: c => { if (c) cat = c; },
    status: () => ({ version: cat?.version || null, builtAt: cat?.builtAt || null, nextAt: cat ? cat.builtAt + every : null, running: !!running, lastError, history,
      hypixel: { updatedAt: cat?.inputs?.hypixel || null, checkedAt: hyCheckedAt || null, everyMin: o.watchEveryMin || 15 }, watch: watchView() }),
    report: () => cat?.report || null,
    item: id => cat?.items?.[id] || cat?.items?.[String(id).toUpperCase()] || null,
    meta: () => (cat ? { version: cat.version, builtAt: cat.builtAt, core: cat.core || null, schema: cat.schema, attribution: cat.attribution, inputs: cat.inputs, totals: cat.report?.totals || null } : null),
  };
}

/** Страница «Владельцу» → «Справочник»: отчёт и кнопка «Пересобрать сейчас» */
export function mountCatalogRoutes(app, { job, requireAdmin, need = () => requireAdmin }) {
  app.get('/api/admin/catalog', need('catalog.report'), (req, res) => {
    res.set('Cache-Control', 'no-store').json({ ...job.status(), report: job.report() });
  });
  app.post('/api/admin/catalog/rebuild', need('catalog.rebuild'), (req, res) => {
    job.run({ reason: 'вручную' }).catch(() => null);
    res.status(202).json({ ok: true, running: true });
  });
  // Правки из NEU/SkyHanni/вики: «Принять» / «Отклонить» (право catalog.review; пока прав нет — только владелец)
  app.post('/api/admin/catalog/review/:key/:act', need('catalog.review'), (req, res) => {
    try { res.json({ change: job.decide(req.params.key, req.params.act), watch: job.watchView() }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
}
