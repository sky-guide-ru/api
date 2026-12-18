// Свой поставщик ИИ (API как у OpenAI) для пересказов «Новостей Hypixel»: хранение, маска ключа, перевод запроса и ответа.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { draftRequest, writeDraft } from '@sky-guide/core/hypixel-news/index.js';
import { createAiProvider, cleanUrl, toChatRequest, fromChatResponse } from '../src/ai-provider.js';

const post = { id: '2026-12-04-77', date: '2026-12-04', srcTitle: 'SkyBlock v0.28', text: 'Cretan Urn now gives +30.', post: 77 };
const body = (title, top) => ({ title, lead: 'Вступление.', top, sections: [] });
const answer = { skyblock: true, stage: 'live', ru: body('Cretan Urn', ['Cretan Urn: +30.']), en: body('Cretan Urn', ['Cretan Urn: +30.']) };

test('адрес: только https, без хвоста /chat/completions', () => {
  assert.equal(cleanUrl('https://ai.example.com/v1/chat/completions/'), 'https://ai.example.com/v1');
  assert.equal(cleanUrl('http://localhost:8080/v1'), 'http://localhost:8080/v1');
  assert.throws(() => cleanUrl('http://ai.example.com/v1'), /https/);
  assert.throws(() => cleanUrl('не ссылка'), /ссылку/);
});

test('запрос пересказа переводится в chat/completions со схемой ответа', () => {
  const req = toChatRequest(draftRequest(post, { pages: [{ path: 'guides/taming', title: 'гайд Taming' }] }), 'gpt-x');
  assert.equal(req.model, 'gpt-x');
  assert.equal(req.messages[0].role, 'system');
  assert.match(req.messages[0].content, /guides\/taming/);
  assert.equal(req.messages[1].role, 'user');
  assert.match(req.messages[1].content, /Cretan Urn/);
  assert.equal(req.response_format.type, 'json_schema');
  assert.ok(req.response_format.json_schema.schema.properties.ru);
  // поставщик отвечал 400 «strict должно быть true»: схема пересказа и так строгая (все поля required, без лишних)
  assert.equal(req.response_format.json_schema.strict, true);
  assert.equal(req.max_completion_tokens, 8000);
});

test('ответ: обрезка и отказ видны parseDraft', () => {
  assert.equal(fromChatResponse({ choices: [{ finish_reason: 'length', message: { content: '{' } }] }).stop_reason, 'max_tokens');
  assert.equal(fromChatResponse({ choices: [{ message: { refusal: 'нет', content: null } }] }).stop_reason, 'refusal');
});

test('ключ хранится в файле 600, наружу только маска; черновик пишется через поставщика', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aip-'));
  const file = path.join(dir, 'ai-provider.json');
  const seen = [];
  const fetch = async (url, init) => {
    seen.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ model: 'gpt-x-2026', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200 });
  };
  const p = createAiProvider({ file, fetch });
  assert.equal(p.client(), null);
  assert.throws(() => p.save({ url: 'https://ai.example.com/v1', model: 'gpt-x' }), /ключ/);
  const info = p.save({ url: 'https://ai.example.com/v1/', model: 'gpt-x', key: 'sk-star-1234567890abcdef' });
  assert.equal(info.key, 'sk-star-••••cdef');
  assert.ok(!JSON.stringify(info).includes('1234567890'));
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // смена модели без ключа — ключ прежний
  createAiProvider({ file, fetch }).save({ url: 'https://ai.example.com/v1', model: 'gpt-y' });
  const again = createAiProvider({ file, fetch });
  assert.equal(again.info().model, 'gpt-y');
  const d = await writeDraft(again.client(), post, { pages: [] });
  assert.equal(seen[0].url, 'https://ai.example.com/v1/chat/completions');
  assert.equal(seen[0].auth, 'Bearer sk-star-1234567890abcdef');
  assert.equal(seen[0].body.model, 'gpt-y');
  assert.equal(d.ru.title, 'Cretan Urn');
  assert.deepEqual(d.usage, { in: 10, out: 5 });
  assert.equal(d.model, 'gpt-x-2026');
  again.clear();
  assert.ok(!fs.existsSync(file));
});

test('ошибка поставщика — понятный текст с кодом', async () => {
  const fetch = async () => new Response(JSON.stringify({ error: { message: 'insufficient balance' } }), { status: 402 });
  const p = createAiProvider({ fetch });
  p.save({ url: 'https://ai.example.com/v1', model: 'gpt-x', key: 'k-1' });
  await assert.rejects(writeDraft(p.client(), post, { pages: [] }), /402 insufficient balance/);
});

test('проверка связи: список моделей без траты баланса', async () => {
  const { checkProvider } = await import('../src/ai-provider.js');
  const cfg = { url: 'https://ai.example.com/v1', model: 'gpt-x', key: 'k' };
  const reply = (status, j) => async (url, init) => { assert.equal(url, 'https://ai.example.com/v1/models'); assert.equal(init.method, undefined); return new Response(JSON.stringify(j), { status }); };
  assert.equal((await checkProvider(cfg, { fetch: reply(200, { data: [{ id: 'gpt-x' }, { id: 'gpt-y' }] }) })).state, 'ok');
  const miss = await checkProvider({ ...cfg, model: 'gpt-z' }, { fetch: reply(200, { data: [{ id: 'gpt-x' }, { id: 'claude-1' }] }) });
  assert.equal(miss.state, 'no-model');
  assert.deepEqual(miss.like, ['gpt-x']);
  assert.equal((await checkProvider(cfg, { fetch: reply(401, { error: { message: 'invalid key' } }) })).state, 'bad-key');
  assert.equal((await checkProvider(cfg, { fetch: reply(200, { hello: 1 }) })).state, 'down');
  const down = await checkProvider(cfg, { fetch: async () => { throw Object.assign(new Error('x'), { cause: { code: 'ENOTFOUND' } }); } });
  assert.equal(down.state, 'down');
  assert.equal(down.error, 'ENOTFOUND');
});

test('последний настоящий запрос виден на странице владельца', async () => {
  let fail = true;
  const fetch = async () => (fail ? new Response('{"error":{"message":"no balance"}}', { status: 402 })
    : new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }), { status: 200 }));
  const p = createAiProvider({ fetch });
  p.save({ url: 'https://ai.example.com/v1', model: 'gpt-x', key: 'k-1' });
  await assert.rejects(writeDraft(p.client(), post, { pages: [] }));
  assert.equal(p.info().lastCall.ok, false);
  assert.match(p.info().lastCall.error, /402/);
  fail = false;
  await writeDraft(p.client(), post, { pages: [] });
  assert.equal(p.info().lastCall.ok, true);
});

test('версия API при проверке списка моделей нужна только официальному Anthropic', async () => {
  const { checkProvider } = await import('../src/ai-provider.js');
  const model = 'claude-sonnet-5-5';
  for (const host of ['api.anthropic.com', 'api.anthropic.com.example.org']) {
    let headers;
    const fetch = async (url, init) => {
      headers = init.headers;
      return Response.json({ data: [{ id: model }] });
    };
    const result = await checkProvider({ url: `https://${host}/v1`, model, key: 'test' }, { fetch });
    assert.equal(result.state, 'ok');
    assert.equal(headers.authorization, 'Bearer test');
    assert.equal(headers['anthropic-version'], host === 'api.anthropic.com' ? '2023-06-01' : undefined);
  }
});
