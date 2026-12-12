// Ключи доступа к /v1: заголовок X-API-Key. Выдаёт и отзывает только владелец сайта на странице «Аккаунт».
// Обычный ключ — свой лимит запросов к открытым ручкам (предметы, рынок, гайды…).
// Данные игроков (/v1/players/…, /v1/compare) — только ключам с отметкой players: это собственные клиенты Sky Guide
// (свой бот, свой мод). Правила Hypixel запрещают отдавать данные их API сторонним разработчикам,
// поэтому отметку ставит только владелец, по умолчанию её нет, и старые ключи без неё данных игроков не получают.
//
// Ключ выдаётся человеку (поле who — ник или имя, по одному ключу на человека или бота): свой лимит в минуту и в сутки,
// счётчики по дням (запросы и сколько раз ради него сайт сходил в Hypixel), журнал, «Пауза» (обратимо) и «Отозвать» (навсегда).
// Защита общего ключа Hypixel: если ключ за сутки заставил сайт сходить в Hypixel больше hypixelCap раз, данные игроков ему
// закрываются сами (autoCut), а владельцу приходит тревога (onCut). Открыть снова — кнопкой на /account.
//
// Ключ вида sg_<id>_<секрет>. В data/api-keys.json лежат только id, название, лимит и sha256 секрета:
// сам ключ показывается один раз при выдаче, потом его не узнать даже владельцу (можно только отозвать и выдать новый).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_KEY_PER_MIN = 120;
export const MAX_KEY_PER_MIN = 6000;
export const DEFAULT_HYPIXEL_CAP = 1000; // походов в Hypixel за сутки на ключ, потом данные игроков закрываются сами
const DAYS_KEPT = 14;
const KEY_RE = /^sg_([A-Za-z0-9]{10})_([A-Za-z0-9_-]{32,64})$/;
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const randomId = (n = 10) => Array.from(crypto.randomBytes(n), b => B62[b % 62]).join('');

/** Лимит запросов в минуту из формы или JSON: число от 1 до MAX_KEY_PER_MIN, иначе по умолчанию */
export function cleanLimit(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_KEY_PER_MIN) : DEFAULT_KEY_PER_MIN;
}

/** Неотрицательное целое из формы или null (пусто — без ограничения) */
export function cleanCap(v, max = 10_000_000) {
  if (v == null || String(v).trim() === '') return null;
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : null;
}
const dayOf = t => new Date(t).toISOString().slice(0, 10); // сутки по UTC

/**
 * Хранилище ключей.
 * @param {{ dataDir?: string, file?: string, clock?: () => number, onCut?: (key, n) => void }} o
 */
