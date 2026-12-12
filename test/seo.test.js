import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSeo, jsonldScript, originOf, pingIndexNow, itemPath } from '../src/seo/index.js';
import { renderIndexHtml } from '../src/public.js';
import { buildGuides } from '@sky-guide/core/guides/index.js';
import { NEWS } from '@sky-guide/core/news/entries.js';
import { allItems, getItemRu, getLoreRu } from '@sky-guide/core/items-ru/index.js';

const seo = createSeo({
  guides: () => buildGuides({ guest: true, inv: {} }, {}, { priceOf: () => 0 }),
  news: NEWS,
  items: { all: allItems, get: id => getItemRu(id), lore: id => getLoreRu(id) },
  priceOf: id => (id === 'HYPERION' ? 1_000_000_000 : 0),
});
const O = 'https://sky.example.ru';
const BAD = ['OwnerCat', 'Friend4ik', 'Nightowl', 'ИИ-советчик', 'советчик'];

test('открытые разделы и гайды: свои заголовок, описание и готовый текст', () => {
  const home = seo.pageFor('/');
  assert.equal(home.path, '/');
  assert.ok(home.body.includes('href="/guides/fishing"'), 'с главной есть ссылки на гайды');
  for (const p of ['/guides', '/market', '/wiki', '/events', '/news', '/top']) {
    const x = seo.pageFor(p);
    assert.ok(x && x.title && x.description.length > 50, p);
    assert.equal(seo.pageFor(p + '/').path, p, 'слэш в конце не мешает');
  }
  const g = seo.pageFor('/guides/fishing');
  assert.equal(g.page, 'guides');
  assert.equal(g.sub, 'fishing');
  assert.ok(g.body.includes('<h1>Fishing</h1>') && g.body.includes('<ol>'), 'пошаговая инструкция в тексте');
  assert.ok(!/Твоя рыбалка в цифрах/.test(g.body), 'пустые личные разделы гостя убраны');
  assert.equal(seo.pageFor('/guides/nope'), null);
  assert.equal(seo.pageFor('/compare'), null, 'сравнение профилей не индексируем');
  assert.equal(seo.pageFor('/%E0%A4%A'), null, 'кривой адрес не роняет сервер');
});

test('страница предмета', () => {
  const it = seo.pageFor('/item/HYPERION');
  assert.equal(it.item, 'HYPERION');
  assert.match(it.title, /^Hyperion — /);
  assert.match(it.description, /цена сейчас: 1\s000\s000\s000 монет/);
  assert.ok(it.description.length <= 221);
  assert.ok(it.body.includes('Как получить'));
  assert.equal(seo.pageFor(itemPath('SHARPNESS;7')).item, 'SHARPNESS;7', 'id с ; через %3B');
  assert.equal(seo.pageFor('/item/NO_SUCH_ITEM_X'), null);
  assert.equal(seo.pageFor('/item/<script>'), null);
});

test('карта сайта, llms.txt и llms-full.txt без ников и советчика', () => {
  const index = seo.sitemap(O);
  assert.ok(index.startsWith('<?xml') && index.includes('<sitemapindex'));
  assert.ok(index.includes(`<loc>${O}/sitemap-pages.xml</loc>`) && index.includes(`<loc>${O}/sitemap-items.xml</loc>`));
  const pages = seo.sitemapPart(O, 'pages'), items = seo.sitemapPart(O, 'items');
  assert.ok(pages.includes(`<loc>${O}/guides/dungeons</loc>`) && !pages.includes('/item/'), 'гайды — отдельным файлом, без карточек');
  assert.ok(items.includes(`<loc>${O}/item/HYPERION</loc>`) && !items.includes('/guides/'));
  assert.equal(seo.sitemapPart(O, 'nope'), null);
  assert.equal(seo.sitemapPart(O, 'constructor'), null);
  const sm = pages + items;
  assert.ok(!sm.includes('player='), 'профилей в карте нет');
  assert.ok((pages.match(/<url>/g) || []).length < 200, 'в файле разделов только разделы и гайды');
  const n = (items.match(/<url>/g) || []).length;
  assert.ok(n > 1000 && n < 12_000, `карточек в карте: ${n}`);
  const llms = seo.llms(O), full = seo.llmsFull(O);
  assert.ok(llms.startsWith('# ') && llms.includes(`${O}/guides/fishing`));
  assert.ok(full.length > 50_000 && full.includes('## Fishing'));
  const all = [llms, full, seo.pageFor('/').body, seo.pageFor('/guides').body, seo.pageFor('/top').body, seo.pageFor('/news').body];
  for (const t of all) for (const bad of BAD) assert.ok(!t.includes(bad), `нашлось: ${bad}`);
});

