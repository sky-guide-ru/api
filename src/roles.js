// Роли доступа на сайте — как роли на сервере Discord: название, цвет и набор прав.
// У человека может быть несколько ролей, права складываются. Владелец (admin) — вне ролей, у него всё.
// Хранятся в data/roles.json; кому какая роль выдана, лежит в самих аккаунтах (users.json и public-accounts.json).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Права, которые можно отдать роли, — по разделам сайта, каждое на одно действие.
 * needs: без какого права это действие не имеет смысла (ставится само). owner: что в разделе только у владельца при любой роли.
 */
export const SECTIONS = [
  { id: 'server', title: 'Сервер', perms: [
    { id: 'server.status', title: 'Состояние сайта', desc: 'Нагрузка, скорость, память и диск, обновления, внешние сервисы' },
    { id: 'server.visits', title: 'Посещения', desc: 'Сколько заходят, страны, откуда пришли, разделы, устройства' },
    { id: 'server.errors', title: 'Ошибки сайта', desc: 'Список ошибок у посетителей с подробностями' },
    { id: 'server.errors.resolve', title: 'Отмечать ошибку исправленной', desc: 'Кнопка «Исправлено — убрать»', needs: 'server.errors' },
    { id: 'server.hypixel', title: 'Расход ключа Hypixel', desc: 'Запросы к Hypixel по дням; сам ключ не виден' },
  ], owner: ['Почта и тревоги: адрес, проверочные письма, проверка DNS', 'Расход по ключам API'] },
  { id: 'feedback', title: 'Отзывы', perms: [
    { id: 'feedback.read', title: 'Читать отзывы', desc: 'Текст, страница и скриншот из «Сообщить об ошибке»' },
    { id: 'feedback.contacts', title: 'Видеть, кто написал', desc: 'Аккаунт автора и поле «Как связаться»', needs: 'feedback.read' },
    { id: 'feedback.status', title: 'Отмечать «Разобрано»', desc: 'И возвращать в новые', needs: 'feedback.read' },
    { id: 'feedback.delete', title: 'Удалять отзывы', desc: 'Насовсем', needs: 'feedback.read' },
    { id: 'leaderboard.hide', title: 'Убирать ник из рейтинга', desc: 'По просьбе игрока из отзыва, и возвращать', needs: 'feedback.read' },
  ], owner: ['Повторная отправка письма и проверка почты'] },
  { id: 'surveys', title: 'Опросы', perms: [
    { id: 'surveys.results', title: 'Смотреть итоги', desc: 'Сводка обоих опросов' },
    { id: 'surveys.export', title: 'Скачивать ответы', desc: 'CSV и JSON: там ники и аккаунты отвечавших', needs: 'surveys.results' },
    { id: 'surveys.toggle', title: 'Включать и выключать опросы', desc: 'Выключенный опрос не принимает ответы', needs: 'surveys.results' },
  ] },
  { id: 'catalog', title: 'Справочник', perms: [
    { id: 'catalog.report', title: 'Смотреть отчёт сборки', desc: 'Что заполнено, чего не хватает, что изменилось' },
    { id: 'catalog.rebuild', title: 'Пересобрать сейчас', desc: 'Сборка идёт пару минут, сайт работает', needs: 'catalog.report' },
    { id: 'catalog.facts', title: 'Править факты', desc: 'Дроп, требования, источники — с причиной и ссылкой', needs: 'catalog.report' },
    { id: 'catalog.review', title: 'Принимать правки на проверке', desc: 'Очередь из NEU, SkyHanni и вики — появится со слежением за Hypixel', needs: 'catalog.report' },
  ], owner: ['Снимать чужие правки фактов'] },
  { id: 'hypixelnews', title: 'Новости Hypixel', perms: [
    { id: 'hnews.read', title: 'Читать посты и черновики', desc: 'Посты Hypixel и пересказы до публикации' },
    { id: 'hnews.check', title: 'Проверить сейчас', desc: 'Новые посты сразу пересказывает ИИ за счёт ключа Claude', needs: 'hnews.read' },
    { id: 'hnews.edit', title: 'Править текст пересказа', desc: 'Русский и английский', needs: 'hnews.read' },
    { id: 'hnews.ai', title: 'Пересказать заново ИИ', desc: 'Каждый раз тратит деньги ключа Claude', needs: 'hnews.read' },
    { id: 'hnews.publish', title: 'Публиковать и снимать с сайта', desc: 'И пропускать ненужные посты', needs: 'hnews.read' },
  ] },
  { id: 'discordbot', title: 'Discord-бот', perms: [
    { id: 'discord.view', title: 'Смотреть настройки бота', desc: 'Каналы, роли и команды функций бота' },
    { id: 'discord.features', title: 'Менять каналы функций', desc: 'Включать, выключать, выбирать канал и кого пинговать', needs: 'discord.view' },
    { id: 'discord.create', title: 'Создавать каналы и роли', desc: 'Бот сам создаст их на сервере Discord', needs: 'discord.view' },
    { id: 'discord.test', title: 'Пробные сообщения', desc: 'Бот пишет проверку в каналы функций', needs: 'discord.view' },
  ], owner: ['Выбор сервера Discord, токен бота и вход через Discord', 'Роль после проверки в #verify', 'Тревоги о сбоях: канал и проверка'] },
  { id: 'plan', title: '«Что делать»', perms: [
    { id: 'plan.view', title: 'Смотреть редактор нод', desc: 'Граф целей и история правок' },
    { id: 'plan.edit', title: 'Сохранять свои правки', desc: 'С причиной; в истории всегда виден автор', needs: 'plan.view' },
  ], owner: ['Откат чужих правок'] },
  { id: 'ai', title: 'ИИ', perms: [
    { id: 'advisor.use', title: 'Чат ИИ-советчика', desc: 'Свой лимит на день; игрокам из Discord не открывается' },
    { id: 'claude.players', title: 'Профили игроков в Claude', desc: 'Через коннектор Sky Guide смотреть профили по нику' },
  ] },
];
/** Целиком только у владельца: никакой ролью не выдать */
export const OWNER_ONLY = ['Ключ Hypixel', 'Ключи API: выдача, лимиты, расход', 'Аккаунты, пароли и роли'];

