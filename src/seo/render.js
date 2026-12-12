import { tx } from '@sky-guide/core/i18n/msg.js';
import { getTranslator } from '@sky-guide/core/i18n/lang.js';
// Готовый текст страниц для поисковиков и нейросетей: HTML (кладётся в <div id="root">, пока сайт грузится) и Markdown (llms-full.txt).
// Браузер с JavaScript этот текст не показывает (html.js .seo-pre) — сайт сразу рисует свой раздел с тем же содержимым.

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const strip = s => String(s ?? '').replace(/§./g, '').trim();
/** Обрезать по слову, с многоточием */
export const clip = (s, n) => (s.length <= n ? s : `${s.slice(0, n).replace(/\s+\S*$/, '')}…`);
const cellText = c => (c && typeof c === 'object' ? strip(c.text) : strip(c));

// Разделы гайда, которые у гостя выходят пустыми («Твоя рыбалка в цифрах», «у тебя 0») — для поиска не нужны
const PERSONAL = /(^|\s)(тво[йяеи]|у тебя)(\s|$)/i;
const PERSONAL_COL = /^(пройдено|у тебя|есть|твой|твоя|сейчас)$/i;
const MAX_ROWS = 80;

function tableParts(s) {
  const cols = (s.columns || []).map(strip);
  const keep = cols.map(c => !PERSONAL_COL.test(c));
  const rows = (s.rows || []).slice(0, MAX_ROWS).map(r => r.map(cellText).filter((_, i) => keep[i] !== false));
  return { cols: cols.filter((_, i) => keep[i]), rows };
}

const textLines = s => (Array.isArray(s.text) ? s.text : s.text ? [s.text] : []).map(strip).filter(Boolean);

/** Разделы гайда, годные для поиска (без пустых личных). */
export function publicSections(guide) {
  return (guide?.sections || []).filter(s => s && !PERSONAL.test(s.title || ''));
}

