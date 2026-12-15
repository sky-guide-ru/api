// Сайт в поиске и нейросетях: обычные адреса открытых разделов с готовым текстом, заголовками и превью,
// sitemap.xml, robots.txt, llms.txt (краткая карта для нейросетей) и llms-full.txt (все гайды текстом), IndexNow.
//
// Профили игроков (?player=…) не индексируются: noindex + Clean-param для Яндекса. Ники в эти страницы не попадают:
// гайды собираются как для гостя без профиля, рейтинг и сравнение отдают только общее описание.
import { SECTIONS, HOME, GUIDE_DESCRIPTIONS, ITEM_SKIP, ITEM_THIN, WIKI_LINK_GROUPS, SITE_NAME } from './pages.js';
import { plainNews } from '@sky-guide/core/news/links.js';
import { getTranslator, inLang, translateDeep } from '@sky-guide/core/i18n/lang.js';
import { esc, publicSections, sectionHtml, sectionMd, itemParts, worldParts } from './render.js';
import { tx } from '@sky-guide/core/i18n/msg.js';

export const INDEXNOW_KEY = process.env.INDEXNOW_KEY || '00000000000000000000000000000000';
const TTL = 10 * 60_000;
const ID_RE = /^[A-Za-z0-9_;:\-.]{1,80}$/;
const ITEMS_TTL = 60 * 60_000;
const WORLD_MIN_ROWS = 3;
const GUIDE_ITEM_LINKS = 60, WIKI_GROUP_LINKS = 40, ITEM_RELATED_LINKS = 24;
// Уровни одного и того же: книга чар «;5», питомец по редкости «;4», миньон «_GENERATOR_11»
const TIER_RE = /^(.*?)(?:;(\d+)|(_GENERATOR)_(\d+))$/;

export const itemPath = id => `/item/${encodeURIComponent(id)}`;

/** Нормальный адрес сайта: SITE_URL или https://<Host> (только похожий на домен). */
export function originOf(siteUrl, host) {
  if (siteUrl) return siteUrl.replace(/\/$/, '');
  const h = String(host || '').toLowerCase();
  return /^[a-z0-9.-]+(:\d+)?$/.test(h) ? `${/^(localhost|127\.)/.test(h) ? 'http' : 'https'}://${h}` : '';
}

/**
 * @param {{
 *   guides: () => Array<{ id, title, group, sections }>,    гайды, собранные для гостя без профиля
 *   groups?: Record<string,string>,
 *   news?: Array<{ id, date, title, items }>,
 *   items?: { all: () => object[], get: (id) => object|null, lore: (id) => string[]|null },
 *   priceOf?: (id) => number,
 *   clock?: () => number,
 * }} deps
 */
