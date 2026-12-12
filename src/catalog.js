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
 * }} o
 */
export function createCatalogJob(o) {
  const clock = o.clock || (() => Date.now());
  const every = o.every || DAY;
  const log = o.log || console.log;
  const dir = o.dataDir ? path.join(o.dataDir, 'catalog') : null;
  const file = n => path.join(dir, n);
  let cat = null, history = [], running = null, lastError = null, lastTry = 0;

  const readGz = n => { try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(file(n))).toString('utf8')); } catch { return null; } };
  const writeAtomic = (n, buf) => { fs.writeFileSync(file(n) + '.tmp', buf); fs.renameSync(file(n) + '.tmp', file(n)); };
  if (dir) {
    cat = readGz('catalog.json.gz');
    try { history = JSON.parse(fs.readFileSync(file('history.json'), 'utf8')); } catch { history = []; }
  }

  async function run({ reason = 'расписание' } = {}) {
    if (running) return running;
    lastTry = clock();
    running = (async () => {
      const t0 = clock();
      try {
        const [items, skills, collections, election, bingo] = await Promise.all([o.fetch.items(), o.fetch.skills(), o.fetch.collections(), o.fetch.election().catch(() => null), o.fetch.bingo().catch(() => null)]);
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

  return {
    run, due,
    tick: () => (due() ? run({ reason: oldCore() ? 'новая версия core' : 'расписание' }).catch(() => null) : null),
    get: () => cat,
    /** Подменить справочник в памяти (правка фактов владельца легла сразу, до пересборки); на диск не пишется */
    live: c => { if (c) cat = c; },
    status: () => ({ version: cat?.version || null, builtAt: cat?.builtAt || null, nextAt: cat ? cat.builtAt + every : null, running: !!running, lastError, history }),
    report: () => cat?.report || null,
    item: id => cat?.items?.[id] || cat?.items?.[String(id).toUpperCase()] || null,
    meta: () => (cat ? { version: cat.version, builtAt: cat.builtAt, core: cat.core || null, schema: cat.schema, attribution: cat.attribution, inputs: cat.inputs, totals: cat.report?.totals || null } : null),
  };
}

/** Страница «Владельцу» → «Справочник»: отчёт и кнопка «Пересобрать сейчас» */
export function mountCatalogRoutes(app, { job, requireAdmin }) {
  app.get('/api/admin/catalog', requireAdmin, (req, res) => {
    res.set('Cache-Control', 'no-store').json({ ...job.status(), report: job.report() });
  });
  app.post('/api/admin/catalog/rebuild', requireAdmin, (req, res) => {
    job.run({ reason: 'вручную' }).catch(() => null);
    res.status(202).json({ ok: true, running: true });
  });
}
