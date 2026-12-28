// Инструменты коннектора Sky Guide для Claude (/mcp). Своих данных и расчётов здесь нет:
//   справочник — core/catalog (fact.js: resolve, factCard, why — та же логика, что `npm run fact` в core);
//   всё остальное — те же ручки /v1, что у сайта, бота и мода (вызов внутри сервера с ключом подключения).
// Каждый ответ заканчивается строкой «Источник»: версия и дата сборки справочника, ссылка на страницу сайта.
import { resolve, factCard, why, nameOf } from '@sky-guide/core/catalog/fact.js';
import { GLOSSARY } from '@sky-guide/core/guides/glossary.js';
import { publicSections, sectionMd } from '../seo/render.js';

const MAX = 60_000; // символов в одном ответе: больше Claude всё равно не нужно за раз
const NICK = /^[A-Za-z0-9_]{1,16}$/;
const MODES = ['normal', 'ironman', 'stranded', 'bingo'];
export const PLAYER_SECTIONS = ['profiles', 'summary', 'plan', 'route', 'money', 'gear', 'progress', 'pets', 'map', 'accessories', 'accessories/missing', 'accessories/mechanics',
  'networth', 'collections', 'minions', 'museum', 'sacks', 'essence', 'my-items', 'bank', 'bits', 'maxwell', 'guides', 'auctions'];
const MARKET = { bazaar: '/v1/bazaar', auctions: '/v1/auctions', quotes: '/v1/quotes', trend: '/v1/market/trend/{id}', candles: '/v1/market/candles/{id}', movers: '/v1/market/movers',
  crops: '/v1/market/crops', flips_bazaar: '/v1/flips/bazaar', flips_craft: '/v1/flips/craft', flips_forge: '/v1/flips/forge', flips_npc: '/v1/flips/npc', greenhouse: '/v1/greenhouse' };
const EVENTS = { election: '/v1/election', calendar: '/v1/calendar', mining_events: '/v1/mining-events', news: '/v1/news', leaderboard: '/v1/leaderboard', status: '/v1/status' };
const WIKI = { item: '/v1/wiki/items/{id}', upgrades: '/v1/wiki/items/{id}/upgrades', obtain: '/v1/items/{id}/obtain', mob: '/v1/wiki/mobs/{id}', npc: '/v1/wiki/npcs/{id}',
  island: '/v1/wiki/islands/{id}', mobs: '/v1/wiki/mobs', npcs: '/v1/wiki/npcs', islands: '/v1/wiki/islands', section: '/v1/wiki/sections/{id}', home: '/v1/wiki' };

const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const lang = { lang: str('Язык ответа: ru (по умолчанию) или en', { enum: ['ru', 'en'] }) };
const day = t => (t ? new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '—');
const clip = (s, max = MAX) => (s.length > max ? `${s.slice(0, max)}\n… ответ обрезан (${s.length} символов): уточни запрос` : s);
const json = v => JSON.stringify(v); // без отступов: меньше токенов, Claude читает и так

/** Ссылка на страницу сайта для id вещи или узла справочника */
export function siteLink(site, id) {
  const s = String(id || '');
  const tail = s.slice(s.indexOf(':') + 1);
  if (!s.includes(':') || s.startsWith('item:')) return `${site}/item/${encodeURIComponent(s.replace(/^item:/, ''))}`;
  if (s.startsWith('mob:')) return `${site}/#/wiki/mob/${encodeURIComponent(tail)}`;
  if (s.startsWith('island:')) return `${site}/#/wiki/island/${encodeURIComponent(tail)}`;
  return `${site}/#/wiki/${encodeURIComponent(tail.replace(/_/g, ' '))}`;
}

/**
 * @param {{ site: () => string, catalog: () => object|null, meta: () => object|null, price?: (id) => object|null,
 *   v1: (path: string, query?: object, o?: { lang?: string, access: 'admin'|'open' }) => Promise<{ status: number, body: any }> }} d
 * Права вызова (caller): admin — владелец, players — профили игроков; ручки /v1 сами проверяют их по ключу доступа.
 */
