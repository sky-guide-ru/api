// Новости сайта и патчноуты SkyBlock — в канал Discord: от имени бота в канал со страницы «Discord-бот»
// или через webhook (DISCORD_NEWS_WEBHOOK в .env). Ни того ни другого — ничего не делает. Что уже отправлено, помним в data/discord-news.json, чтобы после
// перезапуска не повторять. Первый запуск: в канал уходит только самая свежая новость сайта, старые
// новости и уже вышедшие патчноуты просто запоминаются (без потока сообщений в канал). Новости старше 14 дней не уходят никогда.
import fs from 'node:fs';
import { NEWS, KIND_RU } from '@sky-guide/core/news/entries.js';
import { NEWS_LINK, plainNews } from '@sky-guide/core/news/links.js';

const WEBHOOK = /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;
const COLOR = { new: 0x62d14b, better: 0xffd25a, fix: 0xff9f5a }; // как метки новостей на сайте
const PATCH_COLOR = 0xfacc15;
const KEEP = 200; // сколько ссылок патчноутов хранить (старше 8 последних они не вернутся)
const MAX_AGE_DAYS = 14; // новость сайта старше — в канал не уходит никогда, только отмечается как «была»

export const validWebhook = url => WEBHOOK.test(String(url || '').trim());

const API = 'https://discord.com/api/v10';
const SNOWFLAKE = /^\d{17,20}$/;
const val = x => String((typeof x === 'function' ? x() : x) || '').trim();

/**
 * Куда отправлять: канал от имени бота (выбран на странице «Discord-бот») или, как раньше, webhook из .env.
 * webhook, channel и on могут быть функциями — тогда читаются при каждой отправке. → { url, headers, ch? } | null
 */
export function makeTarget({ webhook = '', channel = '', botToken = '', on = null } = {}) {
  const token = String(botToken || '').trim();
  return () => {
    if (on && on() === false) return null;
    const ch = val(channel);
    if (token && SNOWFLAKE.test(ch)) return { ch, url: `${API}/channels/${ch}/messages`, headers: { 'Content-Type': 'application/json', Authorization: `Bot ${token}` } };
    const hook = val(webhook);
    return validWebhook(hook) ? { url: `${hook}?wait=true`, hook, headers: { 'Content-Type': 'application/json' } } : null;
  };
}

/** Ссылки новостей [название](раздел#блок) → markdown-ссылки Discord на раздел сайта */
export function discordText(s, base) {
  return String(s ?? '').replace(NEWS_LINK, (_, label, p) => `[${label}](${base}/#/${p})`);
}

/** Сообщение для новости сайта: русская карточка и, если есть перевод, английская */
export function siteNewsMessage(e, { siteUrl, translate = null, now = Date.now() }) {
  const card = (t, base, kind, more) => ({
    title: plainNews(t(e.title)).slice(0, 256),
    url: `${base}/#/news`,
    description: e.items.map(i => `• ${discordText(t(i), base)}`).join('\n').slice(0, 4000),
    color: COLOR[e.kind] ?? COLOR.new,
    footer: { text: `${kind} · ${more}` },
    timestamp: new Date(now).toISOString(), // время отправки: в новости есть только дата, и полночь UTC у всех показывалась одним временем
  });
  const ru = card(s => s, siteUrl, KIND_RU[e.kind] || 'Новое', 'Новости Sky Guide');
  const embeds = [ru];
  if (translate) {
    const t = s => translate(s) || s;
    const changed = [e.title, ...e.items].some(s => t(s) !== s);
    if (changed) embeds.push(card(t, `${siteUrl}/en`, t(KIND_RU[e.kind] || 'Новое'), 'Sky Guide news'));
  }
  return { embeds, allowed_mentions: { parse: [] } };
}

/** Сообщение для патчноута SkyBlock с форума Hypixel ({ title, date, link } из core/lib/live-status.js) */
export function patchNoteMessage(n) {
  return {
    embeds: [{
      title: String(n.title).slice(0, 256),
      url: n.link,
      description: 'Новый патчноут SkyBlock на форуме Hypixel\nNew SkyBlock patch notes on the Hypixel forums',
      color: PATCH_COLOR,
      footer: { text: n.date ? `Hypixel SkyBlock · ${n.date}` : 'Hypixel SkyBlock' },
    }],
    allowed_mentions: { parse: [] },
  };
}

