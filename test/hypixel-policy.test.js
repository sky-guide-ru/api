// Правила Hypixel (developer.hypixel.net/policies): данные игрока — только по действию человека, без автоопроса,
// кэш, а не архив игроков. Сторож от возврата старого поведения в api (логика и её тесты — core players.js, state.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = f => fs.readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
const index = src('index.js');

test('автоопроса профилей нет: ни переключателя, ни его адресов', () => {
  assert.doesNotMatch(index, /setAutoPoll|autoPollOn|createAutoPoll|autoRefresh:|ownerFirstLoad/);
  assert.doesNotMatch(src('hypixel-key.js'), /hypixel-poll|createAutoPoll/);
});

test('сравнение спрашивает Hypixel только при открытии (X-SB-Open), перечитывание по таймеру — кэш', () => {
  const route = index.slice(index.indexOf("app.get('/api/compare'"), index.indexOf("res.json({ players: out"));
  assert.match(route, /X-SB-Open/);
  assert.match(route, /players\.get\(want, \{ open \}\)/);
});

test('бот, анкета и коннектор берут профиль как открытие человеком; чужие ответы на диске — до суток', () => {
  assert.match(index, /const playerView = want => .*players\.get\(want, \{ open: true \}\)/);
  assert.match(index, /createDiskCache\(\{ dir: path\.join\(config\.dataDir, 'hypixel-cache'\), expire: \{ prefix: 'p_', ms: DISK_TTL_MS \} \}\)/);
});

test('ИИ-советчик не отправляет чужой профиль сам: совет по нему только кнопкой', () => {
  const attach = src('live-advisor/integration/attach.js');
  const state = attach.slice(attach.indexOf("r.get('/state'"), attach.indexOf("r.post('/ask'"));
  assert.doesNotMatch(state, /ensureViewAdvice|refreshViewAdvice/);
  assert.match(attach, /r\.post\('\/refresh'[\s\S]*refreshViewAdvice/);
});
