// Ключ Hypixel со страницы «Ключ Hypixel» (только владельцу): новый ключ вводят на сайте, без консоли и .env.
// Ключ проверяется запросом к Hypixel, хранится в data/hypixel-key.json (права 600) и действует сразу:
// модули core читают config.apiKey при каждом запросе. Наружу ключ уходит только замаскированным.
// Если после сохранения со страницы владелец вписал в .env другой ключ — побеждает .env (по отпечатку ключа из .env).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Ключ разработчика Hypixel живёт 2 суток; у ключа приложения срока нет. Лимит 300 за 5 минут — признак ключа разработчика
export const DEV_TTL = 48 * 3600_000;
export const WARN_BEFORE = 24 * 3600_000;
const DEV_LIMIT = 300;

const fp = k => (k ? crypto.createHash('sha256').update(String(k)).digest('hex').slice(0, 16) : '');
export const mask = k => (k ? `${k.slice(0, 4)}••••-••••-••••-••••-••••••••${k.slice(-4)}` : null);

/**
 * config — объект core/config.js (меняем config.apiKey), env — process.env (меняем HYPIXEL_API_KEY для старых проверок),
 * check(key) → { ok, status, cause?, limit? } (core checkKey), since(key) — когда сайт впервые увидел ключ из .env,
 * limit() — лимит из последних ответов Hypixel, onChange(key, limits) — снять паузу, сбросить ошибку, обновить профиль.
 */
export function createHypixelKey({ file = '', config, env = process.env, check, since = () => null, limit = () => null, onChange = () => {}, clock = () => Date.now() } = {}) {
  const envKey = String(env.HYPIXEL_API_KEY || '').trim();
  let saved = null; // { key, savedAt, envFp, type }
  try { saved = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; } catch { saved = null; }
  if (saved && (!KEY_RE.test(saved.key || '') || saved.envFp !== fp(envKey))) saved = null;
  const apply = k => { config.apiKey = k; env.HYPIXEL_API_KEY = k; };
  if (saved) apply(saved.key);

  const source = () => (saved ? 'page' : config.apiKey ? 'env' : 'none');

  /** Для страницы и «Сервера»: без самого ключа */
  function info(now = clock()) {
    const key = config.apiKey;
    if (!key) return { set: false, source: 'none' };
    const at = saved ? saved.savedAt : (() => { try { return since(); } catch { return null; } })();
    const lim = (() => { try { return limit(); } catch { return null; } })();
    const type = lim ? (lim <= DEV_LIMIT ? 'dev' : 'production') : saved?.type || null;
    const expiresAt = type === 'dev' && at ? at + DEV_TTL : null;
    return {
      set: true, source: source(), masked: mask(key), since: at || null, type, expiresAt,
      expiring: !!(expiresAt && expiresAt - now < WARN_BEFORE), expired: !!(expiresAt && expiresAt <= now),
    };
  }

  /** Проверить и поставить ключ. → { ok, error?, info? } */
  async function save(raw) {
    const key = String(raw || '').trim();
    if (!KEY_RE.test(key)) return { ok: false, error: 'Это не похоже на ключ Hypixel: нужен вид xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' };
    if (key === config.apiKey) return { ok: false, error: 'Этот ключ уже стоит на сайте' };
    let r;
    try { r = await check(key); } catch (e) { r = { ok: false, cause: e.message }; }
    if (!r?.ok) {
      const why = r?.status === 403 ? 'Hypixel не принял ключ (Invalid API key). Скопируй ключ заново со страницы developer.hypixel.net' : `Не удалось проверить ключ: ${r?.cause || 'нет ответа'}`;
      return { ok: false, error: why };
    }
    const type = r.limit ? (r.limit <= DEV_LIMIT ? 'dev' : 'production') : null;
    const next = { key, savedAt: clock(), envFp: fp(envKey), type };
    if (file) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(next), { mode: 0o600 });
        fs.chmodSync(file, 0o600);
      } catch (e) { return { ok: false, error: `Ключ рабочий, но не сохранился на диск: ${e.message}` }; }
    }
    saved = next;
    apply(key);
    try { await onChange(key, r); } catch (e) { console.warn('[ключ Hypixel]', e.message); }
    return { ok: true, info: info(), limited: r.status === 429 };
  }

  return { info, save, source };
}

export function mountHypixelKey(app, o) {
  const json = o.express.json({ limit: '2kb' });
  // health() → { state: 'ok' | 'invalid' | 'unknown', error? } — как Hypixel отвечает на рабочий ключ сейчас
  const send = (res, extra = {}) => res.set('Cache-Control', 'no-store').json({ ...o.key.info(), health: (() => { try { return o.health?.() || null; } catch { return null; } })(), ...extra });
  app.get('/api/admin/hypixel-key', o.requireAdmin, (req, res) => send(res));
  app.put('/api/admin/hypixel-key', o.requireAdmin, json, async (req, res) => {
    const r = await o.key.save(req.body?.key);
    if (!r.ok) return res.status(400).set('Cache-Control', 'no-store').json({ error: r.error });
    return send(res, { done: r.limited ? 'Ключ сохранён. Hypixel принял его, но сейчас ограничил частоту: профили обновятся через несколько минут' : 'Ключ проверен и сохранён, сайт уже работает с ним' });
  });
  if (o.poll) {
    const sendPoll = (res, extra = {}) => res.set('Cache-Control', 'no-store').json({ ...o.poll.info(), ...extra });
    app.get('/api/admin/hypixel-poll', o.requireAdmin, (req, res) => sendPoll(res));
    app.put('/api/admin/hypixel-poll', o.requireAdmin, json, (req, res) => {
      if (typeof req.body?.on !== 'boolean') return res.status(400).set('Cache-Control', 'no-store').json({ error: 'Нужно on: true или false' });
      const r = o.poll.set(req.body.on);
      if (!r.ok) return res.status(500).set('Cache-Control', 'no-store').json({ error: r.error });
      return sendPoll(res);
    });
  }
}

/**
 * Автоопрос профилей Hypixel — переключатель на странице «Ключ Hypixel», data/hypixel-poll.json. По умолчанию выключен:
 * правила Hypixel (developer.hypixel.net/policies) запрещают постоянно опрашивать данные игроков. Выключен — профили
 * обновляются только кнопкой «Обновить» или при первом открытии профиля, которого ещё нет. apply(on) — core setAutoPoll.
 */
export function createAutoPoll({ file = '', apply = () => {}, clock = () => Date.now() } = {}) {
  let cur = { on: false, at: null };
  try { const j = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; if (j && typeof j.on === 'boolean') cur = { on: j.on, at: j.at || null }; } catch { /* файла нет — выключен */ }
  apply(cur.on);
  return {
    info: () => ({ ...cur }),
    set(on) {
      const next = { on: !!on, at: clock() };
      if (file) {
        try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(next)); }
        catch (e) { return { ok: false, error: `Не сохранилось на диск: ${e.message}` }; }
      }
      cur = next;
      apply(cur.on);
      return { ok: true, info: { ...cur } };
    },
  };
}
