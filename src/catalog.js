// Справочник предметов на сервере: раз в сутки сам скачивает Hypixel resources, NEU-REPO и SkyHanni-REPO,
// (и таблицы вики Hypixel SkyBlock — только факты) пересобирает справочник и граф (core/catalog) и пишет отчёт о покрытии. Отчёт — на странице «Владельцу».
// Файлы: data/catalog/catalog.json.gz (текущий), catalog-prev.json.gz (прошлый, для «что изменилось»), history.json (последние сборки).
// Если какой-то источник не ответил, прошлый справочник остаётся, а ошибка видна владельцу.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const DAY = 24 * 3600_000;
const ITEM = '*item'; // правка «вещь пропала целиком» (core catalog/watch.js ITEM)
const HISTORY = 30;
const LOG = 5000; // история правок, вошедших без проверки (review.json → log)
const SHOWN = 500; // сколько вошедших правок каждого вида показывать на странице

/**
 * @param {{
 *   dataDir: string|null,
 *   fetch: { items: Function, skills: Function, collections: Function, election: Function, bingo: Function },
 *   neu: () => { items: Map, constants: object },
 *   loadSkyhanni: () => Promise<{ constants: object, islandGraphs: object }>,
 *   loadWiki?: () => Promise<{ data?: object }>,
 *   build: Function, price?: Function, every?: number, clock?: () => number, log?: Function,
 *   coreVersion?: string|null, onBuilt?: (catalog: object) => void,
 *   watch?: { watchDiff: Function, holdUnreviewed: Function, annotate?: Function, FIELD_LABEL?: object },
 * }} o
 * watch (core catalog/watch.js, watch-diff.js): правки из Hypixel входят сразу, из NEU/SkyHanni/вики держатся на прошлом значении до «Принять».
 * Подозрительные (обрезанный, битый текст, массовое исчезновение) ждут проверки из любого источника; косметические входят сразу отдельным списком.
 * Решения и вердикты Claude — data/catalog/review.json.
 */