/** Раздел гайда → HTML. */
export function sectionHtml(s) {
  const head = s.title ? `<h2>${esc(strip(s.title))}</h2>` : '';
  const note = s.note && s.kind !== 'steps' ? `<p>${esc(strip(s.note))}</p>` : '';
  let body = '';
  if (s.kind === 'text') body = textLines(s).map(t => `<p>${esc(t)}</p>`).join('');
  else if (s.kind === 'steps') body = `<ol>${(s.items || []).map(i => `<li><b>${esc(strip(i.title))}</b>${i.text ? ` — ${esc(strip(i.text))}` : ''}</li>`).join('')}</ol>`;
  else if (s.kind === 'checklist') body = `<ul>${(s.items || []).map(i => `<li>${esc(strip(i.text))}${i.hint && i.hint !== '—' ? ` — ${esc(strip(i.hint))}` : ''}</li>`).join('')}</ul>`;
  else if (s.kind === 'table') {
    const { cols, rows } = tableParts(s);
    body = `<table>${cols.length ? `<tr>${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr>` : ''}${rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;
  } else if (s.kind === 'tree') body = `<ul>${(s.perks || []).map(p => `<li><b>${esc(strip(p.name))}</b>${p.next || p.short ? ` — ${esc(strip(p.next || p.short))}` : ''}</li>`).join('')}</ul>`;
  else if (s.kind === 'sources') {
    const links = [...(s.data || []), ...(s.wiki || []), ...(s.videos || []).map(v => ({ title: v.label || v.title, url: v.url || (v.id ? `https://www.youtube.com/watch?v=${v.id}` : '') }))].filter(l => l.url);
    body = `<ul>${links.map(l => `<li><a href="${esc(l.url)}" rel="nofollow noopener">${esc(strip(l.title))}</a></li>`).join('')}</ul>`;
  } else if (Array.isArray(s.items)) body = `<ul>${s.items.map(i => `<li>${esc(strip(typeof i === 'string' ? i : i.text || i.title))}</li>`).join('')}</ul>`;
  return body ? `<section>${head}${note}${body}</section>` : '';
}

/** Раздел гайда → Markdown (для llms-full.txt). */
export function sectionMd(s) {
  const out = [];
  if (s.title) out.push(`### ${strip(s.title)}`);
  if (s.kind === 'text') out.push(...textLines(s));
  else if (s.kind === 'steps') (s.items || []).forEach((i, n) => out.push(`${n + 1}. **${strip(i.title)}**${i.text ? ` — ${strip(i.text)}` : ''}`));
  else if (s.kind === 'checklist') (s.items || []).forEach(i => out.push(`- ${strip(i.text)}${i.hint && i.hint !== '—' ? ` — ${strip(i.hint)}` : ''}`));
  else if (s.kind === 'table') {
    const { cols, rows } = tableParts(s);
    const fix = t => String(t).replace(/\|/g, '/').replace(/\n/g, ' ');
    if (cols.length) out.push(`| ${cols.map(fix).join(' | ')} |`, `|${cols.map(() => '---').join('|')}|`);
    rows.forEach(r => out.push(`| ${r.map(fix).join(' | ')} |`));
  } else if (s.kind === 'tree') (s.perks || []).forEach(p => out.push(`- **${strip(p.name)}**${p.next || p.short ? ` — ${strip(p.next || p.short)}` : ''}`));
  else if (s.kind === 'sources') {
    [...(s.data || []), ...(s.wiki || [])].forEach(l => l.url && out.push(`- [${strip(l.title)}](${l.url})`));
    (s.videos || []).forEach(v => { const url = v.url || (v.id ? `https://www.youtube.com/watch?v=${v.id}` : ''); if (url) out.push(`- [${strip(v.label || v.title)}](${url})`); });
  }
  return out.length > (s.title ? 1 : 0) ? out.join('\n') : '';
}

/** Карточка предмета → { html, md, description }. */
export function itemParts(it, lore, price, lang = 'ru') {
  // Английская версия — своя страница, а не копия русской: имя и описание из игры по-английски, русского описания нет.
  // Иначе Google видит на /en/item/… тот же русский текст и считает страницу дублем /item/… («канонические не совпадают»)
  const en = lang === 'en';
  const name = en ? it.nameEn : it.nameRu && it.nameRu !== it.nameEn ? `${it.nameRu} (${it.nameEn})` : it.nameEn;
  const type = it.typeRu || it.categoryRu || '';
  const kind = [it.rarityRu, (en ? getTranslator().tr(type) : type).toLowerCase()].filter(Boolean).join(' ');
  const h = (ru, eng) => (en ? eng : ru);
  const desc = en ? '' : strip(it.descriptionRu || '');
  const where = (it.whereToGet || []).map(w => strip(w.textRu)).filter(Boolean);
  const loreLines = (lore || []).map(strip);
  const priceLine = price > 0 ? tx`Примерная цена сейчас: ${Math.round(price).toLocaleString('ru-RU')} монет.` : '';
  const description = clip([tx`${name}${kind ? ` — ${kind.toLowerCase()}` : ''} в Hypixel SkyBlock.`, priceLine, desc || where[0] || ''].filter(Boolean).join(' '), 220);
  const html = [
    `<h1>${esc(name)}</h1>`,
    en ? `<p>${[it.rarityRu, it.typeRu || it.categoryRu].filter(Boolean).map(x => `<span>${esc(x)}</span>`).join(' · ')}</p>`
      : kind ? `<p>${esc(kind[0].toUpperCase() + kind.slice(1))}${it.categoryRu ? ` · ${esc(it.categoryRu)}` : ''}</p>` : '',
    desc ? `<p>${esc(desc)}</p>` : '',
    priceLine ? `<p>${esc(priceLine)}</p>` : '',
    loreLines.length ? `<h2>${h('Описание в игре', 'In-game description')}</h2><pre>${esc(loreLines.join('\n'))}</pre>` : '',
    where.length ? `<h2>${esc(h(`Как получить ${it.nameEn}`, `How to get ${it.nameEn}`))}</h2><ul>${where.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : '',
    (it.requirementsRu || []).length ? `<h2>${h('Требования', 'Requirements')}</h2><ul>${it.requirementsRu.map(r => `<li>${esc(strip(r))}</li>`).join('')}</ul>` : '',
  ].join('');
  // Факты карточки для разметки schema.org: поисковики и нейросети берут их без разбора текста
  const facts = [[h('Редкость', 'Rarity'), it.rarityRu], [h('Тип', 'Type'), en && type ? getTranslator().tr(type) : type],
    [h('Цена, монет', 'Price, coins'), price > 0 ? Math.round(price) : ''], ['SkyBlock ID', it.id]].filter(f => f[1]);
  return { name, html, description, facts };
}

const pct = c => (c >= 1 ? '100%' : `${Number((c * 100).toPrecision(3))}%`);
const MOB_TYPE = { slayer: ['босс Slayer', 'Slayer boss'], boss: ['босс', 'boss'], miniboss: ['мини-босс', 'miniboss'], dungeon: ['моб Dungeons', 'Dungeons mob'], mob: ['моб', 'mob'] };
const MAX_LIST = 120;

/**
 * Моб, NPC или остров из вики (core/wiki world.js) → { name, html, description, facts }.
 * Названия в игре английские, поэтому русская и английская страницы различаются подписями и связками.
 * @param {'mob'|'npc'|'island'} kind
 * @param {(kind: string, id: string) => string|null} link адрес страницы, если она есть на сайте
 */
export function worldParts(kind, p, lang = 'ru', link = () => null) {
  const en = lang === 'en', h = (ru, eng) => (en ? eng : ru);
  const num = n => Math.round(n).toLocaleString(en ? 'en-US' : 'ru-RU');
  const a = (k, id, text) => { const href = id && link(k, id); return href ? `<a href="${href}">${esc(text)}</a>` : esc(text); };
  const item = x => a('item', x.id, x.name) + (x.count > 1 ? ` ×${x.count}` : '');
  const isl = p.island ? a('island', p.island.id, p.island.name) : '';
  const out = [`<h1>${esc(p.name)}</h1>`], facts = [];
  let description = '';
  if (kind === 'mob') {
    const type = MOB_TYPE[p.type] || MOB_TYPE.mob, drops = p.drops || [];
    const cap = t => t[0].toUpperCase() + t.slice(1);
    out.push(`<p>${esc(cap(h(type[0], type[1])))} Hypixel SkyBlock${p.level ? h(`, уровень ${p.level}`, `, level ${p.level}`) : ''}${isl ? h(`. Остров: ${isl}`, `. Island: ${isl}`) : ''}.</p>`);
    const r = p.reward || {}, rew = [[h('монет', 'coins'), r.coins], ['Combat XP', r.combatXp], ['Slayer XP', r.xp], ['Fishing XP', r.fishingXp]].filter(x => x[1] > 0);
    if (rew.length) out.push(`<p>${h('За убийство', 'Per kill')}: ${rew.map(([k, v]) => `${num(v)} ${esc(k)}`).join(', ')}.</p>`);
    if (drops.length) {
      out.push(`<h2>${esc(h(`Дроп ${p.name}`, `${p.name} drops`))}</h2><table><tr><th>${h('Предмет', 'Item')}</th><th>${h('Шанс', 'Chance')}</th></tr>`
        + drops.slice(0, MAX_LIST).map(d => `<tr><td>${item({ ...d.item })}</td><td>${d.chance != null ? pct(d.chance) : esc(strip(d.text) || '—')}${d.perName ? ` · ${esc(strip(d.perName))}` : ''}</td></tr>`).join('') + '</table>');
    }
    const vars = (p.variants || []).filter(v => v.id !== p.id);
    if (vars.length) out.push(`<h2>${h('Другие уровни', 'Other tiers')}</h2><ul>${vars.map(v => `<li>${a('mob', v.id, v.name)}${v.level ? h(` — уровень ${v.level}`, ` — level ${v.level}`) : ''}</li>`).join('')}</ul>`);
    if ((p.warps || []).length) out.push(`<p>${h('Ближайшие варпы', 'Nearest warps')}: ${p.warps.map(w => `/warp ${esc(w)}`).join(', ')}.</p>`);
    facts.push([h('Тип', 'Type'), h(type[0], type[1])], [h('Уровень', 'Level'), p.level], [h('Остров', 'Island'), p.island?.name], ...rew.map(([k, v]) => [k, v]));
    const top = drops.filter(d => d.chance != null && d.chance < 1).slice(-3).map(d => d.item.name);
    description = clip(h(`${p.name} — ${type[0]} в Hypixel SkyBlock${p.level ? `, уровень ${p.level}` : ''}${p.island ? `, остров ${p.island.name}` : ''}. Весь дроп с шансами${top.length ? `: ${top.join(', ')}` : ''}.`,
      `${p.name} is a ${type[1]} in Hypixel SkyBlock${p.level ? `, level ${p.level}` : ''}${p.island ? `, found on ${p.island.name}` : ''}. Full drop table with chances${top.length ? `: ${top.join(', ')}` : ''}.`), 220);
  } else if (kind === 'npc') {
    const pos = p.pos ? `${p.pos.x}, ${p.pos.y}, ${p.pos.z}` : '';
    out.push(`<p>NPC Hypixel SkyBlock${isl ? h(`. Остров: ${isl}`, `. Island: ${isl}`) : ''}${pos ? h(`. Координаты: ${pos}`, `. Coordinates: ${pos}`) : ''}${p.warp?.warp ? h(`. Ближайший варп: /warp ${esc(p.warp.warp)}, ${p.warp.dist} блоков`, `. Nearest warp: /warp ${esc(p.warp.warp)}, ${p.warp.dist} blocks away`) : ''}.</p>`);
    const groups = p.shop || [];
    if (groups.length) {
      out.push(`<h2>${esc(h(`Что продаёт ${p.name}`, `What ${p.name} sells`))}</h2>`);
      let left = MAX_LIST;
      for (const g of groups) {
        const rows = (g.items || []).slice(0, left); left -= rows.length;
        if (!rows.length) break;
        out.push(`${g.group ? `<h3>${esc(strip(g.group))}</h3>` : ''}<table><tr><th>${h('Предмет', 'Item')}</th><th>${h('Цена', 'Price')}</th></tr>${rows.map(x => `<tr><td>${item(x.item)}</td><td>${[x.coins > 0 ? `${num(x.coins)} ${h('монет', 'coins')}` : '', ...(x.inputs || []).map(i => `${i.count > 1 ? `${num(i.count)}× ` : ''}${esc(i.name || i.id)}`)].filter(Boolean).join(' + ') || '—'}</td></tr>`).join('')}</table>`);
      }
    }
    facts.push([h('Остров', 'Island'), p.island?.name], [h('Координаты', 'Coordinates'), pos], [h('Товаров', 'Items sold'), p.shopCount || '']);
    const first = groups.flatMap(g => g.items || []).slice(0, 3).map(x => x.item.name);
    description = clip(h(`${p.name} — NPC в Hypixel SkyBlock${p.island ? `, остров ${p.island.name}` : ''}${pos ? `, координаты ${pos}` : ''}.${first.length ? ` Продаёт: ${first.join(', ')} и другое, с ценами.` : ''}`,
      `${p.name} is an NPC in Hypixel SkyBlock${p.island ? ` on ${p.island.name}` : ''}${pos ? ` at ${pos}` : ''}.${first.length ? ` Sells ${first.join(', ')} and more, with prices.` : ''}`), 220);
  } else {
    const mobs = (p.mobGroups || []).flatMap(g => g.mobs || []), npcs = p.npcs || [];
    out.push(`<p>${h('Остров Hypixel SkyBlock', 'A Hypixel SkyBlock island')}${p.souls ? `. Fairy Souls: ${p.souls}` : ''}${mobs.length ? h(`. Мобов: ${p.mobCount || mobs.length}`, `. Mobs: ${p.mobCount || mobs.length}`) : ''}${npcs.length ? `. NPC: ${npcs.length}` : ''}.</p>`);
    if ((p.warps || []).length) out.push(`<p>${h('Варпы', 'Warps')}: ${p.warps.map(w => `/warp ${esc(w.warp)}`).join(', ')}.</p>`);
    if ((p.travel || []).length) out.push(`<p>${h('Как попасть: портал с', 'How to get there: portal from')} ${p.travel.map(t => a('island', t.from.id, t.from.name)).join(', ')}.</p>`);
    if (mobs.length) out.push(`<h2>${esc(h(`Мобы на ${p.name}`, `Mobs on ${p.name}`))}</h2><ul>${mobs.slice(0, MAX_LIST).map(m => `<li>${a('mob', m.id, m.name)}${m.level ? h(` — уровень ${m.level}`, ` — level ${m.level}`) : ''}</li>`).join('')}</ul>`);
    if (npcs.length) out.push(`<h2>${esc(h(`NPC на ${p.name}`, `NPCs on ${p.name}`))}</h2><ul>${npcs.slice(0, MAX_LIST).map(n => `<li>${a('npc', n.id, n.name)}${n.shop ? h(` — магазин, товаров: ${n.shop}`, ` — shop, ${n.shop} items`) : ''}</li>`).join('')}</ul>`);
    if ((p.highlights || []).length) out.push(`<h2>${h('Ценный дроп', 'Notable drops')}</h2><ul>${p.highlights.map(x => `<li>${item(x.item)}${x.from ? ` — ${a('mob', x.from.id, x.from.name)}` : ''}</li>`).join('')}</ul>`);
    facts.push(['Fairy Souls', p.souls], [h('Мобов', 'Mobs'), p.mobCount || mobs.length], ['NPC', npcs.length], [h('Варпы', 'Warps'), (p.warps || []).map(w => w.warp).join(', ')]);
    description = clip(h(`${p.name} — остров Hypixel SkyBlock: ${p.mobCount || mobs.length} мобов, ${npcs.length} NPC${p.souls ? `, ${p.souls} Fairy Souls` : ''}. Список мобов с дропом, магазины NPC и варпы.`,
      `${p.name} is a Hypixel SkyBlock island with ${p.mobCount || mobs.length} mobs, ${npcs.length} NPCs${p.souls ? ` and ${p.souls} Fairy Souls` : ''}. Mob list with drops, NPC shops and warps.`), 220);
  }
  return { name: p.name, html: out.join(''), description, facts: facts.filter(f => f[1] || f[1] === 0).filter(f => f[1] !== '') };
}
