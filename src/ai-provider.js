// Свой поставщик ИИ для пересказов «Новостей Hypixel» (страница владельца «Ключ ИИ», без консоли и .env).
// Поставщик с API, совместимым с OpenAI (POST <адрес>/chat/completions): адрес, модель и ключ хранятся
// в data/ai-provider.json (права 600). Наружу ключ уходит только замаскированным.
// client() отдаёт объект с тем же видом, что клиент @anthropic-ai/sdk ({ messages.create }): запрос пересказа
// из core (draftRequest) переводится в chat/completions, ответ — обратно, так что writeDraft/parseDraft не меняются.
import fs from 'node:fs';

export const mask = k => (k ? `${k.slice(0, 8)}••••${k.slice(-4)}` : null);

/** Адрес API: только https (http — только для своей машины), без хвостового «/» и без /chat/completions */
export function cleanUrl(u) {
  const s = String(u || '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  let url;
  try { url = new URL(s); } catch { throw Object.assign(new Error('Адрес API не похож на ссылку'), { status: 400 }); }
  if (url.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname)) throw Object.assign(new Error('Адрес API должен начинаться с https://'), { status: 400 });
  return s;
}

/** Запрос пересказа (вид Anthropic Messages) → тело chat/completions */
export function toChatRequest(req, model) {
  const system = (Array.isArray(req.system) ? req.system.map(b => b.text) : [req.system]).filter(Boolean).join('\n\n');
  const msgs = (req.messages || []).map(m => ({ role: m.role, content: typeof m.content === 'string' ? m.content : (m.content || []).map(b => b.text || '').join('') }));
  const schema = req.output_config?.format?.schema;
  return {
    model,
    messages: [...(system ? [{ role: 'system', content: system }] : []), ...msgs],
    max_completion_tokens: req.max_tokens,
    ...(schema ? { response_format: { type: 'json_schema', json_schema: { name: 'draft', schema, strict: false } } } : {}),
  };
}

/** Ответ chat/completions → вид ответа Anthropic Messages, который понимает parseDraft */
export function fromChatResponse(j, model) {
  const c = j?.choices?.[0];
  const m = c?.message || {};
  return {
    model: j?.model || model,
    stop_reason: m.refusal ? 'refusal' : c?.finish_reason === 'length' ? 'max_tokens' : 'end_turn',
    content: [{ type: 'text', text: typeof m.content === 'string' ? m.content : '' }],
    usage: { input_tokens: j?.usage?.prompt_tokens || 0, output_tokens: j?.usage?.completion_tokens || 0 },
  };
}

/**
 * Проверка связи без траты баланса: GET <адрес>/models (список моделей поставщика, токены не расходует).
 * state: ok — ключ принят и модель есть; no-model — ключ принят, но такой модели в списке нет;
 * bad-key — 401/403; down — нет ответа, ошибка сервера или не тот адрес.
 */
export async function checkProvider({ url, model, key }, { fetch = globalThis.fetch, timeout = 15_000, clock = () => Date.now() } = {}) {
  const t0 = clock();
  const out = (state, extra = {}) => ({ state, at: t0, ms: Math.max(0, clock() - t0), ...extra });
  let r;
  try {
    const headers = { authorization: `Bearer ${key}` };
    if (new URL(url).origin === 'https://api.anthropic.com') headers['anthropic-version'] = '2023-06-01';
    r = await fetch(`${url}/models`, { headers, signal: AbortSignal.timeout(timeout) });
  } catch (e) {
    return out('down', { error: e?.name === 'TimeoutError' ? `нет ответа за ${timeout / 1000} с` : String(e?.cause?.code || e?.message || e).slice(0, 120) });
  }
  let j = null;
  try { j = JSON.parse(await r.text()); } catch { /* не JSON */ }
  const why = String(j?.error?.message || j?.message || '').slice(0, 160);
  if (r.status === 401 || r.status === 403) return out('bad-key', { status: r.status, error: why || 'ключ не принят' });
  if (!r.ok) return out('down', { status: r.status, error: why || `ошибка ${r.status}` });
  const ids = Array.isArray(j?.data) ? j.data.map(m => m?.id).filter(Boolean) : null;
  if (!ids) return out('down', { status: r.status, error: 'адрес отвечает, но это не API моделей: проверь, что он кончается на /v1' });
  if (!ids.includes(model)) {
    const like = ids.filter(id => id.toLowerCase().includes(model.toLowerCase().split(/[-:]/)[0])).slice(0, 8);
    return out('no-model', { status: r.status, models: ids.length, like });
  }
  return out('ok', { status: r.status, models: ids.length });
}