test('страница с готовым текстом: заголовок, canonical, JSON-LD; профиль — noindex', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-seo-'));
  const f = path.join(dir, 'index.html');
  fs.writeFileSync(f, '<html><head><title>x</title><meta name="description" content="d" /><meta property="og:title" content="t" /><meta property="og:type" content="website" /></head><body><div id="root"></div></body></html>');
  const page = seo.pageFor('/guides/kuudra');
  const html = renderIndexHtml(f, {}, { seo: page, origin: O, jsonld: jsonldScript });
  assert.ok(html.includes('<title>Kuudra: гайд по Hypixel SkyBlock</title>'));
  assert.ok(html.includes(`<link rel="canonical" href="${O}/guides/kuudra" />`));
  assert.ok(html.includes('og:type" content="article"') && html.includes(`${O}/og.png`));
  assert.ok(html.includes('<div id="root"><div class="seo-pre"><article><h1>Kuudra</h1>'));
  const ld = JSON.parse(/<script type="application\/ld\+json">(.+?)<\/script>/.exec(html)[1]);
  assert.equal(ld['@graph'][0]['@type'], 'Article');
  assert.equal(ld['@graph'][0].url, `${O}/guides/kuudra`);
  // og.png рядом с index.html → адрес с ?v= по содержимому (Discord кэширует превью по адресу)
  fs.writeFileSync(path.join(dir, 'og.png'), 'a');
  const v1 = /og\.png\?v=([0-9a-f]{8})"/.exec(renderIndexHtml(f, {}, { origin: O }))?.[1];
  fs.writeFileSync(path.join(dir, 'og.png'), 'bb');
  const v2 = /og\.png\?v=([0-9a-f]{8})"/.exec(renderIndexHtml(f, {}, { origin: O }))?.[1];
  assert.ok(v1 && v2 && v1 !== v2, `${v1} ${v2}`);
  const prof = renderIndexHtml(f, {}, { seo: null, noindex: true, origin: O });
  assert.ok(prof.includes('<meta name="robots" content="noindex, follow" />') && !prof.includes('canonical'));
  const v = renderIndexHtml(f, { GOOGLE_SITE_VERIFICATION: 'abcDEF_123-x', BING_SITE_VERIFICATION: '0123456789ABCDEF' }, {});
  assert.ok(v.includes('name="google-site-verification" content="abcDEF_123-x"') && v.includes('name="msvalidate.01" content="0123456789ABCDEF"'));
});

test('адрес сайта и IndexNow', async () => {
  assert.equal(originOf('https://a.ru/', 'evil.com'), 'https://a.ru');
  assert.equal(originOf('', 'sky-guide.ru'), 'https://sky-guide.ru');
  assert.equal(originOf('', 'localhost:3000'), 'http://localhost:3000');
  assert.equal(originOf('', 'bad host/"><'), '');
  let saved = '', calls = 0;
  const store = { get: () => saved, set: v => { saved = v; } };
  const fetchFn = async () => { calls++; return { ok: true, status: 200 }; };
  assert.equal(await pingIndexNow({ origin: O, urls: ['/', '/guides'], build: 'b1', store, fetchFn }), true);
  assert.equal(calls, 2);
  assert.equal(await pingIndexNow({ origin: O, urls: ['/', '/guides'], build: 'b1', store, fetchFn }), false, 'повторно ту же сборку не шлём');
  assert.equal(await pingIndexNow({ origin: '', urls: ['/'], build: 'b2', store, fetchFn }), false, 'без SITE_URL не шлём');
});

