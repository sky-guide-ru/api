// «Новости Hypixel»: сервер раз в несколько часов смотрит новые посты на вики (core/hypixel-news/wiki.js),
// пишет черновик пересказа через Claude (ключ ANTHROPIC_API_KEY) и хранит его в data/hypixel-news.json.
// Пересказ без замечаний (checkDraft) выходит на сайт сам; с замечаниями — ждёт «Опубликовать» на странице «Новости Hypixel».
// Кто пишет пересказ: ai = 'key' — ключ сервера; ai = 'schedule' — облачная сессия Claude по расписанию берёт очередь (queue)
// и возвращает текст (submit). Без ключа пост просто ждёт в очереди «ждёт Claude». Настройка — data/hypixel-news.json (ai).
// touched(post) — «что затронуто» по справочнику (core hypixel-news/touched.js), review(post) — правки справочника по вещам поста.
import fs from 'node:fs';
import path from 'node:path';
import { collectPosts, writeDraft, checkDraft, cleanBody, fixLinks, textToBody, bodyToText, publicPosts, postSource, postStage, STAGES } from '@sky-guide/core/hypixel-news/index.js';

const HOUR = 3600_000;
const KEEP = 120;        // сколько постов хранить
const RETRY_DELAYS = [HOUR / 4, HOUR, 4 * HOUR];
// Старые записи с error без счётчика получают новую попытку при ближайшей проверке.
function due(p, now) {
  return p.status === 'new' && !p.ru && (!p.error ||
    ((p.draftFailures || 0) <= RETRY_DELAYS.length && (p.retryAt || 0) <= now));
}

const AUTO_PER_DAY = 8;  // потолок автоматических черновиков в сутки (расход ключа Claude)

/**
 * @param {{ dataDir: string|null, fetchJson: Function, client: () => Promise<object|null>, pages?: () => {path:string,title:string}[],
 *   every?: number, clock?: () => number, log?: Function, autoPublish?: boolean,
 *   touched?: (post) => object|null, review?: (post) => object[] }} o
 */
