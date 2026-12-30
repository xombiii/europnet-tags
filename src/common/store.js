/*
 * Couche de données partagée entre le content script, le popup,
 * la page d'options et le script d'arrière-plan.
 *
 * Stockage (browser.storage.local) :
 *   tags        : { "<pseudo en minuscules>": { nick, tag, note, updatedAt, aliasOf? } }
 *   settings    : voir DEFAULT_SETTINGS
 *   seen        : historique local des pseudos vus { "<pseudo>": { nick, age, city, first, last, count } }
 *   aliasIgnore : alias écartés { "<candidat>|<pseudo tagué>": horodatage }
 *   archived    : conversations archivées (masquées dans la barre de gauche) { "<pseudo>": { nick, at } }
 *   contacts    : gens avec qui une conversation privée a été ouverte { "<pseudo>": { nick, first, last } }
 *   lastBackupAt: date de la dernière sauvegarde JSON (pas incluse dans la sauvegarde)
 */
(function (global) {
  'use strict';

  const api = global.browser || global.chrome;

  const TAGS = {
    green: { id: 'green', label: 'Fiable', color: '#22c55e' },
    yellow: { id: 'yellow', label: 'Prudence', color: '#f59e0b' },
    red: { id: 'red', label: 'À éviter', color: '#ef4444' }
  };

  const TAG_ORDER = ['green', 'yellow', 'red'];

  /* Sélecteurs par défaut : classes connues de Kiwi IRC (le tchat EuropNet en
     est dérivé) puis motifs génériques. Ils sont volontairement larges :
     `isValidNick()` filtre ensuite ce qui n'est pas un pseudo. */
  const DEFAULT_SELECTORS = [
    /* Kiwi IRC — messages */
    '.kiwi-messagelist-nick',
    '.kiwi-message-nick',
    '.kiwi-messagelist-message .kiwi-nick',
    /* Kiwi IRC — liste des membres */
    '.kiwi-nicklist-user-nick',
    '.kiwi-nicklist-user .kiwi-nicklist-user-nick',
    '.kiwi-userbox-nick',
    /* Kiwi IRC — barre latérale (salons / messages privés) */
    '.kiwi-statebrowser-channel-name',
    '.kiwi-statebrowser-channel-label',
    /* Motifs génériques */
    '[data-nick]',
    '[data-nickname]',
    '[data-username]',
    '[class*="nick" i]',
    '[class*="username" i]',
    '[class*="user-name" i]',
    '[class*="member-name" i]'
  ];

  /* Mots par défaut des filtres de profils (voir filters.js pour la syntaxe). */
  const DEFAULT_COUPLE_WORDS = ['couple', 'cpl', 'lui et elle'];
  const DEFAULT_TRANS_WORDS = ['^trans', 'travesti', '=trav', '=travs', 'tgirl', 't girl', 'shemale', 'ladyboy'];

  /* Messages rapides par défaut ({nick} = pseudo de la conversation). */
  const DEFAULT_QUICK_MESSAGES = [
    'Salut {nick}, ça va ?',
    'Coucou ! Tu cherches quoi sur le chat ?',
    'Désolé, je ne pense pas que ça matche. Bonne soirée !'
  ];

  const DEFAULT_SETTINGS = {
    showInMessages: true,
    showInNicklist: true,
    showInSidebar: true,
    showWhisperFlag: true,
    hideWhispered: false,
    detectAliases: true,
    highlightUnread: true,
    unreadToTop: true,
    unreadSelectors: [],
    blockCouples: true,
    blockTrans: true,
    blockCustom: true,
    coupleWords: DEFAULT_COUPLE_WORDS.slice(),
    transWords: DEFAULT_TRANS_WORDS.slice(),
    customWords: [],
    blockInLocation: true,
    ageFilter: true,
    ageMin: null,
    ageMax: 40,
    quickReplies: true,
    quickSend: true,
    quickMessages: DEFAULT_QUICK_MESSAGES.slice(),
    rememberContacts: true,
    contactsAsWhispered: false,
    triageEnabled: true,
    triageOpens: true,
    triageRedArchives: false,
    archiveEnabled: true,
    archiveShowUnread: true,
    showArchived: false,
    badgeSize: 10,
    showNoteTooltip: true,
    contextMenuEnabled: true,
    customSelectors: [],
    disabledSelectors: []
  };

  function normalize(nick) {
    return String(nick || '').trim().toLowerCase();
  }

  async function loadAll() {
    const data = await api.storage.local.get({ tags: {}, settings: {}, aliasIgnore: {}, archived: {} });
    return {
      tags: data.tags || {},
      settings: Object.assign({}, DEFAULT_SETTINGS, data.settings || {}),
      aliasIgnore: data.aliasIgnore || {},
      archived: data.archived || {}
    };
  }

  async function loadSettings() {
    const data = await api.storage.local.get({ settings: {} });
    return Object.assign({}, DEFAULT_SETTINGS, data.settings || {});
  }

  async function saveSettings(patch) {
    const settings = Object.assign(await loadSettings(), patch);
    await api.storage.local.set({ settings });
    return settings;
  }

  async function loadTags() {
    const data = await api.storage.local.get({ tags: {} });
    return data.tags || {};
  }

  /* extra : { aliasOf } — pseudo tagué dont celui-ci est un alias. */
  async function setTag(nick, tag, note, extra) {
    const key = normalize(nick);
    if (!key) return null;
    const tags = await loadTags();
    const previous = tags[key] || {};
    const entry = {
      nick: String(nick).trim() || previous.nick || key,
      tag: tag || previous.tag || null,
      note: note !== undefined ? String(note || '') : (previous.note || ''),
      updatedAt: Date.now()
    };
    const aliasOf = extra && extra.aliasOf !== undefined ? extra.aliasOf : previous.aliasOf;
    if (aliasOf) entry.aliasOf = String(aliasOf);
    if (!entry.tag && !entry.note) {
      delete tags[key];
    } else {
      tags[key] = entry;
    }
    await api.storage.local.set({ tags });
    return tags[key] || null;
  }

  async function removeTag(nick) {
    const key = normalize(nick);
    const tags = await loadTags();
    if (!(key in tags)) return false;
    delete tags[key];
    await api.storage.local.set({ tags });
    return true;
  }

  /* Remet l'entrée d'un pseudo telle qu'elle était (null = aucune) : annulation du tri rapide. */
  async function restoreTag(nick, entry) {
    const tags = await loadTags();
    if (entry) tags[normalize(nick)] = entry;
    else delete tags[normalize(nick)];
    await api.storage.local.set({ tags });
  }

  async function replaceTags(tags) {
    await api.storage.local.set({ tags: tags || {} });
  }

  /* Fusionne un export dans la base existante.
     mode = 'merge' (les entrées importées gagnent) ou 'replace'. */
  function cleanTags(incoming) {
    const clean = {};
    Object.keys(incoming || {}).forEach((rawKey) => {
      const value = incoming[rawKey] || {};
      const nick = String(value.nick || rawKey).trim();
      const key = normalize(nick);
      if (!key) return;
      const tag = TAG_ORDER.includes(value.tag) ? value.tag : null;
      const note = String(value.note || '');
      if (!tag && !note) return;
      clean[key] = {
        nick,
        tag,
        note,
        updatedAt: Number(value.updatedAt) || Date.now()
      };
      if (value.aliasOf) clean[key].aliasOf = String(value.aliasOf);
    });
    return clean;
  }

  async function importTags(incoming, mode) {
    const clean = cleanTags(incoming);
    const tags = mode === 'replace' ? clean : Object.assign(await loadTags(), clean);
    await api.storage.local.set({ tags });
    return Object.keys(clean).length;
  }

  /* ---------------------------------------------------------------- */
  /* Historique local des pseudos vus (pour la recherche d'alias)       */
  /* ---------------------------------------------------------------- */

  const SEEN_LIMIT = 5000;

  async function loadSeen() {
    const data = await api.storage.local.get({ seen: {} });
    return data.seen || {};
  }

  /* batch : { "<pseudo en minuscules>": { nick, age?, city? } } */
  async function mergeSeen(batch) {
    const keys = Object.keys(batch || {});
    if (!keys.length) return 0;
    const data = await api.storage.local.get({ seen: {}, tags: {} });
    const seen = data.seen || {};
    const now = Date.now();
    keys.forEach((key) => {
      const incoming = batch[key] || {};
      const previous = seen[key] || {};
      seen[key] = {
        nick: incoming.nick || previous.nick || key,
        age: incoming.age || previous.age || null,
        city: incoming.city || previous.city || null,
        first: previous.first || now,
        last: now,
        count: (previous.count || 0) + 1
      };
    });
    const all = Object.keys(seen);
    if (all.length > SEEN_LIMIT) {
      const tags = data.tags || {};
      all
        .filter((key) => !tags[key])
        .sort((a, b) => (seen[a].last || 0) - (seen[b].last || 0))
        .slice(0, all.length - SEEN_LIMIT)
        .forEach((key) => { delete seen[key]; });
    }
    await api.storage.local.set({ seen });
    return keys.length;
  }

  async function clearSeen() {
    await api.storage.local.set({ seen: {}, aliasIgnore: {} });
  }

  async function loadAliasIgnore() {
    const data = await api.storage.local.get({ aliasIgnore: {} });
    return data.aliasIgnore || {};
  }

  /* Pseudo « racine » d'une famille d'alias : on remonte les liens aliasOf. */
  function aliasRoot(tags, key) {
    const visited = new Set();
    let current = key;
    while (tags[current] && tags[current].aliasOf && !visited.has(current)) {
      visited.add(current);
      const next = normalize(tags[current].aliasOf);
      if (!tags[next]) break;
      current = next;
    }
    return current;
  }

  /* « Ce n'est pas lui » : vaut pour tout le groupe d'alias du pseudo tagué, sinon
     le candidat resterait signalé comme alias d'un de ses alias déjà liés. */
  async function ignoreAlias(candidate, taggedNick) {
    const data = await api.storage.local.get({ aliasIgnore: {}, tags: {} });
    const ignore = data.aliasIgnore || {};
    const tags = data.tags || {};
    const who = normalize(candidate);
    const target = normalize(taggedNick);
    const root = aliasRoot(tags, target);
    const now = Date.now();
    ignore[who + '|' + target] = now;
    Object.keys(tags).forEach((key) => {
      if (aliasRoot(tags, key) === root) ignore[who + '|' + key] = now;
    });
    await api.storage.local.set({ aliasIgnore: ignore });
  }

  /* ---------------------------------------------------------------- */
  /* Contacts : gens avec qui une conversation privée a été ouverte      */
  /* ---------------------------------------------------------------- */

  const CONTACT_LIMIT = 20000;

  async function loadContacts() {
    const data = await api.storage.local.get({ contacts: {} });
    return data.contacts || {};
  }

  /* batch : { "<pseudo en minuscules>": { nick } } */
  async function mergeContacts(batch) {
    const keys = Object.keys(batch || {});
    if (!keys.length) return 0;
    const data = await api.storage.local.get({ contacts: {} });
    const contacts = data.contacts || {};
    const now = Date.now();
    keys.forEach((key) => {
      const previous = contacts[key] || {};
      contacts[key] = {
        nick: (batch[key] && batch[key].nick) || previous.nick || key,
        first: previous.first || now,
        last: now
      };
    });
    const all = Object.keys(contacts);
    if (all.length > CONTACT_LIMIT) {
      all.sort((a, b) => (contacts[a].last || 0) - (contacts[b].last || 0))
        .slice(0, all.length - CONTACT_LIMIT)
        .forEach((key) => { delete contacts[key]; });
    }
    await api.storage.local.set({ contacts });
    return keys.length;
  }

  /* ---------------------------------------------------------------- */
  /* Sauvegarde complète (JSON)                                          */
  /* ---------------------------------------------------------------- */

  const BACKUP_FORMAT = 'europnet-tags';
  const BACKUP_VERSION = 2;

  const isPlainObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  const toTime = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback);

  function cleanArchived(incoming) {
    const out = {};
    Object.keys(incoming || {}).forEach((rawKey) => {
      const value = isPlainObject(incoming[rawKey]) ? incoming[rawKey] : {};
      const nick = String(value.nick || rawKey).trim();
      const key = normalize(nick);
      if (key) out[key] = { nick, at: toTime(value.at, Date.now()) };
    });
    return out;
  }

  function cleanContacts(incoming) {
    const out = {};
    Object.keys(incoming || {}).forEach((rawKey) => {
      const value = isPlainObject(incoming[rawKey]) ? incoming[rawKey] : {};
      const nick = String(value.nick || rawKey).trim();
      const key = normalize(nick);
      if (!key) return;
      const now = Date.now();
      out[key] = { nick, first: toTime(value.first, now), last: toTime(value.last, now) };
    });
    return out;
  }

  function cleanSeen(incoming) {
    const out = {};
    Object.keys(incoming || {}).forEach((rawKey) => {
      const value = isPlainObject(incoming[rawKey]) ? incoming[rawKey] : {};
      const nick = String(value.nick || rawKey).trim();
      const key = normalize(nick);
      if (!key) return;
      const now = Date.now();
      const age = Number(value.age);
      out[key] = {
        nick,
        age: Number.isFinite(age) && age > 0 ? age : null,
        city: value.city ? String(value.city) : null,
        first: toTime(value.first, now),
        last: toTime(value.last, now),
        count: Math.max(1, Math.floor(Number(value.count) || 1))
      };
    });
    return out;
  }

  function cleanAliasIgnore(incoming) {
    const out = {};
    Object.keys(incoming || {}).forEach((rawKey) => {
      if (typeof rawKey === 'string' && rawKey.includes('|')) out[rawKey.toLowerCase()] = toTime(incoming[rawKey], Date.now());
    });
    return out;
  }

  /* Réglages : seules les clés connues, avec le même type que la valeur par défaut. */
  function cleanSettings(incoming) {
    const out = {};
    Object.keys(DEFAULT_SETTINGS).forEach((key) => {
      const value = incoming[key];
      const fallback = DEFAULT_SETTINGS[key];
      if (value === undefined) return;
      if (Array.isArray(fallback)) {
        if (Array.isArray(value)) out[key] = value.map((x) => String(x));
      } else if (fallback === null) {
        if (value === null || (typeof value === 'number' && Number.isFinite(value))) out[key] = value;
      } else if (typeof value === typeof fallback) {
        out[key] = value;
      }
    });
    return out;
  }

  /* Contenu d'une sauvegarde complète. Rien n'est écrit tant que l'appelant ne le décide pas. */
  async function buildBackup() {
    const data = await api.storage.local.get({
      tags: {}, settings: {}, archived: {}, contacts: {}, aliasIgnore: {}, seen: {}
    });
    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      tags: data.tags || {},
      archived: data.archived || {},
      contacts: data.contacts || {},
      aliasIgnore: data.aliasIgnore || {},
      seen: data.seen || {},
      settings: data.settings || {}
    };
  }

  async function markBackupDone() {
    await api.storage.local.set({ lastBackupAt: Date.now() });
  }

  async function loadBackupInfo() {
    const data = await api.storage.local.get({ lastBackupAt: 0, tags: {}, contacts: {}, archived: {}, seen: {} });
    return {
      lastBackupAt: Number(data.lastBackupAt) || 0,
      tags: Object.keys(data.tags || {}).length,
      contacts: Object.keys(data.contacts || {}).length,
      archived: Object.keys(data.archived || {}).length,
      seen: Object.keys(data.seen || {}).length
    };
  }

  /* Lit une sauvegarde : le format complet (v2), l'ancien export « tags seulement » (v1)
     ou une simple table de tags. Lève une erreur si le fichier n'est pas reconnu. */
  function parseBackup(data) {
    if (!isPlainObject(data)) throw new Error('fichier non reconnu');
    const isBackup = data.format === BACKUP_FORMAT || isPlainObject(data.tags);
    const tagsIn = isBackup ? data.tags : data;
    if (!isPlainObject(tagsIn) && !isBackup) throw new Error('fichier non reconnu');
    const parts = {
      tags: cleanTags(isPlainObject(tagsIn) ? tagsIn : {}),
      archived: isBackup && isPlainObject(data.archived) ? cleanArchived(data.archived) : null,
      contacts: isBackup && isPlainObject(data.contacts) ? cleanContacts(data.contacts) : null,
      seen: isBackup && isPlainObject(data.seen) ? cleanSeen(data.seen) : null,
      aliasIgnore: isBackup && isPlainObject(data.aliasIgnore) ? cleanAliasIgnore(data.aliasIgnore) : null,
      settings: isBackup && isPlainObject(data.settings) ? cleanSettings(data.settings) : null
    };
    if (!isBackup && !Object.keys(parts.tags).length && Object.keys(data).length) throw new Error('fichier non reconnu');
    return parts;
  }

  /* Importe une sauvegarde. mode = 'merge' (on complète ce qui existe) ou 'replace'
     (on remplace ce que le fichier contient). Les réglages ne sont restaurés qu'en mode
     « remplacer », ou en fusion si ce profil n'a encore aucun réglage personnalisé
     (réinstallation). Renvoie ce qui a été importé. */
  async function importBackup(data, mode) {
    const parts = parseBackup(data);
    const replace = mode === 'replace';
    const current = await api.storage.local.get({
      tags: {}, settings: {}, archived: {}, contacts: {}, aliasIgnore: {}, seen: {}
    });
    const patch = {};
    const summary = { tags: Object.keys(parts.tags).length, archived: 0, contacts: 0, seen: 0, aliasIgnore: 0, settings: 'absent' };

    patch.tags = replace ? parts.tags : Object.assign({}, current.tags || {}, parts.tags);
    if (parts.archived) {
      patch.archived = replace ? parts.archived : Object.assign({}, current.archived || {}, parts.archived);
      summary.archived = Object.keys(parts.archived).length;
    }
    if (parts.contacts) {
      const merged = replace ? {} : Object.assign({}, current.contacts || {});
      Object.keys(parts.contacts).forEach((key) => {
        const before = merged[key];
        const incoming = parts.contacts[key];
        merged[key] = before
          ? { nick: incoming.nick, first: Math.min(before.first || incoming.first, incoming.first), last: Math.max(before.last || 0, incoming.last) }
          : incoming;
      });
      patch.contacts = merged;
      summary.contacts = Object.keys(parts.contacts).length;
    }
    if (parts.seen) {
      const merged = replace ? {} : Object.assign({}, current.seen || {});
      Object.keys(parts.seen).forEach((key) => {
        const before = merged[key];
        const incoming = parts.seen[key];
        merged[key] = before
          ? Object.assign({}, incoming, { first: Math.min(before.first || incoming.first, incoming.first), last: Math.max(before.last || 0, incoming.last), count: Math.max(before.count || 1, incoming.count) })
          : incoming;
      });
      patch.seen = merged;
      summary.seen = Object.keys(parts.seen).length;
    }
    if (parts.aliasIgnore) {
      patch.aliasIgnore = replace ? parts.aliasIgnore : Object.assign({}, current.aliasIgnore || {}, parts.aliasIgnore);
      summary.aliasIgnore = Object.keys(parts.aliasIgnore).length;
    }
    if (parts.settings) {
      const untouched = !Object.keys(current.settings || {}).length;
      if (replace || untouched) {
        patch.settings = replace ? parts.settings : Object.assign({}, current.settings || {}, parts.settings);
        summary.settings = 'restored';
      } else {
        summary.settings = 'kept';
      }
    }
    await api.storage.local.set(patch);
    return summary;
  }

  /* Archives : conversations que l'on ne veut plus voir dans la barre de gauche.
     `nicks` = un pseudo ou une liste ; `on` = true pour archiver, false pour restaurer.
     Renvoie la table à jour. */
  async function setArchived(nicks, on) {
    const list = (Array.isArray(nicks) ? nicks : [nicks]).map((n) => String(n || '').trim()).filter(Boolean);
    const data = await api.storage.local.get({ archived: {} });
    const archived = data.archived || {};
    const now = Date.now();
    list.forEach((nick) => {
      const key = normalize(nick);
      if (!key) return;
      if (on) archived[key] = { nick, at: now };
      else delete archived[key];
    });
    await api.storage.local.set({ archived });
    return archived;
  }

  async function clearArchived() {
    await api.storage.local.set({ archived: {} });
  }

  global.ENTag = {
    api,
    TAGS,
    TAG_ORDER,
    DEFAULT_SELECTORS,
    DEFAULT_SETTINGS,
    DEFAULT_COUPLE_WORDS,
    DEFAULT_TRANS_WORDS,
    DEFAULT_QUICK_MESSAGES,
    normalize,
    loadAll,
    loadTags,
    loadSettings,
    saveSettings,
    setTag,
    removeTag,
    replaceTags,
    restoreTag,
    importTags,
    loadSeen,
    mergeSeen,
    clearSeen,
    loadAliasIgnore,
    ignoreAlias,
    setArchived,
    clearArchived,
    loadContacts,
    mergeContacts,
    buildBackup,
    markBackupDone,
    loadBackupInfo,
    parseBackup,
    importBackup
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