test('английская карточка предмета — не копия русской (иначе Google склеивает /en/item/… с /item/…)', () => {
  const it = allItems().find(x => x?.id && x.nameRu && x.nameRu !== x.nameEn && x.descriptionRu);
  assert.ok(it, 'в базе есть предмет с русским именем и описанием');
  const seo = createSeo({ guides: () => [], items: { all: allItems, get: getItemRu, lore: getLoreRu, loreEn: () => ['Original lore line'] } });
  const ru = seo.pageFor(itemPath(it.id));
  const en = seo.pageFor(itemPath(it.id), 'en');
  assert.ok(ru.body.includes(it.nameRu));
  assert.ok(!en.body.includes(it.nameRu), 'на /en/ нет русского имени');
  assert.ok(en.body.includes(it.nameEn) && en.body.includes('Original lore line'), 'на /en/ английское имя и лор из игры');
  assert.equal(en.jsonld[0].inLanguage, 'en');
});

test('слабые карточки — noindex и вне карты сайта, из уровней одной вещи в поиск идёт один', () => {
  const items = seo.sitemapPart(O, 'items');
  const inMap = id => items.includes(`<loc>${O}${itemPath(id)}</loc>`);
  const all = allItems();
  const skin = all.find(x => x.category === 'cosmetic'), rune = all.find(x => x.category === 'rune');
  for (const it of [skin, rune]) {
    assert.ok(!inMap(it.id), it.id);
    const page = seo.pageFor(itemPath(it.id));
    assert.ok(page && page.noindex === true && page.body.includes('<h1>'), `${it.id}: страница открывается, но не для поиска`);
  }
  assert.ok(inMap('COBBLESTONE_GENERATOR_1') && !inMap('COBBLESTONE_GENERATOR_2') && !inMap('COBBLESTONE_GENERATOR_11'), 'миньон — только первый уровень');
  assert.ok(inMap('SHARPNESS;7') && !inMap('SHARPNESS;1'), 'книга чар — только старший уровень');
  assert.equal(seo.pageFor('/item/COBBLESTONE_GENERATOR_2').noindex, true);
  assert.equal(seo.pageFor('/item/HYPERION').noindex, false);
});