export function createHypixelNewsJob(o) {
  const clock = o.clock || (() => Date.now());
  const every = o.every || 3 * HOUR;
  const log = o.log || console.log;
  const file = o.dataDir ? path.join(o.dataDir, 'hypixel-news.json') : null;
  let st = { posts: [], checkedAt: 0, auto: { day: '', n: 0 }, ai: 'key' };
  const autoPublish = o.autoPublish !== false;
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

  // Кнопка владельца и фоновая проверка могут совпасть.
  const drafting = new Map();
  function draft(id, opts) {
    if (!drafting.has(id)) drafting.set(id, generate(id, opts).finally(() => drafting.delete(id)));
    return drafting.get(id);
  }

  async function generate(id, { auto = false } = {}) {
    const p = find(id);
    if (!p) throw Object.assign(new Error('Пост не найден'), { status: 404 });
    const client = await o.client();
    if (!client) throw Object.assign(new Error('Нет ключа ИИ (ни своего поставщика, ни ANTHROPIC_API_KEY): черновик написать некому'), { status: 409 });
    if (auto) {
      if (st.ai !== 'key' || !due(p, clock())) return p;
      const day = new Date(clock()).toISOString().slice(0, 10);
      if (st.auto?.day !== day) st.auto = { day, n: 0 };
      if (st.auto.n >= AUTO_PER_DAY) return p;
      st.auto.n++;
      save();
    }
    try {
      const d = await writeDraft(client, p, { pages: pages() });
      if (d.skyblock && (!d.ru?.title || !d.ru.top?.length)) throw new Error("Пустой пересказ: нужен заголовок и пункты");
      if (auto && (p.status !== 'new' || p.ru)) return p;
      delete p.draftFailures;
      delete p.retryAt;
      Object.assign(p, { ru: d.ru, en: d.en, stage: postStage(p, d.stage), skyblock: d.skyblock, warnings: d.warnings, usage: d.usage, model: d.model, draftedAt: clock(), error: null });
      if (p.status === 'new') p.status = d.skyblock ? 'draft' : 'skipped';
      maybePublish(p);
    } catch (e) {
      if (auto && (p.status !== 'new' || p.ru)) return p;
      if (p.status === 'new') {
        p.draftFailures = (p.draftFailures || 0) + 1;
        const delay = RETRY_DELAYS[p.draftFailures - 1];
        p.retryAt = delay ? clock() + delay : null;
      }
      p.error = String(e?.message || e);
      save();
      throw e;
    }
    save();
    return p;
  }

  /** Пересказ без замечаний — сразу на сайт (решение владельца 12.12); с замечаниями ждёт кнопки */
  function maybePublish(p) {
    if (autoPublish && p.status === 'draft' && p.skyblock !== false && !(p.warnings || []).length && p.ru?.title && p.ru.top?.length) {
      p.status = 'published'; p.publishedAt = clock(); p.autoPublished = true;
      log(`[новости Hypixel] вышел сам: ${p.id}`);
    }
  }

  /** Очередь для Claude по расписанию: посты без пересказа (текст поста целиком — пересказ пишет сессия) */
  const queue = () => st.posts.filter(p => p.status === 'new' && !p.ru)
    .map(p => ({ id: p.id, date: p.date, srcTitle: p.srcTitle, description: p.description, alpha: !!p.alpha, announcement: !!p.announcement, source: postSource(p), text: p.text, pages: allowed() }));

  /** Пересказ от облачной сессии Claude: та же сверка чисел и та же автопубликация, что у ключа сервера */
  function submit(id, { ru, en, stage, skyblock = true, by = 'claude-schedule' } = {}) {
    const p = find(id);
    if (!p) throw Object.assign(new Error('Пост не найден'), { status: 404 });
    if (!skyblock) { p.skyblock = false; if (p.status === 'new') p.status = 'skipped'; save(); return p; }
    const body = x => (typeof x === 'string' ? fixLinks(textToBody(x), allowed()) : fixLinks(cleanBody(x), allowed()));
    const d = { ru: body(ru), en: body(en) };
    if (!d.ru?.title || !d.ru.top?.length) throw Object.assign(new Error('Пустой пересказ: нужен заголовок и пункты'), { status: 400 });
    Object.assign(p, { ru: d.ru, en: d.en, stage: postStage(p, stage), skyblock: true, warnings: checkDraft(d, p), model: String(by).slice(0, 40), draftedAt: clock(), error: null });
    if (p.status === 'new') p.status = 'draft';
    maybePublish(p);
    save();
    return p;
  }

  /** Кто пишет пересказ: 'key' — ключ сервера, 'schedule' — Claude по расписанию */
  function setAi(mode) {
    if (!['key', 'schedule'].includes(mode)) throw Object.assign(new Error('ai: key или schedule'), { status: 400 });
    st.ai = mode; save();
    return mode;
  }

  /** Проверить вики: новые посты → в хранилище, и сразу черновики (если есть ключ) */
  async function check({ drafts = true } = {}) {
    if (running) return running;
    running = (async () => {
      try {
        const fresh = await collectPosts({ fetchJson: o.fetchJson, known: id => !!find(id), now: clock() });
        for (const f of fresh) st.posts.push({ ...f, status: 'new', stage: postStage(f), foundAt: clock() });
        st.checkedAt = clock(); lastError = null;
        save();
        if (fresh.length) log(`[новости Hypixel] новых постов: ${fresh.length}`);
        if (drafts && st.ai !== 'schedule' && await o.client()) {
          for (const p of st.posts.filter(x => due(x, clock())).reverse()) await draft(p.id, { auto: true }).catch(e => console.warn('[новости Hypixel] черновик:', e.message));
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
    if (STAGES.includes(stage)) { p.stage = stage; p.stageEdited = true; }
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

  // У старых ручных правок ещё нет stageEdited.
  const labelled = p => p.editedAt ? p : { ...p, stage: postStage(p, p.stage) };
  const adminPost = p => ({
    id: p.id, date: p.date, status: p.status, stage: labelled(p).stage, srcTitle: p.srcTitle, source: postSource(p), wikiTitle: p.wikiTitle, skyblock: p.skyblock !== false,
    ru: p.ru || null, en: p.en || null, ruText: p.ru ? bodyToText(p.ru) : '', enText: p.en ? bodyToText(p.en) : '',
    retryAt: p.status === 'new' && st.ai === 'key' ? p.retryAt : undefined,
    draftFailures: p.draftFailures || 0,
    warnings: p.warnings || [], error: p.error || null, draftedAt: p.draftedAt || null, publishedAt: p.publishedAt || null, chars: String(p.text || '').length,
    autoPublished: !!p.autoPublished, model: p.model || null,
    touched: safe(() => o.touched?.(p)) || null, review: safe(() => o.review?.(p)) || [],
  });
  const safe = f => { try { return f(); } catch (e) { console.warn('[новости Hypixel] сводка:', e.message); return null; } };

  return {
    check, draft, edit, setStatus, queue, submit, setAi, ai: () => st.ai,
    // посты как есть (только чтение): справочнику — какие патчи называют вещь и когда вышел последний
    posts: () => st.posts.map(labelled),
    tick: () => (clock() - (st.checkedAt || 0) >= every ? check().catch(() => null) : null),
    published: lang => publicPosts(st.posts.map(labelled), lang),
    status: async () => ({ checkedAt: st.checkedAt || null, running: !!running, error: lastError, ai: !!(await o.client().catch(() => null)), aiMode: st.ai, autoPublish,
      waitingClaude: st.posts.filter(p => p.status === 'new' && !p.ru).length, posts: st.posts.map(adminPost) }),
    adminPost,
  };
}

export function mountHypixelNewsRoutes(app, { express, job, requireAdmin, need = () => requireAdmin, can = () => true, decide = null, provider = null }) {
  const json = express.json({ limit: '64kb' });
  const wrap = fn => async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await fn(req)); } catch (e) { res.status(e.status || 502).json({ error: String(e?.message || e) }); }
  };
  app.get('/api/admin/hypixel-news', need('hnews.read'), wrap(() => job.status()));
  // «Проверить сейчас» сразу пересказывает новые посты ИИ — поэтому и право на трату ключа Claude
  app.post('/api/admin/hypixel-news/check', need('hnews.check'), wrap(async () => { await job.check(); return job.status(); }));
  // Кто пишет пересказ: ключ сервера или Claude по расписанию (только владелец). До PUT /:id, иначе «ai» примется за id поста
  app.put('/api/admin/hypixel-news/ai', requireAdmin, json, wrap(req => ({ ai: job.setAi(req.body?.ai) })));
  // Свой поставщик ИИ (API как у OpenAI): адрес, модель и ключ — только владелец; ключ наружу только замаскированным
  if (provider) {
    // Открыл страницу — свежая проверка, если прошлой больше 10 минут
    app.get('/api/admin/hypixel-news/provider', requireAdmin, wrap(() => { const i = provider.info(); return i.set && !(Date.now() - (i.check?.at || 0) < 600_000) ? provider.check() : i; }));
    // Сохранение сразу проверяет связь (GET /models, без траты баланса); «Проверить» — то же вручную
    app.put('/api/admin/hypixel-news/provider', requireAdmin, json, wrap(async req => { provider.save(req.body || {}); return provider.check(); }));
    app.post('/api/admin/hypixel-news/provider/check', requireAdmin, wrap(() => provider.check()));
    app.delete('/api/admin/hypixel-news/provider', requireAdmin, wrap(() => provider.clear()));
  }
  // Опубликованный пересказ уже на сайте: переписать его (руками или ИИ) может только тот, кто может публиковать
  const live = async req => {
    if (can(req, 'hnews.publish')) return;
    const p = (await job.status()).posts.find(x => x.id === req.params.id);
    if (p?.status === 'published') throw Object.assign(new Error('Пост уже на сайте: править его может тот, у кого есть право публиковать'), { status: 403 });
  };
  app.post('/api/admin/hypixel-news/:id/draft', need('hnews.ai'), wrap(async req => { await live(req); return { post: job.adminPost(await job.draft(req.params.id)) }; }));
  app.put('/api/admin/hypixel-news/:id', need('hnews.edit'), json, wrap(async req => { await live(req); return { post: job.adminPost(job.edit(req.params.id, req.body || {})) }; }));
  // Claude по расписанию: очередь постов без пересказа и приём пересказа (только владелец; облачная сессия ходит через коннектор)
  app.get('/api/admin/hypixel-news/queue', requireAdmin, wrap(() => ({ ai: job.ai(), posts: job.queue() })));
  app.post('/api/admin/hypixel-news/:id/submit', requireAdmin, json, wrap(req => ({ post: job.adminPost(job.submit(req.params.id, req.body || {})) })));
  // «Принять/Отклонить» правку справочника из блока «Сверка Claude» поста — то же решение, что на странице «Справочник»
  if (decide) app.post('/api/admin/hypixel-news/:id/review/:rid/:act', need('catalog.review'), wrap(req => ({ change: decide(req.params.rid, req.params.act) })));
  for (const [act, status] of [['publish', 'published'], ['unpublish', 'draft'], ['skip', 'skipped']])
    app.post(`/api/admin/hypixel-news/:id/${act}`, need('hnews.publish'), wrap(req => ({ post: job.adminPost(job.setStatus(req.params.id, status)) })));
}
