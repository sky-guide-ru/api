// Разовая чистка канала новостей после сбоя 15–18.12.2026: бот по кругу повторял старые новости сайта
// (см. discord-news.js, api#262). Удаляем только свои сообщения за эти дни, у которых заголовок — новость сайта,
// и это либо не первая отправка этой новости, либо новость старше 14.12 (её первая отправка — не в эти дни).
// Новые новости и патчноуты не трогаем. Один раз: итог пишется в файл-отметку, повторно не идёт.
import fs from 'node:fs';
import { NEWS } from '@sky-guide/core/news/entries.js';
import { plainNews } from '@sky-guide/core/news/links.js';

const API = 'https://discord.com/api/v10';
const SNOWFLAKE = /^\d{17,20}$/;
const WEBHOOK = /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/(\d+)\/([\w-]+)$/;
export const FROM = Date.parse('2026-12-15T00:00:00Z'), TO = Date.parse('2026-12-18T23:59:59Z');
const OLD_BEFORE = '2026-12-14'; // новости с датой раньше — в эти дни могли быть только повторами
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Повторы: сообщения бота (или нашего webhook) в окне сбоя с заголовком новости сайта, которая уже была раньше или старше 14.12 */
export function pickRepeats(messages, { botId = '', webhookId = '', news = NEWS } = {}) {
  const site = new Map(news.map(e => [plainNews(e.title).slice(0, 256), e.date]));
  const ours = messages
    .filter(m => ((botId && m.author?.id === botId) || (webhookId && m.webhook_id === webhookId)) && m.embeds?.[0] && /\/#\/news$/.test(String(m.embeds[0].url || '')) && site.has(m.embeds[0].title))
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  const seen = new Set();
  return ours.filter(m => {
    const title = m.embeds[0].title, at = Date.parse(m.timestamp);
    const repeat = at >= FROM && at <= TO && (seen.has(title) || site.get(title) < OLD_BEFORE);
    seen.add(title);
    return repeat;
  });
}

/**
 * @param {{ channel?: string, webhook?: string, botToken: string, file: string, fetchFn?: typeof fetch, log?: Console, wait?: Function }} o
 * → { deleted, found, scanned } | null (уже делали или нечем)
 */
export async function cleanupNewsRepeats(o) {
  const fetchFn = o.fetchFn || globalThis.fetch, log = o.log || console, wait = o.wait || sleep;
  const token = String(o.botToken || '').trim();
  if (!token || fs.existsSync(o.file)) return null;
  const auth = { Authorization: `Bot ${token}` };
  const call = async (url, method = 'GET') => {
    for (let i = 0; i < 8; i++) {
      const r = await fetchFn(url, { method, headers: auth, signal: AbortSignal.timeout(15_000) });
      if (r.status === 429) { let s = 5; try { s = Number((await r.json()).retry_after) || 5; } catch { /* 5 с */ } await wait(Math.ceil(s * 1000) + 250); continue; }
      if (method === 'DELETE' && r.status === 404) return null;
      if (!r.ok) throw new Error(`Discord ответил ${r.status} на ${method}`);
      return method === 'DELETE' ? null : r.json();
    }
    throw new Error('Discord слишком долго просит подождать');
  };
  let ch = String(o.channel || '').trim(), webhookId = '', botId = '';
  const hook = WEBHOOK.exec(String(o.webhook || '').trim());
  if (!SNOWFLAKE.test(ch)) {
    if (!hook) return null;
    webhookId = hook[1];
    ch = (await call(`${API}/webhooks/${hook[1]}/${hook[2]}`)).channel_id;
  } else {
    botId = (await call(`${API}/users/@me`)).id;
    if (hook) webhookId = hook[1]; // до выбора канала новости могли идти через webhook в тот же канал
  }
  // Листаем весь канал (нужны и первые отправки новостей до сбоя)
  const all = [];
  let before = '';
  for (let page = 0; page < 60; page++) {
    const batch = await call(`${API}/channels/${ch}/messages?limit=100${before ? `&before=${before}` : ''}`);
    if (!Array.isArray(batch) || !batch.length) break;
    all.push(...batch);
    before = batch[batch.length - 1].id;
  }
  const repeats = pickRepeats(all, { botId, webhookId, news: o.news || NEWS });
  let deleted = 0, failed = 0;
  for (const m of repeats) {
    // Сообщение webhook удаляет сам webhook (боту для чужих сообщений нужно право «Управлять сообщениями»)
    const url = m.webhook_id && hook && m.webhook_id === hook[1] ? `${API}/webhooks/${hook[1]}/${hook[2]}/messages/${m.id}` : `${API}/channels/${ch}/messages/${m.id}`;
    try { await call(url, 'DELETE'); deleted++; } catch (e) { failed++; if (failed <= 3) log.warn?.('[discord] чистка:', e.message); }
    await wait(1100); // не упираться в лимит Discord
  }
  const res = { deleted, failed, found: repeats.length, scanned: all.length, at: new Date().toISOString() };
  try { fs.writeFileSync(o.file, JSON.stringify(res)); } catch (e) { log.warn?.('[discord] чистка: не удалось записать отметку', e.message); }
  log.log?.(`[discord] чистка повторов новостей: удалено ${deleted} из ${repeats.length} (ошибок ${failed}), просмотрено ${all.length}`);
  return res;
}