/** Хоть одно из них открывает страницу «Сервер» */
export const SERVER_VIEW = ['server.status', 'server.visits', 'server.errors', 'server.hypixel'];
export const PERMS = SECTIONS.flatMap(s => s.perms.map(p => ({ ...p, section: s.id, sectionTitle: s.title })));
const NEEDS = new Map(PERMS.filter(p => p.needs).map(p => [p.id, p.needs]));
/** Прежние права → новые: «Страница „Сервер“» = то, что роль видела раньше; «Редактор» = смотреть + сохранять */
export const LEGACY = { 'server.view': ['server.status', 'server.visits', 'server.errors'], 'plan.edit': ['plan.view', 'plan.edit'] };
/** Права с тем, без чего они не работают */
export const withNeeds = perms => { const out = new Set(); for (const p of perms) for (const q of LEGACY[p] || [p]) { out.add(q); if (NEEDS.has(q)) out.add(NEEDS.get(q)); } return out; };
/** Кратко для списка ролей: «Сервер: состояние, посещения · ИИ: советчик» */
export function permSummary(perms) {
  const has = withNeeds(perms || []);
  return SECTIONS.map(s => { const t = s.perms.filter(p => has.has(p.id)); return t.length ? `${s.title}: ${t.length === s.perms.length ? 'всё' : t.length > 3 ? `${t.length} из ${s.perms.length}` : t.map(p => (/^[А-ЯЁ][а-яё]/.test(p.title) ? p.title[0].toLowerCase() + p.title.slice(1) : p.title)).join(', ')}` : null; }).filter(Boolean);
}
const PERM_IDS = new Set(PERMS.map(p => p.id));

/** Готовые роли: friend и viewer заменяют прежние «друг» и «просмотр сервера», удалить их нельзя */
export const PRESETS = [
  { id: 'friend', name: 'Друг', color: '#62d14b', perms: ['advisor.use'], builtin: true },
  { id: 'viewer', name: 'Просмотр сервера', color: '#5ec8ff', perms: ['server.status', 'server.visits', 'server.errors'], builtin: true },
  { id: 'plan-editor', name: 'Редактор графа', color: '#c792ea', perms: ['plan.view', 'plan.edit'] },
];

export const COLORS = ['#ffd25a', '#62d14b', '#5ec8ff', '#c792ea', '#ff7d6b', '#f78fb3', '#9aa0a6'];
const COLOR = /^#[0-9a-f]{6}$/i;

