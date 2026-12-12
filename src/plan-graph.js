// Редактор нод «Что делать» (только владельцу): слой правок владельца поверх графа core.
// Автограф (`core/src/plan/data/graph.json`) живёт в core и приходит с релизом; правки владельца лежат здесь, в data/plan-overlay.json,
// и пересборку справочника или новый тег core переживают. Каждое сохранение и откат — запись в истории со снимком слоя.
import fs from 'node:fs';
import path from 'node:path';
import { HOWTO_ACTIONS } from '@sky-guide/core/plan/actions.js';

const KEEP = 200;       // сколько записей истории хранить
const MAX_EDITS = 2000; // больше правок в одном слое не принимаем

const clip = (s, n) => String(s ?? '').slice(0, n);

/** Правка из тела запроса: только известные поля, с отметкой «кто и когда» */
function clean(e, by, at) {
  return {
    op: e?.op, kind: e?.kind, key: clip(e?.key, 200),
    ...(e?.value !== undefined ? { value: e.value } : {}),
    by: clip(e?.by || by, 100), at: clip(e?.at || at, 40), why: clip(e?.why, 300),
  };
}

/**
 * core — модуль `@sky-guide/core/plan/index.js` (BASE, mergeGraph, setOverlay, validateOverlay, planFor, unverified),
 * makeCtx — `@sky-guide/core/advisor/lib/util.js`.
 */
export function createPlanGraph({ file = '', core, makeCtx, clock = () => Date.now() } = {}) {
  let st = { rev: 0, overlay: [], history: [] };
  try { if (file) st = { ...st, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* файла ещё нет */ }
  if (!Array.isArray(st.overlay)) st.overlay = [];
  // слой из файла мог устареть вместе с графом: невалидный не подключаем, сайт работает на автографе
  const apply = overlay => core.setOverlay(overlay);
  let broken = null;
  const errs0 = core.validateOverlay(core.BASE, st.overlay);
  if (errs0.length) { broken = errs0; apply([]); } else apply(st.overlay);

  const persist = () => {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(st));
    fs.renameSync(tmp, file);
  };

  /** Дерево автографа без правок владельца (для сравнения: что в слое, а что пришло из core). Считается один раз: автограф меняется только с новым тегом core. */
  let autoView = null;
  function auto() {
    if (autoView) return autoView;
    try { apply([]); autoView = { graph: core.mergeGraph(core.BASE, []), tree: core.goalTree(), nodes: core.describeAll() }; } finally { apply(st.overlay); }
    return autoView;
  }

  /** Граф целиком для редактора: автограф, слой, итог после слияния, ошибки и непроверенные факты */
  function snapshot() {
    const graph = core.mergeGraph(core.BASE, st.overlay);
    return {
      rev: st.rev, base: core.BASE, auto: auto(), overlay: st.overlay, graph, nodes: core.describeAll(), tree: core.goalTree(), actions: [...HOWTO_ACTIONS], errors: broken || [],
      unverified: graph.requires.filter(r => !r.checked).map(r => ({ to: r.to, note: r.note || r.src })),
    };
  }

  /** Подготовить слой из тела запроса и проверить. → { overlay, errors } */
  function check(raw, by = 'владелец') {
    if (!Array.isArray(raw)) return { overlay: [], errors: ['Слой правок должен быть списком'] };
    if (raw.length > MAX_EDITS) return { overlay: [], errors: [`Слишком много правок (больше ${MAX_EDITS})`] };
    const at = new Date(clock()).toISOString();
    const overlay = raw.map(e => clean(e, by, at));
    return { overlay, errors: core.validateOverlay(core.BASE, overlay) };
  }

  /** Граф и описания нод так, как они выглядят с кандидатом слоя (для холста до сохранения). Граф ядра на время расчёта подменяется. */
  function draft(raw, by) {
    const c = check(raw, by);
    if (c.errors.length) return { ok: false, errors: c.errors };
    try { apply(c.overlay); return { ok: true, errors: [], graph: core.mergeGraph(core.BASE, c.overlay), nodes: core.describeAll(), tree: core.goalTree() }; } finally { apply(st.overlay); }
  }

  function save(raw, { by = 'владелец', note = '', rev } = {}) {
    if (rev !== undefined && Number(rev) !== st.rev) return { ok: false, status: 409, errors: ['Слой правок успел измениться: обнови страницу и повтори'] };
    const c = check(raw, by);
    if (c.errors.length) return { ok: false, status: 400, errors: c.errors };
    return commit(c.overlay, { by, note: clip(note, 300), kind: 'save' });
  }

  function commit(overlay, meta) {
    st = {
      rev: st.rev + 1, overlay,
      history: [...st.history, { rev: st.rev + 1, at: clock(), by: meta.by, note: meta.note, kind: meta.kind, count: overlay.length, overlay }].slice(-KEEP),
    };
    broken = null;
    persist();
    apply(overlay);
    return { ok: true, snapshot: snapshot() };
  }

  /** Вернуть слой, каким он был после записи rev (откат тоже запись в истории, так что его можно отменить) */
  function rollback(rev, { by = 'владелец' } = {}) {
    const h = st.history.find(x => x.rev === Number(rev));
    if (!h) return { ok: false, status: 404, errors: ['Такой записи в истории нет'] };
    const errors = core.validateOverlay(core.BASE, h.overlay);
    if (errors.length) return { ok: false, status: 400, errors: ['Этот слой уже не подходит к графу: ' + errors[0]] };
    return commit(h.overlay, { by, note: `Откат к правке №${h.rev}`, kind: 'rollback' });
  }

  /** Список без снимков слоя, свежие первыми */
  const history = () => st.history.map(({ overlay, ...h }) => h).reverse();

  const lean = p => ({
    stage: p.stage,
    now: p.now.map(s => ({ id: s.id, branch: s.branch, have: s.have, need: s.need, weight: s.weight, blockers: s.blockers.map(b => b.id) })),
    next: p.next.slice(0, 12).map(s => ({ id: s.id, branch: s.branch, weight: s.weight, blockers: s.blockers.map(b => b.id) })),
  });

  /** Как слой меняет маршрут на профиле: «до» (сохранённый слой) и «после» (кандидат). Граф на время расчёта подменяется и возвращается. */
  function preview(raw, view, { by } = {}) {
    const c = check(raw, by);
    if (c.errors.length) return { ok: false, errors: c.errors };
    const m = view?.member;
    if (!m) return { ok: false, errors: ['Нет профиля для предпросмотра'] };
    const ctx = makeCtx(m, view.analysis?.acc, view.analysis?.gear, {});
    let before, after;
    try {
      before = lean(core.planFor(ctx));
      apply(c.overlay);
      after = lean(core.planFor(ctx));
    } finally { apply(st.overlay); }
    const ids = p => new Set(p.now.map(s => s.id));
    const b = ids(before), a = ids(after);
    return {
      ok: true, player: view.player?.name || null, before, after,
      changes: { added: [...a].filter(x => !b.has(x)), removed: [...b].filter(x => !a.has(x)) },
    };
  }

  /** ✓/✕ всех нод на профиле (с кандидатом слоя или без него): выполнено, можно сейчас, что мешает, сколько есть из нужного */
  function states(raw, view, { by } = {}) {
    const c = raw === undefined ? { overlay: st.overlay, errors: [] } : check(raw, by);
    if (c.errors.length) return { ok: false, errors: c.errors };
    const m = view?.member;
    if (!m) return { ok: false, errors: ['Нет профиля'] };
    const ctx = makeCtx(m, view.analysis?.acc, view.analysis?.gear, {});
    const out = {};
    try {
      apply(c.overlay);
      for (const n of core.describeAll()) {
        const x = core.statusOf(ctx, n.id);
        out[n.id] = { done: x.done, ready: x.ready, have: x.have, need: x.need, blockers: x.blockers };
      }
    } finally { apply(st.overlay); }
    return { ok: true, player: view.player?.name || null, states: out };
  }

  return { snapshot, check, draft, states, save, rollback, history, preview };
}

