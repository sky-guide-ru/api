// Пересчёт контрольных профилей после сборки справочника (core catalog/impact-run.js) — в отдельном процессе,
// с пониженным приоритетом и по одному: сайт его не ждёт. Обе версии справочника считаются на одних входных данных:
// одни часы (now), один снимок цен, одна копия архива NEU. Итог — data/catalog/impact/<версия>.json и строка в истории сборок.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';

/**
 * @param {{ dir: string, script: string, neuZip: () => string|null, prices: () => object, clock?: () => number, log?: Function, spawn?: Function, keep?: number }} o
 */
export function createImpactRunner(o) {
  const clock = o.clock || (() => Date.now());
  const log = o.log || console.log;
  const spawn = o.spawn || nodeSpawn;
  const dir = path.join(o.dir, 'impact');
  const f = n => path.join(dir, n);
  let busy = null, queued = null, state = { running: false, startedAt: null, to: null, error: null };

  const child = args => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--max-old-space-size=1536', o.script, ...args], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env } });
    try { os.setPriority(p.pid, 15); } catch { /* нет прав — пусть идёт как есть */ }
    let err = '';
    // зависший процесс не держит очередь: через limitMs (по умолчанию 5 мин) останавливаем его
    const timer = setTimeout(() => { err += '\nпревышено время'; try { p.kill('SIGKILL'); } catch { /* уже вышел */ } }, o.limitMs || 5 * 60_000);
    p.stderr?.on('data', d => { err = (err + d).slice(-2000); });
    p.on('error', e => { clearTimeout(timer); reject(e); });
    p.on('exit', code => { clearTimeout(timer); return code === 0 ? resolve() : reject(new Error(`пересчёт профилей завершился с кодом ${code}: ${err.trim().split('\n').pop() || ''}`)); });
  });
  const copy = (from, to) => { fs.rmSync(to, { force: true }); try { fs.linkSync(from, to); } catch { fs.copyFileSync(from, to); } };

  async function once({ prevFile, nextFile, from, to }) {
    fs.mkdirSync(dir, { recursive: true });
    // свои копии: следующая сборка может перезаписать catalog-prev/catalog, пока идёт пересчёт
    copy(prevFile, f('prev.json.gz'));
    copy(nextFile, f('next.json.gz'));
    const neu = o.neuZip?.();
    if (neu && fs.existsSync(neu)) copy(neu, f('neu.zip'));
    fs.writeFileSync(f('prices.json'), JSON.stringify(o.prices?.() || {}));
    const now = String(clock());
    const common = ['--now', now, '--prices', f('prices.json'), ...(fs.existsSync(f('neu.zip')) ? ['--neu', f('neu.zip')] : [])];
    await child(['--catalog', f('prev.json.gz'), '--out', f('before.json'), ...common]);
    await child(['--catalog', f('next.json.gz'), '--out', f('after.json'), '--prev', f('prev.json.gz'), '--before', f('before.json'), '--report', f(`report-${to}.json`), ...common]);
    const rep = JSON.parse(fs.readFileSync(f(`report-${to}.json`), 'utf8'));
    fs.writeFileSync(f('latest.json'), JSON.stringify({ ...rep, at: clock() }));
    // держим отчёты последних сборок, старые удаляем
    const reports = fs.readdirSync(dir).filter(n => /^report-.+\.json$/.test(n)).map(n => ({ n, t: fs.statSync(f(n)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const r of reports.slice(o.keep || 14)) fs.rmSync(f(r.n), { force: true });
    log(`[справочник] пересчёт профилей ${from} → ${to}: изменений ${rep.total}, проблем ${rep.problems}`);
    return rep;
  }

  /** Запустить пересчёт ({ prevFile, nextFile, from, to, done(отчёт) }); если уже идёт — после него посчитается последняя пришедшая сборка */
  function run(job) {
    if (busy) { queued = job; return busy; }
    state = { running: true, startedAt: clock(), to: job.to, error: null };
    busy = once(job)
      .then(rep => { state = { running: false, startedAt: null, to: job.to, error: null }; try { job.done?.(rep); } catch (e) { console.warn('[справочник] пересчёт профилей:', e.message); } return rep; })
      .catch(e => { state = { running: false, startedAt: null, to: job.to, error: String(e?.message || e) }; console.warn('[справочник] пересчёт профилей:', state.error); return null; })
      .finally(() => { busy = null; if (queued) { const q = queued; queued = null; run(q); } });
    return busy;
  }
  const latest = () => { try { return JSON.parse(fs.readFileSync(f('latest.json'), 'utf8')); } catch { return null; } };
  const report = to => { try { return JSON.parse(fs.readFileSync(f(`report-${String(to).replace(/[^\w.-]/g, '')}.json`), 'utf8')); } catch { return null; } };
  return { run, latest, report, status: () => ({ ...state }) };
}

/** Короткая строка для истории сборок */
export const impactSummary = rep => (rep ? {
  total: rep.total, problems: rep.problems, cycles: rep.cycles, sameInputs: rep.sameInputs, codeChanged: !!rep.codeChanged,
  unexplained: rep.profiles.reduce((n, p) => n + p.unexplained, 0),
  profiles: Object.fromEntries(rep.profiles.map(p => [p.id, { changes: p.changes.length, problems: p.problems.length }])),
} : null);
