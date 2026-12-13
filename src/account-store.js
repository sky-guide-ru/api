import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Fail closed on corrupt identity files. Never silently discard accounts or bindings.
export function jsonStore(file, initial) {
  let data = structuredClone(initial);
  if (file && fs.existsSync(file)) data = JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    get: () => data,
    set(next) {
      if (file) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const temporary = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
        try {
          fs.writeFileSync(temporary, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
          fs.renameSync(temporary, file);
        } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
      }
      data = next;
    },
  };
}

const UUID = /^[a-f0-9]{32}$/;
const KEY = /^(global|profile\/[a-f0-9]{32})\/[a-zA-Z0-9_.:@,\/-]{1,4096}$/;
const hash = token => crypto.createHash('sha256').update(token).digest('hex');
export const normalizeUuid = uuid => String(uuid || '').replace(/-/g, '').toLowerCase();

export function createAccountStore({ file = null, clock = Date.now } = {}) {
  const db = jsonStore(file, { accounts: {}, sessions: {}, preferences: {} });
  const plain = value => value && typeof value === 'object' && !Array.isArray(value);
  const loaded = db.get();
  if (!plain(loaded) || !['accounts', 'sessions', 'preferences'].every(key => plain(loaded[key]))
    || Object.entries(loaded.accounts).some(([id, a]) => !plain(a) || a.discordId !== id || !/^[0-9]{16,22}$/.test(id) || !UUID.test(a.uuid) || typeof a.username !== 'string' || !/^[A-Za-z0-9_]{1,16}$/.test(a.name))
    || new Set(Object.values(loaded.accounts).map(a => a.uuid)).size !== Object.keys(loaded.accounts).length
    || Object.entries(loaded.sessions).some(([id, s]) => !/^[a-f0-9]{64}$/.test(id) || !plain(s) || !Number.isFinite(s.expires) || !loaded.accounts[s.discordId])
    || Object.entries(loaded.preferences).some(([uuid, d]) => !UUID.test(uuid) || !plain(d) || !Number.isSafeInteger(d.revision) || d.revision < 0 || !plain(d.entries))) throw new Error('Invalid account store');
  const copy = () => structuredClone(db.get());
  return {
    byDiscord(id) { return structuredClone(db.get().accounts[id] || null); },
    bind(user, mc) {
      const uuid = normalizeUuid(mc.uuid);
      if (!UUID.test(uuid) || !/^[0-9]{16,22}$/.test(user.id) || !/^[A-Za-z0-9_]{1,16}$/.test(mc.name)) throw new Error('Invalid identity');
      const data = copy();
      const existing = data.accounts[user.id];
      // Relinking must not silently switch the owner of saved data or invalidate another Discord identity.
      if ((existing && existing.uuid !== uuid) || Object.entries(data.accounts).some(([id, a]) => id !== user.id && a.uuid === uuid)) return null;
      // firstAt — первый вход на сайт (у записей до 13.12.2026 его нет: тогда дата не записывалась), lastAt — последний вход
      const firstAt = existing ? existing.firstAt : clock();
      const account = { discordId: user.id, username: String(user.username).slice(0, 80), uuid, name: mc.name, ...(existing?.roles?.length ? { roles: existing.roles } : {}), ...(firstAt ? { firstAt } : {}), lastAt: clock() };
      data.accounts[user.id] = account; db.set(data); return account;
    },
    /** Все, кто входил через Discord: для страницы «Аккаунт» владельца (выдача ролей) */
    list() {
      // Последний вход для старых записей без lastAt — по самой свежей живой сессии (сессия живёт 30 дней с момента входа)
      const sessionAt = {};
      for (const s of Object.values(db.get().sessions)) sessionAt[s.discordId] = Math.max(sessionAt[s.discordId] || 0, s.expires - 30 * 86400_000);
      return Object.values(db.get().accounts).map(a => ({ discordId: a.discordId, username: a.username, name: a.name, uuid: a.uuid, roles: [...(a.roles || [])],
        firstAt: a.firstAt || null, lastAt: a.lastAt || sessionAt[a.discordId] || null }));
    },
    setRoles(discordId, roles) {
      const data = copy(), a = data.accounts[discordId];
      if (!a) return null;
      a.roles = [...new Set([].concat(roles ?? []).map(String))];
      if (!a.roles.length) delete a.roles;
      db.set(data); return structuredClone(a);
    },
    dropRole(id) {
      const data = copy(); let n = 0;
      for (const a of Object.values(data.accounts)) if (a.roles?.includes(id)) { a.roles = a.roles.filter(x => x !== id); if (!a.roles.length) delete a.roles; n++; }
      if (n) db.set(data);
      return n;
    },
    session(account) {
      const token = crypto.randomBytes(32).toString('base64url'), data = copy();
      for (const [id, session] of Object.entries(data.sessions)) if (session.expires <= clock()) delete data.sessions[id];
      data.sessions[hash(token)] = { discordId: account.discordId, expires: clock() + 30 * 86400_000 };
      db.set(data); return token;
    },
    identity(token) {
      if (!token || token.length > 100) return null;
      const session = db.get().sessions[hash(token)];
      return session?.expires > clock() ? structuredClone(db.get().accounts[session.discordId] || null) : null;
    },
    revoke(token) { const data = copy(); delete data.sessions[hash(String(token || ''))]; db.set(data); },
    read(uuid) { return structuredClone(db.get().preferences[normalizeUuid(uuid)] || { revision: 0, entries: {} }); },
    write(uuid, { revision, entries, importing = false, legacyProfile }) {
      uuid = normalizeUuid(uuid);
      if (!UUID.test(uuid) || !entries || typeof entries !== 'object' || Array.isArray(entries) || Object.keys(entries).length > 5000
        || Buffer.byteLength(JSON.stringify(entries)) > 1_500_000) throw new Error('Invalid preferences');
      const data = copy(), doc = data.preferences[uuid] || { revision: 0, entries: {} };
      if (!importing && revision !== doc.revision) return null;
      if (legacyProfile !== undefined) {
        if (!UUID.test(legacyProfile)) throw new Error('Invalid legacy profile');
        doc.legacySoulsProfile ||= legacyProfile;
      }
      for (const [key, value] of Object.entries(entries)) {
        if (!KEY.test(key) || /(?:^|\/)(__proto__|constructor|prototype)(?:\/|$)/.test(key) || JSON.stringify(value).length > 900_000) throw new Error('Invalid preference');
        if (!importing || !Object.hasOwn(doc.entries, key)) doc.entries[key] = value;
      }
      if (Object.keys(doc.entries).length > 10_000 || Buffer.byteLength(JSON.stringify(doc.entries)) > 2_000_000) throw new Error('Too many preferences');
      doc.revision++; data.preferences[uuid] = doc; db.set(data); return structuredClone(doc);
    },
  };
}