export function mountPlanGraph(app, { express, requireAdmin, graph, viewFor, whoami = () => 'владелец', recipeOf = () => null }) {
  const json = express.json({ limit: '1mb' });
  const nc = res => res.set('Cache-Control', 'no-store');
  const fail = (res, r) => nc(res).status(r.status || 400).json({ errors: r.errors });
  app.get('/api/admin/plan-graph', requireAdmin, (req, res) => nc(res).json(graph.snapshot()));
  // рецепт предмета для новой цели: из чего делается (ингредиенты подставляются связями «нужно сначала»)
  app.get('/api/admin/plan-graph/recipe/:id', requireAdmin, (req, res) => { const r = recipeOf(String(req.params.id).slice(0, 80)); return r ? nc(res).json(r) : nc(res).status(404).json({ errors: ['Предмета нет в справочнике'] }); });
  app.get('/api/admin/plan-graph/history', requireAdmin, (req, res) => nc(res).json({ history: graph.history() }));
  // проверка и черновик: ошибки и, если их нет, граф с описаниями нод для холста (слой ещё не сохранён)
  app.post('/api/admin/plan-graph/check', requireAdmin, json, (req, res) => nc(res).json(graph.draft(req.body?.overlay, whoami(req))));
  app.post('/api/admin/plan-graph/preview', requireAdmin, json, async (req, res) => {
    try {
      const view = await viewFor(req, req.body?.player ? String(req.body.player).slice(0, 40) : '');
      const r = graph.preview(req.body?.overlay, view, { by: whoami(req) });
      return r.ok ? nc(res).json(r) : fail(res, r);
    } catch (e) { return fail(res, { status: 500, errors: [e.message] }); }
  });
  app.post('/api/admin/plan-graph/states', requireAdmin, json, async (req, res) => {
    try {
      const view = await viewFor(req, req.body?.player ? String(req.body.player).slice(0, 40) : '');
      const r = graph.states(req.body?.overlay, view, { by: whoami(req) });
      return r.ok ? nc(res).json(r) : fail(res, r);
    } catch (e) { return fail(res, { status: 500, errors: [e.message] }); }
  });
  app.put('/api/admin/plan-graph', requireAdmin, json, (req, res) => {
    const r = graph.save(req.body?.overlay, { by: whoami(req), note: req.body?.note, rev: req.body?.rev });
    return r.ok ? nc(res).json(r.snapshot) : fail(res, r);
  });
  app.post('/api/admin/plan-graph/rollback', requireAdmin, json, (req, res) => {
    const r = graph.rollback(req.body?.rev, { by: whoami(req) });
    return r.ok ? nc(res).json(r.snapshot) : fail(res, r);
  });
}
