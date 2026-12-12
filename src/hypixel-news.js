// «Новости Hypixel»: сервер раз в несколько часов смотрит новые посты на вики (core/hypixel-news/wiki.js),
// пишет черновик пересказа через Claude (ключ ANTHROPIC_API_KEY) и хранит его в data/hypixel-news.json.
// На сайт пост попадает только после кнопки «Опубликовать» на странице «Владельцу» → «Новости Hypixel».
import fs from 'node:fs';
import path from 'node:path';
import { collectPosts, writeDraft, checkDraft, cleanBody, fixLinks, textToBody, bodyToText, publicPosts, postSource, STAGES } from '@sky-guide/core/hypixel-news/index.js';

const HOUR = 3600_000;
const KEEP = 120;        // сколько постов хранить
const AUTO_PER_DAY = 8;  // потолок автоматических черновиков в сутки (расход ключа Claude)

/**
 * @param {{ dataDir: string|null, fetchJson: Function, client: () => Promise<object|null>, pages?: () => {path:string,title:string}[],
 *   every?: number, clock?: () => number, log?: Function }} o
 */
export function createHypixelNewsJob(o) {
  const clock = o.clock || (() => Date.now());
  const every = o.every || 3 * HOUR;
  const log = o.log || console.log;
  const file = o.dataDir ? path.join(o.dataDir, 'hypixel-news.json') : null;
  let st = { posts: [], checkedAt: 0, auto: { day: '', n: 0 } };
  let running = null, lastError = null;
  if (file) { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(j.posts)) st = { ...st, ...j }; for (const p of st.posts) p.source = postSource(p); } catch { /* первого запуска ещё не было */ } }

  const save = () => {
    if (!file) return;
    st.posts = st.posts.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? 1 : -1)).slice(0, KEEP);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(st)); fs.renameSync(file + '.tmp', file);
  };
  const find = id => st.posts.find(p => p.id === id) || null;
  const pages = () => { try { return o.pages?.() || []; } catch { return []; } };
  const allowed = () => pages().map(p => p.path);

  async function draft(id, { auto = false } = {}) {
    const p = find(id);
    if (!p) throw Object.assign(new Error('Пост не найден'), { status: 404 });
    const client = await o.client();
    if (!client) throw Object.assign(new Error('Нет ключа ANTHROPIC_API_KEY: черновик написать некому'), { status: 409 });
    if (auto) {
      const day = new Date(clock()).toISOString().slice(0, 10);
      if (st.auto?.day !== day) st.auto = { day, n: 0 };
      if (st.auto.n >= AUTO_PER_DAY) return p;
      st.auto.n++;
    }
    try {
      const d = await writeDraft(client, p, { pages: pages() });
      Object.assign(p, { ru: d.ru, en: d.en, stage: d.stage, skyblock: d.skyblock, warnings: d.warnings, usage: d.usage, model: d.model, draftedAt: clock(), error: null });
      if (p.status === 'new') p.status = d.skyblock ? 'draft' : 'skipped';
    } catch (e) {
      p.error = String(e?.message || e);
      save();
      throw e;
    }
    save();
    return p;
  }

  /** Проверить вики: новые посты → в хранилище, и сразу черновики (если есть ключ) */
  async function check({ drafts = true } = {}) {
    if (running) return running;
    running = (async () => {
      try {
        const fresh = await collectPosts({ fetchJson: o.fetchJson, known: id => !!find(id), now: clock() });
        for (const f of fresh) st.posts.push({ ...f, status: 'new', stage: f.alpha ? 'alpha' : f.announcement ? 'shop' : 'live', foundAt: clock() });
        st.checkedAt = clock(); lastError = null;
        save();
        if (fresh.length) log(`[новости Hypixel] новых постов: ${fresh.length}`);
        if (drafts && await o.client()) {
          for (const p of st.posts.filter(x => x.status === 'new' && !x.error).reverse()) await draft(p.id, { auto: true }).catch(e => console.warn('[новости Hypixel] черновик:', e.message));
        }
        return fresh.length;
      } catch (e) {
        lastError = { at: clock(), message: String(e?.message || e) };
        console.warn('[новости Hypixel] проверка не удалась:', lastError.message);
        throw e;
      } finally { running = null; }
    })();
    return running;
  }

  /** Правка владельцем: текст ru/en в разметке bodyToText и/или этап */
  function edit(id, { ru, en, stage } = {}) {
    const p = find(id);
    if (!p) throw Object.assign(new Error('Пост не найден'), { status: 404 });
    if (typeof ru === 'string') p.ru = fixLinks(textToBody(ru), allowed());
    if (typeof en === 'string') p.en = fixLinks(textToBody(en), allowed());
    if (STAGES.includes(stage)) p.stage = stage;
    if (p.ru) { p.warnings = checkDraft({ ru: p.ru, en: p.en || cleanBody(null) }, p); if (p.status === 'new') p.status = 'draft'; }
    p.editedAt = clock();
    save();
    return p;
  }

  function setStatus(id, status) {
    const p = find(id);
    if (!p) throw Object.assign(new Error('Пост не найден'), { status: 404 });
    if (status === 'published' && !(p.ru?.title && p.ru.top?.length)) throw Object.assign(new Error('У поста нет пересказа: сначала нужен черновик'), { status: 409 });
    p.status = status;
    if (status === 'published') p.publishedAt = p.publishedAt || clock();
    save();
    return p;
  }

  const adminPost = p => ({
    id: p.id, date: p.date, status: p.status, stage: p.stage, srcTitle: p.srcTitle, source: postSource(p), wikiTitle: p.wikiTitle, skyblock: p.skyblock !== false,
    ru: p.ru || null, en: p.en || null, ruText: p.ru ? bodyToText(p.ru) : '', enText: p.en ? bodyToText(p.en) : '',
    warnings: p.warnings || [], error: p.error || null, draftedAt: p.draftedAt || null, publishedAt: p.publishedAt || null, chars: String(p.text || '').length,
  });

  return {
    check, draft, edit, setStatus,
    tick: () => (clock() - (st.checkedAt || 0) >= every ? check().catch(() => null) : null),
    published: lang => publicPosts(st.posts, lang),
    status: async () => ({ checkedAt: st.checkedAt || null, running: !!running, error: lastError, ai: !!(await o.client().catch(() => null)), posts: st.posts.map(adminPost) }),
    adminPost,
  };
}