export function createSeo(deps) {
  const clock = deps.clock || Date.now;
  const news = deps.news || [];
  const lastmod = news[0]?.date || null;
  let cache = { at: -Infinity, guides: [] };
  const guides = () => {
    if (clock() - cache.at > TTL) {
      let list = [];
      try { list = deps.guides() || []; } catch { list = cache.guides; }
      cache = { at: clock(), guides: list.filter(g => g && g.status !== 'error') };
    }
    return cache.guides;
  };
  // Карточки, которые стоит отдавать в поиск. Остальные открываются как раньше, но с noindex и без строки в карте сайта:
  // тысячи почти пустых страниц (скины, руны, 12 уровней одного миньона) занимают очередь обхода, и до гайдов робот не доходит.
  let itemCache = { at: -Infinity, list: [], ids: new Set() };
  const indexable = () => {
    if (!deps.items) return itemCache;
    if (clock() - itemCache.at > ITEMS_TTL || !itemCache.list.length) {
      const all = deps.items.all().filter(it => it?.id && !ITEM_SKIP.has(it.category) && ID_RE.test(it.id));
      // из уровней одной вещи — один: старшая книга и редкость питомца, первый миньон
      const top = new Map();
      for (const it of all) {
        const m = TIER_RE.exec(it.id);
        if (!m) continue;
        const key = m[1] + (m[3] || ''), n = Number(m[2] ?? m[4]), cur = top.get(key);
        if (!cur || (m[3] ? n < cur.n : n > cur.n)) top.set(key, { id: it.id, n });
      }
      const keep = new Set([...top.values()].map(x => x.id));
      const list = all.filter(it => {
        if (ITEM_THIN.has(it.category) || (TIER_RE.test(it.id) && !keep.has(it.id))) return false;
        const where = it.whereToGet || [];
        // материал без рецепта, дропа и продавца — страница из одной строки
        return it.category === 'material' ? where.some(w => w.kind !== 'other') : where.length > 0;
      });
      itemCache = { at: clock(), list, ids: new Set(list.map(it => it.id)) };
    }
    return itemCache;
  };
  // Мобы, NPC и острова из вики (deps.world). В поиск идут страницы с фактами: моб с дропом и NPC с магазином от трёх строк
  // (страница из одной строки — та же слабая карточка, что забивала очередь обхода), остров с мобами или NPC.
  const WORLD = { mob: ['mobs', 'mob', m => m[5] >= WORLD_MIN_ROWS], npc: ['npcs', 'npc', n => n[4] >= WORLD_MIN_ROWS], island: ['islands', 'island', i => i.mobs + i.npcs > 0] };
  let worldCache = { at: -Infinity, ids: { mob: new Set(), npc: new Set(), island: new Set() } };
  const worldIds = () => {
    if (deps.world && (clock() - worldCache.at > ITEMS_TTL || !worldCache.ids.island.size)) {
      const ids = {};
      for (const [kind, [list, , ok]] of Object.entries(WORLD)) {
        let all = [];
        try { all = deps.world[list]() || []; } catch { /* справочник ещё собирается */ }
        ids[kind] = new Set(all.filter(ok).map(x => x.id || x[0]).filter(id => id && ID_RE.test(id)));
      }
      worldCache = { at: clock(), ids };
    }
    return worldCache.ids;
  };
  const worldLink = (kind, id) => (kind === 'item' ? (indexable().ids.has(id) ? itemPath(id) : null) : worldIds()[kind]?.has(id) ? `/${kind}/${encodeURIComponent(id)}` : null);
  const islandLinks = en => {
    if (!deps.world) return '';
    let list = [];
    try { list = deps.world.islands() || []; } catch { return ''; }
    const rows = list.filter(i => worldIds().island.has(i.id)).map(i => `<li><a href="/island/${encodeURIComponent(i.id)}">${esc(i.name)}</a></li>`);
    return rows.length ? `<h2>${en ? 'Islands, mobs and NPCs' : 'Острова, мобы и NPC'}</h2><ul>${rows.join('')}</ul>` : '';
  };
  const itemName = (it, en) => (en ? it.nameEn : it.nameRu && it.nameRu !== it.nameEn ? `${it.nameRu} (${it.nameEn})` : it.nameEn);
  const itemLinks = (ids, en, max) => {
    const { ids: ok } = indexable(), seen = new Set(), out = [];
    for (const id of ids) {
      if (out.length >= max) break;
      if (!ok.has(id) || seen.has(id)) continue;
      seen.add(id);
      const it = deps.items.get(id);
      if (it) out.push(`<li><a href="${itemPath(id)}">${esc(itemName(it, en))}</a></li>`);
    }
    return out.length ? `<ul>${out.join('')}</ul>` : '';
  };
  /** Предметы, упомянутые в гайде (поля id, itemId, item), в порядке появления. */
  const guideItemIds = g => {
    const ids = [];
    if (!deps.items) return ids;
    const walk = v => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (!v || typeof v !== 'object') return;
      for (const [k, x] of Object.entries(v)) {
        if ((k === 'id' || k === 'itemId' || k === 'item') && typeof x === 'string' && ID_RE.test(x)) ids.push(x);
        else walk(x);
      }
    };
    walk(publicSections(g));
    return ids;
  };
  const wikiLinks = en => {
    if (!deps.items) return '';
    const price = id => deps.priceOf?.(id) || 0;
    return WIKI_LINK_GROUPS.map(([cat, ru, eng]) => {
      const ids = indexable().list.filter(it => it.category === cat).sort((a, b) => price(b.id) - price(a.id) || a.id.localeCompare(b.id)).map(it => it.id);
      const links = itemLinks(ids, en, WIKI_GROUP_LINKS);
      return links ? `<h2>${esc(en ? eng : ru)}</h2>${links}` : '';
    }).join('');
  };

  const guideTitle = g => tx`${g.title}: гайд по Hypixel SkyBlock`;
  const guideDesc = g => GUIDE_DESCRIPTIONS[g.id] || tx`Гайд «${g.title}» по Hypixel SkyBlock на русском.`;

  const nav = () => tx`<nav><a href="/">Главная</a> · ${SECTIONS.map(s => tx`<a href="${s.path}">${esc(s.h1)}</a>`).join(' · ')}</nav>`;
  const guideLinks = () => tx`<ul>${guides().map(g => tx`<li><a href="/guides/${encodeURIComponent(g.id)}">${esc(g.title)}</a> — ${esc(guideDesc(g))}</li>`).join('')}</ul>`;
  const crumbs = list => ({ '@type': 'BreadcrumbList', itemListElement: list.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: path })) });

  /** Страница по адресу → { path, page, sub?, item?, title, description, body, jsonld, ogType } или null. */
  function basePageFor(pathname, lang = 'ru') {
    let p;
    try { p = decodeURIComponent(String(pathname || '/')).replace(/\/+$/, '') || '/'; } catch { return null; }
    if (p === '/') {
      return {
        ...HOME, ogType: 'website',
        body: tx`<h1>${esc(HOME.h1)}</h1>${HOME.intro.map(t => tx`<p>${esc(t)}</p>`).join('')}<ul>${HOME.features.map(f => tx`<li>${esc(f)}</li>`).join('')}</ul>${nav()}<h2>Гайды</h2>${guideLinks()}`,
        jsonld: [{ '@type': 'WebSite', name: SITE_NAME, description: HOME.description, inLanguage: 'ru', url: '/' }],
      };
    }
    const sec = SECTIONS.find(s => s.path === p);
    if (sec) {
      let extra = '';
      if (sec.page === 'guides') extra = guideLinks();
      if (sec.page === 'wiki') extra = wikiLinks(lang === 'en') + islandLinks(lang === 'en');
      // Перевод — по исходной строке со ссылками (так она лежит в словаре), ссылки убираются уже после
      const T = x => (lang === 'en' ? getTranslator().tr(x) : x);
      if (sec.page === 'news') extra = news.slice(0, 30).map(e => tx`<article><h2>${esc(plainNews(T(e.title)))}</h2><p><time datetime="${esc(e.date)}">${esc(e.date)}</time></p><ul>${e.items.map(i => tx`<li>${esc(plainNews(T(i)))}</li>`).join('')}</ul></article>`).join('');
      return {
        ...sec, ogType: 'website',
        body: tx`<h1>${esc(sec.h1)}</h1>${sec.intro.map(t => tx`<p>${esc(t)}</p>`).join('')}${extra}${nav()}`,
        jsonld: [{ '@type': 'CollectionPage', name: sec.h1, description: sec.description, inLanguage: 'ru', url: sec.path }, crumbs([['Главная', '/'], [sec.h1, sec.path]])],
      };
    }
    let m = /^\/guides\/([a-z0-9-]{1,40})$/.exec(p);
    if (m) {
      const g = guides().find(x => x.id === m[1]);
      if (!g) return null;
      const path = `/guides/${g.id}`;
      const sections = publicSections(g).map(sectionHtml).filter(Boolean).join('');
      const items = itemLinks(guideItemIds(g), lang === 'en', GUIDE_ITEM_LINKS);
      return {
        path, page: 'guides', sub: g.id, title: guideTitle(g), description: guideDesc(g), ogType: 'article',
        body: tx`<article><h1>${esc(g.title)}</h1><p>${esc(guideDesc(g))}</p>${sections}${items ? `<section><h2>${lang === 'en' ? 'Items in this guide' : 'Предметы из гайда'}</h2>${items}</section>` : ''}</article>${nav()}`,
        jsonld: [
          { '@type': 'Article', headline: guideTitle(g), description: guideDesc(g), inLanguage: 'ru', url: path, ...(lastmod ? { dateModified: lastmod } : {}), author: { '@type': 'Organization', name: SITE_NAME }, about: 'Hypixel SkyBlock' },
          crumbs([['Главная', '/'], ['Гайды', '/guides'], [g.title, path]]),
        ],
      };
    }
    m = /^\/item\/(.+)$/.exec(p);
    if (m && deps.items && ID_RE.test(m[1])) {
      const it = deps.items.get(m[1]);
      if (!it || ITEM_SKIP.has(it.category)) return null;
      const path = itemPath(it.id);
      const en = lang === 'en';
      const lore = (en && deps.items.loreEn?.(it.id)) || deps.items.lore(it.id);
      const { name, html, description, facts } = itemParts(it, lore, deps.priceOf?.(it.id) || 0, lang);
      // Связанные предметы: из чего крафтится, что из него делают, соседи по линейке — так карточки ссылаются друг на друга
      const related = itemLinks([...(it.whereToGet || []).flatMap(w => (w.cost || []).map(c => c.id)), ...(it.upgradesFrom || []), ...(it.upgradesTo || []), ...(it.family || []), ...(it.usedIn || [])]
        .filter(id => id !== it.id), en, ITEM_RELATED_LINKS);
      return {
        noindex: !indexable().ids.has(it.id),
        path, page: 'wiki', item: it.id, title: tx`${name} — ${(it.categoryRu || 'предмет').toLowerCase()} в Hypixel SkyBlock: как получить и цена`, description, ogType: 'article',
        body: tx`<article>${html}${related ? `<h2>${en ? 'Related items' : 'Связанные предметы'}</h2>${related}` : ''}</article>${nav()}`,
        jsonld: [{
          '@type': 'WebPage', name, description, inLanguage: en ? 'en' : 'ru', url: path, isPartOf: { '@type': 'WebSite', name: SITE_NAME, url: '/' },
          about: { '@type': 'VideoGame', name: 'Hypixel SkyBlock' },
          mainEntity: { '@type': 'Thing', name: it.nameEn, ...(it.nameRu && it.nameRu !== it.nameEn && !en ? { alternateName: it.nameRu } : {}), description,
            additionalProperty: facts.map(([k, v]) => ({ '@type': 'PropertyValue', name: k, value: v })) },
        }, crumbs([['Главная', '/'], ['Вики', '/wiki'], [name, path]])],
      };
    }
    m = /^\/(mob|npc|island)\/([^/]+)$/.exec(p);
    if (m && deps.world && ID_RE.test(m[2])) {
      const kind = m[1], en = lang === 'en';
      let data = null;
      try { data = deps.world[WORLD[kind][1]](m[2]); } catch { /* справочник ещё собирается */ }
      if (!data) return null;
      const path = `/${kind}/${encodeURIComponent(data.id)}`;
      const { name, html, description, facts } = worldParts(kind, data, lang, worldLink);
      const label = { mob: ['моб', 'mob'], npc: ['NPC', 'NPC'], island: ['остров', 'island'] }[kind][en ? 1 : 0];
      return {
        noindex: !worldIds()[kind].has(data.id),
        path, page: 'wiki', world: kind, title: en ? `${name} — Hypixel SkyBlock ${label}` : tx`${name} — ${label} в Hypixel SkyBlock`, description, ogType: 'article',
        body: `<article>${html}</article>${nav()}`,
        jsonld: [{
          '@type': 'WebPage', name, description, inLanguage: en ? 'en' : 'ru', url: path, isPartOf: { '@type': 'WebSite', name: SITE_NAME, url: '/' },
          about: { '@type': 'VideoGame', name: 'Hypixel SkyBlock' },
          mainEntity: { '@type': kind === 'island' ? 'Place' : 'Thing', name, description, additionalProperty: facts.map(([k, v]) => ({ '@type': 'PropertyValue', name: k, value: v })) },
        }, crumbs([['Главная', '/'], ['Вики', '/wiki'], [name, path]])],
      };
    }
    return null;
  }

  // /en/ is a separate canonical document: its links and structured data must stay in English.
  function pageFor(pathname, lang = 'ru') {
    const page = basePageFor(pathname, lang);
    if (!page || lang !== 'en') return page;
    const localized = value => typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')
      ? (value === '/' ? '/en/' : `/en${value}`) : value;
    const walk = value => Array.isArray(value) ? value.map(walk)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, v]) =>
        [key, key === 'inLanguage' ? 'en' : key === 'url' || key === 'item' ? localized(v) : walk(v)])) : value;
    return { ...page,
      body: page.body.replace(/href="(\/(?!\/)[^"]*)"/g, (_, href) => `href="${localized(href)}"`),
      jsonld: walk(page.jsonld),
    };
  }

  const pageUrls = () => [{ path: '/', freq: 'daily', pri: '1.0' }, ...SECTIONS.map(s => ({ path: s.path, freq: 'daily', pri: '0.8' })),
    ...guides().map(g => ({ path: `/guides/${g.id}`, freq: 'weekly', pri: '0.9' }))].map(u => ({ ...u, lastmod }));
  const itemUrls = () => indexable().list.map(it => ({ path: itemPath(it.id), freq: 'weekly', pri: '0.5' }));
  const worldUrls = () => Object.entries(worldIds()).flatMap(([kind, ids]) => [...ids].map(id => ({ path: `/${kind}/${encodeURIComponent(id)}`, freq: 'weekly', pri: kind === 'island' ? '0.7' : '0.5' })));
  const urls = () => [...pageUrls(), ...worldUrls(), ...itemUrls()];

  // Карта сайта из двух файлов: разделы с гайдами и карточки предметов. Гайдов три десятка, и в одном файле
  // с тысячами карточек робот добирался до них неделями. /sitemap.xml — оглавление.
  const SITEMAP_PARTS = { pages: pageUrls, ...(deps.world ? { world: worldUrls } : {}), items: itemUrls };
  function sitemap(origin) {
    const row = name => tx`  <sitemap><loc>${esc(`${origin}/sitemap-${name}.xml`)}</loc>${lastmod ? tx`<lastmod>${lastmod}</lastmod>` : ''}</sitemap>`;
    return tx`<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${Object.keys(SITEMAP_PARTS).map(row).join('\n')}\n</sitemapindex>\n`;
  }
  // Каждая страница — на двух языках: / (русский) и /en/… (английский), со ссылками друг на друга (hreflang)
  function sitemapPart(origin, name) {
    if (!Object.hasOwn(SITEMAP_PARTS, name)) return null;
    const enPath = p => (p === '/' ? '/en/' : `/en${p}`);
    const alt = u => tx`<xhtml:link rel="alternate" hreflang="ru" href="${esc(origin + u.path)}"/><xhtml:link rel="alternate" hreflang="en" href="${esc(origin + enPath(u.path))}"/><xhtml:link rel="alternate" hreflang="x-default" href="${esc(origin + u.path)}"/>`;
    const row = (u, loc) => tx`  <url><loc>${esc(origin + loc)}</loc>${alt(u)}${u.lastmod ? tx`<lastmod>${u.lastmod}</lastmod>` : ''}<changefreq>${u.freq}</changefreq><priority>${u.pri}</priority></url>`;
    const rows = SITEMAP_PARTS[name]().flatMap(u => [row(u, u.path), row(u, enPath(u.path))]);
    return tx`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${rows.join('\n')}\n</urlset>\n`;
  }

  // Английская версия llms.txt: те же гайды, переведённые словарём core (как страницы /en/), ссылки ведут на /en/…
  let enCache = { src: null, guides: [] };
  const guidesEn = () => {
    const src = guides();
    if (enCache.src !== src) enCache = { src, guides: inLang('en', () => translateDeep(src)) };
    return enCache.guides;
  };
  const langKit = (origin, lang) => {
    const en = lang === 'en', t = getTranslator();
    return { en, base: en ? `${origin}/en` : origin, T: x => (en ? t.tr(x) : x), h: (ru, eng) => (en ? eng : ru), list: en ? guidesEn() : guides() };
  };

  function llms(origin, lang = 'ru') {
    const { en, base, T, h, list } = langKit(origin, lang);
    return [
      `# ${SITE_NAME} — ${T(HOME.h1)}`, '',
      `> ${T(HOME.description)}`, '',
      ...HOME.intro.map(T), '',
      h('## Разделы', '## Sections'), '',
      ...SECTIONS.map(s => `- [${T(s.h1)}](${base}${s.path}): ${T(s.description)}`), '',
      h('## Гайды', '## Guides'), '',
      ...list.map(g => `- [${g.title}](${base}/guides/${g.id}): ${T(guideDesc(g))}`), '',
      h('## Предметы', '## Items'), '',
      en ? `- Any item page: ${base}/item/<SkyBlock ID>, for example [Hyperion](${base}/item/HYPERION) — in-game description, stats, how to get it and current price.`
        : tx`- Карточка любого предмета: ${origin}/item/<SkyBlock ID>, например [Hyperion](${origin}/item/HYPERION) — русское описание, характеристики, как получить и цена.`,
      h(tx`- Все адреса: ${origin}/sitemap.xml`, `- All URLs: ${origin}/sitemap.xml`), '',
      h('## Полный текст', '## Full text'), '',
      en ? `- [All guides in one file](${base}/llms-full.txt)` : tx`- [Все гайды одним файлом](${origin}/llms-full.txt)`,
      en ? `- [Русская версия](${origin}/llms.txt)` : `- [English version](${origin}/en/llms.txt)`, '',
    ].join('\n');
  }

  function llmsFull(origin, lang = 'ru') {
    const { en, base, T, list } = langKit(origin, lang);
    const parts = en
      ? [`# ${SITE_NAME}: all Hypixel SkyBlock guides`, '', `> Source: ${base}/guides. Item, NPC and place names are as in the game.`, '']
      : [tx`# ${SITE_NAME}: все гайды по Hypixel SkyBlock на русском`, '', tx`> Источник: ${origin}/guides. Названия предметов, NPC и мест — по-английски, как в игре.`, ''];
    for (const g of list) {
      parts.push(`## ${g.title}`, '', en ? `URL: ${base}/guides/${g.id}` : tx`Адрес: ${origin}/guides/${g.id}`, '', T(guideDesc(g)), '');
      for (const s of publicSections(g)) { const md = sectionMd(s); if (md) parts.push(md, ''); }
    }
    return parts.join('\n');
  }

  return { pageFor, urls, pageUrls, sitemap, sitemapPart, llms, llmsFull, guides };
}