export function createKeyStore(o = {}) {
  const file = o.file || path.join(o.dataDir || 'data', 'api-keys.json');
  const clock = o.clock || (() => Date.now());
  let keys = [];
  let mtime = -1;
  const used = new Map(); // id → { at, n } — когда и сколько раз ключом пользовались (на диск — не чаще раза в 10 минут)
  let flushAt = 0;
  const pendingDays = new Map(); // id → { день: { req, hypixel } } — ещё не на диске
  const journal = new Map(); // id → последние запросы ключа [{ at, path, status, ms }] — только в памяти, для страницы «Аккаунт»
  const JOURNAL = 50;

  function load() {
    let st = null;
    try { st = fs.statSync(file); } catch { /* файла ещё нет */ }
    const m = st ? st.mtimeMs : 0;
    if (m === mtime) return;
    mtime = m;
    try { keys = st ? (JSON.parse(fs.readFileSync(file, 'utf8')).keys || []) : []; } catch (e) { console.warn('[ключи API]', e.message); keys = []; }
  }
  function save() {
    for (const k of keys) {
      const u = used.get(k.id);
      if (u) { k.lastUsedAt = u.at; k.uses = (k.uses || 0) + u.n; }
      const dd = pendingDays.get(k.id);
      if (dd) {
        k.days = k.days || {};
        for (const [day, c] of Object.entries(dd)) { const x = k.days[day] || (k.days[day] = { req: 0, hypixel: 0 }); x.req += c.req; x.hypixel += c.hypixel; }
        for (const day of Object.keys(k.days).sort().slice(0, -DAYS_KEPT)) delete k.days[day];
      }
    }
    used.clear(); pendingDays.clear();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ keys }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { mtime = fs.statSync(file).mtimeMs; } catch { mtime = -1; }
    flushAt = clock();
  }
    /** Счётчики ключа по дням: сохранённые + ещё не записанные */
  const daysOf = k => {
    const out = {};
    for (const [day, c] of Object.entries(k.days || {})) out[day] = { ...c };
    for (const [day, c] of Object.entries(pendingDays.get(k.id) || {})) { const x = out[day] || (out[day] = { req: 0, hypixel: 0 }); x.req += c.req; x.hypixel += c.hypixel; }
    return out;
  };
  const today = k => daysOf(k)[dayOf(clock())] || { req: 0, hypixel: 0 };
  const bump = (id, field) => {
    const dd = pendingDays.get(id) || {}; const day = dayOf(clock());
    const c = dd[day] || (dd[day] = { req: 0, hypixel: 0 }); c[field]++;
    pendingDays.set(id, dd);
  };
  const pub = k => ({ id: k.id, name: k.name, who: k.who || '', perMin: k.perMin, perDay: k.perDay ?? null, hypixelCap: k.hypixelCap ?? DEFAULT_HYPIXEL_CAP, players: k.players === true,
    paused: !!k.paused, autoCut: k.autoCut || null, createdAt: k.createdAt, lastUsedAt: used.get(k.id)?.at || k.lastUsedAt || null, uses: (k.uses || 0) + (used.get(k.id)?.n || 0),
    revokedAt: k.revokedAt || null, today: today(k), days: Object.entries(daysOf(k)).sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, 7).map(([day, c]) => ({ day, ...c })) });

  return {
    file,
    /** Все ключи без секретов: для страницы «Аккаунт» */
    list() { load(); return keys.map(pub); },
    /** Выдать ключ. Возвращает { key, ...описание } — key показать один раз */
    create({ name, perMin, players = false, who = '', perDay = null, hypixelCap = null } = {}) {
      load();
      const title = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      if (!title) throw new Error('Назови ключ: для кого он (например, «Мой бот Telegram»)');
      const id = randomId();
      const secret = crypto.randomBytes(24).toString('base64url');
      const k = { id, name: title, who: String(who || '').replace(/\s+/g, ' ').trim().slice(0, 40), perMin: cleanLimit(perMin), perDay: cleanCap(perDay), hypixelCap: cleanCap(hypixelCap) ?? DEFAULT_HYPIXEL_CAP, players: players === true, hash: sha(secret), createdAt: clock(), lastUsedAt: null, uses: 0, revokedAt: null };
      keys.push(k);
      save();
      return { key: `sg_${id}_${secret}`, ...pub(k) };
    },
    /** Открыть или закрыть ключу данные игроков (только собственные клиенты Sky Guide) */
    setPlayers(id, on) {
      load();
      const k = keys.find(x => x.id === String(id || ''));
      if (!k) throw new Error('Нет такого ключа');
      k.players = on === true;
      if (k.players) k.autoCut = null; // владелец открыл снова — счётчик сегодняшнего дня не мешает до следующего превышения
      save();
      return pub(k);
    },
    /** Поменять лимиты (кнопкой на /account, без перевыдачи ключа): perMin — в минуту, perDay — в сутки (пусто — без), hypixelCap — походов в Hypixel за сутки */
    setLimit(id, perMin, { perDay, hypixelCap } = {}) {
      load();
      const k = keys.find(x => x.id === String(id || ''));
      if (!k) throw new Error('Нет такого ключа');
      k.perMin = cleanLimit(perMin);
      if (perDay !== undefined) k.perDay = cleanCap(perDay);
      if (hypixelCap !== undefined) k.hypixelCap = cleanCap(hypixelCap) ?? DEFAULT_HYPIXEL_CAP;
      save();
      return pub(k);
    },
    /** Пауза: ключ временно не работает (403 PAUSED), включить обратно можно той же кнопкой */
    setPaused(id, on) {
      load();
      const k = keys.find(x => x.id === String(id || ''));
      if (!k) throw new Error('Нет такого ключа');
      k.paused = on === true;
      save();
      return pub(k);
    },
    /** Сайт сходил в Hypixel ради запроса этого ключа (профиль не из кэша). Превышен hypixelCap за сутки — данные игроков закрываются сами */
    hypixel(id) {
      const k = keys.find(x => x.id === id);
      if (!k) return false;
      bump(id, 'hypixel');
      const n = today(k).hypixel, cap = k.hypixelCap ?? DEFAULT_HYPIXEL_CAP;
      if (k.players && n > cap) {
        k.players = false; k.autoCut = { at: clock(), n, cap };
        try { save(); } catch (e) { console.warn('[ключи API]', e.message); }
        o.onCut?.(pub(k), n);
        return true;
      }
      return false;
    },
    /** Журнал: записать запрос ключа (адрес без строки запроса, код ответа, время ответа) */
    note(id, e) {
      if (!keys.some(x => x.id === id)) return;
      const list = journal.get(id) || [];
      list.unshift({ at: e.at ?? clock(), path: String(e.path || '').slice(0, 120), status: e.status | 0, ms: Math.round(e.ms || 0) });
      if (list.length > JOURNAL) list.length = JOURNAL;
      journal.set(id, list);
    },
    /** Последние запросы ключа, новые сверху */
    journal: id => [...(journal.get(String(id)) || [])],
    /** Отозвать ключ: запросы с ним сразу получают 403 */
    revoke(id) {
      load();
      const k = keys.find(x => x.id === String(id || ''));
      if (!k) throw new Error('Нет такого ключа');
      if (!k.revokedAt) { k.revokedAt = clock(); save(); }
      return pub(k);
    },
    /**
     * Проверка заголовка X-API-Key: { ok: true, key } | { ok: false, code: 'BAD_KEY' | 'REVOKED' }.
     * Секрет сравнивается за постоянное время.
     */
    check(raw) {
      load();
      const m = KEY_RE.exec(String(raw || '').trim());
      const k = m && keys.find(x => x.id === m[1]);
      if (!k) return { ok: false, code: 'BAD_KEY' };
      const a = Buffer.from(sha(m[2]), 'hex'), b = Buffer.from(String(k.hash || ''), 'hex');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, code: 'BAD_KEY' };
      if (k.revokedAt) return { ok: false, code: 'REVOKED' };
      if (k.paused) return { ok: false, code: 'PAUSED' };
      const u = used.get(k.id) || { at: 0, n: 0 };
      u.at = clock(); u.n++;
      used.set(k.id, u);
      bump(k.id, 'req');
      if (clock() - flushAt > 10 * 60_000) { try { save(); } catch (e) { console.warn('[ключи API]', e.message); } }
      const t = today(k);
      return { ok: true, key: { id: k.id, name: k.name, perMin: k.perMin, players: k.players === true, perDay: k.perDay ?? null, todayReq: t.req } };
    },
    /** Записать счётчики использования на диск (при остановке сервера) */
    flush() { if (used.size || pendingDays.size) { load(); save(); } },
  };
}
