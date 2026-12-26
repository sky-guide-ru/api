import { mountAccountLogin } from '../src/account-login.js';
import { createAuth } from '../src/auth.js';
// /v1: каждая ручка есть в openapi.yaml и наоборот, ответы на фикстурах проходят проверку по схемам описания,
// данные игроков — только по ключу, лимиты, ошибки в одном виде.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import YAML from 'yaml';
import Ajv2020 from 'ajv/dist/2020.js';
import { createV1 } from '../src/v1/index.js';
import { missingAccessories, accessoriesView, networthView } from '../src/v1/players.js';

const SPEC_FILE = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'openapi.yaml');
const spec = YAML.parse(fs.readFileSync(SPEC_FILE, 'utf8'));
// Внутренние ключи коннектора Claude владельца (как MCP_KEYS в src/index.js): других ключей у /v1 нет
const PLAYER_KEY = 'sgi_player', OPEN_KEY = 'sgi_open', SLOW_KEY = 'sgi_slow';
const fakeKeys = () => {
  const keys = { [PLAYER_KEY]: { id: 'mcp-players', name: 'Claude', perMin: 50, players: true }, [OPEN_KEY]: { id: 'mcp-open', name: 'Claude', perMin: 1000, players: false }, [SLOW_KEY]: { id: 'slow', name: 'Медленный', perMin: 2, players: false } };
  return { check: raw => (keys[raw] ? { ok: true, key: keys[raw] } : { ok: false, code: 'BAD_KEY' }) };
};
const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
ajv.addSchema({ $id: 'spec', components: spec.components });

// ---------- Фикстуры ----------
const ITEM = { id: 'HYPERION', name: 'Hyperion', rarity: 'LEGENDARY', rarityRu: 'Legendary', type: 'SWORD', lore: ['§7Damage: §c+260'], loreRu: ['§7Урон: §c+260'],
  recipe: { A1: 'NECRON_BLADE:1' }, recipes: null, names: { NECRON_BLADE: "Necron's Blade" }, prices: { bin: { price: 1e9 } }, npc: null, priceId: 'HYPERION',
  usedIn: [{ id: 'X', name: 'X' }], props: null, obtainment: null, ru: { descriptionRu: 'Меч' } };
const BZ = { id: 'ENCHANTED_DIAMOND', name: 'Enchanted Diamond', nameEn: 'Enchanted Diamond', buy: 1200, sell: 1100, spread: 100, buyVol: 1, sellVol: 2, buyWeek: 1e5, sellWeek: 1e5, buyOrders: 3, sellOrders: 4, d1: { buy: 1.5, sell: null }, cat: 'mining' };
const AH = { id: 'HYPERION', name: 'Hyperion', nameEn: 'Hyperion', price: 1e9, second: 1.1e9, count: 4, auction: null, sold24: 2, sold7: 9, median: 1.05e9, last: 1e9, lastAt: 1, cat: 'weapon', rarity: 'LEGENDARY', d1: null };
const MEMBER = { profileName: 'Apple', profileId: 'p1', uuid: 'u1', skills: {}, slayers: {}, dungeons: {} };
const VIEW = {
  player: { name: 'Steve', uuid: 'u1' }, member: MEMBER, updatedAt: 5, missingProfile: null,
  profiles: [{ id: 'p1', name: 'Apple', selected: true, mode: 'normal', members: 2 }],
  analysis: {
    roadmap: [{ id: 'acc-1', cat: 'Аксессуары', priority: 80, effort: 'минуты', title: 'Купи Talisman', why: 'AP', how: ['Bazaar'], items: ['X'], cost: 10 },
      { id: 'dng', cat: 'Dungeons', priority: 60, title: 'Пройди F5', why: 'XP', how: [] }, { id: 'zero', cat: 'x', priority: 0, title: 't', why: '', how: [] }],
    acc: {
      calculatedMp: 120, highestMp: 130, count: 20, notRecombCount: 3, recombGain: 9, recombPrice: 7e6, enrichPrice: 4e6,
      list: [{ id: 'SPEED_TALISMAN', name: 'Speed Talisman', rarity: 'COMMON', mp: 3, active: true, recomb: false, next: { id: 'SPEED_RING' }, canRecomb: true, value: 500 }],
      missing: [
        // линейка Speed: своя Talisman, апгрейды Ring и Artifact — в ответе один, с большим AP
        { id: 'SPEED_RING', name: 'Speed Ring', rarity: 'UNCOMMON', gain: 2, price: 1000, perMp: 500, upgradeFrom: 'Speed Talisman', family: ['SPEED_TALISMAN', 'SPEED_RING', 'SPEED_ARTIFACT'], tier: [2, 3], how: 'craft' },
        { id: 'SPEED_ARTIFACT', name: 'Speed Artifact', rarity: 'RARE', gain: 5, price: 50000, perMp: 10000, upgradeFrom: 'Speed Talisman', family: ['SPEED_TALISMAN', 'SPEED_RING', 'SPEED_ARTIFACT'], tier: [3, 3], how: 'craft' },
        { id: 'FEATHER_TALISMAN', name: 'Feather Talisman', rarity: 'COMMON', gain: 3, price: 300, perMp: 100, family: ['FEATHER_TALISMAN', 'FEATHER_RING'], tier: [1, 2], how: 'npc', req: 'Feather VI' },
        { id: 'FEATHER_RING', name: 'Feather Ring', rarity: 'UNCOMMON', gain: 5, price: 9000, perMp: 1800, family: ['FEATHER_TALISMAN', 'FEATHER_RING'], tier: [2, 2], how: 'craft' },
        { id: 'BAT_TALISMAN', name: 'Bat Talisman', rarity: 'RARE', gain: 8, price: 0, perMp: null, family: ['BAT_TALISMAN'], how: 'drop', locked: 'Catacombs 5', req: 'Bat V' },
      ],
      steps: [{ kind: 'buy', id: 'FEATHER_TALISMAN', name: 'Feather Talisman', rarity: 'COMMON', cost: 300, gain: 3 }, { kind: 'tier', id: 'SPEED_TALISMAN', target: 'SPEED_RING', name: 'Speed Ring', cost: 1000, gain: 2 }, { kind: 'enrich', id: 'X', name: 'X', cost: 4e6, gain: 0 },
        { kind: 'buy', id: 'ZOMBIE_RING', name: 'Zombie Ring', rarity: 'UNCOMMON', cost: 6e6, slot: 5e6, gain: 8, locked: 'Zombie Slayer 7' }],
      outside: [{ id: 'RIFT_PRISM', name: 'Rift Prism', rarity: 'RARE', gain: 8, where: 'Backpack 2', replaces: null, locked: null }],
    },
    gear: {
      networth: { total: 1e9 + 0.4, items: 8e8, pets: 1e8, sacks: 5e7, essence: 2e7, museum: 2e7, coins: 1e7 },
      topItems: [{ id: 'HYPERION', name: 'Hyperion', rarity: 'LEGENDARY', value: 8e8, where: 'Inventory' }],
      topPets: [{ id: 'ENDER_DRAGON;4', type: 'ENDER_DRAGON', tier: 'LEGENDARY', level: 100, heldItem: null, value: 1e8 }],
    },
  },
};
const WHERE = { FEATHER_TALISMAN: [{ kind: 'npc', textRu: 'Купить у NPC Farmer за 250 монет', cost: [{ id: 'SKYBLOCK_COIN', count: 250 }] }, { kind: 'drop', subkind: 'unknown', textRu: '?' }],
  BAT_TALISMAN: [{ kind: 'drop', textRu: 'Дроп с Bat в Spooky Festival', cost: [] }, { kind: 'trade', textRu: 'Обмен на 64 Bits', cost: [{ id: 'SKYBLOCK_BITS', count: 64 }] }] };

