// Страница «Ключ Hypixel»: проверка нового ключа, хранение, маска, срок ключа разработчика, .env после сохранения
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHypixelKey, mask, DEV_TTL, createAutoPoll } from '../src/hypixel-key.js';

const OLD = '11111111-2222-3333-4444-555555555555';
const NEW = 'abcdef01-2222-3333-4444-0123456789ab';
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-hk-')), 'hypixel-key.json');
const T0 = Date.parse('2026-11-29T04:00:00Z');

function make(o = {}) {
  const config = { apiKey: o.envKey ?? OLD };
  const env = { HYPIXEL_API_KEY: o.envKey ?? OLD };
  const changes = [];
  let now = o.now ?? T0;
  const k = createHypixelKey({
    file: o.file ?? tmp(), config, env, clock: () => now,
    check: o.check || (async () => ({ ok: true, status: 200, limit: 300 })),
    since: () => o.since ?? T0 - 30 * 3600_000, limit: () => o.limit ?? null,
    onChange: (key, r) => changes.push([key, r.status]),
  });
  return { k, config, env, changes, set: t => { now = t; } };
}

test('маска: видны только первые и последние 4 знака', () => {
  assert.equal(mask(NEW), 'abcd••••-••••-••••-••••-••••••••89ab');
  assert.ok(!mask(NEW).includes('2222'));
});

test('ключ из .env: источник env, срок — от первого появления на сайте, предупреждение за сутки', () => {
  const t = make({ limit: 300 });
  const i = t.k.info();
  assert.equal(i.source, 'env');
  assert.equal(i.type, 'dev');
  assert.equal(i.expiresAt, T0 - 30 * 3600_000 + DEV_TTL);
  assert.equal(i.expiring, true);
  assert.equal(i.expired, false);
  assert.ok(!JSON.stringify(i).includes(OLD), 'сам ключ наружу не уходит');
  assert.equal(make({ limit: 1200 }).k.info().expiresAt, null, 'у ключа приложения срока нет');
});

test('save: неверный вид и отказ Hypixel — ошибка, ключ не меняется', async () => {
  const t = make({ check: async () => ({ ok: false, status: 403, cause: 'Invalid API key' }) });
  assert.match((await t.k.save('abc')).error, /не похоже/);
  assert.match((await t.k.save(OLD)).error, /уже стоит/);
  const r = await t.k.save(NEW);
  assert.equal(r.ok, false);
  assert.match(r.error, /не принял/);
  assert.equal(t.config.apiKey, OLD);
  assert.equal(t.changes.length, 0);
});

test('save: рабочий ключ ставится сразу, пишется в файл с правами 600 и переживает перезапуск', async () => {
  const file = tmp();
  const t = make({ file });
  const r = await t.k.save(`  ${NEW}\n`);
  assert.equal(r.ok, true);
  assert.equal(t.config.apiKey, NEW);
  assert.equal(t.env.HYPIXEL_API_KEY, NEW);
  assert.deepEqual(t.changes, [[NEW, 200]]);
  assert.equal(r.info.source, 'page');
  assert.equal(r.info.since, T0);
  assert.equal(r.info.expiresAt, T0 + DEV_TTL);
  assert.equal(r.info.expiring, false);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const again = make({ file });
  assert.equal(again.config.apiKey, NEW, 'после перезапуска берётся ключ со страницы');
  assert.equal(again.k.info().source, 'page');
});

test('после сохранения владелец вписал в .env другой ключ — побеждает .env', async () => {
  const file = tmp();
  await make({ file }).k.save(NEW);
  const other = '99999999-2222-3333-4444-555555555555';
  const t = make({ file, envKey: other });
  assert.equal(t.config.apiKey, other);
  assert.equal(t.k.info().source, 'env');
});

test('автоопрос профилей: по умолчанию выключен, переключатель сохраняется и переживает перезапуск', () => {
  const file = tmp().replace('hypixel-key.json', 'hypixel-poll.json');
  const seen = [];
  const a = createAutoPoll({ file, apply: on => seen.push(on), clock: () => T0 });
  assert.deepEqual(a.info(), { on: false, at: null });
  assert.deepEqual(seen, [false], 'при запуске в core уходит «выключен»');
  assert.deepEqual(a.set(true), { ok: true, info: { on: true, at: T0 } });
  assert.deepEqual(seen, [false, true]);
  const b = createAutoPoll({ file, apply: on => seen.push(on) }); // «после перезапуска»
  assert.equal(b.info().on, true);
  assert.equal(seen.at(-1), true);
  fs.writeFileSync(file, '{битый');
  assert.equal(createAutoPoll({ file }).info().on, false, 'битый файл — выключен');
});