export function mountHypixelNewsRoutes(app, { express, job, requireAdmin, need = () => requireAdmin, can = () => true }) {
  const json = express.json({ limit: '64kb' });
  const wrap = fn => async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await fn(req)); } catch (e) { res.status(e.status || 502).json({ error: String(e?.message || e) }); }
  };
  app.get('/api/admin/hypixel-news', need('hnews.read'), wrap(() => job.status()));
  // «Проверить сейчас» сразу пересказывает новые посты ИИ — поэтому и право на трату ключа Claude
  app.post('/api/admin/hypixel-news/check', need('hnews.check'), wrap(async () => { await job.check(); return job.status(); }));
  // Опубликованный пересказ уже на сайте: переписать его (руками или ИИ) может только тот, кто может публиковать
  const live = async req => {
    if (can(req, 'hnews.publish')) return;
    const p = (await job.status()).posts.find(x => x.id === req.params.id);
    if (p?.status === 'published') throw Object.assign(new Error('Пост уже на сайте: править его может тот, у кого есть право публиковать'), { status: 403 });
  };
  app.post('/api/admin/hypixel-news/:id/draft', need('hnews.ai'), wrap(async req => { await live(req); return { post: job.adminPost(await job.draft(req.params.id)) }; }));
  app.put('/api/admin/hypixel-news/:id', need('hnews.edit'), json, wrap(async req => { await live(req); return { post: job.adminPost(job.edit(req.params.id, req.body || {})) }; }));
  for (const [act, status] of [['publish', 'published'], ['unpublish', 'draft'], ['skip', 'skipped']])
    app.post(`/api/admin/hypixel-news/:id/${act}`, need('hnews.publish'), wrap(req => ({ post: job.adminPost(job.setStatus(req.params.id, status)) })));
}