/** JSON-LD: относительные адреса → полные. */
export function jsonldScript(list, origin) {
  const abs = v => (typeof v === 'string' && v.startsWith('/') ? origin + v : v);
  const walk = x => (Array.isArray(x) ? x.map(walk) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'url' || k === 'item' ? abs(v) : walk(v)])) : x);
  const data = { '@context': 'https://schema.org', '@graph': walk(list) };
  return tx`<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
}

/**
 * IndexNow (Яндекс, Bing и др.): после обновления сайта сообщаем адреса страниц, чтобы их быстрее переобошли.
 * Шлём не чаще раза на версию сборки; ключ лежит по адресу /<KEY>.txt.
 */
export async function pingIndexNow({ origin, urls, build, store, fetchFn = globalThis.fetch, log = console }) {
  if (!origin || !/^https:\/\//.test(origin) || !urls.length || !fetchFn) return false;
  const stamp = `${build}:${urls.length}`;
  if (store.get() === stamp) return false;
  const host = new URL(origin).host;
  const body = JSON.stringify({ host, key: INDEXNOW_KEY, keyLocation: `${origin}/${INDEXNOW_KEY}.txt`, urlList: urls.slice(0, 10_000).map(u => origin + u) });
  let ok = false;
  for (const ep of ['https://yandex.com/indexnow', 'https://api.indexnow.org/indexnow']) {
    try {
      const r = await fetchFn(ep, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body, signal: AbortSignal.timeout(20_000) });
      if (r.ok || r.status === 202) ok = true; else log.warn?.(`[seo] IndexNow ${ep}: ${r.status}`);
    } catch (e) { log.warn?.(`[seo] IndexNow ${ep}: ${e.message}`); }
  }
  if (ok) store.set(stamp);
  return ok;
}