function clean({ name, color, perms }, prev = null) {
  const n = String(name ?? prev?.name ?? '').trim().replace(/\s+/g, ' ');
  if (!n || n.length > 30) throw new Error('Название роли: от 1 до 30 символов');
  const c = String(color ?? prev?.color ?? COLORS[2]).toLowerCase();
  if (!COLOR.test(c)) throw new Error('Цвет роли: вида #aabbcc');
  const list = [...withNeeds([].concat(perms ?? prev?.perms ?? []).map(String))];
  if (list.some(p => !PERM_IDS.has(p))) throw new Error('Неизвестное право');
  return { name: n, color: c, perms: list };
}

/** @param {{ file?: string|null }} o file: null — только в памяти (тесты) */
export function createRoleStore({ file = null } = {}) {
  let data = { version: 1, roles: [] };
  let fresh = true;
  if (file) {
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); if (!Array.isArray(data.roles)) throw new Error('битый файл'); fresh = false; }
    catch (e) {
      if (e.code !== 'ENOENT' && fs.existsSync(file)) { try { fs.copyFileSync(file, `${file}.broken-${Date.now()}`); } catch { /* */ } console.warn('[роли] data/roles.json не читается, создаю заново (копия рядом):', e.message); }
      data = { version: 1, roles: [] };
    }
  }
  let changed = false;
  if (fresh) { data.roles = PRESETS.map(r => ({ ...r, perms: [...r.perms] })); changed = true; }
  for (const p of PRESETS.filter(x => x.builtin)) if (!data.roles.some(r => r.id === p.id)) { data.roles.push({ ...p, perms: [...p.perms] }); changed = true; }
  for (const r of data.roles) if (PRESETS.some(p => p.id === r.id && p.builtin) && !r.builtin) { r.builtin = true; changed = true; }
  // Прежние общие права раскладываются на точечные (server.view, plan.edit без plan.view)
  for (const r of data.roles) { const next = [...withNeeds(r.perms || [])]; if (next.join() !== (r.perms || []).join()) { r.perms = next; changed = true; } }

  function save() {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 1));
    fs.renameSync(`${file}.tmp`, file);
  }
  if (changed) { try { save(); } catch (e) { console.warn('[роли] не удалось сохранить:', e.message); } }

  const byName = (name, exceptId) => data.roles.find(r => r.id !== exceptId && r.name.toLowerCase() === String(name).toLowerCase());
  const pub = r => ({ id: r.id, name: r.name, color: r.color, perms: [...r.perms], builtin: !!r.builtin });

  return {
    list: () => data.roles.map(pub),
    get: id => { const r = data.roles.find(x => x.id === id); return r ? pub(r) : null; },
    has: id => data.roles.some(r => r.id === id),
    /** Только существующие id, без повторов */
    known: ids => [...new Set([].concat(ids ?? []).map(String))].filter(id => data.roles.some(r => r.id === id)),
    create(input) {
      const v = clean(input);
      if (byName(v.name)) throw new Error('Роль с таким названием уже есть');
      if (data.roles.length >= 30) throw new Error('Ролей уже слишком много');
      const r = { id: `r${crypto.randomBytes(4).toString('hex')}`, ...v };
      data.roles.push(r); save();
      return pub(r);
    },
    update(id, input) {
      const r = data.roles.find(x => x.id === id);
      if (!r) throw new Error('Нет такой роли');
      const v = clean(input, r);
      if (byName(v.name, id)) throw new Error('Роль с таким названием уже есть');
      Object.assign(r, v); save();
      return pub(r);
    },
    remove(id) {
      const i = data.roles.findIndex(x => x.id === id);
      if (i < 0) throw new Error('Нет такой роли');
      if (data.roles[i].builtin) throw new Error('Готовые роли «Друг» и «Просмотр сервера» удалить нельзя, их можно только править');
      const [r] = data.roles.splice(i, 1); save();
      return pub(r);
    },
    /** Права набора ролей: Set из PERMS */
    permsOf(ids) {
      const out = new Set();
      for (const id of [].concat(ids ?? [])) { const r = data.roles.find(x => x.id === id); if (r) for (const p of r.perms) out.add(p); }
      return out;
    },
  };
}