export function createTools(d) {
  const source = (extra = '') => {
    const m = d.meta();
    return `\n\n---\nИсточник: Sky Guide ${d.site()}${m ? ` · справочник ${m.version}, собран ${day(m.builtAt)}` : ''}${extra ? ` · ${extra}` : ''}`;
  };
  const needCat = () => {
    const c = d.catalog();
    if (!c) { const e = new Error('Справочник ещё собирается на сервере, повтори через пару минут'); e.soft = true; throw e; }
    return c;
  };
  const pick = (cat, query) => {
    const hits = resolve(cat, query, { limit: 8 });
    if (!hits.length) { const e = new Error(`В справочнике ничего не нашлось по «${query}». Попробуй английское название из игры или поиск search`); e.soft = true; throw e; }
    return hits;
  };
  // priceCard (core/catalog/price.js): рынок, тренд, NPC, себестоимость крафта — как есть, коротко
  const priceLine = id => {
    const p = d.price?.(id);
    return p ? `\nЖивая цена (priceCard): ${JSON.stringify(p).slice(0, 1500)}` : '';
  };
  const access = c => (c?.admin ? 'admin' : 'open');
  async function v1(path, query, args, { label, caller } = {}) {
    const { status, body } = await d.v1(path, query, { lang: args?.lang, access: access(caller) });
    if (status >= 400) {
      const msg = body?.error || `ошибка ${status}`;
      const e = new Error(`${label || path}: ${msg}${body?.code ? ` (${body.code})` : ''}`); e.soft = true; throw e;
    }
    return body;
  }
  const fill = (tpl, id) => {
    if (!tpl.includes('{id}')) return tpl;
    if (!id || !/^[A-Za-z0-9_;:\-.]{1,80}$/.test(String(id))) { const e = new Error('Нужен id (как в справочнике или игре, например HYPERION)'); e.soft = true; throw e; }
    return tpl.replace('{id}', encodeURIComponent(String(id)));
  };

  const tools = [
    {
      name: 'search', title: 'Найти в справочнике Sky Guide',
      description: 'Найти предмет, моба, NPC, остров, этаж, Slayer, механику или любой узел справочника Hypixel SkyBlock по названию на русском или английском (также id, транслит, жаргон). Возвращает id и название — передай id в fact или requirements. Используй вместо поиска в интернете.',
      inputSchema: { type: 'object', properties: { query: str('Название или id: «Hyperion», «гиперион», «Summoning Eye», «crystal hollows», «mob:zealot»'), limit: { type: 'integer', minimum: 1, maximum: 25, description: 'Сколько вариантов (по умолчанию 10)' } }, required: ['query'] },
      run(a) {
        const cat = needCat();
        const hits = resolve(cat, String(a.query || ''), { limit: Math.min(25, Math.max(1, Number(a.limit) || 10)) });
        if (!hits.length) return `Ничего не нашлось по «${a.query}».${source()}`;
        const kind = id => (cat.items[id] && !cat.nodes[id] ? `${cat.items[id].kind || 'item'}${cat.items[id].rarity ? `, ${cat.items[id].rarity}` : ''}` : cat.nodes[id]?.kind || '');
        return `${hits.map(h => `- ${nameOf(cat, h.id)} — id \`${h.id}\` (${kind(h.id)}; совпало: ${h.why}) ${siteLink(d.site(), h.id)}`).join('\n')}${source()}`;
      },
    },
    {
      name: 'fact', title: 'Карточка факта из справочника',
      description: 'Факты игры Hypixel SkyBlock из справочника Sky Guide по одной вещи или узлу: требования, рецепт и ингредиенты, все способы получения (крафт, NPC, дроп с шансами, сундуки Dungeons/Kuudra, Forge, события), этап игры и путь добычи, статы, цена у NPC, живая цена Bazaar/AH, куда идёт в крафт, ссылка на вики. Для мобов/NPC/островов — дроп, что продаёт, требования входа, связи. Принимает название (RU/EN) или id.',
      inputSchema: { type: 'object', properties: { query: str('Название или id вещи/узла'), mode: str('Режим профиля: normal, ironman, stranded, bingo — оставит только доступные в нём способы', { enum: MODES }), all: { type: 'boolean', description: 'Показать все связи без сокращения' } }, required: ['query'] },
      run(a) {
        const cat = needCat();
        const hits = pick(cat, String(a.query || ''));
        const id = hits[0].id;
        const gameMode = a.mode && a.mode !== 'normal' ? a.mode : undefined;
        const text = factCard(cat, id, { gameMode, edgeCap: a.all ? 1000 : 12 });
        const other = hits.slice(1, 5).map(h => `${nameOf(cat, h.id)} (\`${h.id}\`)`).join(', ');
        return `${text}${cat.items[id] ? priceLine(id) : ''}${other ? `\n\nПохожие: ${other}` : ''}${source(`id ${id} · ${siteLink(d.site(), id)}`)}`;
      },
    },
    {
      name: 'requirements', title: 'Цепочка требований до дна',
      description: 'Что нужно, чтобы получить вещь или попасть в место, — вся цепочка вниз до самого начала: требования (скиллы, коллекции, Slayer, Catacombs, HotM…), лучший способ добычи по справочнику, ингредиенты и их способы, где находится моб или NPC, этап каждого звена. Проверяй её перед любым советом игроку «сделай X».',
      inputSchema: { type: 'object', properties: { query: str('Название или id вещи/узла'), mode: str('Режим профиля', { enum: MODES }), depth: { type: 'integer', minimum: 1, maximum: 12, description: 'Глубина (по умолчанию 7)' } }, required: ['query'] },
      run(a) {
        const cat = needCat();
        const id = pick(cat, String(a.query || ''))[0].id;
        const gameMode = a.mode && a.mode !== 'normal' ? a.mode : undefined;
        return `${why(cat, id, { gameMode, depth: Math.min(12, Math.max(1, Number(a.depth) || 7)) })}${source(`id ${id} · ${siteLink(d.site(), id)}`)}`;
      },
    },
    {
      name: 'mechanic', title: 'Что даёт механика',
      description: 'Объяснение механики, стата, валюты, места или события SkyBlock из словаря подсказок Sky Guide (как на сайте) и связанные узлы справочника: например Fairy Souls, слоты миньонов, Magical Power, Double Hook, Hotspot, Bits, Copper.',
      inputSchema: { type: 'object', properties: { query: str('Название механики на русском или английском'), ...lang }, required: ['query'] },
      run(a) {
        const q = String(a.query || '').trim().toLowerCase();
        if (q.length < 2) return 'Нужно хотя бы 2 символа';
        const hits = Object.entries(GLOSSARY).map(([key, g]) => {
          const names = [g.title, ...(g.names || []), key].filter(Boolean).map(s => String(s).toLowerCase());
          const score = names.some(n => n === q) ? 0 : names.some(n => n.startsWith(q) || q.startsWith(n)) ? 1 : names.some(n => n.includes(q)) ? 2 : 9;
          return { key, g, score };
        }).filter(x => x.score < 9).sort((x, y) => x.score - y.score).slice(0, 4);
        const out = hits.map(({ key, g }) => [`## ${g.title || g.names?.[0] || key} (${g.kind || 'mech'})`, g.text, ...(g.how || []).map(s => `- ${s}`), g.warp ? `Warp: ${g.warp}` : '', g.items?.length ? `Предметы: ${g.items.join(', ')}` : ''].filter(Boolean).join('\n'));
        const cat = d.catalog();
        const nodes = cat ? resolve(cat, String(a.query), { limit: 3 }).filter(h => cat.nodes[h.id]) : [];
        const seen = new Set();
        for (const h of nodes.slice(0, 2)) {
          out.push(factCard(cat, h.id, { edgeCap: 10 }));
          // у узла есть NPC обмена (Fairy Souls → Tia): что он даёт — часть ответа о механике
          const ex = cat.nodes[h.id]?.exchange;
          if (ex && cat.nodes[ex] && !seen.has(ex)) { seen.add(ex); out.push(factCard(cat, ex, { edgeCap: 6 })); }
        }
        if (!out.length) return `В словаре и справочнике нет «${a.query}». Попробуй search.${source()}`;
        return `${out.join('\n\n')}${source('словарь подсказок core/guides/glossary.js')}`;
      },
    },
    {
      name: 'wiki', title: 'Страница вики Sky Guide',
      description: 'Страница вики сайта (на справочнике): item — предмет целиком (статы, способности, требования, как получить, живая цена), upgrades — улучшения вещи с точным приростом, obtain — пошагово как получить, mob / npc / island — страница моба, NPC, острова; mobs / npcs / islands — списки; section — раздел вики; home — главная вики. id — как в игре (HYPERION) или из search.',
      inputSchema: { type: 'object', properties: { page: str('Какая страница', { enum: Object.keys(WIKI) }), id: str('id предмета, моба, NPC, острова или раздела (для страниц с id)'), ...lang }, required: ['page'] },
      async run(a, c) {
        const tpl = WIKI[a.page];
        if (!tpl) return `page — одно из: ${Object.keys(WIKI).join(', ')}`;
        const path = fill(tpl, String(a.id || '').replace(/^(item|mob|npc|island):/, ''));
        const body = await v1(path, {}, a, { caller: c });
        return `${clip(json(body))}${source(a.id ? siteLink(d.site(), a.page === 'mob' || a.page === 'island' ? `${a.page}:${a.id}` : a.id) : `${d.site()}/#/wiki`)}`;
      },
    },
    {
      name: 'guide', title: 'Гайд Sky Guide',
      description: 'Гайды сайта по направлениям (Dungeons, Slayer, Kuudra, Mining, Fishing, Farming/Garden, Foraging, Rift, Enchanting, Alchemy и др.). Без id — список гайдов с id; с id — текст гайда (Markdown). Гайды собраны из справочника и сверены с вики.',
      inputSchema: { type: 'object', properties: { id: str('id гайда из списка, например dungeons, fishing'), ...lang } },
      async run(a, c) {
        if (!a.id) {
          const list = await v1('/v1/guides', {}, a, { caller: c });
          const arr = Array.isArray(list) ? list : list.guides || list.items || [];
          return `${arr.map(g => `- \`${g.id}\` — ${g.title}${g.group ? ` (${g.group})` : ''}`).join('\n') || clip(json(list))}${source(`${d.site()}/guides`)}`;
        }
        if (!/^[a-z0-9-]{1,40}$/.test(String(a.id))) return 'id гайда — латиница, цифры и дефис';
        const g = await v1(`/v1/guides/${a.id}`, {}, a, { caller: c });
        const md = publicSections(g).map(sectionMd).filter(Boolean).join('\n\n');
        return `# ${g.title || a.id}\n\n${clip(md || json(g))}${source(`${d.site()}/guides/${a.id}`)}`;
      },
    },
    {
      name: 'market', title: 'Рынок: Bazaar, Auction House, флипы',
      description: 'Живой рынок Hypixel SkyBlock по данным сайта: bazaar (поиск q или ids=A,B), auctions (BIN, медианы, продажи), quotes (ids — быстрые цены), trend/candles (id — история цены; candles: range 1d|7d|30d|365d|all), movers (period — кто вырос/упал), crops (fortune, bps — доход культур), flips_* (bazaar, craft, forge, npc; max, limit), greenhouse (мутации Greenhouse и прибыль).',
      inputSchema: { type: 'object', properties: { what: str('Что смотреть', { enum: Object.keys(MARKET) }), id: str('id предмета для trend/candles'), q: str('Поиск по названию для bazaar/auctions'), ids: str('Список id через запятую'), range: str('Период для candles'), period: str('Период для movers: 1d или 7d'),
        limit: { type: 'integer', minimum: 1, maximum: 200 }, max: { type: 'number', description: 'Предел цены для флипов' }, fortune: { type: 'number' }, bps: { type: 'number' }, sort: str('Сортировка для bazaar/auctions'), ...lang }, required: ['what'] },
      async run(a, c) {
        const tpl = MARKET[a.what];
        if (!tpl) return `what — одно из: ${Object.keys(MARKET).join(', ')}`;
        const query = {};
        for (const k of ['q', 'ids', 'range', 'period', 'limit', 'max', 'fortune', 'bps', 'sort']) if (a[k] != null && a[k] !== '') query[k] = a[k];
        const body = await v1(fill(tpl, a.id), query, a, { caller: c });
        return `${clip(json(body))}${source(`рынок: Hypixel Bazaar/AH через ${d.site()}/market`)}`;
      },
    },
    {
      name: 'events', title: 'События и новости',
      description: 'Мэр и выборы (голоса, шансы, ближайшие мэры), календарь SkyBlock (year — год SkyBlock), ивенты майнинга, новости сайта, рейтинг игроков (leaderboard), состояние сайта и свежесть цен (status).',
      inputSchema: { type: 'object', properties: { what: str('Что смотреть', { enum: Object.keys(EVENTS) }), year: { type: 'integer', description: 'Год SkyBlock для calendar' }, board: str('Для leaderboard: какой рейтинг'), limit: { type: 'integer', minimum: 1, maximum: 200 }, ...lang }, required: ['what'] },
      async run(a, c) {
        const tpl = EVENTS[a.what];
        if (!tpl) return `what — одно из: ${Object.keys(EVENTS).join(', ')}`;
        const query = {};
        for (const k of ['year', 'board', 'limit']) if (a[k] != null && a[k] !== '') query[k] = a[k];
        return `${clip(json(await v1(tpl, query, a, { caller: c })))}${source()}`;
      },
    },
    {
      name: 'player', title: 'Профиль игрока по нику',
      description: 'Разбор профиля игрока Hypixel SkyBlock по нику — те же расчёты, что на сайте (ключ Hypixel остаётся на сервере): profiles — список профилей; summary — сводка; plan — шаги «Что делать»; route — новый пробный расчёт «Что делать» (направления; focus — одно направление, style); money — способы заработка под игрока; gear, progress, pets, map; accessories, accessories/missing (чего не хватает, цена, +MP), accessories/mechanics; networth; collections, minions, museum, sacks, essence, my-items, bank, bits, maxwell, guides, auctions (свои лоты).',
      inputSchema: { type: 'object', properties: { name: str('Ник Minecraft'), profile: str('Профиль (название, например Apple). Пусто — выбранный в игре'), section: str('Раздел (по умолчанию summary)', { enum: PLAYER_SECTIONS }),
        cat: str('Для plan: категория шагов'), focus: str('Для route: направление (combat, mining, farming…)'), style: str('Для route: auto, buy или farm'), max: { type: 'integer', minimum: 1, maximum: 12 }, limit: { type: 'integer', minimum: 1, maximum: 200 }, ...lang }, required: ['name'] },
      async run(a, c) {
        if (!c?.players) return 'Профили игроков через коннектор открыты только владельцу сайта. Справочник, рынок и гайды работают.';
        const name = String(a.name || '').trim();
        if (!NICK.test(name)) return 'Ник Minecraft: латиница, цифры и _, до 16 символов';
        const section = a.section || 'summary';
        if (!PLAYER_SECTIONS.includes(section)) return `section — одно из: ${PLAYER_SECTIONS.join(', ')}`;
        const prof = encodeURIComponent(String(a.profile || 'selected').slice(0, 40));
        const path = section === 'profiles' ? `/v1/players/${name}/profiles` : `/v1/players/${name}/profiles/${prof}/${section}`;
        const query = {};
        for (const k of ['cat', 'limit', 'focus', 'style', 'max']) if (a[k] != null && a[k] !== '') query[k] = a[k];
        return `${clip(json(await v1(path, query, a, { label: `${name} ${section}`, caller: c })))}${source(`профиль: Hypixel API через ${d.site()}/?player=${name}`)}`;
      },
    },
    {
      name: 'api_get', title: 'Любой адрес /v1 сайта (чтение)',
      description: 'Запасной инструмент: GET к любой ручке /v1 сайта Sky Guide (описание адресов — openapi.yaml в репо api), если для неё нет отдельного инструмента. path начинается с /v1/, параметры — в query.',
      inputSchema: { type: 'object', properties: { path: str('Например /v1/items/HYPERION или /v1/players/Steve/profiles/selected/pets'), query: { type: 'object', description: 'Параметры строки запроса', additionalProperties: { type: ['string', 'number', 'boolean'] } }, ...lang }, required: ['path'] },
      async run(a, c) {
        const p = String(a.path || '');
        if (!/^\/v1\/[A-Za-z0-9_\-./:;%]{0,200}$/.test(p) || p.includes('..') || /^\/v1\/account(\/|$)/i.test(p)) return 'path — адрес вида /v1/… (без /v1/account)';
        if (/\/image$/.test(p)) return 'Картинки этот инструмент не отдаёт';
        return `${clip(json(await v1(p, a.query || {}, a, { caller: c })))}${source()}`;
      },
    },
  ];
  for (const t of tools) t.annotations = { title: t.title, ...ro };
  // Слежение за Hypixel без ключа на сервере: облачная сессия Claude по расписанию забирает очередь и возвращает работу.
  // Только владелец (caller.admin). d.watch: { queue(), submit(id, body), verdict(key, body) }
  if (d.watch) {
    const admin = c => { if (!c?.admin) { const e = new Error('Только для владельца сайта'); e.soft = true; throw e; } };
    const soft = f => { try { return f(); } catch (e) { e.soft = true; throw e; } };
    const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
    tools.push({
      name: 'watch_queue', title: 'Очередь слежения за Hypixel',
      description: 'Только владелец. Что ждёт Claude: посты Hypixel без пересказа (текст поста целиком) и правки справочника из NEU/SkyHanni/вики без вердикта (было/стало и данные Hypixel по вещи). Пустые списки — работы нет.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { title: 'Очередь слежения за Hypixel', ...ro },
      async run(a, c) { admin(c); return clip(json(d.watch.queue()), 60_000); },
    }, {
      name: 'watch_news_submit', title: 'Пересказ поста Hypixel',
      description: 'Только владелец. Пересказ поста из watch_queue. ru и en — текст: первая строка «# Заголовок», вторая — вводная, дальше пункты «- …». Своими словами, без копирования поста, числа только из поста; термины игры по-английски. stage: live|alpha|shop|info. skyblock=false — пост не про SkyBlock (уйдёт в пропущенные). Без замечаний проверки чисел пересказ выходит на сайт сам.',
      inputSchema: { type: 'object', properties: { id: str('id поста из очереди'), ru: str('Пересказ по-русски'), en: str('Тот же пересказ по-английски'), stage: str('live, alpha, shop или info'), skyblock: { type: 'boolean' } }, required: ['id'] },
      annotations: { title: 'Пересказ поста Hypixel', ...write },
      async run(a, c) { admin(c); const p = soft(() => d.watch.submit(a.id, { ru: a.ru, en: a.en, stage: a.stage, skyblock: a.skyblock !== false, by: 'claude-schedule' })); return `Принято: ${p.status}${p.warnings?.length ? `, замечания: ${p.warnings.join('; ')}` : ''}`; },
    }, {
      name: 'watch_change_verdict', title: 'Вердикт по правке справочника',
      description: 'Только владелец. Вердикт по правке из watch_queue: ok — правка верна (сверено с данными Hypixel или постом Hypixel), conflict — противоречит Hypixel. why — коротко, с источником. Решение «Принять» остаётся за владельцем.',
      inputSchema: { type: 'object', properties: { key: str('key правки из очереди'), verdict: str('ok или conflict'), why: str('Почему, с источником') }, required: ['key', 'verdict'] },
      annotations: { title: 'Вердикт по правке справочника', ...write },
      async run(a, c) { admin(c); soft(() => d.watch.verdict(a.key, { verdict: a.verdict, why: a.why, by: 'claude-schedule' })); return 'Принято'; },
    });
  }
  // Статистика страницы «Сервер» (только владелец, только чтение): посещения по дням, нагрузка и расход ключа Hypixel по часам.
  // Только суммы: без IP, ников, текстов ошибок и отзывов. Новых запросов в Hypixel нет. d.serverStats(days) — api index.js
  if (d.serverStats) {
    tools.push({
      name: 'server_stats', title: 'Статистика сервера сайта',
      description: 'Только владелец. Данные страницы «Сервер» суммами: посещения по дням (посетители, просмотры, телефон, /en/, страны, разделы, источники, загрузка, подвисания, число ошибок) за до 90 дней и по часам за последние до 7 суток — запросы к сайту, скорость, CPU и память, запросы к Hypixel с ключом и пик за 5 минут (лимит ключа считается за 5 минут). Часы — UTC (Екатеринбург = UTC+5). Без IP, ников и текстов ошибок.',
      inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 90, description: 'Сколько последних дней (по умолчанию 7; по часам — не больше 7)' } } },
      annotations: { title: 'Статистика сервера сайта', ...ro },
      async run(a, c) {
        if (!c?.admin) { const e = new Error('Только для владельца сайта'); e.soft = true; throw e; }
        const n = Math.min(90, Math.max(1, Number(a?.days) || 7));
        return clip(json(d.serverStats(n)), 120_000);
      },
    });
  }
  return tools;
}
