// Роли доступа на сайте — как роли на сервере Discord: название, цвет и набор прав.
// У человека может быть несколько ролей, права складываются. Владелец (admin) — вне ролей, у него всё.
// Хранятся в data/roles.json; кому какая роль выдана, лежит в самих аккаунтах (users.json и public-accounts.json).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** Права, которые можно отдать роли. Остальное (откат чужих правок, аккаунты и роли, ключи, настройки) — только владельцу. */
export const PERMS = [
  { id: 'plan.edit', title: 'Редактор «Что делать»', desc: 'Открывать редактор нод и сохранять правки. В истории всегда виден автор.' },
  { id: 'server.view', title: 'Страница «Сервер»', desc: 'Смотреть нагрузку и состояние сайта, без настроек.' },
  { id: 'advisor.use', title: 'ИИ-советчик', desc: 'Чат советчика со своим лимитом на день. Игрокам из Discord советчик не открывается.' },
  { id: 'claude.players', title: 'Claude: профили игроков', desc: 'Через коннектор Sky Guide в Claude смотреть профили игроков по нику (как на сайте). Справочник, рынок и гайды коннектор даёт всем аккаунтам.' },
];
const PERM_IDS = new Set(PERMS.map(p => p.id));

/** Готовые роли: friend и viewer заменяют прежние «друг» и «просмотр сервера», удалить их нельзя */
export const PRESETS = [
  { id: 'friend', name: 'Друг', color: '#62d14b', perms: ['advisor.use'], builtin: true },
  { id: 'viewer', name: 'Просмотр сервера', color: '#5ec8ff', perms: ['server.view'], builtin: true },
  { id: 'plan-editor', name: 'Редактор графа', color: '#c792ea', perms: ['plan.edit'] },
];

export const COLORS = ['#ffd25a', '#62d14b', '#5ec8ff', '#c792ea', '#ff7d6b', '#f78fb3', '#9aa0a6'];
const COLOR = /^#[0-9a-f]{6}$/i;

function clean({ name, color, perms }, prev = null) {
  const n = String(name ?? prev?.name ?? '').trim().replace(/\s+/g, ' ');
  if (!n || n.length > 30) throw new Error('Название роли: от 1 до 30 символов');
  const c = String(color ?? prev?.color ?? COLORS[2]).toLowerCase();
  if (!COLOR.test(c)) throw new Error('Цвет роли: вида #aabbcc');
  const list = [...new Set([].concat(perms ?? prev?.perms ?? []).map(String))];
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