function makeDeps(over = {}) {
  const keys = fakeKeys();
  const calls = [];
  return {
    keys, calls, clientIp: req => req.headers['x-test-ip'] || '127.0.0.1', open: () => true, openPerMin: 1000,
    items: {
      card: async id => (id === 'HYPERION' ? ITEM : null),
      obtain: async id => (id === 'HYPERION' ? { id, name: 'Hyperion', wiki: { page: 'https://x', search: 'https://y' }, methods: [{ kind: 'craft', title: 'Скрафтить', total: null, steps: [] }] } : null),
      search: (q, limit) => [{ id: 'HYPERION', name: 'Hyperion', nameRu: 'Гиперион', rarity: 'LEGENDARY', type: 'Sword', category: 'Оружие', price: 1e9 }].slice(0, limit),
    },
    market: {
      bazaar: q => ({ total: 1, items: [BZ], facets: { cat: { mining: 1 } }, q }),
      auctions: q => ({ total: 1, items: q.ids ? [{ ...AH, variants: [{ id: 'HYPERION@5', label: '5✪', price: 2e9, count: 1, sold24: 0, median: 0 }] }] : [AH] }),
      candles: async id => (id === 'HYPERION' ? { id, market: 'ah', name: 'Hyperion', tf: '1h', candles: [[1, 1, 2, 0.5, 1.5, 3]], hasMore: false, live: null, variants: [], keep: { '1h': 1 } } : null),
      flips: (kind, q) => { calls.push(['flips', kind, q]); return [{ id: 'A', name: 'A', profit: 5 }]; },
    },
    lexicon: () => ({ v: 1, ready: true, phrases: { Hyperion: 'i:HYPERION' } }),
    news: () => ({ latest: 'n1', entries: [{ id: 'n1', date: '2026-11-26', kind: 'new', kindRu: 'Новое', title: 'T', items: ['a'] }] }),
    status: () => ({ ok: true, load: 'low', why: 'всё спокойно', at: 1, hypixel: { limitedUntil: null, daily: false, keyBroken: false }, prices: { bazaarAt: 1, auctionsAt: null } }),
    version: () => ({ build: 'dev', core: '0.1.0' }),
    players: {
      view: async want => {
        calls.push(['view', want]);
        if (want.player === 'Nobody') { const e = new Error('Игрок не найден'); e.code = 'NOT_FOUND'; throw e; }
        if (want.player === 'Limited') { const e = new Error('Hypixel просит подождать'); e.code = 'RATE'; throw e; }
        if (want.player === 'Loading') return { ...VIEW, member: null };
        if (want.player === 'Broken') return { ...VIEW, member: null, error: 'fetch failed' };
        return { ...VIEW, missingProfile: want.profile && want.profile !== 'Apple' ? want.profile : null };
      },
      hidden: name => name.toLowerCase() === 'secret',
    },
    summary: v => ({ player: v.player, profile: v.member.profileName, profileId: 'p1', gameMode: null, coop: 2, updatedAt: 5, sbLevel: 100, networth: { total: 5 }, purse: 1, bank: null, skillAverage: 30,
      skills: { farming: { name: 'Farming', level: 50, maxLevel: 60, progress: 0.5, xp: 1 } }, slayers: {}, dungeons: { level: 30 }, next: [{ id: 'acc-1', title: 't', cat: 'c' }] }),
    plan: v => ({ player: v.player, profile: 'Apple', updatedAt: 5, steps: v.analysis.roadmap.filter(s => s.priority > 0).map(s => ({ effort: null, items: [], cost: null, payoff: null, needsSaving: false, link: null, ...s })) }),
    route: (v, q) => ({ player: v.player, profile: 'Apple', updatedAt: 5, focus: q.focus, style: q.style, directions: [{ id: 'combat' }], now: [] }),
    sessionsError: s => (s.includes(':0:') ? 'sessions — плохо' : null),
    money: (v, q = {}) => { calls.push(['money', q.dianaBurrows ?? null, q.sessions ?? null]); return { player: v.player, profile: 'Apple', updatedAt: 5, plan: null, methods: [{ id: 'm', title: 'Farming' }] }; },
    accessories: (v, q) => accessoriesView(v, q),
    missing: (v, q) => missingAccessories(v, q, { whereToGet: id => WHERE[id] || [], priceOf: () => 0 }),
    networth: (v, q) => networthView(v, q),
    auctions: async v => {
      if (v.player.name === 'Limited') { const e = new Error('Hypixel просит подождать'); e.code = 'RATE'; throw e; }
      return { player: v.player, profile: 'Apple', at: 5, scanAt: 4, error: null, errorCode: null, bazaar: false,
        listings: [{ id: 'a1', name: 'Hyperion', tier: 'LEGENDARY', key: 'HYPERION', count: 1, bin: true, status: 'sold', start: 1, end: 2, price: 9e8, bids: 1, coins: 9e8 },
          { id: 'a2', name: 'Juju Shortbow', tier: 'EPIC', key: 'JUJU_SHORTBOW', count: 1, bin: true, status: 'active', start: 1, end: 9, price: 2e6, bids: 0, undercut: 1e5, lowest: 1.9e6 }],
        bids: [{ id: 'b1', name: 'Terminator', tier: 'LEGENDARY', end: 9, mine: 1, top: 2, bids: 2, status: 'outbid' }],
        summary: { coins: 9e8, sold: 1, expired: 0, active: 1, undercut: 1, outbid: 1, bids: 1 } };
    },
    calendar: year => ({ year: year ? Number(year) : 400, mayor: { name: 'Diana' }, money: [] }),
    election: () => ({ now: 1, year: 528, open: true, opens: 0, closes: 2, termEnd: 2, mayor: { key: 'cole', name: 'Cole' }, candidates: [{ key: 'paul', name: 'Paul', votes: 10, pct: 100, chance: 1, chanceText: '>99%' }], timeline: [], nextFor: {}, odds: [], history: { elections: 0 } }),
    miningEvents: async () => ({ at: 5, source: 'Soopy', islands: [{ id: 'DWARVEN_MINES', name: 'Dwarven Mines', lobbies: 7, now: [{ id: 'DOUBLE_POWDER', name: '2x Powder', tip: 'Весь Powder ×2', hot: true, ends: 9, lobbies: 5, double: false }], soon: [{ id: 'RAFFLE', name: 'Raffle', from: 12, lobbies: 3 }] }], fiesta: { updatedAt: 1, now: null, election: { open: true, opens: 1, closes: 2, year: 5, leader: { name: 'Paul', pct: 60 }, cole: { pct: 40, place: 2, fiesta: true, ministerFiesta: true } }, next: { from: 2, to: 3 } } }),
    leaderboard: q => { calls.push(['leaderboard', q]); return { board: q.board, rows: [{ rank: 1, name: 'Steve', value: 1e9 }], mode: q.mode, tracked: 1, boards: [{ id: 'networth', label: 'Networth' }] }; },
    greenhouse: () => ({ size: 10, startCells: 10, mutations: [{ id: 'CHOCONUT', name: 'Choconut', rarity: 'COMMON', inputs: [{ id: 'INK_SACK:3', name: 'Cocoa Beans', cells: 2, plants: 2 }], surface: 'Farmland', size: 1, stages: 4, chance: 25, spreads: 8, tier: 1, best: null }], plants: [{ id: 'INK_SACK:3', name: 'Cocoa Beans' }], vine: { id: 'ETHEREAL_VINE', price: 20000 }, prices: { CHOCONUT: 1200.5 } }),
    guides: { list: () => ({ groups: [{ id: 'combat', title: 'Combat' }], guest: true, guides: [{ id: 'dungeons', title: 'Dungeons' }] }), get: id => (id === 'dungeons' ? { id, title: 'Dungeons', sections: [] } : null) },
    quotes: ids => Object.fromEntries(ids.map(id => [id, id === 'NOPE' ? null : { buy: 10, sell: 9 }])),
    trend: id => (id === 'HYPERION' ? { id, market: 'Auction House', now: 1e9, d1: 1.5, d7: null, label: 'растёт' } : { id, market: null, now: 0, d1: null, d7: null, label: 'нет данных' }),
    movers: period => ({ up: [{ id: 'A', pct: 10, period }], down: [] }),
    crops: q => { calls.push(['crops', q]); return [{ id: 'WHEAT', perHour: 1e6 }]; },
    image: async id => (id === 'HYPERION' ? Buffer.from([0x89, 0x50, 0x4e, 0x47]) : null),
    section: (name, v, q) => (name === 'bank' ? null : { section: name, q, player: v.player.name, ...(name === 'guides' ? { groups: [], guides: [] } : {}) }),
    guide: (id, v) => (id === 'dungeons' ? { id, title: 'Dungeons', progress: 0.5, player: v.player.name } : null),
    history: (v, days) => ({ points: [{ t: 1, nw: 5 }], since: 1, tracked: true, days }),
    upgrades: (v, id) => (id === 'HYPERION' ? [{ uuid: 'u-1', where: 'Inventory', name: 'Heroic Hyperion ✪✪✪✪✪', rarity: 'MYTHIC', value: 9e8, recomb: true, market: null, family: null, plan: { kind: 'weapon', steps: [] } }] : []),
    ...over,
  };
}