/** Отпечаток содержимого сборки для «Принять сборку»: вещи, источники, связи и ноды (без даты и версии) */
export function contentHash(cat) {
  const h = crypto.createHash('sha256');
  for (const k of ['items', 'sources', 'edges', 'nodes']) { h.update(k); h.update(JSON.stringify(cat?.[k] ?? null)); }
  return h.digest('hex');
}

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
        let nextReview = null, graph = null;
        // защита: источник отдал обрезанные данные (пропали вещи, способы получения, связи графа) — сборку не ставим,
        // сайт остаётся на прошлой; слежение продолжается, следующая попытка — не раньше чем через час
        // пик за неделю (history): медленная потеря по чуть-чуть за сборку тоже ловится. Владелец может принять одну сборку
        // кнопкой («Принять сборку»): тогда защита пропускает её, а пропавшие вещи идут в очередь по одной
        if (o.watch?.watchGuard && cat) {
          const week = history.filter(h => clock() - h.at < 7 * DAY);
          const peak = week.length ? { items: Math.max(...week.map(h => h.items || 0)), sources: Math.max(...week.map(h => h.sources || 0)), edges: Math.max(...week.map(h => h.edges || 0)) } : null;
          const g = o.watch.watchGuard(cat, next, undefined, peak);
          graph = { lost: g.lost, added: g.added || null };
          // «Принять сборку» привязано к содержимому той сборки, которую видел владелец (хеш вещей, источников, связей, нод):
          // другая сборка — снова отказ и новое подтверждение
          const hash = g.block ? contentHash(next) : null;
          if (g.block && review.guardAccept && review.guardAccept === hash) { review.guardAccepted = { at: clock(), version: next.version, reasons: g.reasons, hash }; review.guardAccept = null; review.guard = null; } else if (g.block) {
            if (review.guardAccept) review.guardAccept = null;
            review.guard = { at: clock(), version: next.version, reasons: g.reasons, lost: g.lost, hash };
            saveReview();
            throw Object.assign(new Error(`сборка отклонена защитой: ${g.reasons.join('; ')}`), { guard: true });
          }
          // обычная сборка прошла: старое подтверждение больше не действует (иначе позже вернувшаяся та же сборка прошла бы сама)
          else { review.guard = null; review.guardAccept = null; }
        }
        // правки не из Hypixel ждут проверки: до «Принять» в справочнике прошлое значение.
        // Новая версия core: правки из источников, чьи данные не менялись, сделал код core (core watchDiff coreChanged)
        if (o.watch && cat) {
          const coreChanged = !!(o.coreVersion && cat.core !== o.coreVersion);
          // правки, которые ждут решения с прошлых сборок: их значение придержано, «от кода core» они не считаются
          const held = new Set((review.watch?.other || []).filter(c => c.status !== 'accepted').flatMap(c => [c.key, c.legacyKey].filter(Boolean)));
          const d = o.watch.watchDiff(cat, next, { decisions: review.decisions, coreChanged, held });
          const other = o.watch.holdUnreviewed(next, cat, d.other, review.decisions);
          // на странице — до SHOWN каждого вида; в историю — всё, что вошло само (Hypixel, косметика, код core): что было и что стало
          const cap = l => (l || []).slice(0, SHOWN);
          nextReview = { ...review, watch: { at: clock(), from: cat.version, coreChanged, hypixel: cap(d.hypixel), other, cosmetic: cap(d.cosmetic), code: cap(d.code), graph,
            counts: { hypixel: d.hypixel.length, cosmetic: (d.cosmetic || []).length, code: (d.code || []).length } } };
          const auto = [...d.hypixel.map(c => [c, 'hypixel']), ...(d.cosmetic || []).map(c => [c, 'cosmetic']), ...(d.code || []).map(c => [c, 'code'])];
          nextReview.log = [...auto.map(([c, why]) => ({ at: clock(), version: next.version, why, key: c.key, id: c.id, field: c.field, from: c.from, category: c.category, summary: c.summary, before: c.before, after: c.after })), ...(review.log || [])].slice(0, LOG);
        }
        if (dir) {
          fs.mkdirSync(dir, { recursive: true });
          if (cat) writeAtomic('catalog-prev.json.gz', zlib.gzipSync(JSON.stringify(cat)));
          writeAtomic('catalog.json.gz', zlib.gzipSync(JSON.stringify(next)));
        }
        // решения и история пишутся только после того, как справочник записан: при сбое записи они не расходятся с сайтом
        if (nextReview) { review = nextReview; saveReview(); } else if (o.watch?.watchGuard && cat) saveReview();
        cat = next;
        try { o.onBuilt?.(cat); } catch (e) { console.warn('[справочник] onBuilt:', e.message); }
        const r = next.report;
        history = [{ version: next.version, at: next.builtAt, ms: clock() - t0, reason, items: r.totals.items, sources: r.totals.sources, nodes: r.totals.nodes, edges: r.totals.edges, noSource: r.noSource.withoutText, unresolved: r.unresolved.count, added: r.diff?.addedCount ?? null }, ...history].slice(0, HISTORY);
        if (dir) writeAtomic('history.json', JSON.stringify(history));
        lastError = null;
        log(`[справочник] ${next.version}: ${r.totals.items} вещей, ${r.totals.edges} связей, ${clock() - t0} мс`);
        return history[0];
      } catch (e) {
        lastError = { at: clock(), message: String(e?.message || e), reason, ...(e?.guard ? { guard: true } : {}) };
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
    // сборка не удалась (защита, источник не ответил): повтор не чаще раза в час, а не каждые 15 минут
    if (lastError && clock() - lastError.at < 3600_000) return null;
    const items = await o.fetch.items();
    hyCheckedAt = clock();
    if (items?.lastUpdated && cat && cat.inputs?.hypixel !== items.lastUpdated) return run({ reason: 'обновление Hypixel', items });
    return null;
  }

  /** Решение по правке: принять (значение входит сразу) или отклонить (остаётся прошлое) */
  function decide(key, act) {
    // косметика уже на сайте: её можно только отклонить (вернуть прежнее значение)
    const cosm = review.watch?.cosmetic?.find(c => c.key === key);
    const ch = review.watch?.other?.find(c => c.key === key) || cosm;
    if (!ch) throw Object.assign(new Error('Правка не найдена'), { status: 404 });
    if (!['accept', 'reject'].includes(act)) throw Object.assign(new Error('Нет такого действия'), { status: 400 });
    ch.status = review.decisions[key] = act === 'accept' ? 'accepted' : 'rejected';
    ch.decidedAt = clock();
    const c = cat?.items?.[ch.id];
    const put = (v, from) => { if (v == null) delete c[ch.field]; else c[ch.field] = v; if (c.from && from) c.from[ch.field] = from; saveCat(); };
    if (ch.field === ITEM) { if (act === 'accept' && cat?.items?.[ch.id]) { delete cat.items[ch.id]; saveCat(); } }
    else if (c && act === 'accept' && !cosm) put(ch.after, ch.from);
    else if (c && act === 'reject' && cosm) put(ch.before, null);
    saveReview();
    return ch;
  }

  /** «Принять сборку»: следующая сборка пройдёт защиту (Hypixel и правда убрал много вещей); пропавшие вещи пойдут в очередь по одной */
  // hash — отпечаток сборки, которую владелец видел на странице: вкладка могла устареть, а защита — уже отклонить другую
  function acceptGuard(hash) {
    if (!review.guard) throw Object.assign(new Error('Защита сейчас ничего не держит'), { status: 409 });
    if (!hash || hash !== review.guard.hash) throw Object.assign(new Error('Защита уже отклонила другую сборку — обновите страницу и проверьте её'), { status: 409, guard: review.guard });
    review.guardAccept = review.guard.hash || null;
    if (!review.guardAccept) throw Object.assign(new Error('У отклонённой сборки нет отпечатка — дождитесь следующей'), { status: 409 });
    saveReview();
    return { ok: true };
  }

  /** Вердикт Claude по правке (ключ сервера или облачная сессия по расписанию) */
  function verdict(key, { verdict: v, why = '', by = 'claude' } = {}) {
    if (!['ok', 'conflict'].includes(v)) throw Object.assign(new Error('verdict: ok или conflict'), { status: 400 });
    if (!review.watch?.other?.some(c => c.key === key)) throw Object.assign(new Error('Правка не найдена'), { status: 404 });
    review.verdicts[key] = { verdict: v, why: String(why).slice(0, 400), by: String(by).slice(0, 40), at: clock() };
    saveReview();
    return review.verdicts[key];
  }

  const FIELD_RU = o.watch?.FIELD_LABEL || {};
  // вердикт Claude ищется и по ключу прошлых версий (до отпечатка без порядка ключей)
  const verdictOf = c => review.verdicts[c.key] || (c.legacyKey && review.verdicts[c.legacyKey]) || null;
  const ORDER = { suspicious: 0, critical: 1, significant: 2, cosmetic: 3 };
  const byCat = (a, b) => (ORDER[a.category] ?? 4) - (ORDER[b.category] ?? 4);
  // правки из review.json прошлых версий без категории и «Было → Стало»: дописать один раз (core watch-diff.js annotate)
  const annotated = new WeakSet();
  const ensure = w => {
    if (!w || annotated.has(w) || !o.watch?.annotate) return w;
    const all = [...(w.hypixel || []), ...(w.other || []), ...(w.cosmetic || []), ...(w.code || [])];
    if (all.some(c => !c.category)) o.watch.annotate(all);
    annotated.add(w);
    return w;
  };
  // для страницы: без самих значений (их отдаёт detail), «Было → Стало» по частям
  const slimOps = ops => (ops || []).slice(0, 12).map(({ value, ...x }) => x);
  const row = (c, status) => ({
    id: c.key, item: c.id, name: c.name, field: c.field, title: `${c.name} · ${FIELD_RU[c.field] || c.field}`,
    text: `${c.summary || ''}${verdictOf(c)?.why ? ` · Claude: ${verdictOf(c).why}` : ''}`,
    from: c.from, status, category: c.category || null, reasons: c.reasons || [], diff: slimOps(c.diff), more: Math.max(0, (c.diff?.length || 0) - 12),
  });
  const stateOf = c => (c.status === 'accepted' || c.status === 'rejected' ? c.status
    : verdictOf(c)?.verdict === 'ok' ? 'checked' : verdictOf(c)?.verdict === 'conflict' ? 'conflict' : 'unchecked');
  const count = l => l.reduce((m, r) => { if (r.category) m[r.category] = (m[r.category] || 0) + 1; return m; }, {});
  /** Для страницы: правки с прошлой сборки, очередь проверки, косметика отдельно */
  function watchView() {
    // защита могла отклонить сборку раньше первого сравнения: плашка и «Принять сборку» видны и тогда
    const w = ensure(review.watch) || (review.guard ? { other: [], hypixel: [], cosmetic: [], code: [] } : null);
    if (!w) return null;
    // в other и косметика из прошлых сборок, и отклонённая владельцем: она придержана, решение за владельцем
    const other = w.other.map(c => row(c, stateOf(c))).sort(byCat);
    const cosmetic = (w.cosmetic || []).map(c => row(c, c.status === 'rejected' ? 'rejected' : 'applied'));
    return { at: w.at, from: w.from, coreChanged: !!w.coreChanged, hypixel: w.hypixel.map(c => row(c, 'applied')), other, cosmetic, code: (w.code || []).map(c => row(c, 'applied')),
      pending: other.filter(r => ['unchecked', 'checked'].includes(r.status)).length, categories: count(other), guard: review.guard ? { ...review.guard, accepted: !!review.guardAccept && review.guardAccept === review.guard.hash } : null, logged: (review.log || []).length,
      counts: w.counts || null, graph: w.graph || null };
  }
  /** Одна правка целиком: значения до и после, разбор, карточка вещи сейчас и где смотреть источник */
  function detail(key) {
    const w = ensure(review.watch);
    const c = [...(w?.other || []), ...(w?.hypixel || []), ...(w?.cosmetic || []), ...(w?.code || [])].find(x => x.key === key);
    if (!c) throw Object.assign(new Error('Правка не найдена'), { status: 404 });
    const card = cat?.items?.[c.id] || null;
    const src = { neu: `https://github.com/NotEnoughUpdates/NotEnoughUpdates-REPO/blob/master/items/${encodeURIComponent(c.id)}.json` }[c.from] || (c.from === 'wiki' ? card?.wiki || null : null);
    return { key: c.key, id: c.id, name: c.name, field: c.field, from: c.from, category: c.category, reasons: c.reasons, before: c.before, after: c.after,
      diff: (c.diff || []).map(({ value, ...x }) => x), status: stateOf(c), verdict: verdictOf(c), card, source: src };
  }
  /** Очередь для Claude: правки без вердикта и решения (косметика сюда не идёт) */
  const queue = () => (ensure(review.watch)?.other || []).filter(c => !c.status || c.status === 'wait').filter(c => !verdictOf(c)).filter(c => c.category !== 'cosmetic').sort(byCat)
    .map(c => ({ key: c.key, id: c.id, name: c.name, field: c.field, from: c.from, category: c.category || null, reasons: c.reasons || [], summary: c.summary || null, before: c.before, after: c.after, hypixel: cat?.items?.[c.id]?.from ? Object.fromEntries(Object.entries(cat.items[c.id]).filter(([f]) => cat.items[c.id].from?.[f] === 'hypixel')) : null }));

  return {
    run, due, checkHypixel, decide, verdict, queue, watchView, detail, acceptGuard,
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
  // Защита отклонила сборку, а потеря настоящая: пропустить одну сборку (то же право, что «Принять» правку)
  app.post('/api/admin/catalog/guard/accept', need('catalog.review'), (req, res) => {
    try { const r = job.acceptGuard(String(req.query.hash || '')); job.run({ reason: 'вручную' }).catch(() => null); res.json(r); } catch (e) { res.status(e.status || 500).json({ error: e.message, guard: e.guard ? job.watchView()?.guard ?? null : undefined }); }
  });
  // Одна правка целиком: полные значения «было/стало», карточка вещи, ссылка на источник
  app.get('/api/admin/catalog/review/:key', need('catalog.report'), (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(job.detail(req.params.key)); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // Правки из NEU/SkyHanni/вики: «Принять» / «Отклонить» (право catalog.review; пока прав нет — только владелец)
  app.post('/api/admin/catalog/review/:key/:act', need('catalog.review'), (req, res) => {
    try { res.json({ change: job.decide(req.params.key, req.params.act), watch: job.watchView() }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
}