test('ссылки на карточки: со страницы вики, из гайдов и между карточками', () => {
  const wiki = seo.pageFor('/wiki').body;
  assert.ok((wiki.match(/href="\/item\//g) || []).length > 100, 'вики ссылается на предметы');
  assert.ok(wiki.includes('<h2>Оружие</h2>') && seo.pageFor('/wiki', 'en').body.includes('<h2>Weapons</h2>'));
  const g = seo.pageFor('/guides/fishing').body;
  assert.ok(g.includes('Предметы из гайда') && /href="\/item\/[A-Z_]+"/.test(g));
  const links = [...wiki.matchAll(/href="(\/item\/[^"]+)"/g), ...g.matchAll(/href="(\/item\/[^"]+)"/g)].map(m => m[1]);
  for (const href of links) assert.equal(seo.pageFor(href)?.noindex, false, `${href}: ссылка ведёт на страницу для поиска`);
  const hyp = seo.pageFor('/item/HYPERION');
  assert.ok(hyp.body.includes('Связанные предметы') && hyp.body.includes('href="/item/NECRON_BLADE"'));
  assert.ok(seo.pageFor('/item/HYPERION', 'en').body.includes('Related items'));
});

test('у каждого гайда своё описание, а не общая заглушка', () => {
  for (const g of seo.guides()) assert.doesNotMatch(seo.pageFor(`/guides/${g.id}`).description, /^Гайд «/, g.id);
});

test('новости на /en/ переводятся по исходной строке со ссылками', () => {
  const e = NEWS.find(x => x.items.some(i => /\]\(/.test(i)));
  assert.ok(e, 'есть новость со ссылкой');
  const seo = createSeo({ guides: () => [], news: [e] });
  const en = seo.pageFor('/news', 'en');
  const articles = (en.body.match(/<article>[\s\S]*?<\/article>/g) || []).join('');
  assert.ok(articles.length > 0);
  assert.doesNotMatch(articles, /[А-Яа-яЁё]{4,}/);
});

test('all sitemap routes resolve in both languages with reciprocal canonical/hreflang and localized JSON-LD', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seo-locales-'));
  const file = path.join(dir, 'index.html');
  fs.writeFileSync(file, '<html lang="ru"><head><title>x</title></head><body><div id="root"></div></body></html>');
  try {
    const sitemap = seo.sitemapPart(O, 'pages') + seo.sitemapPart(O, 'items');
    const locations = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1].replaceAll('&amp;', '&'));
    assert.equal(new Set(locations).size, locations.length);
    for (const { path: bare } of seo.urls()) {
      const english = bare === '/' ? '/en/' : `/en${bare}`;
      for (const [lang, urlPath] of [['ru', bare], ['en', english]]) {
        const page = seo.pageFor(bare, lang);
        assert.ok(page, `${lang} ${bare}`);
        assert.ok(locations.includes(O + urlPath), `${urlPath} is in sitemap`);
        const html = renderIndexHtml(file, {}, { seo: page, origin: O, lang, jsonld: jsonldScript });
        assert.ok(html.includes(`rel="canonical" href="${O}${urlPath}"`), urlPath);
        assert.ok(html.includes(`hreflang="ru" href="${O}${bare}"`), urlPath);
        assert.ok(html.includes(`hreflang="en" href="${O}${english}"`), urlPath);
        assert.doesNotMatch(html, /noindex/);
        const graph = JSON.parse(/<script type="application\/ld\+json">(.+?)<\/script>/.exec(html)[1])['@graph'];
        assert.equal(graph[0].inLanguage, lang, bare);
        assert.equal(graph[0].url, O + urlPath, bare);
        if (lang === 'en') {
          for (const match of page.body.matchAll(/href="(\/[^\"]*)"/g)) assert.match(match[1], /^\/en\//, bare);
          for (const crumb of graph.filter(g => g['@type'] === 'BreadcrumbList').flatMap(g => g.itemListElement)) assert.ok(crumb.item.startsWith(O + '/en/'), bare);
        }
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('llms.txt и llms-full.txt на английском: ссылки на /en/, заголовки и описания переведены', () => {
  const ru = seo.llms(O), en = seo.llms(O, 'en'), full = seo.llmsFull(O, 'en');
  assert.ok(en.includes(`${O}/en/guides/fishing`) && en.includes('## Guides') && en.includes(`${O}/llms.txt`));
  assert.ok(ru.includes(`${O}/en/llms.txt`) && ru.includes('## Гайды'), 'русская версия осталась русской и ссылается на английскую');
  assert.ok(!/[А-Яа-яЁё]/.test(en.replace('Русская версия', '')), 'в английском оглавлении нет русского текста');
  assert.ok(full.includes(`URL: ${O}/en/guides/fishing`) && full.length > 10_000);
});

test('мобы, NPC и острова: свои страницы с фактами, слабые — noindex, отдельная часть карты сайта', () => {
  const mob = { id: 'TEST_BOSS', name: 'Test Boss', level: 50, type: 'boss', island: { id: 'hub', name: 'Hub' }, reward: { coins: 10, combatXp: 100 }, warps: ['hub'],
    drops: [{ item: { id: 'HYPERION', name: 'Hyperion' }, chance: 0.0012 }, { item: { id: 'NOPE_ITEM', name: 'Nope', count: 4 }, chance: 1 }] };
  const npc = { id: 'SHOP_NPC', name: 'Shopkeeper', island: { id: 'hub', name: 'Hub' }, pos: { x: 1, y: 2, z: 3 }, shopCount: 3, shop: [{ group: null, items: [{ item: { id: 'HYPERION', name: 'Hyperion' }, coins: 1500, inputs: [] }] }] };
  const island = { id: 'hub', name: 'Hub', souls: 81, mobCount: 1, warps: [{ warp: 'hub' }], mobGroups: [{ group: 'boss', mobs: [{ id: 'TEST_BOSS', name: 'Test Boss', level: 50 }, { id: 'WEAK', name: 'Weak', level: 1 }] }], npcs: [{ id: 'SHOP_NPC', name: 'Shopkeeper', shop: 3 }] };
  const s = createSeo({
    guides: () => [], items: { all: allItems, get: getItemRu, lore: getLoreRu },
    world: { mobs: () => [['TEST_BOSS', 'Test Boss', 50, 'hub', 'Hub', 3, 'boss'], ['WEAK', 'Weak', 1, 'hub', 'Hub', 1, 'mob']], mob: id => (id === 'TEST_BOSS' ? mob : id === 'WEAK' ? { ...mob, id: 'WEAK', name: 'Weak' } : null),
      npcs: () => [['SHOP_NPC', 'Shopkeeper', 'hub', 'Hub', 3, 0]], npc: id => (id === 'SHOP_NPC' ? npc : null), islands: () => [{ id: 'hub', name: 'Hub', mobs: 2, npcs: 1 }, { name: 'No id', mobs: 5, npcs: 0 }], island: id => (id === 'hub' ? island : null) },
  });
  const m = s.pageFor('/mob/TEST_BOSS');
  assert.ok(m.body.includes('<h1>Test Boss</h1>') && m.body.includes('0.12%') && m.body.includes('href="/item/HYPERION"') && m.body.includes('href="/island/hub"'));
  assert.ok(!m.body.includes('/item/NOPE_ITEM') && m.body.includes('Nope ×4'), 'на несуществующую карточку ссылки нет');
  assert.equal(m.noindex, false);
  assert.equal(m.jsonld[0].mainEntity.additionalProperty.find(p => p.name === 'Уровень').value, 50);
  assert.equal(s.pageFor('/mob/WEAK').noindex, true, 'моб с одной строкой дропа — не в поиск');
  assert.equal(s.pageFor('/mob/NOPE'), null);
  const en = s.pageFor('/npc/SHOP_NPC', 'en');
  assert.ok(en.body.includes('What Shopkeeper sells') && en.body.includes('href="/en/item/HYPERION"') && en.body.includes('1,500 coins'));
  assert.ok(!/[А-Яа-яЁё]/.test(en.title + en.description + en.body.replace(/<nav>.*<\/nav>/, '')), 'английская страница без русского текста');
  const i = s.pageFor('/island/hub');
  assert.ok(i.body.includes('href="/mob/TEST_BOSS"') && !i.body.includes('href="/mob/WEAK"') && i.body.includes('href="/npc/SHOP_NPC"'));
  assert.equal(i.jsonld[0].mainEntity['@type'], 'Place');
  const map = s.sitemapPart(O, 'world');
  assert.ok(map.includes(`<loc>${O}/mob/TEST_BOSS</loc>`) && map.includes(`<loc>${O}/en/island/hub</loc>`) && !map.includes('WEAK') && !map.includes('undefined'));
  assert.ok(s.sitemap(O).includes('sitemap-world.xml') && s.pageFor('/wiki').body.includes('href="/island/hub"'));
  assert.equal(seo.sitemapPart(O, 'world'), null, 'без справочника части карты нет');
});
