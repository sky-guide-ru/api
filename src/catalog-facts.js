// Правки фактов справочника владельцем (редактор нод → «Факты справочника»): слой поверх рёбер справочника, только владелец.
// Слой хранится в data/facts-overlay.json, переживает пересборку: сборщик применяет его сам (buildCatalog({ facts })). После сохранения
// правка сразу ложится на справочник в памяти (applyFacts), а полная пересборка идёт фоном и пересчитывает этап и ветку.
import fs from 'node:fs';
import path from 'node:path';

const KEEP = 100, MAX_OPS = 500;
const clip = (s, n) => String(s ?? '').slice(0, n);
const clean = (e, by, at) => ({
  op: e?.op, kind: 'facts', key: clip(e?.key, 300),
  ...(e?.value !== undefined ? { value: e.value } : {}),
  ...(e?.was ? { was: clip(e.was, 4000) } : {}),
  by: clip(e?.by || by, 100), at: clip(e?.at || at, 40), why: clip(e?.why, 300), src: clip(e?.src, 200), checked: clip(e?.checked, 10),
});

/**
 * @param {{ file?: string, facts: { validateFacts: Function, applyFacts: Function, edgeKey: Function }, getCatalog: () => object|null,
 *           onChange?: (effective: object) => void, rebuild?: () => void, clock?: () => number }} o
 */
export function createFactsLayer({ file = '', facts, getCatalog, onChange = () => {}, rebuild = () => {}, clock = () => Date.now() } = {}) {
  let st = { rev: 0, ops: [], history: [] };
  try { if (file) st = { ...st, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* файла ещё нет */ }
  if (!Array.isArray(st.ops)) st.ops = [];
  const persist = () => {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(st)); fs.renameSync(`${file}.tmp`, file);
  };
  const effective = () => { const c = getCatalog(); return c ? facts.applyFacts(c, st.ops) : null; };

  const title = (c, id) => c.nodes?.[id]?.title || (id.startsWith('item:') && c.items?.[id.slice(5)]?.name) || id;
  /** Входящие рёбра справочника узла: что нужно для него, откуда берётся (с пометкой, правил ли их владелец) */
  function nodeFacts(id) {
    const c = effective(); if (!c) return null;
    const edges = c.edges.filter(e => e.to === id).slice(0, 200).map(e => ({ key: facts.edgeKey(e), from: e.from, fromTitle: title(c, e.from), type: e.type, any: !!e.any, hard: !!e.hard, note: e.note || '', src: e.src || '', checked: e.checked || null, edited: e.edited || null, count: e.count ?? null, chance: e.chance ?? null }));
    const gone = st.ops.filter(o => o.op === 'disable' && o.key.split('>')[1] === id).map(o => ({ key: o.key, from: o.key.split('>')[0], fromTitle: title(c, o.key.split('>')[0]), type: o.key.split('>')[2], disabled: true, edited: { by: o.by, at: o.at, why: o.why, src: o.src, checked: o.checked } }));
    return { id, title: title(c, id), edges, gone };
  }
  function search(q) {
    const c = getCatalog(); const s = String(q || '').trim().toLowerCase(); if (!c || s.length < 2) return [];
    const out = [];
    for (const [id, n] of Object.entries(c.nodes || {})) { if (id.toLowerCase().includes(s) || String(n.title || '').toLowerCase().includes(s)) out.push({ id, title: n.title || id }); if (out.length >= 20) break; }
    if (out.length < 20) for (const [id, it] of Object.entries(c.items || {})) { if (id.toLowerCase().includes(s) || String(it.name || '').toLowerCase().includes(s)) out.push({ id: 'item:' + id, title: it.name || id }); if (out.length >= 20) break; }
    return out;
  }
  const snapshot = () => ({ rev: st.rev, ops: st.ops, orphaned: getCatalog()?.facts?.orphaned || [], drifted: getCatalog()?.facts?.drifted || [], history: st.history.map(({ ops, ...h }) => h).reverse() });

  function check(raw, by = 'владелец') {
    if (!Array.isArray(raw)) return { ops: [], errors: ['Слой фактов должен быть списком'] };
    if (raw.length > MAX_OPS) return { ops: [], errors: [`Слишком много правок фактов (больше ${MAX_OPS})`] };
    const at = new Date(clock()).toISOString();
    const c = getCatalog();
    const old = new Map(st.ops.map(o => [`${o.op}|${o.key}`, o]));
    const ops = raw.map(e => {
      const o = clean(e, by, at);
      // отпечаток исходного ребра берём один раз, при первой правке; дальше переносим из сохранённого слоя
      if (o.op !== 'add' && !o.was) {
        const prev = old.get(`${o.op}|${o.key}`) || st.ops.find(x => x.key === o.key && x.was);
        if (prev?.was) o.was = prev.was;
        else { const src = c?.edges?.find(x => facts.edgeKey(x) === o.key && !x.edited); if (src) o.was = facts.edgeFingerprint(src); }
      }
      return o;
    });
    return { ops, errors: c ? facts.validateFacts(ops, c).errors : ['Справочник ещё не собран'] };
  }
  function commit(ops, meta) {
    st = { rev: st.rev + 1, ops, history: [...st.history, { rev: st.rev + 1, at: clock(), by: meta.by, note: meta.note, kind: meta.kind, count: ops.length, ops }].slice(-KEEP) };
    persist();
    const e = effective(); if (e) onChange(e);
    rebuild();
    return { ok: true, snapshot: snapshot() };
  }
  function save(raw, { by = 'владелец', note = '', rev } = {}) {
    if (rev !== undefined && Number(rev) !== st.rev) return { ok: false, status: 409, errors: ['Слой фактов успел измениться: обнови страницу и повтори'] };
    const c = check(raw, by);
    if (c.errors.length) return { ok: false, status: 400, errors: c.errors };
    return commit(c.ops, { by, note: clip(note, 300), kind: 'save' });
  }
  function rollback(rev, { by = 'владелец' } = {}) {
    const h = st.history.find(x => x.rev === Number(rev));
    if (!h) return { ok: false, status: 404, errors: ['Такой записи в истории нет'] };
    return commit(h.ops, { by, note: `Откат к правке №${h.rev}`, kind: 'rollback' });
  }
  return { ops: () => st.ops, snapshot, nodeFacts, search, check, save, rollback, effective };
}

