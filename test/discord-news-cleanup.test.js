// Разовая чистка повторов новостей (сбой 15–18.12): удаляются только свои повторы старых новостей
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanupNewsRepeats, pickRepeats } from '../src/discord-news-cleanup.js';

const BOT = '111111111111111111', CH = '222222222222222222', OTHER = '333333333333333333';
const news = [
  { id: '2026-12-16-new', date: '2026-12-16', title: 'Свежая новость' },
  { id: '2026-11-27-old', date: '2026-11-27', title: 'Старая новость' },
  { id: '2026-12-14-mid', date: '2026-12-14', title: 'Новость 14.12' },
  { id: '2026-12-14-late', date: '2026-12-14', title: 'Поздняя 14.12' },
];
const msg = (id, title, at, author = BOT, url = 'https://sky-guide.ru/#/news') => ({ id, timestamp: at, author: { id: author }, embeds: [{ title, url }] });

test('выбор: только свои повторы старых новостей в окне 15–18.12', () => {
  const list = [
    msg('1', 'Старая новость', '2026-12-17T10:00:00Z'), // повтор — удалить
    msg('2', 'Свежая новость', '2026-12-16T05:10:00Z'), // настоящая новая — оставить
    msg('3', 'Старая новость', '2026-11-27T10:00:00Z'), // первая настоящая отправка — оставить
    msg('4', 'Старая новость', '2026-12-17T10:00:00Z', OTHER), // не бот — оставить
    msg('6', 'Новость 14.12', '2026-12-14T08:00:00Z'), // первая отправка — оставить
    msg('7', 'Новость 14.12', '2026-12-16T08:00:00Z'), // повтор — удалить
    msg('8', 'Поздняя 14.12', '2026-12-15T01:00:00Z'), // первая отправка уже 15.12 — оставить
    msg('5', 'Patch 1', '2026-12-17T10:00:00Z', BOT, 'https://hypixel.net/threads/1/'), // патчноут — оставить
  ];
  assert.deepEqual(pickRepeats(list, { botId: BOT, news }).map(m => m.id).sort(), ['1', '7']);
});

test('чистка: удаляет повторы, пишет отметку и второй раз не идёт', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dn-')), file = path.join(dir, 'done.json');
  const calls = [];
  const pages = [[msg('9', 'Старая новость', '2026-12-18T01:00:00Z'), msg('8', 'Свежая новость', '2026-12-16T05:10:00Z')], [msg('7', 'Старая новость', '2026-12-14T01:00:00Z')]];
  const fetchFn = async (url, o) => {
    calls.push(`${o.method} ${url.replace('https://discord.com/api/v10', '')}`);
    if (url.endsWith('/users/@me')) return { ok: true, status: 200, json: async () => ({ id: BOT }) };
    if (o.method === 'DELETE') return { ok: true, status: 204 };
    return { ok: true, status: 200, json: async () => pages.shift() || [] };
  };
  const o = { channel: CH, botToken: 'tok', file, news, fetchFn, log: { log() {}, warn() {} }, wait: async () => {} };
  const r = await cleanupNewsRepeats(o);
  assert.equal(r.deleted, 1);
  assert.ok(calls.includes(`DELETE /channels/${CH}/messages/9`));
  assert.ok(!calls.some(c => c.includes('messages/8') || c.includes('messages/7')));
  assert.equal(await cleanupNewsRepeats(o), null);
  assert.equal(await cleanupNewsRepeats({ ...o, file: path.join(dir, 'x.json'), botToken: '' }), null);
});