function fileStore(file) {
  return {
    load() { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } },
    save(s) { try { fs.writeFileSync(file, JSON.stringify(s, null, 1)); } catch (e) { console.warn('[discord] не удалось сохранить, что отправлено:', e.message); } },
  };
}

/**
 * @param {{ webhook?: string|Function, channel?: string|Function, botToken?: string, on?: () => boolean, siteUrl?: string, file?: string, store?: { load: Function, save: Function },
 *   news?: object[], patches?: () => object[]|null, translate?: (s: string) => string,
 *   fetchFn?: typeof fetch, log?: Console }} o
 */
export function createDiscordNews(o = {}) {
  const target = makeTarget(o);
  const siteUrl = String(o.siteUrl || 'https://sky-guide.ru').replace(/\/$/, '');
  const store = o.store || (o.file ? fileStore(o.file) : { load: () => null, save: () => {} });
  const news = o.news || NEWS, patches = o.patches || (() => null);
  const fetchFn = o.fetchFn || globalThis.fetch, log = o.log || console;
  let busy = false, pauseUntil = 0;

  async function post(body) {
    const t = target();
    if (!t) throw new Error('канал новостей не выбран');
    const r = await fetchFn(t.url, {
      method: 'POST', headers: t.headers, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    });
    if (r.status === 429) {
      let wait = 60;
      try { wait = Math.ceil(Number((await r.json()).retry_after) || 60); } catch { /* по умолчанию минута */ }
      pauseUntil = Date.now() + wait * 1000;
      throw new Error(`Discord просит подождать ${wait} с`);
    }
    if (!r.ok) throw new Error(`Discord ответил ${r.status}`);
  }

  /** Отправить то, чего ещё не было. Возвращает число отправленных сообщений */
  async function tick() {
    if (!target() || busy || Date.now() < pauseUntil) return 0;
    busy = true;
    let sent = 0;
    try {
      const s = store.load() || {};
      s.site ||= []; s.sb ||= [];
      // id новостей сайта не обрезаем по числу: при обрезке старые «забывались» и уходили в канал по кругу
      // (18.12: новостей стало больше 200). Убираем только id, которых уже нет в списке новостей.
      const ids = new Set(news.map(e => e.id));
      const save = () => { s.site = s.site.filter(id => ids.has(id)); s.sb = s.sb.slice(-KEEP); store.save(s); };
      // Первый запуск: старые новости — «уже были», в канал только самая свежая
      if (!s.siteSeeded) { s.site = news.slice(1).map(e => e.id); s.siteSeeded = true; save(); }
      // Страховка от потока старья (потерянный файл, сбой): старые новости только запоминаем, не отправляем
      const old = Date.now() - MAX_AGE_DAYS * 864e5;
      const stale = news.filter(e => !s.site.includes(e.id) && !(Date.parse(e.date) >= old));
      if (stale.length) { s.site.push(...stale.map(e => e.id)); save(); }
      const sb = patches();
      if (!s.sbSeeded && Array.isArray(sb) && sb.length) { s.sb = sb.map(n => n.link); s.sbSeeded = true; save(); }

      const queue = [
        ...news.filter(e => !s.site.includes(e.id)).reverse().map(e => ({ kind: 'site', key: e.id, body: () => siteNewsMessage(e, { siteUrl, translate: o.translate }) })),
        ...(s.sbSeeded && Array.isArray(sb) ? sb.filter(n => !s.sb.includes(n.link)).reverse().map(n => ({ kind: 'sb', key: n.link, body: () => patchNoteMessage(n) })) : []),
      ].slice(0, 5); // за раз не больше 5 сообщений, остальное — в следующий раз
      for (const q of queue) {
        await post(q.body());
        s[q.kind].push(q.key); save(); sent++;
      }
      if (sent) log.log?.(`[discord] отправлено в канал новостей: ${sent}`);
    } catch (e) {
      log.warn?.('[discord]', e.message);
    } finally { busy = false; }
    return sent;
  }

  return { get enabled() { return !!target(); }, tick };
}