export function mountFactsRoutes(app, { express, requireAdmin, layer, whoami = () => 'владелец' }) {
  const json = express.json({ limit: '256kb' });
  const nc = res => res.set('Cache-Control', 'no-store');
  const fail = (res, r) => nc(res).status(r.status || 400).json({ errors: r.errors });
  app.get('/api/admin/facts', requireAdmin, (req, res) => nc(res).json(layer.snapshot()));
  app.get('/api/admin/facts/node/:id', requireAdmin, (req, res) => { const r = layer.nodeFacts(String(req.params.id).slice(0, 200)); return r ? nc(res).json(r) : nc(res).status(503).json({ errors: ['Справочник ещё не собран'] }); });
  app.get('/api/admin/facts/search', requireAdmin, (req, res) => nc(res).json({ results: layer.search(req.query.q) }));
  app.put('/api/admin/facts', requireAdmin, json, (req, res) => {
    const r = layer.save(req.body?.ops, { by: whoami(req), note: req.body?.note, rev: req.body?.rev });
    return r.ok ? nc(res).json(r.snapshot) : fail(res, r);
  });
  app.post('/api/admin/facts/rollback', requireAdmin, json, (req, res) => {
    const r = layer.rollback(req.body?.rev, { by: whoami(req) });
    return r.ok ? nc(res).json(r.snapshot) : fail(res, r);
  });
}