export function chatClient({ url, model, key }, { fetch = globalThis.fetch, timeout = 180_000 } = {}) {
  return {
    provider: 'openai',
    messages: {
      async create(req) {
        const r = await fetch(`${url}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
          body: JSON.stringify(toChatRequest(req, model)),
          signal: AbortSignal.timeout(timeout),
        });
        const text = await r.text();
        let j = null;
        try { j = JSON.parse(text); } catch { /* не JSON */ }
        if (!r.ok) throw new Error(`${r.status} ${String(j?.error?.message || j?.message || text).slice(0, 200)}`);
        if (!j) throw new Error('поставщик ИИ вернул не JSON');
        return fromChatResponse(j, model);
      },
    },
  };
}

/** file — data/ai-provider.json; fetch — подмена в тестах */
export function createAiProvider({ file = '', fetch = globalThis.fetch, clock = () => Date.now() } = {}) {
  let cfg = null; // { url, model, key, savedAt }
  try { cfg = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; } catch { cfg = null; }
  if (!cfg?.url || !cfg?.model || !cfg?.key) cfg = null;
  let client = null;
  const write = () => {
    if (!file) return;
    if (!cfg) { try { fs.unlinkSync(file); } catch { /* нет файла */ } return; }
    fs.writeFileSync(file, JSON.stringify(cfg), { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch { /* Windows */ }
  };
  let check = null;    // последняя проверка связи
  let lastCall = null; // последний настоящий запрос пересказа: { ok, at, ms, error? }
  const track = c => ({ ...c, messages: { create: async req => {
    const at = clock();
    try { const r = await c.messages.create(req); lastCall = { ok: true, at, ms: clock() - at }; return r; }
    catch (e) { lastCall = { ok: false, at, ms: clock() - at, error: String(e?.message || e).slice(0, 200) }; throw e; }
  } } });
  return {
    ready: () => !!cfg,
    info: () => (cfg ? { set: true, url: cfg.url, model: cfg.model, key: mask(cfg.key), savedAt: cfg.savedAt, check, lastCall } : { set: false }),
    /** Проверить связь сейчас (бесплатно); результат хранится до следующей проверки */
    async check() {
      if (!cfg) return this.info();
      check = await checkProvider(cfg, { fetch, clock });
      return this.info();
    },
    /** Ключ можно не присылать при смене адреса или модели: остаётся прежний */
    save({ url, model, key } = {}) {
      const k = String(key || '').trim() || cfg?.key || '';
      const mdl = String(model || '').trim().slice(0, 100);
      if (!mdl) throw Object.assign(new Error('Укажи модель, например gpt-5-mini'), { status: 400 });
      if (!k) throw Object.assign(new Error('Нужен ключ API поставщика'), { status: 400 });
      if (/\s/.test(k) || k.length > 300) throw Object.assign(new Error('Ключ API не похож на ключ'), { status: 400 });
      cfg = { url: cleanUrl(url), model: mdl, key: k, savedAt: clock() };
      client = null; check = null; lastCall = null;
      write();
      return this.info();
    },
    clear() { cfg = null; client = null; check = null; lastCall = null; write(); return this.info(); },
    client: () => (cfg ? (client ||= track(chatClient(cfg, { fetch }))) : null),
  };
}

/** Страница «Ключ ИИ» (только владелец): свой поставщик, проверка связи. Открыл страницу — свежая проверка, если прошлой больше 10 минут */
export function mountAiProvider(app, { express, provider, requireAdmin }) {
  const json = express.json({ limit: '8kb' });
  const wrap = fn => async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await fn(req)); } catch (e) { res.status(e.status || 502).json({ error: String(e?.message || e) }); }
  };
  app.get('/api/admin/ai-key', requireAdmin, wrap(() => { const i = provider.info(); return i.set && !(Date.now() - (i.check?.at || 0) < 600_000) ? provider.check() : i; }));
  // Сохранение сразу проверяет связь (GET /models, без траты баланса)
  app.put('/api/admin/ai-key', requireAdmin, json, wrap(async req => { provider.save(req.body || {}); return provider.check(); }));
  app.post('/api/admin/ai-key/check', requireAdmin, wrap(() => provider.check()));
  app.delete('/api/admin/ai-key', requireAdmin, wrap(() => provider.clear()));
}