async function withV1(over, fn) {
  const d = makeDeps(over);
  const app = express();
  app.use('/v1', createV1(d));
  const srv = app.listen(0);
  await new Promise(r => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try { await fn(base, d); } finally { srv.close(); }
}

// Схема ответа из описания: путь шаблона /v1/items/{id} + код
function responseSchema(tpl, status) {
  const r = spec.paths[tpl].get.responses[String(status)];
  assert.ok(r, `в описании нет ответа ${status} для ${tpl}`);
  const resp = r.$ref ? spec.components.responses[r.$ref.split('/').pop()] : r;
  return resp.content['application/json'].schema;
}
function checkSchema(tpl, status, body) {
  const schema = JSON.parse(JSON.stringify(responseSchema(tpl, status)).replace(/"#\/components/g, '"spec#/components'));
  const ok = ajv.validate(schema, body);
  assert.ok(ok, `${tpl} ${status}: ${ajv.errorsText(ajv.errors)}\n${JSON.stringify(body).slice(0, 500)}`);
}
async function get(base, url, tpl, { headers = {}, status = 200 } = {}) {
  const r = await fetch(base + url, { headers });
  const body = await r.json();
  assert.equal(r.status, status, `${url}: ${JSON.stringify(body)}`);
  checkSchema(tpl, status, body);
  return { r, body };
}

// ---------- Описание ↔ код ----------
test('каждая ручка /v1 есть в openapi.yaml и наоборот', () => {
  const router = createV1(makeDeps());
  const browser = express();
  mountAccountLogin(browser, { auth: createAuth({ AUTH_LOCAL: '0' }), resolveUuid: async () => null, getPlayer: async () => null });
  const accountRoutes = browser.router.stack.filter(l => l.route);
  const accountPaths = [...new Set(accountRoutes.map(l => l.route.path))];
  const inCode = router.stack.filter(l => l.route).map(l => `/v1${l.route.path}`.replace(/:(\w+)/g, '{$1}')).concat(accountPaths).sort();
  const inSpec = Object.keys(spec.paths).filter(p => p.startsWith('/v1/')).sort();
  assert.deepEqual(inCode, inSpec);
  for (const p of inSpec) {
    if (p.startsWith('/v1/account/')) {
      const methods = accountRoutes.filter(l => l.route.path === p).flatMap(l => Object.keys(l.route.methods)).sort();
      assert.deepEqual(Object.keys(spec.paths[p]).sort(), methods);
      for (const op of Object.values(spec.paths[p])) assert.ok(op.operationId && op.summary && op.responses);
      continue;
    }
    assert.deepEqual(Object.keys(spec.paths[p]), ['get'], `${p}: в /v1 только GET`);
    const op = spec.paths[p].get;
    assert.ok(op.operationId && op.summary, `${p}: нужны operationId и summary`);
    assert.ok(op.responses['200'] && op.responses['429'], `${p}: нужны ответы 200 и 429`);
    // Данные игроков — только по ключу: в описании это security, в коде — 401 без ключа (проверка ниже)
    assert.equal(!!op.security, p.startsWith('/v1/players/') || p === '/v1/compare', `${p}: ключ нужен ровно для ручек игроков`);
  }
  const ids = inSpec.flatMap(p => Object.values(spec.paths[p]).map(op => op.operationId));
  assert.equal(new Set(ids).size, ids.length, 'operationId повторяется');
});

test('описание — правильный OpenAPI 3.1, все $ref находятся', () => {
  assert.equal(spec.openapi, '3.1.0');
  const refs = JSON.stringify(spec).match(/"#\/components\/[^"]+"/g) || [];
  for (const ref of new Set(refs)) {
    const parts = JSON.parse(ref).slice(2).split('/');
    assert.ok(parts.reduce((o, k) => o?.[k], spec), `нет ${ref}`);
  }
  for (const name of Object.keys(spec.components.schemas)) ajv.getSchema(`spec#/components/schemas/${name}`); // компилируется
});

// ---------- Открытые ручки ----------
test('открытые ручки отвечают без ключа по схемам описания', () => withV1({}, async (base, d) => {
  await get(base, '/v1/version', '/v1/version');
  await get(base, '/v1/status', '/v1/status');
  const { r } = await get(base, '/v1/items/HYPERION', '/v1/items/{id}');
  assert.equal(r.headers.get('access-control-allow-origin'), null, 'без CORS');
  assert.equal(r.headers.get('x-ratelimit-limit'), '1000');
  await get(base, '/v1/items/NOPE', '/v1/items/{id}', { status: 404 });
  await get(base, '/v1/items/bad%20id', '/v1/items/{id}', { status: 400 });
  await get(base, '/v1/items/HYPERION/obtain', '/v1/items/{id}/obtain');
  await get(base, '/v1/items/NOPE/obtain', '/v1/items/{id}/obtain', { status: 404 });
  await get(base, `/v1/search?q=${encodeURIComponent('гиперион')}&limit=5`, '/v1/search');
  await get(base, '/v1/search?q=h', '/v1/search', { status: 400 });
  await get(base, '/v1/bazaar?q=diamond&limit=1', '/v1/bazaar');
  await get(base, '/v1/auctions?ids=HYPERION', '/v1/auctions');
  await get(base, '/v1/auctions', '/v1/auctions');
  await get(base, '/v1/market/candles/HYPERION?market=ah&tf=1h', '/v1/market/candles/{id}');
  await get(base, '/v1/market/candles/NOPE', '/v1/market/candles/{id}', { status: 404 });
  for (const kind of ['bazaar', 'craft', 'forge', 'npc']) await get(base, `/v1/flips/${kind}?limit=3`, '/v1/flips/{kind}');
  // снайп аукциона убран 20.12.2026 — такого вида флипов нет
  await get(base, '/v1/flips/snipes', '/v1/flips/{kind}', { status: 404 });
  await get(base, '/v1/flips/nope', '/v1/flips/{kind}', { status: 404 });
  assert.deepEqual(d.calls.find(c => c[0] === 'flips')[2], { limit: 3, max: Infinity });
  await get(base, '/v1/refs/lexicon', '/v1/refs/lexicon');
  await get(base, '/v1/news', '/v1/news');
}));

test('параметры списка обрезаются до разумных', () => withV1({}, async base => {
  const r = await fetch(`${base}/v1/bazaar?limit=99999&offset=-5&ids=A,B`).then(r => r.json());
  assert.deepEqual({ limit: r.q.limit, offset: r.q.offset, ids: r.q.ids }, { limit: 200, offset: 0, ids: ['A', 'B'] });
}));

test('без CORS (чужие сайты не читают /v1), только GET и ошибки в одном виде', () => withV1({}, async base => {
  const pre = await fetch(`${base}/v1/items/HYPERION`, { method: 'OPTIONS' });
  assert.equal(pre.status, 405);
  assert.equal(pre.headers.get('access-control-allow-origin'), null);
  const ok = await fetch(`${base}/v1/items/HYPERION`, { headers: { Origin: 'https://example.com' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), null, 'никаких Access-Control-Allow-Origin');
  assert.equal(ok.headers.get('x-attribution'), null, 'нет условий для сторонних разработчиков');
  assert.equal(ok.headers.get('link'), null);
  const post = await fetch(`${base}/v1/items/HYPERION`, { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal((await post.json()).code, 'METHOD');
  const nf = await fetch(`${base}/v1/nope`);
  assert.equal(nf.status, 404);
  assert.deepEqual(Object.keys(await nf.json()).sort(), ['code', 'error']);
}));

test('без открытого просмотра (PUBLIC_VIEW=0) открытые ручки тоже требуют ключ', () => withV1({ open: () => false }, async (base, d) => {
  const r = await fetch(`${base}/v1/items/HYPERION`);
  assert.equal(r.status, 401);
  assert.equal((await fetch(`${base}/v1/items/HYPERION`, { headers: { 'X-API-Key': PLAYER_KEY } })).status, 200);
}));

// ---------- Игроки и ключи ----------
test('данные игроков — только внутреннему ключу коннектора; неверный ключ — 403', () => withV1({}, async (base, d) => {
  await get(base, '/v1/players/Steve/profiles', '/v1/players/{name}/profiles', { status: 401 });
  await get(base, '/v1/players/Steve/profiles/selected/summary', '/v1/players/{name}/profiles/{profile}/summary', { status: 401 });
  assert.equal(d.calls.filter(c => c[0] === 'view').length, 0, 'без ключа профиль не запрашивается');
  const bad = await fetch(`${base}/v1/players/Steve/profiles`, { headers: { 'X-API-Key': 'sg_AAAAAAAAAA_' + 'x'.repeat(32) } });
  assert.equal(bad.status, 403);
  assert.equal((await bad.json()).code, 'BAD_KEY');
  // неверный ключ на открытой ручке — тоже 403: ошибку в настройках клиента видно сразу
  assert.equal((await fetch(`${base}/v1/version`, { headers: { 'X-API-Key': 'oops' } })).status, 403);

  const h = { 'X-API-Key': PLAYER_KEY };
  const { r } = await get(base, '/v1/players/Steve/profiles', '/v1/players/{name}/profiles', { headers: h });
  assert.equal(r.headers.get('x-ratelimit-limit'), '50');
  assert.equal(r.headers.get('x-ratelimit-remaining'), '49');
  await get(base, '/v1/players/Steve/profiles/selected/summary', '/v1/players/{name}/profiles/{profile}/summary', { headers: h });
  assert.deepEqual(d.calls.at(-1), ['view', { player: 'Steve', profile: '' }], 'selected — профиль, где игрок играет');
  const plan = await get(base, '/v1/players/Steve/profiles/Apple/plan', '/v1/players/{name}/profiles/{profile}/plan', { headers: h });
  assert.deepEqual(plan.body.steps.map(s => s.id), ['acc-1', 'dng'], 'шаги с нулевой важностью не отдаются');
  const one = await get(base, '/v1/players/Steve/profiles/Apple/plan?cat=dungeons&limit=5', '/v1/players/{name}/profiles/{profile}/plan', { headers: h });
  assert.deepEqual(one.body.steps.map(s => s.id), ['dng'], 'фильтр по разделу');
  assert.equal((await get(base, '/v1/players/Steve/profiles/Apple/plan?limit=1', '/v1/players/{name}/profiles/{profile}/plan', { headers: h })).body.steps.length, 1);
  const route = await get(base, '/v1/players/Steve/profiles/Apple/route?focus=combat&style=farm', '/v1/players/{name}/profiles/{profile}/route', { headers: h });
  assert.equal(route.body.focus, 'combat'); assert.equal(route.body.style, 'farm'); assert.ok(Array.isArray(route.body.directions));
  assert.equal((await get(base, '/v1/players/Steve/profiles/Apple/route?style=x', '/v1/players/{name}/profiles/{profile}/route', { headers: h, status: 400 })).body.code, 'BAD_QUERY');
  await get(base, '/v1/players/Steve/profiles/Apple/money', '/v1/players/{name}/profiles/{profile}/money', { headers: h });
  await get(base, '/v1/players/Steve/profiles/Apple/money?dianaBurrows=60', '/v1/players/{name}/profiles/{profile}/money', { headers: h });
  assert.deepEqual(d.calls.at(-1), ['money', '60', null], 'своё число нор доходит до расчёта');
  assert.equal((await get(base, '/v1/players/Steve/profiles/Apple/money?dianaBurrows=900', '/v1/players/{name}/profiles/{profile}/money', { headers: h, status: 400 })).body.code, 'BAD_QUERY');
  await get(base, '/v1/players/Steve/profiles/Apple/money?sessions=gemstones:90:30000000,diana:45:-2000', '/v1/players/{name}/profiles/{profile}/money', { headers: h });
  assert.deepEqual(d.calls.at(-1), ['money', null, 'gemstones:90:30000000,diana:45:-2000']);
  assert.equal((await get(base, '/v1/players/Steve/profiles/Apple/money?sessions=gemstones:0:5', '/v1/players/{name}/profiles/{profile}/money', { headers: h, status: 400 })).body.code, 'BAD_QUERY');
  assert.equal((await get(base, '/v1/players/Steve/profiles/Apple/money?sessions=Bad:x', '/v1/players/{name}/profiles/{profile}/money', { headers: h, status: 400 })).body.code, 'BAD_QUERY');

  // ошибки игрока
  const nop = await get(base, '/v1/players/Steve/profiles/Banana/summary', '/v1/players/{name}/profiles/{profile}/summary', { headers: h, status: 404 });
  assert.equal(nop.body.code, 'NO_PROFILE');
  assert.deepEqual(nop.body.profiles, ['Apple']);
  assert.equal((await get(base, '/v1/players/Secret/profiles', '/v1/players/{name}/profiles', { headers: h, status: 404 })).body.code, 'HIDDEN');
  assert.equal((await get(base, '/v1/players/Nobody/profiles', '/v1/players/{name}/profiles', { headers: h, status: 404 })).body.code, 'NOT_FOUND');
  assert.equal((await get(base, '/v1/players/bad-nick!/profiles', '/v1/players/{name}/profiles', { headers: h, status: 400 })).body.code, 'BAD_NAME');
  assert.equal((await get(base, '/v1/players/Limited/profiles/selected/plan', '/v1/players/{name}/profiles/{profile}/plan', { headers: h, status: 503 })).body.code, 'HYPIXEL_LIMIT');
  assert.equal((await get(base, '/v1/players/Loading/profiles/selected/plan', '/v1/players/{name}/profiles/{profile}/plan', { headers: h, status: 503 })).body.code, 'LOADING');
  const broken = await get(base, '/v1/players/Broken/profiles/selected/plan', '/v1/players/{name}/profiles/{profile}/plan', { headers: h, status: 503 });
  assert.equal(broken.body.code, 'HYPIXEL_UNAVAILABLE');
  assert.doesNotMatch(broken.body.error, /fetch/, 'внутренние ошибки наружу не идут');
}));

test('лимит ключа в минуту и лимит без ключа с одного адреса', () => withV1({ openPerMin: 3 }, async (base, d) => {
  for (let i = 0; i < 3; i++) assert.equal((await fetch(`${base}/v1/version`, { headers: { 'x-test-ip': '1.1.1.1' } })).status, 200);
  const r = await fetch(`${base}/v1/version`, { headers: { 'x-test-ip': '1.1.1.1' } });
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get('retry-after')) > 0);
  checkSchema('/v1/version', 429, await r.json());
  assert.equal((await fetch(`${base}/v1/version`, { headers: { 'x-test-ip': '2.2.2.2' } })).status, 200, 'у другого адреса свой лимит');
  // ключ: свой лимит, не зависит от адреса
  const h = { 'X-API-Key': SLOW_KEY, 'x-test-ip': '1.1.1.1' };
  assert.equal((await fetch(`${base}/v1/version`, { headers: h })).status, 200);
  assert.equal((await fetch(`${base}/v1/version`, { headers: h })).status, 200);
  assert.equal((await fetch(`${base}/v1/version`, { headers: h })).status, 429);
}));

// ---------- Готовые разборы для бота и мода ----------
test('недостающие аксессуары: по одному на линейку, цена, +AP и где взять', () => withV1({}, async (base, d) => {
  const T = '/v1/players/{name}/profiles/{profile}/accessories/missing';
  await get(base, '/v1/players/Steve/profiles/selected/accessories/missing', T, { status: 401 });
  const h = { 'X-API-Key': PLAYER_KEY };
  const { body } = await get(base, '/v1/players/Steve/profiles/selected/accessories/missing', T, { headers: h });
  assert.deepEqual(body.items.map(r => r.id), ['FEATHER_RING', 'SPEED_ARTIFACT', 'BAT_TALISMAN'], 'старшая версия линейки, дешевле за 1 AP первыми, без цены — в конце');
  assert.equal(body.all, 3);
  assert.deepEqual(body.total, { count: 3, mp: 18, price: 59000, unpriced: 1 });
  assert.equal(body.items[1].upgradeFrom, 'Speed Talisman');
  const bat = body.items.find(r => r.id === 'BAT_TALISMAN');
  assert.deepEqual(bat.where, [{ text: 'Дроп с Bat в Spooky Festival', coins: null }, { text: 'Обмен на 64 Bits', coins: null }], 'Bits — не монеты');
  assert.equal(bat.howText, 'дроп');
  assert.equal(bat.req, 'Catacombs 5; Bat V', 'требование самого аксессуара и его рецепта');
  assert.deepEqual([bat.at, bat.parts, bat.wait, bat.free], [null, null, null, null]);
  const row = more => missingAccessories({ analysis: { acc: { missing: [{ id: 'X', name: 'X', gain: 3, price: 5, how: 'trade', ...more }] } } }).items[0];
  assert.deepEqual([row({ at: 'npc', cond: 'Social 3' }).howText, row({ at: 'npc', cond: 'Social 3' }).req, row({ how: 'other', free: 'забери у Bramass Beastslayer' }).free], ['обмен у NPC', 'Social 3', 'забери у Bramass Beastslayer']);

  const cheap = await get(base, `${T.replace('{name}', 'Steve').replace('{profile}', 'Apple')}?sort=price&maxPrice=20000&upgrades=0`, T, { headers: h });
  assert.deepEqual(cheap.body.items.map(r => r.id), ['FEATHER_RING'], 'без апгрейдов своих и не дороже maxPrice');
  const byMp = await get(base, '/v1/players/Steve/profiles/Apple/accessories/missing?sort=mp&limit=1', T, { headers: h });
  assert.deepEqual(byMp.body.items.map(r => r.id), ['BAT_TALISMAN']);
  assert.equal((await get(base, '/v1/players/Steve/profiles/Apple/accessories/missing?sort=nope', T, { headers: h, status: 400 })).body.code, 'BAD_QUERY');
  assert.equal((await get(base, '/v1/players/Steve/profiles/Apple/accessories/missing?maxPrice=abc', T, { headers: h, status: 400 })).body.code, 'BAD_QUERY');
}));

test('аксессуары, networth и улучшения предмета по схемам описания', () => withV1({}, async (base, d) => {
  const h = { 'X-API-Key': PLAYER_KEY };
  const acc = await get(base, '/v1/players/Steve/profiles/Apple/accessories', '/v1/players/{name}/profiles/{profile}/accessories', { headers: h });
  assert.equal(acc.body.magicalPower, 120);
  assert.deepEqual(acc.body.steps.map(s => [s.kind, s.perMp]), [['buy', 100], ['tier', 500], ['enrich', null], ['buy', 750_000]]);
  assert.deepEqual(acc.body.steps.at(-1), { kind: 'buy', id: 'ZOMBIE_RING', target: null, name: 'Zombie Ring', rarity: 'UNCOMMON', mp: 8, cost: 6e6, slot: 5e6, perMp: 750_000, at: null, parts: null, wait: null, needs: 'Zombie Slayer 7' });
  // крафт или Forge дешевле готового — рецепт; NPC ушёл или условие покупки не видно в профиле — сказано, почему сейчас не купить
  const view = { analysis: { acc: { missing: [], steps: [{ kind: 'buy', id: 'EXPERIENCE_RING', cost: 61_000, gain: 5, at: 'craft', parts: '72× Enchanted Lapis Lazuli + Experience Talisman' }, { kind: 'buy', id: 'CAKE_BAG', cost: 250_000, gain: 5, at: 'npc', wait: 'только в New Year Celebration' },
    { kind: 'buy', id: 'SHADY_RING', cost: 500_000, gain: 5, at: 'npc', cond: '1 покупка на Dark Auction' }, { kind: 'buy', id: 'OLD', cost: 5, gain: 5, at: 'ah', noLots: true },
    { kind: 'buy', id: 'TITANIUM_TALISMAN', cost: 1_800_000, gain: 5, at: 'craft', forge: true, parts: '2× Refined Titanium' }] } } };
  assert.deepEqual(accessoriesView(view).steps.map(s => [s.at, s.parts, s.wait, s.needs]), [['craft', '72× Enchanted Lapis Lazuli + Experience Talisman', null, null], ['npc', null, 'только в New Year Celebration', null],
    ['npc', null, null, '1 покупка на Dark Auction'], ['ah', null, 'сейчас нет лотов на аукционе', null], ['forge', '2× Refined Titanium', null, null]]);
  assert.deepEqual(acc.body.outside, [{ id: 'RIFT_PRISM', name: 'Rift Prism', rarity: 'RARE', mp: 8, where: 'Backpack 2', needs: null }]);
  assert.equal(acc.body.owned[0].next, 'SPEED_RING');

  const nw = await get(base, '/v1/players/Steve/profiles/Apple/networth?limit=1', '/v1/players/{name}/profiles/{profile}/networth', { headers: h });
  assert.equal(nw.body.networth.total, 1e9, 'монеты — целые');
  assert.equal(nw.body.topItems[0].id, 'HYPERION');

  const T = '/v1/players/{name}/profiles/{profile}/items/{id}/upgrades';
  const up = await get(base, '/v1/players/Steve/profiles/Apple/items/HYPERION/upgrades', T, { headers: h });
  assert.equal(up.body.copies.length, 1);
  assert.deepEqual((await get(base, '/v1/players/Steve/profiles/Apple/items/DIRT/upgrades', T, { headers: h })).body.copies, []);
  await get(base, '/v1/players/Steve/profiles/Apple/items/bad%20id/upgrades', T, { headers: h, status: 400 });

  // профиль без разбора (Hypixel не отдал инвентарь) — 404 NO_DATA, а не пустой ответ
  const empty = { ...VIEW, analysis: { roadmap: [] } };
  d.players.view = async () => empty;
  assert.equal((await get(base, '/v1/players/Steve/profiles/Apple/accessories/missing', '/v1/players/{name}/profiles/{profile}/accessories/missing', { headers: h, status: 404 })).body.code, 'NO_DATA');
  assert.equal((await get(base, '/v1/players/Steve/profiles/Apple/networth', '/v1/players/{name}/profiles/{profile}/networth', { headers: h, status: 404 })).body.code, 'NO_DATA');
}));

test('свои лоты AH: только по ключу с данными игроков, по схеме описания', () => withV1({}, async (base, d) => {
  const T = '/v1/players/{name}/profiles/{profile}/auctions';
  await get(base, '/v1/players/Steve/profiles/Apple/auctions', T, { status: 401 });
  const h = { 'X-API-Key': PLAYER_KEY };
  const { body } = await get(base, '/v1/players/Steve/profiles/Apple/auctions', T, { headers: h });
  assert.deepEqual(body.listings.map(l => l.status), ['sold', 'active']);
  assert.equal(body.bazaar, false);
  const other = { 'X-API-Key': OPEN_KEY };
  assert.equal((await get(base, '/v1/players/Steve/profiles/Apple/auctions', T, { headers: other, status: 403 })).body.code, 'NO_SCOPE');
}));

test('сравнение: до 4 игроков, ошибка одного не ломает ответ', () => withV1({}, async (base, d) => {
  await get(base, '/v1/compare?p=Steve', '/v1/compare', { status: 401 });
  const h = { 'X-API-Key': PLAYER_KEY };
  const { body } = await get(base, '/v1/compare?p=Steve/Apple&p=Secret&p=Nobody&p=Steve/Banana', '/v1/compare', { headers: h });
  assert.equal(body.players[0].profile, 'Apple');
  assert.deepEqual(body.players.slice(1).map(p => p.code), ['HIDDEN', 'NOT_FOUND', 'NO_PROFILE']);
  assert.equal((await get(base, '/v1/compare', '/v1/compare', { headers: h, status: 400 })).body.code, 'BAD_QUERY');
  assert.equal((await get(base, '/v1/compare?p=a&p=b&p=c&p=d&p=e', '/v1/compare', { headers: h, status: 400 })).body.code, 'BAD_QUERY');
  assert.equal((await get(base, '/v1/compare?p=bad-nick!', '/v1/compare', { headers: h })).body.players[0].code, 'BAD_NAME');
}));

test('разделы сайта без ключа: календарь, лидерборды, гайды, цены, рынок, картинки', () => withV1({}, async (base, d) => {
  await get(base, '/v1/calendar?year=401', '/v1/calendar');
  assert.equal((await get(base, '/v1/election', '/v1/election')).body.candidates[0].name, 'Paul');
  const me = await get(base, '/v1/mining-events', '/v1/mining-events');
  assert.equal(me.body.islands[0].now[0].name, '2x Powder');
  const lb = await get(base, '/v1/leaderboard?board=skills&mode=ironman&limit=500', '/v1/leaderboard');
  assert.deepEqual(d.calls.find(c => c[0] === 'leaderboard')[1], { board: 'skills', mode: 'ironman', limit: 100, find: '' });
  assert.equal(lb.body.rows[0].name, 'Steve');
  await get(base, '/v1/guides', '/v1/guides');
  assert.equal((await get(base, '/v1/greenhouse', '/v1/greenhouse')).body.mutations[0].inputs[0].cells, 2);
  await get(base, '/v1/guides/dungeons', '/v1/guides/{id}');
  await get(base, '/v1/guides/nope', '/v1/guides/{id}', { status: 404 });
  await get(base, '/v1/guides/..%2Fx', '/v1/guides/{id}', { status: 404 });
  const qt = await get(base, '/v1/quotes?ids=HYPERION,NOPE,bad%20id', '/v1/quotes');
  assert.deepEqual(Object.keys(qt.body), ['HYPERION', 'NOPE'], 'неверные id отбрасываются');
  await get(base, '/v1/quotes', '/v1/quotes', { status: 400 });
  await get(base, '/v1/market/trend/HYPERION', '/v1/market/trend/{id}');
  await get(base, '/v1/market/trend/DIRT', '/v1/market/trend/{id}', { status: 404 });
  assert.equal((await get(base, '/v1/market/movers?period=d7', '/v1/market/movers')).body.up[0].period, 'd7');
  await get(base, '/v1/market/crops?fortune=99999', '/v1/market/crops');
  assert.deepEqual(d.calls.find(c => c[0] === 'crops')[1], { fortune: 5000, bps: undefined });
  const img = await fetch(`${base}/v1/items/HYPERION/image`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal((await img.arrayBuffer()).byteLength, 4);
  assert.equal((await fetch(`${base}/v1/items/DIRT/image`)).status, 404);
}));

test('разделы игрока по ключу: снаряжение, коллекции, Bits, гайды, история', () => withV1({}, async (base, d) => {
  const T = s => `/v1/players/{name}/profiles/{profile}/${s}`;
  await get(base, '/v1/players/Steve/profiles/Apple/gear', T('gear'), { status: 401 });
  const h = { 'X-API-Key': PLAYER_KEY };
  for (const s of ['gear', 'progress', 'pets', 'map', 'collections', 'minions', 'museum', 'sacks', 'essence', 'maxwell', 'guides']) {
    const { body } = await get(base, `/v1/players/Steve/profiles/Apple/${s}`, T(s), { headers: h });
    assert.equal(body.player, 'Steve');
  }
  const bits = await get(base, '/v1/players/Steve/profiles/Apple/bits?bits=5000&fame=10', T('bits'), { headers: h });
  assert.deepEqual(bits.body.q, { bits: '5000', fame: '10' });
  assert.equal((await get(base, '/v1/players/Steve/profiles/Apple/bank', T('bank'), { headers: h, status: 404 })).body.code, 'NO_DATA');
  await get(base, '/v1/players/Steve/profiles/Apple/guides/dungeons', T('guides/{id}'), { headers: h });
  await get(base, '/v1/players/Steve/profiles/Apple/guides/nope', T('guides/{id}'), { headers: h, status: 404 });
  const hist = await get(base, '/v1/players/Steve/profiles/Apple/history?range=7d', T('history'), { headers: h });
  assert.equal(hist.body.range, '7d');
  assert.equal((await get(base, '/v1/players/Steve/profiles/Apple/history', T('history'), { headers: h })).body.range, 'all');
  assert.equal((await get(base, '/v1/players/Steve/profiles/Apple/history?range=2y', T('history'), { headers: h, status: 400 })).body.code, 'BAD_QUERY');
  assert.equal((await get(base, '/v1/players/Secret/profiles/Apple/museum', T('museum'), { headers: h, status: 404 })).body.code, 'HIDDEN');
}));

test('данные игроков — только ключу с отметкой players (коннектор владельца)', () => withV1({}, async (base, d) => {
  const h = { 'X-API-Key': OPEN_KEY };
  for (const [url, tpl] of [['/v1/players/Steve/profiles', '/v1/players/{name}/profiles'], ['/v1/players/Steve/profiles/Apple/accessories/missing', '/v1/players/{name}/profiles/{profile}/accessories/missing'], ['/v1/compare?p=Steve', '/v1/compare']]) {
    assert.equal((await get(base, url, tpl, { headers: h, status: 403 })).body.code, 'NO_SCOPE');
  }
  assert.equal(d.calls.filter(c => c[0] === 'view').length, 0, 'без отметки профиль не запрашивается');
  await get(base, '/v1/items/HYPERION', '/v1/items/{id}', { headers: h });
}));

test('без ключа — только адреса страниц сайта (anonymous), остальное 404; внутренний ключ открывает всё', () => withV1({ anonymous: ['/wiki', '/election', '/mining-events'] }, async base => {
  assert.equal((await fetch(`${base}/v1/election`)).status, 200);
  assert.equal((await fetch(`${base}/v1/mining-events`)).status, 200);
  for (const p of ['/v1/bazaar', '/v1/flips/bazaar', '/v1/items/HYPERION', '/v1/leaderboard', '/v1/version', '/v1/electionx']) {
    const r = await fetch(base + p);
    assert.equal(r.status, 404, p);
    assert.equal((await r.json()).code, 'NOT_FOUND');
  }
  assert.equal((await fetch(`${base}/v1/bazaar`, { headers: { 'X-API-Key': OPEN_KEY } })).status, 200);
}));

test('описание адресов — внутреннее: без условий и документации для сторонних разработчиков', () => {
  assert.equal(spec.info.termsOfService, undefined);
  assert.doesNotMatch(JSON.stringify(spec), /api-terms|\/api\/docs|sky-guide\.ru\/api/, 'нет ссылок на страницу условий и Swagger');
  assert.ok(!spec.servers.some(x => /^https?:/.test(x.url)), 'не зовём внешних клиентов на боевой адрес');
});
