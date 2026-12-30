/*
 * EuropNet — Tags de fiabilité (content script)
 *
 * 1. repère les pseudos dans la page (liste des membres, messages du salon,
 *    barre latérale des messages privés, résultats de recherche) ;
 * 2. colle une pastille verte / jaune / rouge à la fin de chaque pseudo tagué ;
 * 3. ouvre un menu au clic droit sur un pseudo pour poser / retirer un tag ;
 * 4. propose un mode « pipette » pour apprendre un sélecteur si le site change ;
 * 5. pose un flag « whisp » (bulle bleue) dans la liste des membres sur les
 *    pseudos avec qui une conversation privée est ouverte dans la barre de
 *    gauche (rubrique MESSAGES) ;
 * 6. propose un bouton pour masquer ces pseudos de la liste des membres ;
 * 7. repère les alias probables des pseudos tagués (pseudo proche, même âge /
 *    même ville lus dans la liste) et propose de leur appliquer le même tag ;
 * 8. dans la barre de gauche (rubrique MESSAGES), fait briller (glow) les
 *    conversations privées non lues et épingle en haut un panneau « Non lus »
 *    cliquable, même quand la liste est défilée ; dans la liste de droite, la
 *    bulle du pseudo passe en orange ;
 * 9. masque dans les listes (liste des membres, recherche) les couples, les trans et
 *    des mots personnalisés (pseudo ou colonne localisation), ainsi que les âges
 *    hors d'une fourchette ; bouton « Filtres » avec compteurs ;
 * 10. icône « Réponses rapides » au-dessus de la zone d'écriture d'une conversation
 *    privée : un clic sur un message préparé l'envoie (ou le dépose dans la zone
 *    d'écriture) ;
 * 11. archivage des conversations de la barre de gauche : on masque celles dont on ne veut
 *    plus (menu clic droit ou bouton « Archives »), sauf si un nouveau message arrive ;
 * 12. tri rapide : les conversations sans tag défilent, une touche pour taguer / archiver ;
 * 13. une seule instance active par page, et nettoyage des restes d'une version
 *    précédente (boutons fantômes) au chargement.
 */
(function () {
  'use strict';

  const S = globalThis.ENTag;
  const api = S.api;

  /* Une seule instance active par page : si le script est injecté plusieurs fois
     (rechargement de l'extension, injection en double), seule la dernière garde la
     main ; les autres se mettent en veille au premier événement. */
  const instanceId = Math.random().toString(36).slice(2) + Date.now().toString(36);
  document.documentElement.setAttribute('data-entag-instance', instanceId);
  let shutDown = false;

  const OWN_CLASSES = '.entag-badge, .entag-alias, .entag-whisper, .entag-filter, .entag-filters-chip, .entag-filters-panel, ' +
    '.entag-unread-panel, .entag-quick-chip, .entag-quick-panel, .entag-archive-chip, .entag-archive-panel, ' +
    '.entag-triage-chip, .entag-triage-panel, .entag-menu, .entag-toast';
  /* Liste des membres (à droite). */
  const NICKLIST_SCOPE = '[class*="nicklist" i], [class*="memberlist" i], [class*="userlist" i], ' +
    '[class*="member-list" i], [class*="user-list" i]';
  /* Barre de gauche (salons + messages privés) : source des conversations
     privées ouvertes. */
  const STATE_SCOPE = '[class*="statebrowser" i], [class*="channellist" i]';
  const NICK_RE = /^[A-Za-z0-9_\-\[\]{}\\^`|.]{2,32}$/;
  const MODE_PREFIX_RE = /^[@%+~&!]+/;
  /* Symboles de genre / variantes emoji collés au pseudo dans EuropNet. */
  const DECORATION_RE = /[\u2640\u2642\u26A5\u26A7\u200B-\u200D\uFE0E\uFE0F\u00A0]/g;

  const A = globalThis.ENAlias;
  const F = globalThis.ENFilter;
  /* Ordre des repères collés à la fin d'un pseudo. */
  const OWN_ORDER = ['entag-badge', 'entag-alias', 'entag-whisper'];
  /* Zone de saisie : champ, zone modifiable, ou rôle « textbox ». */
  const EDITABLE = 'textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), ' +
    '[contenteditable]:not([contenteditable="false"]), [role="textbox"]';
  /* Signaux d'une conversation non lue dans la barre de gauche. */
  const UNREAD_CLASS_RE = /unread|highlight|activity|notif|alert|mention|blink|flash/i;
  const CURRENT_CLASS_RE = /(?:^|[\s_-])(?:active|selected|current)(?:$|[\s_-])/i;
  const SEEN_FLUSH_MS = 8000;
  const WHISPER_REFRESH_MS = 150;  /* regroupe les changements de la barre de gauche */
  const CHIP_REFRESH_MS = 200;     /* idem pour la position du bouton de filtre */
  const SEEN_REFRESH_MS = 10 * 60 * 1000;
  const CONTACTS_FLUSH_MS = 4000;
  const CONTACTS_REFRESH_MS = 12 * 60 * 60 * 1000;

  let state = { tags: {}, settings: Object.assign({}, S.DEFAULT_SETTINGS), aliasIgnore: {}, archived: {} };
  let selector = '';
  let ready = false;
  let observer = null;
  let scanScheduled = false;
  const SLICE_MS = 10;
  const decorateQueue = new Set();
  let decorateTimer = 0;
  let pickMode = false;
  let whisperNicks = new Set();
  /* Zone d'écriture du tchat et conversation affichée (dm | channel | unknown). */
  let composerEl = null;
  let conversation = { kind: 'unknown', nick: '' };
  /* Filtres de profils compilés à partir des réglages (couples, trans, mots, âges). */
  let activeFilters = { any: false };
  /* Ton propre pseudo : jamais traité comme une conversation, jamais masqué. */
  const ownNicks = new Set();
  /* Messages privés non lus : pseudo en minuscules → nombre (>= 1). */
  let whisperUnread = new Map();
  /* Historique des pseudos vus : clé → { nick, age, city, sent } */
  const seenKnown = new Map();
  let seenQueue = {};
  /* Gens avec qui une conversation est ouverte (barre de gauche) : mémorisés pour la sauvegarde. */
  const contactsKnown = new Map();
  let contactsQueue = {};
  let contactsTimer = 0;
  let seenTimer = 0;
  const aliasCache = new Map();
  const profileLearned = new Map();
  let taggedList = null;   /* pseudos tagués, préparés pour la recherche d'alias */
  const profileCache = new WeakMap();
  /* Éléments de pseudo par pseudo (minuscules) : sert à ne redécorer que ceux
     dont l'état change, au lieu de rebalayer toute la page. */
  const nickEls = new Map();
  /* Entrées de la barre de gauche (une par conversation) et leurs conteneurs. */
  let entrySet = new Set();
  let listParents = new Set();
  let structureEpoch = 0;
  const entryCache = new WeakMap();
  const rowCache = new WeakMap();
  /* Lignes de la barre de gauche qui portent le glow. */
  let markedEls = new Set();
  let whisperTimer = 0;

  /* ------------------------------------------------------------------ */
  /* Sélecteurs                                                          */
  /* ------------------------------------------------------------------ */

  function buildFilters() {
    activeFilters = F ? F.compile(state.settings) : { any: false };
  }

  function buildSelector() {
    const disabled = new Set(state.settings.disabledSelectors || []);
    const list = S.DEFAULT_SELECTORS
      .filter((sel) => !disabled.has(sel))
      .concat(state.settings.customSelectors || []);
    const valid = [];
    list.forEach((sel) => {
      const trimmed = String(sel || '').trim();
      if (!trimmed) return;
      try {
        document.createDocumentFragment().querySelector(trimmed);
        valid.push(trimmed);
      } catch (err) {
        /* sélecteur invalide saisi dans les options : on l'ignore */
      }
    });
    selector = valid.join(', ');
  }

  /* ------------------------------------------------------------------ */
  /* Extraction du pseudo                                                */
  /* ------------------------------------------------------------------ */

  function cleanNick(raw) {
    return String(raw || '')
      .replace(DECORATION_RE, '')
      .trim()
      .replace(MODE_PREFIX_RE, '')
      .replace(/[\s:,>]+$/, '')
      .trim();
  }

  function isValidNick(nick) {
    if (!nick) return false;
    if (/^\d+$/.test(nick)) return false;
    return NICK_RE.test(nick);
  }

  function extractNick(el) {
    const attr = el.getAttribute('data-nick') || el.getAttribute('data-nickname') ||
      el.getAttribute('data-username') || el.getAttribute('data-user');
    if (attr) return cleanNick(attr);

    let direct = '';
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) direct += node.textContent;
    }
    if (cleanNick(direct)) return cleanNick(direct);

    /* Pas de texte direct : on accepte le texte complet si l'élément est
       simple (pseudo + icône de genre), pour éviter d'avaler un message. */
    if (el.children.length <= 3 && el.textContent.length <= 40) {
      return cleanNick(el.textContent);
    }
    return '';
  }

  /* Nom de salon (#BDSM) : ce n'est pas un pseudo. */
  function looksLikeChannel(el) {
    const text = (el.textContent || '').trim();
    return text.startsWith('#');
  }

  /* ------------------------------------------------------------------ */
  /* Zones de la page                                                    */
  /* ------------------------------------------------------------------ */

  function zoneOf(el) {
    if (el.closest(NICKLIST_SCOPE)) {
      return 'nicklist';
    }
    if (el.closest('[class*="messagelist" i], [class*="message-list" i], [class*="messages" i], [class*="chat" i]')) {
      return 'message';
    }
    if (el.closest('[class*="statebrowser" i], [class*="sidebar" i], [class*="channellist" i], nav, aside')) {
      return 'sidebar';
    }
    return 'other';
  }

  function zoneEnabled(zone) {
    const s = state.settings;
    if (zone === 'nicklist') return s.showInNicklist !== false;
    if (zone === 'message') return s.showInMessages !== false;
    if (zone === 'sidebar') return s.showInSidebar !== false;
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* Pastilles                                                           */
  /* ------------------------------------------------------------------ */

  const VOID_TAGS = new Set(['INPUT', 'IMG', 'BR', 'HR', 'TEXTAREA', 'SELECT']);

  function existingOwn(el, cls) {
    if (VOID_TAGS.has(el.tagName)) {
      for (let n = el.nextElementSibling; n && isOurNode(n); n = n.nextElementSibling) {
        if (n.classList.contains(cls)) return n;
      }
      return null;
    }
    return el.querySelector(':scope > .' + cls);
  }

  function existingBadge(el) {
    return existingOwn(el, 'entag-badge');
  }

  function existingFlag(el) {
    return existingOwn(el, 'entag-whisper');
  }

  function rankOf(node) {
    for (let i = 0; i < OWN_ORDER.length; i += 1) {
      if (node.classList.contains(OWN_ORDER[i])) return i;
    }
    return OWN_ORDER.length;
  }

  /* Ordre fixe à la fin du pseudo : pastille de fiabilité, alias, flag whisp. */
  function attachOwn(el, node) {
    const rank = rankOf(node);
    if (VOID_TAGS.has(el.tagName)) {
      let anchor = el;
      for (let n = el.nextElementSibling; n && isOurNode(n) && rankOf(n) < rank; n = n.nextElementSibling) {
        anchor = n;
      }
      anchor.insertAdjacentElement('afterend', node);
      return;
    }
    const after = Array.from(el.children).find((child) => isOurNode(child) && rankOf(child) > rank);
    if (after) el.insertBefore(node, after);
    else el.appendChild(node);
  }

  function tooltipFor(entry) {
    const meta = S.TAGS[entry.tag];
    let text = entry.nick + ' — ' + (meta ? meta.label : entry.tag);
    if (entry.note && state.settings.showNoteTooltip !== false) text += '\n' + entry.note;
    return text;
  }

  function syncBadge(el, nick, zone, badge) {
    const entry = state.tags[nick.toLowerCase()];

    if (!entry || !entry.tag || !zoneEnabled(zone)) {
      if (badge) badge.remove();
      return;
    }

    const node = badge || document.createElement('span');
    node.className = 'entag-badge entag-badge--' + entry.tag;
    node.dataset.entagFor = nick;
    node.setAttribute('role', 'img');
    node.setAttribute('aria-label', tooltipFor(entry));
    node.title = tooltipFor(entry);
    node.style.setProperty('--entag-size', (state.settings.badgeSize || 10) + 'px');

    if (!badge) attachOwn(el, node);
  }

  /* Le flag whisp apparaît sur tout pseudo hors du salon (liste des membres,
     recherche, fiche) dont une conversation privée est ouverte à gauche. */
  function isWhisperTarget(el, nick, zone) {
    const key = nick.toLowerCase();
    if (zone === 'message' || ownNicks.has(key) || el.closest(STATE_SCOPE)) return false;
    /* Option : une conversation mémorisée (fermée, ou restaurée d'une sauvegarde) compte aussi. */
    return whisperNicks.has(key) || (state.settings.contactsAsWhispered === true && contactsKnown.has(key));
  }

  function syncWhisperFlag(el, nick, flag, target, unread) {
    if (!target || state.settings.showWhisperFlag === false) {
      if (flag) flag.remove();
      return;
    }

    const node = flag || document.createElement('span');
    const text = unread
      ? 'Message privé non lu de ' + nick + (unread > 1 ? ' (' + unread + ')' : '')
      : (whisperNicks.has(nick.toLowerCase())
        ? 'Conversation privée ouverte avec ' + nick
        : 'Déjà discuté avec ' + nick + ' (conversation mémorisée)');
    node.className = 'entag-whisper' + (unread ? ' entag-whisper--unread' : '');
    node.dataset.entagWhisperFor = nick;
    node.setAttribute('role', 'img');
    node.setAttribute('aria-label', text);
    node.title = text;

    if (!flag) attachOwn(el, node);
  }

  function trackEl(key, el) {
    let set = nickEls.get(key);
    if (!set) {
      set = new Set();
      nickEls.set(key, set);
    }
    if (set.has(el)) return;
    set.add(el);
    if (set.size > 20) set.forEach((node) => { if (!node.isConnected) set.delete(node); });
  }

  /* Redécore uniquement les éléments des pseudos dont l'état whisp / non lu a changé. */
  function rescanNicks(keys) {
    keys.forEach((key) => {
      const set = nickEls.get(key);
      if (!set) return;
      set.forEach((node) => {
        if (node.isConnected) decorate(node);
        else set.delete(node);
      });
    });
    scheduleChipUpdate();
  }

  function decorate(el) {
    if (!el || !el.isConnected) return;
    if (el.closest(OWN_CLASSES)) return;
    if (looksLikeChannel(el)) return;

    const badge = existingBadge(el);
    const flag = existingFlag(el);
    const marker = existingOwn(el, 'entag-alias');

    /* Un conteneur (ex. .kiwi-nicklist-user) peut matcher en même temps que le
       pseudo qu'il contient : seul l'élément le plus interne est décoré. */
    if (selector && el.querySelector(selector)) {
      if (badge) badge.remove();
      if (flag) flag.remove();
      if (marker) marker.remove();
      showRowOf(el);
      return;
    }

    const nick = extractNick(el);

    if (!isValidNick(nick)) {
      if (badge) badge.remove();
      if (flag) flag.remove();
      if (marker) marker.remove();
      delete el.dataset.entagWhispered;
      showRowOf(el);
      return;
    }

    el.dataset.entagNick = nick;
    if (!el.classList.contains('entag-nick')) el.classList.add('entag-nick');
    trackEl(nick.toLowerCase(), el);

    const zone = zoneOf(el);
    const target = isWhisperTarget(el, nick, zone);
    const unread = target ? (whisperUnread.get(nick.toLowerCase()) || 0) : 0;
    syncBadge(el, nick, zone, badge);
    syncWhisperFlag(el, nick, flag, target, unread);
    syncWhisperRow(el, nick, zone, target, unread);

    const inList = zone !== 'message' && !el.closest(STATE_SCOPE);
    noteSeen(nick, inList ? profileOf(el, nick) : null);
    syncAliasMarker(el, nick, marker);
  }

  /* ------------------------------------------------------------------ */
  /* Alias probables des pseudos tagués                                   */
  /* ------------------------------------------------------------------ */

  /* Âge et ville lus sur la ligne de la liste (« Signit  18  Avec le loups ») :
     on retire le pseudo, le premier nombre de 13 à 99 est l'âge, le reste la ville.
     Rien n'est supposé sur les classes CSS du site ; si la ligne n'a pas cette
     forme, on ne renvoie rien. */
  function profileOf(el, nick) {
    const cached = profileCache.get(el);
    if (cached && cached.nick === nick) return cached.profile;

    let profile = null;
    const row = rowOf(el, false);
    if (row && row !== el) {
      /* Morceaux de texte de la ligne hors pseudo, séparés par une espace :
         `textContent` collerait les cellules (« Signit18Avec le loups »). */
      const pieces = [];
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (el.contains(node) || (node.parentElement && node.parentElement.closest(OWN_CLASSES))) continue;
        const piece = node.textContent.replace(DECORATION_RE, ' ').trim();
        if (piece) pieces.push(piece);
      }
      const text = pieces.join(' ')
        .replace(/(^|\s)[@%+~&!]+(?=\s|$)/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const match = /(?:^|\s)(1[3-9]|[2-9]\d)(?=\s|$)/.exec(text);
      if (match) {
        const city = text.slice(match.index + match[0].length).trim().slice(0, 40);
        profile = { age: Number(match[1]), city: city || null };
      }
    }
    if (row && row !== el) {
      el.setAttribute('data-entag-list', '');
      profileCache.set(el, { nick, profile });
    } else {
      /* Pas (encore) dans une ligne de liste : on ne mémorise pas, la liste peut
         être en train de s'afficher ligne par ligne. */
      el.removeAttribute('data-entag-list');
    }
    return profile;
  }

  function flushSeen() {
    clearTimeout(seenTimer);
    seenTimer = 0;
    const batch = seenQueue;
    seenQueue = {};
    if (!Object.keys(batch).length) return Promise.resolve(0);
    return S.mergeSeen(batch).catch(() => 0);
  }

  function flushContacts() {
    clearTimeout(contactsTimer);
    contactsTimer = 0;
    const batch = contactsQueue;
    contactsQueue = {};
    if (!Object.keys(batch).length) return Promise.resolve(0);
    return S.mergeContacts(batch).catch(() => 0);
  }

  /* Mémorise (localement) chaque personne qui a une conversation dans la barre de gauche :
     elle est ensuite dans la sauvegarde JSON, même si le site perd sa liste. */
  function noteContacts(rows) {
    if (state.settings.rememberContacts === false) return;
    const now = Date.now();
    let queued = false;
    rows.forEach((r) => {
      if (ownNicks.has(r.key)) return;
      const last = contactsKnown.get(r.key);
      if (last && now - last < CONTACTS_REFRESH_MS) return;
      contactsKnown.set(r.key, now);
      contactsQueue[r.key] = { nick: r.nick };
      queued = true;
    });
    if (queued && !contactsTimer) contactsTimer = setTimeout(flushContacts, CONTACTS_FLUSH_MS);
  }

  function noteSeen(nick, profile) {
    if (state.settings.detectAliases === false) return;
    const key = nick.toLowerCase();
    const known = seenKnown.get(key);
    /* Un même pseudo peut apparaître deux fois avec un âge ou une ville différents. Le
       premier profil lu pendant la visite est gardé : sinon les deux fiches se
       contrediraient sans fin, et chaque contradiction relancerait une analyse complète. */
    const learned = profileLearned.get(key) || {};
    const age = learned.age || (profile && profile.age) || null;
    const city = learned.city || (profile && profile.city) || null;
    if ((age && !learned.age) || (city && !learned.city)) profileLearned.set(key, { age, city });
    const changed = !known ||
      (age && known.age !== age) ||
      (city && known.city !== city) ||
      Date.now() - known.sent > SEEN_REFRESH_MS;
    if (!changed) return;

    seenKnown.set(key, {
      nick,
      age: age || (known && known.age) || null,
      city: city || (known && known.city) || null,
      sent: Date.now()
    });
    seenQueue[key] = { nick, age, city };
    aliasCache.delete(key);
    /* Le profil d'un pseudo tagué vient d'être appris : les scores déjà calculés
       pour les autres pseudos sont à refaire (un seul rebalayage, pas de boucle :
       le profil est alors connu). */
    if (state.tags[key] && ((age && (!known || known.age !== age)) || (city && (!known || known.city !== city)))) {
      aliasCache.clear();
      scheduleFullScan();
    }
    if (!seenTimer) seenTimer = setTimeout(flushSeen, SEEN_FLUSH_MS);
  }

  /* Meilleur alias probable de `nick` parmi les pseudos tagués (ou null). */
  function aliasFor(nick) {
    if (!A || state.settings.detectAliases === false) return null;
    const key = nick.toLowerCase();
    if (state.tags[key]) return null;
    if (aliasCache.has(key)) return aliasCache.get(key);

    const known = seenKnown.get(key) || {};
    const candidate = { nick, age: known.age, city: known.city };
    let best = null;
    if (!taggedList || taggedList.source !== state.tags) {
      taggedList = { source: state.tags, items: Object.entries(state.tags).filter(([, t]) => t && t.tag) };
    }
    taggedList.items.forEach(([tagKey, tagged]) => {
      if (state.aliasIgnore[key + '|' + tagKey]) return;
      const info = seenKnown.get(tagKey) || {};
      const result = A.score({ nick: tagged.nick, age: info.age, city: info.city }, candidate);
      if (result.score >= A.THRESHOLD && (!best || result.score > best.score)) {
        best = Object.assign({ of: tagged }, result);
      }
    });
    aliasCache.set(key, best);
    return best;
  }

  function aliasTitle(info) {
    const meta = S.TAGS[info.of.tag];
    return 'Alias ' + (info.level === 'probable' ? 'probable' : 'possible') + ' de ' + info.of.nick +
      (meta ? ' (' + meta.label + ')' : '') + ' — ' + info.score + ' %\n' + info.reasons.join('\n') +
      '\nClic pour appliquer son tag ou écarter.';
  }

  function syncAliasMarker(el, nick, marker) {
    const info = aliasFor(nick);
    if (!info) {
      if (marker) marker.remove();
      return;
    }
    const node = marker || document.createElement('span');
    node.className = 'entag-alias entag-alias--' + info.of.tag;
    node.dataset.entagAliasFor = nick;
    node.setAttribute('role', 'img');
    node.setAttribute('aria-label', aliasTitle(info));
    node.title = aliasTitle(info);
    node.style.setProperty('--entag-size', (state.settings.badgeSize || 10) + 'px');
    if (!marker) attachOwn(el, node);
  }

  /* ------------------------------------------------------------------ */
  /* Filtre : masquer les pseudos en conversation privée                  */
  /* ------------------------------------------------------------------ */

  const FLAGGED = '.entag-nick[data-entag-whispered]';
  /* Pseudos qui sont dans une vraie ligne de liste (liste des membres, recherche). */
  const LISTED = '.entag-nick[data-entag-list]';
  /* Le bouton ne compte que ceux qu'il peut masquer (pas ceux qui ont écrit). */
  const FLAGGED_HIDEABLE = '.entag-nick[data-entag-whispered="1"]';
  const ROW_STOP_TAGS = /^(UL|OL|NAV|MAIN|ASIDE|TABLE|TBODY|THEAD|SECTION)$/;

  /* Nombre de pseudos différents dans un élément (on s'arrête à `limit`). */
  function countNicks(root, limit) {
    const nicks = new Set();
    if (!selector) return 0;
    let list;
    try {
      list = root.querySelectorAll(selector);
    } catch (err) {
      return 0;
    }
    for (const node of list) {
      if (node.closest(OWN_CLASSES)) continue;
      const nick = extractNick(node);
      if (!isValidNick(nick)) continue;
      nicks.add(nick.toLowerCase());
      if (limit && nicks.size >= limit) break;
    }
    return nicks.size;
  }

  function containsChannel(root) {
    if (!selector) return false;
    let list;
    try {
      list = root.querySelectorAll(selector);
    } catch (err) {
      return false;
    }
    for (const node of list) {
      if (!node.closest(OWN_CLASSES) && looksLikeChannel(node)) return true;
    }
    return false;
  }

  /* Ligne de la liste qui contient ce pseudo (celle qu'on masque) : on remonte
     tant que le parent ne contient que ce pseudo, sans jamais englober un champ
     de saisie (filtres, recherche). Renvoie null si le pseudo n'est pas dans une
     liste (fiche isolée, fenêtre de profil...) : on ne masque alors rien. */
  function rowOf(el, useGeometry) {
    const base = useGeometry === false ? { height: 0 } : el.getBoundingClientRect();
    let node = el;
    for (let i = 0; i < 6; i += 1) {
      const parent = node.parentElement;
      if (!parent || parent === document.body) return null;
      /* La ligne est le plus petit bloc qui a des « sœurs » du même type contenant
         chacune un pseudo : aucune requête sur toute la liste, donc rapide même
         avec des centaines de lignes. */
      if (isListRow(node)) {
        if (node.querySelector(EDITABLE + ', select')) return null;
        /* Une ligne reste de la hauteur d'un pseudo : au-delà, c'est un bloc. */
        if (base.height > 0 && node.getBoundingClientRect().height > Math.max(60, base.height * 4)) return null;
        return node;
      }
      node = parent;
    }
    return null;
  }

  /* Une vraie ligne de liste a au moins une « sœur » du même type qui contient
     elle aussi exactement un pseudo (liste de membres, de conversations). Un bloc
     unique (barre de saisie, en-tête de conversation, fiche de profil) n'en a pas :
     on ne le masque jamais. */
  function nearSiblings(row, limit) {
    const out = [row];
    let before = row.previousElementSibling;
    let after = row.nextElementSibling;
    while ((before || after) && out.length < limit) {
      if (before) { out.push(before); before = before.previousElementSibling; }
      if (after) { out.push(after); after = after.nextElementSibling; }
    }
    return out;
  }

  function isListRow(row) {
    const box = row.parentElement;
    if (!box) return false;
    const mine = new Set(Array.from(row.classList).filter((c) => !c.startsWith('entag-')));
    let similar = 0;
    /* Les voisins les plus proches suffisent : ne jamais parcourir une liste entière pour
       chaque pseudo (coût au carré de la taille de la liste). */
    for (const sibling of nearSiblings(row, 40)) {
      if (sibling.tagName !== row.tagName) continue;
      const theirs = Array.from(sibling.classList).filter((c) => !c.startsWith('entag-'));
      if (mine.size ? !theirs.some((c) => mine.has(c)) : theirs.length) continue;
      if (countNicks(sibling, 2) !== 1) continue;
      similar += 1;
      if (similar >= 2) return true;
    }
    return false;
  }

  function showRowOf(el) {
    const row = el.closest('[data-entag-hidden]');
    if (row) row.removeAttribute('data-entag-hidden');
  }

  function setAttr(el, name, on) {
    const has = el.hasAttribute(name);
    if (on && !has) el.setAttribute(name, '');
    else if (!on && has) el.removeAttribute(name);
  }

  /* Ligne visible d'une conversation dans la barre de gauche : le plus grand
     ancêtre (dans l'entrée) qui garde la hauteur d'une ligne. C'est elle qui brille. */
  function visualRowOf(el, entry) {
    const cached = rowCache.get(el);
    if (cached && cached.epoch === structureEpoch && cached.row.isConnected && cached.row.contains(el)) {
      return cached.row;
    }
    const limit = Math.max(60, (el.getBoundingClientRect().height || 16) * 4);
    let row = el;
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      if (node.getBoundingClientRect().height > limit) break;
      row = node;
      if (node === entry) break;
    }
    rowCache.set(el, { row, epoch: structureEpoch });
    return row;
  }

  /* Conversations non lues de la barre de gauche (dernier relevé). */
  let unreadRows = [];
  let unreadPanel = null;
  let unreadSig = '';

  /* Glow sur la ligne de chaque conversation non lue (attribut + CSS : rien n'est
     déplacé ni modifié dans la liste du site). */
  function applySidebarGlow(rows) {
    const marked = new Set();
    if (state.settings.highlightUnread !== false) {
      rows.forEach((r) => {
        if (r.count <= 0) return;
        const row = visualRowOf(r.el, r.entry);
        setAttr(row, 'data-entag-unread', true);
        marked.add(row);
      });
    }
    markedEls.forEach((el) => {
      if (!marked.has(el)) el.removeAttribute('data-entag-unread');
    });
    markedEls = marked;
  }

  function scrollParentOf(el) {
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight + 2) return node;
    }
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* Archives : masquer les conversations dont on ne veut plus             */
  /* ------------------------------------------------------------------ */

  let leftRows = [];            /* dernier relevé des conversations de la barre de gauche */
  let archiveMarked = new Set(); /* lignes portant data-entag-archived */
  let archiveChip = null;
  let archivePanel = null;
  let archiveOpen = false;
  let archiveSig = '';
  const archiveRowCache = new WeakMap();

  const archiveOn = () => state.settings.archiveEnabled !== false;
  const isArchived = (key) => !!(state.archived && state.archived[key]);

  /* Ligne à masquer pour une conversation : un vrai élément de liste (il a des « sœurs »
     qui contiennent chacune un pseudo). Une conversation seule, ou un bloc qui contient une
     zone de saisie, n'est jamais masquée : on ne risque pas de faire disparaître la liste. */
  function archiveRowOf(el) {
    const cached = archiveRowCache.get(el);
    if (cached && cached.epoch === structureEpoch && cached.row && cached.row.isConnected && cached.row.contains(el)) {
      return cached.row;
    }
    const row = rowOf(el, false);
    archiveRowCache.set(el, { row, epoch: structureEpoch });
    return row;
  }

  /* Pose / retire l'attribut sur les lignes : 'hide' (masquée) ou 'show' (archivée mais
     affichée : archives dépliées, ou nouveau message). Rien n'est déplacé dans la liste du site. */
  function applyArchive(rows) {
    const marked = new Set();
    if (archiveOn()) {
      const reveal = state.settings.showArchived === true;
      rows.forEach((r) => {
        if (!isArchived(r.key) || ownNicks.has(r.key)) return;
        const row = archiveRowOf(r.el);
        if (!row || row.contains(document.activeElement)) return;
        const keep = r.current || (r.count > 0 && state.settings.archiveShowUnread !== false);
        const value = reveal || keep ? 'show' : 'hide';
        if (row.getAttribute('data-entag-archived') !== value) row.setAttribute('data-entag-archived', value);
        marked.add(row);
      });
    }
    archiveMarked.forEach((row) => {
      if (!marked.has(row)) row.removeAttribute('data-entag-archived');
    });
    archiveMarked = marked;
  }

  async function archiveNicks(nicks, on) {
    state.archived = await S.setArchived(nicks, on);
    refreshWhisper();
    scheduleChipUpdate();
    updateArchiveChip();
  }

  const nickCollator = typeof Intl !== 'undefined' ? new Intl.Collator('fr', { sensitivity: 'base' }) : null;

  /* Conversations archivées présentes dans la barre de gauche (sans doublon). */
  function archivedRows() {
    const seenKeys = new Set();
    return leftRows.filter((r) => {
      if (!isArchived(r.key) || seenKeys.has(r.key)) return false;
      seenKeys.add(r.key);
      return true;
    });
  }

  /* Conversations tagguées « À éviter » (rouge) pas encore archivées. */
  function redCandidates() {
    const seenKeys = new Set();
    return leftRows.filter((r) => {
      if (seenKeys.has(r.key)) return false;
      const tagged = state.tags[r.key];
      if (!tagged || tagged.tag !== 'red' || isArchived(r.key) || r.current) return false;
      seenKeys.add(r.key);
      return true;
    });
  }

  function buildArchivePanel() {
    const panel = document.createElement('div');
    panel.className = 'entag-archive-panel';
    panel.hidden = true;
    panel.innerHTML =
      '<div class="entag-archive-panel__title"></div>' +
      '<label class="entag-archive-check"><input type="checkbox" data-action="reveal"> Afficher les archives dans la liste</label>' +
      '<label class="entag-archive-check"><input type="checkbox" data-action="unread"> Réafficher si un nouveau message arrive</label>' +
      '<div class="entag-archive-list"></div>' +
      '<div class="entag-archive-actions">' +
        '<button type="button" data-action="red"></button>' +
        '<button type="button" data-action="restore-all">Tout restaurer</button>' +
      '</div>' +
      '<div class="entag-archive-panel__foot">Clic droit sur un pseudo de la barre de gauche → « Archiver la conversation ».</div>';

    panel.addEventListener('click', (event) => {
      const open = event.target.closest('.entag-aitem');
      const restore = event.target.closest('.entag-arestore');
      const action = event.target.closest('[data-action]');
      if (open) {
        event.preventDefault();
        const row = leftRows.find((r) => r.key === open.dataset.key);
        archiveOpen = false;
        panel.hidden = true;
        /* On relaie le clic sur la conversation du site : c'est elle qui s'ouvre. */
        if (row && row.el.isConnected) row.el.click();
      } else if (restore) {
        event.preventDefault();
        void archiveNicks(restore.dataset.nick, false);
      } else if (action && action.dataset.action === 'red') {
        event.preventDefault();
        const list = redCandidates();
        if (!list.length) return;
        void archiveNicks(list.map((r) => r.nick), true)
          .then(() => toast(list.length + ' conversation' + (list.length > 1 ? 's' : '') + ' archivée' + (list.length > 1 ? 's' : '') + '.', 3500));
      } else if (action && action.dataset.action === 'restore-all') {
        event.preventDefault();
        const list = archivedRows();
        if (!list.length) return;
        void archiveNicks(list.map((r) => r.nick), false);
      }
    });
    panel.addEventListener('change', async (event) => {
      const box = event.target.closest('input[data-action]');
      if (!box) return;
      const patch = box.dataset.action === 'reveal' ? { showArchived: box.checked } : { archiveShowUnread: box.checked };
      state.settings = await S.saveSettings(patch);
      refreshWhisper();
      updateArchiveChip();
    });
    ['keydown', 'keyup', 'keypress'].forEach((type) => {
      panel.addEventListener(type, (event) => {
        if (type === 'keydown' && event.key === 'Escape') return;
        event.stopPropagation();
      });
    });
    panel.addEventListener('contextmenu', (event) => event.stopPropagation());
    document.body.appendChild(panel);
    return panel;
  }

  function refreshArchivePanel(panel, rows) {
    const reds = redCandidates().length;
    const sig = rows.map((r) => r.key + ':' + ((state.tags[r.key] || {}).tag || '')).join('|') + '#' + reds + '#' +
      (state.settings.showArchived === true) + (state.settings.archiveShowUnread !== false);
    if (sig === archiveSig) return;
    archiveSig = sig;
    panel.querySelector('.entag-archive-panel__title').textContent = 'Conversations archivées (' + rows.length + ')';
    panel.querySelector('[data-action="reveal"]').checked = state.settings.showArchived === true;
    panel.querySelector('[data-action="unread"]').checked = state.settings.archiveShowUnread !== false;
    const red = panel.querySelector('button[data-action="red"]');
    red.textContent = 'Archiver les « À éviter » (' + reds + ')';
    red.disabled = reds === 0;
    panel.querySelector('button[data-action="restore-all"]').disabled = rows.length === 0;
    const list = panel.querySelector('.entag-archive-list');
    list.textContent = '';
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'entag-archive-empty';
      empty.textContent = 'Aucune conversation archivée.';
      list.appendChild(empty);
      return;
    }
    rows.slice(0, 300).forEach((r) => {
      const line = document.createElement('div');
      line.className = 'entag-arow';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'entag-aitem';
      open.dataset.key = r.key;
      open.title = 'Ouvrir la conversation avec ' + r.nick;
      const tag = (state.tags[r.key] || {}).tag;
      if (tag) {
        const dot = document.createElement('span');
        dot.className = 'entag-unread-dot entag-unread-dot--' + tag;
        open.appendChild(dot);
      }
      const name = document.createElement('span');
      name.textContent = r.nick;
      open.appendChild(name);
      const restore = document.createElement('button');
      restore.type = 'button';
      restore.className = 'entag-arestore';
      restore.dataset.nick = r.nick;
      restore.textContent = 'Restaurer';
      line.append(open, restore);
      list.appendChild(line);
    });
    if (rows.length > 300) {
      const more = document.createElement('div');
      more.className = 'entag-archive-empty';
      more.textContent = '… et ' + (rows.length - 300) + ' autres (clic droit sur un pseudo pour les restaurer).';
      list.appendChild(more);
    }
  }

  function ensureArchiveChip() {
    if (archiveChip && archiveChip.isConnected) return archiveChip;
    archiveChip = document.createElement('button');
    archiveChip.type = 'button';
    archiveChip.className = 'entag-archive-chip';
    archiveChip.hidden = true;
    archiveChip.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      archiveOpen = !archiveOpen;
      updateArchiveChip();
    });
    archiveChip.addEventListener('contextmenu', (event) => event.stopPropagation());
    document.body.appendChild(archiveChip);
    return archiveChip;
  }

  /* Zone de la liste des conversations : celle qui défile, sinon le premier bloc parent à
     peu près de la hauteur de la barre (pas le bloc des seules conversations : il rétrécit
     à mesure qu'on archive et le bouton remonterait avec lui). */
  function archiveBoxOf(first) {
    const scroller = scrollParentOf(first.el);
    if (scroller) return scroller;
    const wanted = window.innerHeight * 0.45;
    let node = first.entry.parentElement || first.el.parentElement;
    let last = node;
    for (let i = 0; i < 8 && node && node !== document.body; i += 1) {
      last = node;
      if (node.getBoundingClientRect().height >= wanted) return node;
      node = node.parentElement;
    }
    return last;
  }

  /* Bouton « Archives (N) » en bas de la liste des conversations (barre de gauche). */
  function updateArchiveChip() {
    const first = archiveOn() ? leftRows.find((r) => r.el.isConnected) : null;
    const box = first ? archiveBoxOf(first) : null;
    const rect = box ? box.getBoundingClientRect() : null;
    if (!rect || rect.width < 80 || rect.height < 60 || rect.bottom < 0 || rect.top > window.innerHeight) {
      if (archiveChip) archiveChip.hidden = true;
      if (archivePanel) archivePanel.hidden = true;
      return;
    }

    const rows = archivedRows();
    const chip = ensureArchiveChip();
    const label = '🗄 Archives (' + rows.length + ')';
    if (chip.textContent !== label) chip.textContent = label;
    chip.title = 'Conversations archivées : masquées dans cette liste (clic pour gérer)';
    chip.classList.toggle('is-open', archiveOpen);
    chip.hidden = false;
    const top = Math.min(rect.bottom, window.innerHeight) - chip.offsetHeight - 6;
    chip.style.left = Math.max(4, rect.left + 6) + 'px';
    chip.style.top = Math.max(4, top) + 'px';

    if (!archiveOpen) {
      if (archivePanel) archivePanel.hidden = true;
      return;
    }
    if (!archivePanel || !archivePanel.isConnected) {
      archivePanel = buildArchivePanel();
      archiveSig = '';
    }
    rows.sort((a, b) => (nickCollator ? nickCollator.compare(a.nick, b.nick) : a.nick.localeCompare(b.nick)));
    refreshArchivePanel(archivePanel, rows);
    archivePanel.hidden = false;
    archivePanel.style.width = Math.max(240, Math.min(300, window.innerWidth - rect.left - 12)) + 'px';
    archivePanel.style.maxHeight = Math.max(150, top - 14) + 'px';
    const height = archivePanel.offsetHeight;
    archivePanel.style.left = Math.max(4, Math.min(rect.left + 6, window.innerWidth - archivePanel.offsetWidth - 6)) + 'px';
    archivePanel.style.top = Math.max(4, top - height - 6) + 'px';
  }

  /* ------------------------------------------------------------------ */
  /* Tri rapide : les conversations sans tag défilent une par une          */
  /* ------------------------------------------------------------------ */

  const TRIAGE_KEYS = { 1: 'green', 2: 'yellow', 3: 'red', 4: 'archive', ArrowRight: 'skip', ArrowLeft: 'undo' };
  let triageChip = null;
  let triagePanel = null;
  let triage = null;                /* { queue, index, history, typing, done } pendant un tri */
  let triageWrites = Promise.resolve();
  const triageSkipped = new Set();  /* pseudos passés : proposés en dernier au tri suivant */

  /* À trier : conversations de gauche sans tag, ni archivées, ni non lues (les ouvrir
     les marquerait comme lues). */
  function triageCandidates() {
    const seenKeys = new Set();
    const list = leftRows.filter((r) => {
      if (seenKeys.has(r.key) || ownNicks.has(r.key) || r.count > 0 || isArchived(r.key)) return false;
      if (state.tags[r.key] && state.tags[r.key].tag) return false;
      seenKeys.add(r.key);
      return true;
    });
    return list.filter((r) => !triageSkipped.has(r.key)).concat(list.filter((r) => triageSkipped.has(r.key)));
  }

  /* Les écritures passent l'une après l'autre : deux touches rapides ne s'écrasent pas. */
  function triageWrite(job) {
    triageWrites = triageWrites.then(job).catch(() => toast("Tri rapide : l'enregistrement a échoué.", 4000));
    return triageWrites;
  }

  function startTriage() {
    if (triage) return true;
    const queue = triageCandidates().map((r) => ({ key: r.key, nick: r.nick }));
    if (!queue.length) {
      toast('Tri rapide : aucune conversation sans tag à trier.', 3500);
      return false;
    }
    archiveOpen = false;
    quickOpen = false;
    filtersOpen = false;
    closeMenu();
    triage = { queue, index: 0, history: [], typing: false, done: 0 };
    updateOverlays();
    showTriageStep();
    return true;
  }

  function stopTriage() {
    if (!triage) return;
    const done = triage.done;
    triage = null;
    if (triagePanel) triagePanel.hidden = true;
    scheduleChipUpdate();
    toast('Tri terminé : ' + done + ' conversation' + (done > 1 ? 's' : '') + ' triée' + (done > 1 ? 's' : '') + '.', 3500);
  }

  function showTriageStep() {
    if (!triage) return;
    /* Taguée ou archivée entre-temps (menu, autre onglet) : on passe. */
    while (triage.index < triage.queue.length) {
      const key = triage.queue[triage.index].key;
      const tagged = state.tags[key] && state.tags[key].tag;
      if ((!tagged && !isArchived(key)) || triage.queue[triage.index].redo) break;
      triage.index += 1;
    }
    const current = triage.queue[triage.index];
    if (!current) {
      stopTriage();
      return;
    }
    triage.typing = false;
    renderTriage();
    if (state.settings.triageOpens === false) return;
    const row = leftRows.find((r) => r.key === current.key && r.el.isConnected);
    if (row && !row.current) {
      row.el.click();
      if (row.el.scrollIntoView) row.el.scrollIntoView({ block: 'nearest' });
    }
  }

  function triageAct(action) {
    if (!triage) return;
    const item = triage.queue[triage.index];
    if (action === 'undo') {
      const last = triage.history.pop();
      if (!last) return;
      triage.index = last.index;
      triage.queue[last.index].redo = true;
      if (last.action !== 'skip') {
        triage.done -= 1;
        void triageWrite(async () => {
          if (last.tagged) await S.restoreTag(last.nick, last.previous);
          if (last.archived) state.archived = await S.setArchived(last.nick, false);
        });
      } else {
        triageSkipped.delete(last.key);
      }
      showTriageStep();
      return;
    }
    if (!item) return;
    const step = { index: triage.index, key: item.key, nick: item.nick, action, previous: state.tags[item.key] || null, tagged: false, archived: false };
    item.redo = false;
    if (action === 'skip') {
      triageSkipped.add(item.key);
    } else {
      triage.done += 1;
      step.tagged = action !== 'archive';
      step.archived = action === 'archive' || (action === 'red' && state.settings.triageRedArchives === true);
      void triageWrite(async () => {
        if (step.tagged) await S.setTag(item.nick, action);
        if (step.archived) state.archived = await S.setArchived(item.nick, true);
      });
    }
    triage.history.push(step);
    triage.index += 1;
    showTriageStep();
  }

  function buildTriagePanel() {
    const panel = document.createElement('div');
    panel.className = 'entag-triage-panel';
    panel.hidden = true;
    const button = (action, key, label) =>
      '<button type="button" class="entag-tbtn entag-tbtn--' + action + '" data-triage="' + action + '"><b>' + key + '</b> ' + label + '</button>';
    panel.innerHTML =
      '<div class="entag-triage-head"><span class="entag-triage-count"></span>' +
        '<button type="button" class="entag-triage-close" data-triage="close" title="Arrêter le tri (Échap)">×</button></div>' +
      '<div class="entag-triage-nick"></div>' +
      '<div class="entag-triage-info"></div>' +
      '<div class="entag-triage-buttons">' +
        S.TAG_ORDER.map((id, i) => button(id, String(i + 1), S.TAGS[id].label)).join('') +
        button('archive', '4', 'Archiver') +
      '</div>' +
      '<div class="entag-triage-buttons">' + button('undo', '←', 'Annuler') + button('skip', '→', 'Passer') + '</div>' +
      '<label class="entag-archive-check"><input type="checkbox" data-setting="triageOpens"> Ouvrir chaque conversation</label>' +
      '<label class="entag-archive-check"><input type="checkbox" data-setting="triageRedArchives"> « ' + S.TAGS.red.label + ' » archive aussi</label>' +
      '<div class="entag-triage-hint"></div>';
    panel.addEventListener('click', (event) => {
      /* Les cases à cocher sont gérées par « change » : ne pas les réafficher avant. */
      if (!triage || event.target.closest('label')) return;
      triage.typing = false;
      const target = event.target.closest('[data-triage]');
      if (target) {
        event.preventDefault();
        if (target.dataset.triage === 'close') stopTriage();
        else triageAct(target.dataset.triage);
        target.blur();
      }
      if (triage) renderTriage();
    });
    panel.addEventListener('change', async (event) => {
      const key = event.target.dataset && event.target.dataset.setting;
      if (!key) return;
      state.settings[key] = event.target.checked;
      event.target.blur();
      state.settings = await S.saveSettings({ [key]: state.settings[key] });
    });
    panel.addEventListener('contextmenu', (event) => event.stopPropagation());
    document.body.appendChild(panel);
    return panel;
  }

  function renderTriage() {
    const item = triage && triage.queue[triage.index];
    if (!item) return;
    if (!triagePanel || !triagePanel.isConnected) triagePanel = buildTriagePanel();
    const q = (sel) => triagePanel.querySelector(sel);
    q('.entag-triage-count').textContent = 'Tri rapide — ' + (triage.index + 1) + ' / ' + triage.queue.length;
    q('.entag-triage-nick').textContent = item.nick;
    const known = seenKnown.get(item.key) || {};
    const alias = aliasFor(item.nick);
    q('.entag-triage-info').textContent = [
      known.age ? known.age + ' ans' : '', known.city || '',
      alias ? 'ressemble à ' + alias.of.nick + ' (' + S.TAGS[alias.of.tag].label + ', ' + alias.score + ' %)' : '',
      (state.tags[item.key] || {}).note || ''
    ].filter(Boolean).join(' · ');
    q('[data-triage="undo"]').disabled = !triage.history.length;
    q('[data-setting="triageOpens"]').checked = state.settings.triageOpens !== false;
    q('[data-setting="triageRedArchives"]').checked = state.settings.triageRedArchives === true;
    const hint = q('.entag-triage-hint');
    hint.textContent = triage.typing
      ? 'Clavier en pause pendant que tu écris : clique ici pour reprendre le tri.'
      : 'Touches 1 à 4, flèches ← →, Échap pour arrêter.';
    hint.classList.toggle('is-paused', triage.typing);
    triagePanel.hidden = false;
  }

  function pauseTriageKeys() {
    if (!triage || triage.typing) return;
    triage.typing = true;
    renderTriage();
  }

  /* Raccourcis du tri. Le site place souvent le curseur dans la zone d'écriture quand une
     conversation s'ouvre : nos touches passent donc avant lui, mais dès que tu écris
     vraiment (clic dans la zone, ou une autre lettre), elles se mettent en pause. */
  function onTriageKey(event) {
    if (!triage || !alive()) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      stopTriage();
      return;
    }
    if (triage.typing || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.matches(EDITABLE) && !active.closest(OWN_CLASSES) && getComposerText(active).trim()) {
      pauseTriageKeys();
      return;
    }
    /* Clavier AZERTY : la rangée du haut donne « & é " ' » sans Maj, d'où event.code. */
    const digit = /^(?:Digit|Numpad)([1-4])$/.exec(event.code || '');
    const action = TRIAGE_KEYS[digit ? digit[1] : event.key];
    if (action) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) triageAct(action);
      return;
    }
    if (event.key.length === 1 && active && active.matches(EDITABLE)) pauseTriageKeys();
  }

  /* Bouton « Trier (N) » à côté de « Archives », en bas de la liste des conversations. */
  function updateTriageChip() {
    const first = state.settings.triageEnabled !== false && !triage ? leftRows.find((r) => r.el.isConnected) : null;
    const count = first ? triageCandidates().length : 0;
    const box = count ? archiveBoxOf(first) : null;
    const rect = box ? box.getBoundingClientRect() : null;
    if (!rect || rect.width < 80 || rect.height < 60 || rect.bottom < 0 || rect.top > window.innerHeight) {
      if (triageChip) triageChip.hidden = true;
      return;
    }
    if (!triageChip || !triageChip.isConnected) {
      triageChip = document.createElement('button');
      triageChip.type = 'button';
      triageChip.className = 'entag-triage-chip';
      triageChip.title = 'Taguer une par une les conversations sans tag';
      triageChip.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        startTriage();
      });
      triageChip.addEventListener('contextmenu', (event) => event.stopPropagation());
      document.body.appendChild(triageChip);
    }
    const label = 'Trier (' + count + ')';
    if (triageChip.textContent !== label) triageChip.textContent = label;
    triageChip.hidden = false;
    const beside = archiveChip && !archiveChip.hidden ? archiveChip.getBoundingClientRect() : null;
    const height = triageChip.offsetHeight;
    let left = Math.max(4, rect.left + 6);
    let top = Math.max(4, Math.min(rect.bottom, window.innerHeight) - height - 6);
    if (beside) {
      if (beside.right + 6 + triageChip.offsetWidth <= rect.right) left = beside.right + 6;
      else top = Math.max(4, beside.top - height - 4);
    }
    triageChip.style.left = left + 'px';
    triageChip.style.top = top + 'px';
  }

  function buildUnreadPanel() {
    const panel = document.createElement('div');
    panel.className = 'entag-unread-panel';
    panel.hidden = true;
    panel.addEventListener('click', (event) => {
      const item = event.target.closest('[data-entag-key]');
      if (!item) return;
      event.preventDefault();
      event.stopPropagation();
      const row = unreadRows.find((r) => r.key === item.dataset.entagKey);
      /* On relaie le clic sur la conversation du site : c'est elle qui s'ouvre. */
      if (row && row.el.isConnected) row.el.click();
    });
    panel.addEventListener('contextmenu', (event) => event.stopPropagation());
    document.body.appendChild(panel);
    return panel;
  }

  /* Panneau « Non lus » épinglé en haut de la zone qui défile de la barre de gauche :
     toujours visible, quelle que soit la position de la liste ou sa mise en page. */
  function updateUnreadPanel() {
    let panel = unreadPanel && unreadPanel.isConnected ? unreadPanel : null;
    const items = state.settings.unreadToTop === false ? [] : unreadRows.filter((r) => r.el.isConnected);
    if (!items.length) {
      if (panel) panel.hidden = true;
      return;
    }

    const first = items[0];
    const box = scrollParentOf(first.el) || first.entry.parentElement || first.el.parentElement;
    const rect = box ? box.getBoundingClientRect() : null;
    if (!rect || rect.width < 80 || rect.height < 40) {
      if (panel) panel.hidden = true;
      return;
    }

    if (!panel) {
      panel = buildUnreadPanel();
      unreadPanel = panel;
      unreadSig = '';
    }

    const sorted = items.slice().sort((a, b) => b.count - a.count);
    const sig = sorted.map((r) => r.key + ':' + r.count + ':' + ((state.tags[r.key] || {}).tag || '')).join('|');
    if (sig !== unreadSig) {
      unreadSig = sig;
      panel.textContent = '';
      const title = document.createElement('div');
      title.className = 'entag-unread-panel__title';
      title.textContent = 'Non lus (' + sorted.length + ')';
      panel.appendChild(title);
      sorted.forEach((r) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'entag-unread-item';
        button.dataset.entagKey = r.key;
        button.title = 'Ouvrir la conversation avec ' + r.nick;
        const tag = (state.tags[r.key] || {}).tag;
        if (tag) {
          const dot = document.createElement('span');
          dot.className = 'entag-unread-dot entag-unread-dot--' + tag;
          button.appendChild(dot);
        }
        const name = document.createElement('span');
        name.className = 'entag-unread-name';
        name.textContent = r.nick;
        const count = document.createElement('span');
        count.className = 'entag-unread-count';
        count.textContent = r.count > 99 ? '99+' : String(r.count);
        button.append(name, count);
        panel.appendChild(button);
      });
    }

    panel.hidden = false;
    const width = Math.min(box.clientWidth || rect.width, window.innerWidth - rect.left);
    panel.style.left = Math.max(0, rect.left) + 'px';
    panel.style.top = Math.max(0, rect.top) + 'px';
    panel.style.width = width + 'px';
  }

  /* Pourquoi masquer cette ligne : 'whisp' (conversation ouverte, si le bouton est actif),
     'couple' | 'trans' | 'custom' | 'age' (filtres de profils), ou null. Jamais pour toi,
     pour quelqu'un qui vient d'écrire, ni pour un pseudo tagué « Fiable » (filtres). */
  function hideReason(el, nick, zone, target, unread) {
    const key = nick.toLowerCase();
    if (unread || ownNicks.has(key) || zone === 'message' || el.closest(STATE_SCOPE)) return null;
    if (target && state.settings.hideWhispered === true) return 'whisp';
    if (!F || !activeFilters.any) return null;
    const tagged = state.tags[key];
    if (tagged && tagged.tag === 'green') return null;
    return F.blockedBy(activeFilters, nick, profileOf(el, nick));
  }

  function syncWhisperRow(el, nick, zone, target, unread) {
    if (target) el.dataset.entagWhispered = unread ? 'unread' : '1';
    else delete el.dataset.entagWhispered;

    const reason = hideReason(el, nick, zone, target, unread);
    if (!reason) {
      showRowOf(el);
      return;
    }
    const hidden = el.closest('[data-entag-hidden]');
    if (hidden) {
      if (hidden.getAttribute('data-entag-hidden') !== reason) hidden.setAttribute('data-entag-hidden', reason);
      return;
    }
    const row = rowOf(el);
    /* Dernier garde-fou : on ne masque jamais un bloc qui contient une zone de
       saisie ou le champ actuellement actif. */
    if (row && !row.querySelector(EDITABLE) && !row.contains(document.activeElement)) {
      row.setAttribute('data-entag-hidden', reason);
    }
  }

  let filterChip = null;
  let chipScheduled = false;
  let listAnchor = null;
  const FILTER_REASONS = ['couple', 'trans', 'custom', 'age'];

  function scheduleChipUpdate() {
    if (chipScheduled) return;
    chipScheduled = true;
    setTimeout(updateOverlays, CHIP_REFRESH_MS);
  }

  function updateOverlays() {
    chipScheduled = false;
    if (!alive()) return;
    refreshListAnchor();
    updateUnreadPanel();
    updateFilterChip();
    updateFiltersChip();
    updateQuickChip();
    updateArchiveChip();
    updateTriageChip();
  }

  function refreshListAnchor() {
    if (listAnchor && !listAnchor.isConnected) listAnchor = null;
    if (!listAnchor || !listAnchor.querySelector(FLAGGED + ', ' + LISTED)) {
      const found = findListAnchor();
      if (found) listAnchor = found;
    }
  }

  async function toggleHideWhispered() {
    const next = state.settings.hideWhispered !== true;
    state.settings = await S.saveSettings({ hideWhispered: next });
    buildFilters();
    scan(document.body);
    toast(next ? 'Conversations privées masquées dans la liste' : 'Conversations privées de nouveau visibles');
  }

  function ensureFilterChip() {
    if (filterChip && filterChip.isConnected) return filterChip;
    filterChip = document.createElement('button');
    filterChip.type = 'button';
    filterChip.className = 'entag-filter';
    filterChip.hidden = true;
    filterChip.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      void toggleHideWhispered();
    });
    filterChip.addEventListener('contextmenu', (event) => event.stopPropagation());
    document.body.appendChild(filterChip);
    return filterChip;
  }

  /* Panneau de la liste où se trouvent les pseudos whisp : on part du premier
     pseudo concerné, on remonte jusqu'au bloc qui contient plusieurs pseudos
     (la liste) puis jusqu'au parent le plus haut qui ne contient pas d'autres
     pseudos (liste + filtres, sans le salon). Aucune classe CSS du site n'est
     supposée. */
  function findListAnchor() {
    let flagged = document.querySelectorAll(FLAGGED);
    if (!flagged.length) flagged = document.querySelectorAll(LISTED);
    for (let i = 0; i < flagged.length && i < 5; i += 1) {
      let node = flagged[i].parentElement;
      for (let depth = 0; node && node !== document.body && depth < 12; depth += 1) {
        if (countNicks(node, 3) >= 3) break;
        node = node.parentElement;
      }
      if (!node || node === document.body) continue;
      const total = countNicks(node);
      let best = node;
      for (let p = node.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
        if (countNicks(p) !== total) break;
        best = p;
      }
      return best;
    }
    return null;
  }

  /* Bouton flottant, accroché en bas du panneau de la liste. */
  function updateFilterChip() {
    chipScheduled = false;
    if (!document.body) return;
    /* Aucune liste repérée et pas de bouton à cacher : rien à mesurer. */
    if (!filterChip && !listAnchor) return;

    const active = state.settings.hideWhispered === true;
    const count = listAnchor ? listAnchor.querySelectorAll(FLAGGED_HIDEABLE).length : 0;
    const rect = listAnchor ? listAnchor.getBoundingClientRect() : null;
    const visible = rect && rect.width > 80 && rect.height > 40 && (count > 0 || active);

    if (!visible) {
      if (filterChip) filterChip.hidden = true;
      return;
    }

    const chip = ensureFilterChip();
    chip.textContent = active
      ? 'Whisp masqués (' + count + ') — afficher'
      : 'Masquer les whisp (' + count + ')';
    chip.setAttribute('aria-pressed', String(active));
    chip.title = 'Masque dans la liste les pseudos avec qui une conversation privée est déjà ouverte';
    chip.classList.toggle('is-active', active);
    chip.hidden = false;

    const width = chip.offsetWidth;
    const height = chip.offsetHeight;
    const bottom = Math.min(rect.bottom, window.innerHeight);
    const right = Math.min(rect.right, window.innerWidth);
    chip.style.left = Math.max(4, right - width - 8) + 'px';
    chip.style.top = Math.max(4, bottom - height - 8) + 'px';
  }

  /* ------------------------------------------------------------------ */
  /* Bouton « Filtres » : couples, trans, mots personnalisés, âges         */
  /* ------------------------------------------------------------------ */

  let filtersChip = null;
  let filtersPanel = null;
  let filtersOpen = false;

  function hiddenCount(reason) {
    return listAnchor ? listAnchor.querySelectorAll('[data-entag-hidden="' + reason + '"]').length : 0;
  }

  async function saveFilterSetting(patch) {
    state.settings = await S.saveSettings(patch);
    buildFilters();
    scan(document.body);
    scheduleChipUpdate();
  }

  function buildFiltersPanel() {
    const panel = document.createElement('div');
    panel.className = 'entag-filters-panel';
    panel.hidden = true;
    panel.innerHTML =
      '<div class="entag-filters-panel__title">Masquer dans la liste et la recherche</div>' +
      '<label class="entag-frow"><input type="checkbox" data-setting="blockCouples"><span>Couples (CPL, couple…)</span><b data-count="couple"></b></label>' +
      '<label class="entag-frow"><input type="checkbox" data-setting="blockTrans"><span>Trans</span><b data-count="trans"></b></label>' +
      '<label class="entag-frow" data-row="custom"><input type="checkbox" data-setting="blockCustom"><span>Mes mots</span><b data-count="custom"></b></label>' +
      '<div class="entag-frow entag-frow--age">' +
        '<label><input type="checkbox" data-setting="ageFilter"><span>Âge</span></label>' +
        '<span class="entag-fage">de <input type="number" min="13" max="99" placeholder="min" data-age="ageMin"> à ' +
        '<input type="number" min="13" max="99" placeholder="max" data-age="ageMax"> ans</span>' +
        '<b data-count="age"></b>' +
      '</div>' +
      '<div class="entag-filters-panel__foot">' +
        '<span>Un pseudo tagué « Fiable » n\'est jamais masqué.</span>' +
        '<button type="button" data-action="options">Mots-clés…</button>' +
      '</div>';
    panel.addEventListener('change', (event) => {
      const input = event.target;
      if (input.dataset.setting) {
        void saveFilterSetting({ [input.dataset.setting]: input.checked });
      } else if (input.dataset.age) {
        const value = parseInt(input.value, 10);
        void saveFilterSetting({ [input.dataset.age]: Number.isFinite(value) ? value : null });
      }
    });
    /* Le site capte parfois le clavier : on garde nos frappes pour nos champs. */
    ['keydown', 'keyup', 'keypress'].forEach((type) => {
      panel.addEventListener(type, (event) => {
        if (type === 'keydown' && event.key === 'Escape') return;
        event.stopPropagation();
      });
    });
    panel.addEventListener('click', (event) => {
      if (event.target.closest('[data-action="options"]')) {
        Promise.resolve(api.runtime.sendMessage({ type: 'entag:open-options' })).catch(() => {});
      }
    });
    panel.addEventListener('contextmenu', (event) => event.stopPropagation());
    document.body.appendChild(panel);
    return panel;
  }

  function refreshFiltersPanel(panel) {
    const settings = state.settings;
    panel.querySelectorAll('[data-setting]').forEach((input) => {
      input.checked = settings[input.dataset.setting] !== false;
    });
    panel.querySelectorAll('[data-age]').forEach((input) => {
      if (document.activeElement === input) return;
      const value = settings[input.dataset.age];
      input.value = value === null || value === undefined ? '' : String(value);
    });
    panel.querySelectorAll('[data-count]').forEach((node) => {
      node.textContent = '(' + hiddenCount(node.dataset.count) + ')';
    });
    panel.querySelector('[data-row="custom"]').hidden = !(settings.customWords && settings.customWords.length);
  }

  function ensureFiltersChip() {
    if (filtersChip && filtersChip.isConnected) return filtersChip;
    filtersChip = document.createElement('button');
    filtersChip.type = 'button';
    filtersChip.className = 'entag-filters-chip';
    filtersChip.hidden = true;
    filtersChip.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      filtersOpen = !filtersOpen;
      scheduleChipUpdate();
      updateFiltersChip();
    });
    filtersChip.addEventListener('contextmenu', (event) => event.stopPropagation());
    document.body.appendChild(filtersChip);
    return filtersChip;
  }

  /* Bouton « Filtres » accroché sous la liste (au-dessus du bouton whisp s'il est affiché),
     avec son petit panneau de réglages. */
  function updateFiltersChip() {
    if (!F || !document.body) return;
    const rect = listAnchor ? listAnchor.getBoundingClientRect() : null;
    if (!rect || rect.width < 80 || rect.height < 40) {
      if (filtersChip) filtersChip.hidden = true;
      if (filtersPanel) filtersPanel.hidden = true;
      return;
    }

    const chip = ensureFiltersChip();
    const total = FILTER_REASONS.reduce((sum, reason) => sum + hiddenCount(reason), 0);
    chip.textContent = activeFilters.any
      ? 'Filtres · ' + total + ' masqué' + (total > 1 ? 's' : '')
      : 'Filtres (aucun actif)';
    chip.classList.toggle('is-active', activeFilters.any);
    chip.setAttribute('aria-expanded', String(filtersOpen));
    chip.title = 'Couples, trans, mots personnalisés, âge : masquer dans la liste et la recherche';
    chip.hidden = false;

    const width = chip.offsetWidth;
    const height = chip.offsetHeight;
    const bottom = Math.min(rect.bottom, window.innerHeight);
    const right = Math.min(rect.right, window.innerWidth);
    let top = bottom - height - 8;
    if (filterChip && !filterChip.hidden) top = (parseFloat(filterChip.style.top) || top) - height - 6;
    chip.style.left = Math.max(4, right - width - 8) + 'px';
    chip.style.top = Math.max(4, top) + 'px';

    if (!filtersOpen) {
      if (filtersPanel) filtersPanel.hidden = true;
      return;
    }
    if (!filtersPanel || !filtersPanel.isConnected) filtersPanel = buildFiltersPanel();
    refreshFiltersPanel(filtersPanel);
    filtersPanel.hidden = false;
    const panelWidth = filtersPanel.offsetWidth;
    const panelHeight = filtersPanel.offsetHeight;
    filtersPanel.style.left = Math.max(4, Math.min(right - panelWidth - 8, window.innerWidth - panelWidth - 4)) + 'px';
    filtersPanel.style.top = Math.max(4, parseFloat(chip.style.top) - panelHeight - 6) + 'px';
  }

  /* ------------------------------------------------------------------ */
  /* Réponses rapides : un clic envoie un message préparé                  */
  /* ------------------------------------------------------------------ */

  let quickChip = null;
  let quickPanel = null;
  let quickOpen = false;
  let quickBusyUntil = 0;

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function isShown(el) {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  /* Zone d'écriture du tchat : celle qui est à côté de ton pseudo, sinon la zone de
     saisie la plus basse de la page (hors nos propres champs). */
  function findComposer() {
    if (composerEl && composerEl.isConnected && isShown(composerEl)) return composerEl;
    let best = null;
    let bestBottom = -1;
    document.querySelectorAll(EDITABLE).forEach((el) => {
      if (el.closest(OWN_CLASSES)) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 150 || rect.height < 8) return;
      if (rect.bottom > bestBottom) {
        best = el;
        bestBottom = rect.bottom;
      }
    });
    composerEl = best;
    return best;
  }

  function getComposerText(el) {
    return (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' ? el.value : el.textContent) || '';
  }

  /* Dépose le texte comme si on l'avait tapé : le site (Vue) écoute l'événement « input ». */
  function setComposerText(el, text) {
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
    let done = false;
    try {
      done = document.execCommand('insertText', false, text);
    } catch (err) {
      done = false;
    }
    if (!done || !getComposerText(el)) {
      el.textContent = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }
  }

  function pressEnter(el) {
    el.focus();
    ['keydown', 'keypress', 'keyup'].forEach((type) => {
      el.dispatchEvent(new KeyboardEvent(type, {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true
      }));
    });
  }

  /* Bouton « envoyer » proche de la zone d'écriture (repli si Entrée n'a pas suffi). */
  function findSendButton(editor) {
    let box = editor;
    for (let i = 0; i < 4 && box.parentElement; i += 1) {
      box = box.parentElement;
      const buttons = box.querySelectorAll('button, [role="button"]');
      for (const button of buttons) {
        if (button.closest(OWN_CLASSES) || !isShown(button)) continue;
        const label = [button.getAttribute('aria-label'), button.getAttribute('title'),
          classText(button), button.textContent].join(' ');
        if (/send|envoy|submit/i.test(label)) return button;
      }
    }
    return null;
  }

  function quickTexts() {
    const list = state.settings.quickMessages;
    return (Array.isArray(list) ? list : []).map((text) => String(text || '').trim()).filter(Boolean);
  }

  /* {nick} = pseudo de la conversation. Le texte choisi n'est jamais retouché (espaces
     avant « ? » ou « ! » compris) ; seul {nick} est remplacé, ou retiré proprement
     quand le pseudo est inconnu (« Salut {nick}, ça va ? » → « Salut, ça va ? »). */
  function resolveQuick(raw) {
    const nick = conversation.nick;
    let text = String(raw);
    if (nick) {
      text = text.replace(/\{nick\}/gi, nick);
    } else {
      text = text
        .replace(/\s*\{nick\}(?=\s*[,.!?;:])/gi, '')
        .replace(/\{nick\}\s*/gi, '')
        .replace(/^[,;:\s]+/, '');
    }
    return text.replace(/ {2,}/g, ' ').trim();
  }

  async function sendQuickMessage(raw) {
    if (!alive() || Date.now() < quickBusyUntil) return;
    if (conversation.kind === 'channel') {
      toast('Réponses rapides : uniquement dans une conversation privée.');
      return;
    }
    const editor = findComposer();
    if (!editor) {
      toast("Zone d'écriture introuvable.");
      return;
    }
    const text = resolveQuick(raw);
    if (!text) return;
    if (getComposerText(editor).trim()) {
      toast("Ta zone d'écriture contient déjà un brouillon : envoie-le ou efface-le d'abord.", 4000);
      return;
    }

    quickBusyUntil = Date.now() + 1500;
    setComposerText(editor, text);
    /* Envoi direct seulement quand on est SÛR d'être dans une conversation privée. */
    if (state.settings.quickSend === false || conversation.kind !== 'dm') {
      toast(conversation.kind === 'dm'
        ? 'Message prêt : appuie sur Entrée pour l\'envoyer.'
        : 'Conversation non identifiée : message prêt, vérifie le destinataire puis appuie sur Entrée.', 4500);
      return;
    }

    pressEnter(editor);
    await wait(250);
    if (getComposerText(editor).trim()) {
      const button = findSendButton(editor);
      if (button) {
        button.click();
        await wait(250);
      }
    }
    if (getComposerText(editor).trim()) {
      toast("Envoi non confirmé : le message est dans la zone d'écriture, appuie sur Entrée.", 5000);
    } else {
      toast('Envoyé à ' + (conversation.nick || 'la conversation') + ' ✓');
    }
  }

  async function saveQuickMessages(list) {
    state.settings = await S.saveSettings({ quickMessages: list });
    scheduleChipUpdate();
    updateQuickChip();
  }

  function buildQuickPanel() {
    const panel = document.createElement('div');
    panel.className = 'entag-quick-panel';
    panel.hidden = true;
    panel.innerHTML =
      '<div class="entag-quick-panel__title"></div>' +
      '<div class="entag-quick-list"></div>' +
      '<form class="entag-quick-add"><input type="text" maxlength="300" placeholder="Nouveau message rapide…">' +
      '<button type="submit">Ajouter</button></form>' +
      '<div class="entag-quick-panel__foot"><span>{nick} = pseudo de la conversation</span>' +
      '<button type="button" data-action="options">Options…</button></div>';

    panel.addEventListener('click', (event) => {
      const item = event.target.closest('.entag-qitem');
      const del = event.target.closest('.entag-qdel');
      if (item) {
        event.preventDefault();
        quickOpen = false;
        panel.hidden = true;
        void sendQuickMessage(item.dataset.text);
      } else if (del) {
        event.preventDefault();
        const texts = quickTexts();
        texts.splice(Number(del.dataset.index), 1);
        void saveQuickMessages(texts);
      } else if (event.target.closest('[data-action="options"]')) {
        Promise.resolve(api.runtime.sendMessage({ type: 'entag:open-options' })).catch(() => {});
      }
    });
    panel.querySelector('.entag-quick-add').addEventListener('submit', (event) => {
      event.preventDefault();
      const input = panel.querySelector('.entag-quick-add input');
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      void saveQuickMessages(quickTexts().concat(text));
    });
    ['keydown', 'keyup', 'keypress'].forEach((type) => {
      panel.addEventListener(type, (event) => {
        if (type === 'keydown' && event.key === 'Escape') return;
        event.stopPropagation();
      });
    });
    panel.addEventListener('contextmenu', (event) => event.stopPropagation());
    document.body.appendChild(panel);
    return panel;
  }

  function refreshQuickPanel(panel) {
    const title = panel.querySelector('.entag-quick-panel__title');
    title.textContent = conversation.kind === 'dm'
      ? 'Envoyer à ' + conversation.nick
      : 'Conversation non identifiée : le message sera déposé sans être envoyé';
    const list = panel.querySelector('.entag-quick-list');
    const texts = quickTexts();
    const signature = conversation.nick + '\u0001' + texts.join('\u0001');
    if (list.dataset.signature === signature) return;
    list.dataset.signature = signature;
    list.textContent = '';
    if (!texts.length) {
      const empty = document.createElement('div');
      empty.className = 'entag-quick-empty';
      empty.textContent = 'Aucun message : ajoute-en un ci-dessous.';
      list.appendChild(empty);
      return;
    }
    texts.forEach((text, index) => {
      const row = document.createElement('div');
      row.className = 'entag-qrow';
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'entag-qitem';
      item.dataset.text = text;
      item.textContent = resolveQuick(text);
      item.title = resolveQuick(text);
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'entag-qdel';
      del.dataset.index = String(index);
      del.textContent = '×';
      del.title = 'Supprimer ce message';
      row.append(item, del);
      list.appendChild(row);
    });
  }

  function ensureQuickChip() {
    if (quickChip && quickChip.isConnected) return quickChip;
    quickChip = document.createElement('button');
    quickChip.type = 'button';
    quickChip.className = 'entag-quick-chip';
    quickChip.hidden = true;
    quickChip.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      quickOpen = !quickOpen;
      updateQuickChip();
    });
    quickChip.addEventListener('contextmenu', (event) => event.stopPropagation());
    document.body.appendChild(quickChip);
    return quickChip;
  }

  /* Icône « Réponses rapides » juste au-dessus de la zone d'écriture, à gauche (le bas à
     droite est pris par les autres boutons). Absente dans un salon, présente dans une
     conversation privée ; si la conversation n'est pas identifiée, elle ne fait que
     déposer le message. */
  function updateQuickChip() {
    const editor = state.settings.quickReplies === false || conversation.kind === 'channel' ? null : findComposer();
    const rect = editor ? editor.getBoundingClientRect() : null;
    if (!rect || rect.width < 120) {
      if (quickChip) quickChip.hidden = true;
      if (quickPanel) quickPanel.hidden = true;
      return;
    }

    const chip = ensureQuickChip();
    chip.textContent = '⚡ Réponses rapides';
    chip.classList.toggle('is-unsure', conversation.kind !== 'dm');
    chip.title = conversation.kind === 'dm'
      ? 'Envoie un message préparé à ' + conversation.nick + ' en un clic'
      : 'Conversation non identifiée : le message est déposé dans la zone d\'écriture, sans être envoyé';
    chip.hidden = false;
    const width = chip.offsetWidth;
    const height = chip.offsetHeight;
    const left = Math.max(4, Math.min(rect.left, window.innerWidth - width - 4));
    const top = Math.max(4, rect.top - height - 8);
    chip.style.left = left + 'px';
    chip.style.top = top + 'px';

    if (!quickOpen) {
      if (quickPanel) quickPanel.hidden = true;
      return;
    }
    if (!quickPanel || !quickPanel.isConnected) quickPanel = buildQuickPanel();
    refreshQuickPanel(quickPanel);
    quickPanel.hidden = false;
    const panelHeight = quickPanel.offsetHeight;
    quickPanel.style.left = left + 'px';
    quickPanel.style.top = Math.max(4, top - panelHeight - 6) + 'px';
  }

  /* ------------------------------------------------------------------ */
  /* Conversations privées ouvertes (rubrique MESSAGES, à gauche)         */
  /* ------------------------------------------------------------------ */

  /* Entrée de la barre de gauche (conversation) d'un pseudo : le plus grand
     ancêtre (6 niveaux au plus) qui ne contient aucun autre pseudo ni salon.
     `others` = tous les éléments pseudo / salon de la barre. */
  function entryFor(el, others) {
    const cached = entryCache.get(el);
    if (cached && cached.epoch === structureEpoch && cached.entry.isConnected && cached.entry.contains(el)) {
      return cached.entry;
    }
    let node = el;
    for (let i = 0; i < 6; i += 1) {
      const parent = node.parentElement;
      if (!parent || parent === document.body || ROW_STOP_TAGS.test(parent.tagName)) break;
      let shared = false;
      for (const other of others) {
        if (other !== el && parent.contains(other)) {
          shared = true;
          break;
        }
      }
      if (shared) break;
      node = parent;
    }
    entryCache.set(el, { entry: node, epoch: structureEpoch });
    return node;
  }

  function classText(node) {
    return (node.getAttribute && node.getAttribute('class')) || '';
  }

  /* Nombre de messages non lus signalé par l'entrée de la barre de gauche (0 = aucun).
     Aucune classe du site n'est supposée : on cherche un compteur (petit nombre à
     côté du pseudo), un attribut ou un nom de classe explicite (unread, highlight...),
     ou un sélecteur donné par l'utilisateur dans les options. */
  /* L'entrée est-elle la conversation affichée ? (classe active / sélectionnée, aria-selected) */
  function isCurrentEntry(el, entry) {
    for (let node = el; node; node = node.parentElement) {
      const current = node.getAttribute && node.getAttribute('aria-current');
      if (CURRENT_CLASS_RE.test(classText(node)) || node.getAttribute('aria-selected') === 'true' ||
          (current && current !== 'false')) return true;
      if (node === entry) break;
    }
    return false;
  }

  function unreadOf(el, entry) {
    if (!entry) return 0;

    /* Conversation ouverte en ce moment : rien n'est « non lu ». */
    if (isCurrentEntry(el, entry)) return 0;

    for (const sel of state.settings.unreadSelectors || []) {
      try {
        if (entry.matches(sel) || entry.querySelector(sel)) return 1;
      } catch (err) {
        /* sélecteur invalide : ignoré */
      }
    }

    const walker = document.createTreeWalker(entry, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (el.contains(node) || (node.parentElement && node.parentElement.closest(OWN_CLASSES))) continue;
      const match = /^(\d{1,3})\+?$/.exec(node.textContent.trim());
      if (match && Number(match[1]) > 0) return Number(match[1]);
    }

    const nodes = [entry].concat(Array.from(entry.querySelectorAll('*')));
    for (const node of nodes) {
      if (node.closest(OWN_CLASSES)) continue;
      const flag = node.getAttribute('data-unread') || node.getAttribute('data-has-unread');
      if (flag && flag !== 'false' && flag !== '0') return Number(flag) > 0 ? Number(flag) : 1;
      if (UNREAD_CLASS_RE.test(classText(node))) return 1;
    }
    return 0;
  }

  /* Son propre pseudo : lu dans l'adresse (?nick=...) et près de toute zone de saisie
     (la barre d'écriture du tchat l'affiche à côté du champ). Renvoie true s'il y a du nouveau. */
  function refreshOwnNicks() {
    const before = ownNicks.size;
    try {
      const fromUrl = new URLSearchParams(location.search).get('nick');
      if (fromUrl && isValidNick(fromUrl)) ownNicks.add(fromUrl.toLowerCase());
    } catch (err) {
      /* adresse illisible */
    }
    if (selector) {
      document.querySelectorAll(EDITABLE).forEach((input) => {
        if (input.closest(OWN_CLASSES)) return;
        let box = input;
        for (let i = 0; i < 3 && box.parentElement && box.parentElement !== document.body; i += 1) {
          box = box.parentElement;
          const found = new Set();
          let list;
          try {
            list = box.querySelectorAll(selector);
          } catch (err) {
            return;
          }
          list.forEach((node) => {
            if (node.closest(OWN_CLASSES) || node.querySelector(selector) || looksLikeChannel(node)) return;
            const nick = extractNick(node);
            if (isValidNick(nick)) found.add(nick.toLowerCase());
          });
          if (found.size && found.size <= 2) {
            found.forEach((key) => ownNicks.add(key));
            if (!composerEl || !composerEl.isConnected) composerEl = input;
            return;
          }
        }
      });
    }
    return ownNicks.size !== before;
  }

  function collectWhisperState() {
    const nicks = new Set();
    const unread = new Map();
    const entries = new Set();
    const parents = new Set();
    const rows = [];
    if (!selector) return { nicks, unread, entries, parents, rows, shown: { kind: 'unknown', nick: '' } };

    /* Une seule recherche par bloc de premier niveau (les blocs imbriqués
       portent aussi « statebrowser » dans leur classe). */
    const found = [];
    const others = [];
    const channelEls = [];
    document.querySelectorAll(STATE_SCOPE).forEach((box) => {
      if (box.closest(OWN_CLASSES)) return;
      if (box.parentElement && box.parentElement.closest(STATE_SCOPE)) return;
      let list;
      try {
        list = box.querySelectorAll(selector);
      } catch (err) {
        return;
      }
      list.forEach((el) => {
        if (el.closest(OWN_CLASSES) || el.querySelector(selector)) return;
        if (looksLikeChannel(el)) {
          others.push(el);
          channelEls.push(el);
          return;
        }
        const nick = extractNick(el);
        if (!isValidNick(nick)) return;
        others.push(el);
        if (ownNicks.has(nick.toLowerCase())) return;
        found.push({ el, key: nick.toLowerCase(), nick });
      });
    });

    /* Conversation affichée : une seule entrée doit être « active » (sinon on ne sait pas). */
    const currents = [];
    found.forEach(({ el, key, nick }) => {
      nicks.add(key);
      const entry = entryFor(el, others);
      const current = isCurrentEntry(el, entry);
      if (current) currents.push({ kind: 'dm', nick });
      entries.add(entry);
      if (entry.parentElement) parents.add(entry.parentElement);
      const count = unreadOf(el, entry);
      if (count > 0) unread.set(key, Math.max(count, unread.get(key) || 0));
      rows.push({ el, key, nick, entry, count, current });
    });
    channelEls.forEach((el) => {
      if (isCurrentEntry(el, entryFor(el, others))) currents.push({ kind: 'channel', nick: '' });
    });
    const shown = currents.length === 1 ? currents[0] : { kind: 'unknown', nick: '' };
    return { nicks, unread, entries, parents, rows, shown };
  }

  /* Recalcule conversations ouvertes et non lues ; renvoie les pseudos dont l'état a changé. */
  function refreshWhisper() {
    refreshOwnNicks();
    const next = collectWhisperState();
    const changed = new Set();
    whisperNicks.forEach((key) => { if (!next.nicks.has(key)) changed.add(key); });
    next.nicks.forEach((key) => { if (!whisperNicks.has(key)) changed.add(key); });
    whisperUnread.forEach((count, key) => { if (next.unread.get(key) !== count) changed.add(key); });
    next.unread.forEach((count, key) => { if (whisperUnread.get(key) !== count) changed.add(key); });
    whisperNicks = next.nicks;
    whisperUnread = next.unread;
    entrySet = next.entries;
    listParents = next.parents;
    conversation = next.shown;
    unreadRows = next.rows.filter((r) => r.count > 0);
    leftRows = next.rows;
    noteContacts(next.rows);
    applySidebarGlow(next.rows);
    applyArchive(next.rows);
    updateUnreadPanel();
    return Array.from(changed);
  }

  function scheduleWhisperRefresh() {
    if (whisperTimer) return;
    whisperTimer = setTimeout(() => {
      whisperTimer = 0;
      if (!alive()) return;
      const changed = refreshWhisper();
      if (changed.length) rescanNicks(changed);
    }, WHISPER_REFRESH_MS);
  }

  function scan(root) {
    if (!ready || !selector || !alive()) return;
    const scope = root && root.nodeType === Node.ELEMENT_NODE ? root : document.body;
    if (!scope) return;
    if (scope === document.body) refreshWhisper();
    if (scope.matches && scope.matches(selector)) decorate(scope);
    let found;
    try {
      found = scope.querySelectorAll(selector);
    } catch (err) {
      return;
    }
    if (scope !== document.body && found.length <= 40) {
      found.forEach(decorate);
      return;
    }
    found.forEach((el) => decorateQueue.add(el));
    if (scope === document.body) scheduleChipUpdate();
    runDecorateQueue();
  }

  /* Les gros balayages avancent par tranches de quelques millisecondes, en rendant la main
     à la page entre deux : même avec des milliers de pseudos, elle n'est jamais figée. */
  function runDecorateQueue() {
    clearTimeout(decorateTimer);
    decorateTimer = 0;
    if (!alive()) {
      decorateQueue.clear();
      return;
    }
    const start = performance.now();
    for (const el of decorateQueue) {
      decorateQueue.delete(el);
      decorate(el);
      if (performance.now() - start > SLICE_MS) break;
    }
    if (decorateQueue.size) decorateTimer = setTimeout(runDecorateQueue, 4);
    else scheduleChipUpdate();
  }

  function scheduleFullScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    const run = () => {
      scanScheduled = false;
      scan(document.body);
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 500 });
    else setTimeout(run, 100);
  }

  /* ------------------------------------------------------------------ */
  /* Observation du DOM                                                  */
  /* ------------------------------------------------------------------ */

  function isOurNode(node) {
    return node.nodeType === Node.ELEMENT_NODE &&
      (node.classList.contains('entag-badge') || node.classList.contains('entag-whisper') ||
       node.classList.contains('entag-alias') || node.classList.contains('entag-filter') ||
       node.classList.contains('entag-unread-panel') || node.classList.contains('entag-filters-chip') ||
       node.classList.contains('entag-filters-panel') || node.classList.contains('entag-quick-chip') ||
       node.classList.contains('entag-quick-panel') || node.classList.contains('entag-archive-chip') ||
       node.classList.contains('entag-archive-panel') || node.classList.contains('entag-triage-chip') ||
       node.classList.contains('entag-triage-panel') || node.classList.contains('entag-menu') || node.classList.contains('entag-toast'));
  }

  /* Mutation qui n'ajoute / retire que nos propres éléments : on l'ignore. */
  function onlyOurNodes(record) {
    if (record.type !== 'childList') return false;
    const nodes = Array.from(record.addedNodes).concat(Array.from(record.removedNodes));
    return nodes.length > 0 && nodes.every(isOurNode);
  }

  /* La mutation concerne-t-elle une conversation de la barre de gauche ?
     (contenu d'une entrée, ou entrée ajoutée / retirée). Un lecteur audio ou
     tout autre élément de la barre qui bouge sans cesse est ignoré. */
  function stateRecordRelevant(record) {
    const target = record.target instanceof Element ? record.target : record.target.parentElement;
    if (!target) return false;
    const inScope = target.closest(STATE_SCOPE);
    const nodes = record.type === 'childList'
      ? Array.from(record.addedNodes).concat(Array.from(record.removedNodes))
      : [];
    const elements = nodes.filter((n) => n.nodeType === Node.ELEMENT_NODE && !isOurNode(n));

    if (record.type === 'childList' && elements.length) {
      const addsBox = elements.some((n) => n.matches(STATE_SCOPE) || n.querySelector(STATE_SCOPE));
      if (!inScope && !addsBox) return false;
      if (elements.some((n) => entrySet.has(n))) {
        structureEpoch += 1;
        return true;
      }
      try {
        if (elements.some((n) => n.matches(selector) || n.querySelector(selector))) {
          structureEpoch += 1;
          return true;
        }
      } catch (err) {
        return false;
      }
    }
    if (!inScope || !entrySet.size) return Boolean(inScope);
    for (let node = target; node && node !== document.body; node = node.parentElement) {
      if (entrySet.has(node)) return true;
    }
    return false;
  }

  function startObserver() {
    if (observer) observer.disconnect();
    observer = new MutationObserver((records) => {
      if (!alive()) return;
      const roots = new Set();
      let stateTouched = false;
      for (const record of records) {
        /* Changement de classe : seule la barre de gauche nous intéresse (une
           conversation passe en « non lue »). */
        if (record.type === 'attributes') {
          const t = record.target;
          if (!stateTouched && t instanceof Element && !t.closest(OWN_CLASSES) && stateRecordRelevant(record)) {
            stateTouched = true;
          }
          continue;
        }
        if (onlyOurNodes(record)) continue;
        if (record.target instanceof Element && record.target.closest(OWN_CLASSES)) continue;
        if (!stateTouched && stateRecordRelevant(record)) stateTouched = true;
        if (record.type === 'characterData') {
          const parent = record.target.parentElement;
          if (parent && !parent.closest(OWN_CLASSES)) roots.add(parent);
          continue;
        }
        for (const node of record.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) {
            if (record.target && !record.target.closest(OWN_CLASSES)) roots.add(record.target);
            continue;
          }
          if (isOurNode(node)) continue;
          roots.add(node);
        }
      }
      /* Conversation privée ouverte, fermée ou devenue non lue : mise à jour
         regroupée, limitée aux pseudos concernés. */
      if (stateTouched) scheduleWhisperRefresh();
      if (!roots.size) return;
      scheduleChipUpdate();
      if (roots.size > 40) {
        scheduleFullScan();
        return;
      }
      roots.forEach((root) => {
        if (root.isConnected) scan(root);
      });
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class']
    });
  }

  /* ------------------------------------------------------------------ */
  /* Menu contextuel                                                     */
  /* ------------------------------------------------------------------ */

  let menu = null;
  let menuNick = '';

  function buildMenu() {
    const el = document.createElement('div');
    el.className = 'entag-menu';
    el.hidden = true;
    el.innerHTML =
      '<div class="entag-menu__header"><span class="entag-menu__nick"></span></div>' +
      '<div class="entag-menu__alias" hidden>' +
        '<div class="entag-menu__alias-text"></div>' +
        '<div class="entag-menu__alias-actions">' +
          '<button type="button" class="entag-menu__link" data-action="alias-apply">Appliquer son tag</button>' +
          '<button type="button" class="entag-menu__link" data-action="alias-ignore">Ce n\'est pas lui</button>' +
        '</div>' +
      '</div>' +
      '<div class="entag-menu__items">' +
        S.TAG_ORDER.map((id) =>
          '<button type="button" class="entag-menu__item" data-tag="' + id + '">' +
            '<span class="entag-swatch entag-swatch--' + id + '"></span>' +
            '<span>' + S.TAGS[id].label + '</span>' +
          '</button>').join('') +
        '<button type="button" class="entag-menu__item entag-menu__item--muted" data-action="clear">' +
          '<span class="entag-swatch entag-swatch--none"></span><span>Retirer le tag</span>' +
        '</button>' +
      '</div>' +
      '<div class="entag-menu__note">' +
        '<input type="text" class="entag-menu__input" placeholder="Note (Entrée pour enregistrer)" maxlength="300">' +
      '</div>' +
      '<div class="entag-menu__archive" hidden>' +
        '<button type="button" class="entag-menu__link" data-action="archive"></button>' +
      '</div>' +
      '<div class="entag-menu__footer">' +
        '<button type="button" class="entag-menu__link" data-action="copy">Copier le pseudo</button>' +
        '<button type="button" class="entag-menu__link" data-action="close">Fermer</button>' +
      '</div>';
    document.body.appendChild(el);

    el.addEventListener('click', onMenuClick);
    el.addEventListener('contextmenu', (e) => e.stopPropagation());
    el.querySelector('.entag-menu__input').addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        saveNote();
      } else if (e.key === 'Escape') {
        closeMenu();
      }
    });
    return el;
  }

  function ensureMenu() {
    if (!menu || !menu.isConnected) menu = buildMenu();
    return menu;
  }

  function openMenu(nick, x, y) {
    const el = ensureMenu();
    menuNick = nick;
    const entry = state.tags[nick.toLowerCase()] || {};
    el.querySelector('.entag-menu__nick').textContent = nick;
    el.querySelector('.entag-menu__input').value = entry.note || '';
    const alias = aliasFor(nick);
    const aliasBox = el.querySelector('.entag-menu__alias');
    aliasBox.hidden = !alias;
    if (alias) {
      const meta = S.TAGS[alias.of.tag];
      el.querySelector('.entag-menu__alias-text').textContent =
        'Alias ' + (alias.level === 'probable' ? 'probable' : 'possible') + ' de ' + alias.of.nick +
        (meta ? ' (' + meta.label + ')' : '') + ' — ' + alias.score + ' % : ' + alias.reasons.join(', ') + '.';
    }
    el.querySelectorAll('[data-tag]').forEach((btn) => {
      btn.classList.toggle('is-active', entry.tag === btn.dataset.tag);
    });
    /* « Archiver » : seulement pour quelqu'un qui a une conversation dans la barre de gauche
       (ou qui est déjà archivé, pour pouvoir le restaurer). */
    const key = nick.toLowerCase();
    const archiveBox = el.querySelector('.entag-menu__archive');
    const canArchive = archiveOn() && !ownNicks.has(key) && (whisperNicks.has(key) || isArchived(key));
    archiveBox.hidden = !canArchive;
    if (canArchive) {
      archiveBox.querySelector('button').textContent = isArchived(key) ? 'Sortir des archives' : 'Archiver la conversation';
    }
    el.hidden = false;

    const rect = el.getBoundingClientRect();
    const left = Math.max(4, Math.min(x, window.innerWidth - rect.width - 8));
    const top = Math.max(4, Math.min(y, window.innerHeight - rect.height - 8));
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }

  function closeMenu() {
    if (menu) menu.hidden = true;
    menuNick = '';
  }

  async function applyTag(tag) {
    if (!menuNick) return;
    const note = menu.querySelector('.entag-menu__input').value;
    await S.setTag(menuNick, tag, note);
    toast(tag ? menuNick + ' : ' + S.TAGS[tag].label : 'Tag retiré pour ' + menuNick);
    closeMenu();
  }

  async function clearTag() {
    if (!menuNick) return;
    await S.removeTag(menuNick);
    toast('Tag retiré pour ' + menuNick);
    closeMenu();
  }

  async function applyAlias() {
    const nick = menuNick;
    const info = nick && aliasFor(nick);
    if (!info) return closeMenu();
    const typed = menu.querySelector('.entag-menu__input').value.trim();
    const note = 'Alias de ' + info.of.nick + (typed ? ' — ' + typed : (info.of.note ? ' — ' + info.of.note : ''));
    await S.setTag(nick, info.of.tag, note, { aliasOf: info.of.nick });
    toast(nick + ' : même tag que ' + info.of.nick + ' (' + S.TAGS[info.of.tag].label + ')');
    closeMenu();
  }

  async function ignoreAliasFor() {
    const nick = menuNick;
    const info = nick && aliasFor(nick);
    if (!info) return closeMenu();
    await S.ignoreAlias(nick, info.of.nick);
    toast(nick + ' : alias écarté');
    closeMenu();
  }

  async function saveNote() {
    if (!menuNick) return;
    const note = menu.querySelector('.entag-menu__input').value;
    const entry = state.tags[menuNick.toLowerCase()] || {};
    await S.setTag(menuNick, entry.tag || null, note);
    toast('Note enregistrée pour ' + menuNick);
    closeMenu();
  }

  function onMenuClick(event) {
    const button = event.target.closest('button');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    if (button.dataset.tag) return void applyTag(button.dataset.tag);
    const action = button.dataset.action;
    if (action === 'clear') return void clearTag();
    if (action === 'alias-apply') return void applyAlias();
    if (action === 'alias-ignore') return void ignoreAliasFor();
    if (action === 'close') return closeMenu();
    if (action === 'archive') {
      const nick = menuNick;
      const on = !isArchived(nick.toLowerCase());
      closeMenu();
      void archiveNicks(nick, on).then(() => toast(on
        ? nick + ' archivé : sa conversation est masquée (bouton « Archives » en bas de la liste pour la retrouver).'
        : nick + ' sorti des archives.', 4500));
      return undefined;
    }
    if (action === 'copy') {
      const nick = menuNick;
      navigator.clipboard.writeText(nick).then(
        () => toast('Pseudo copié : ' + nick),
        () => toast('Copie impossible')
      );
      closeMenu();
    }
  }

  function nickElementFrom(target) {
    if (!(target instanceof Element)) return null;
    const badge = target.closest('.entag-badge, .entag-alias');
    if (badge) {
      const owner = badge.parentElement;
      if (owner && owner.dataset.entagNick) return owner;
    }
    if (!selector) return null;
    const el = target.closest(selector);
    if (!el || el.closest(OWN_CLASSES)) return null;
    const nick = el.dataset.entagNick || extractNick(el);
    return isValidNick(nick) && !looksLikeChannel(el) ? el : null;
  }

  function onContextMenu(event) {
    if (!alive()) return;
    if (pickMode) return;
    if (state.settings.contextMenuEnabled === false) return;
    if (event.target.closest('.entag-menu')) return;
    const el = nickElementFrom(event.target);
    if (!el) return;
    const nick = el.dataset.entagNick || extractNick(el);
    if (!isValidNick(nick)) return;
    event.preventDefault();
    event.stopPropagation();
    openMenu(nick, event.clientX, event.clientY);
  }

  function onBadgeClick(event) {
    if (!alive()) return;
    const badge = event.target.closest('.entag-badge, .entag-alias');
    if (!badge) return;
    event.preventDefault();
    event.stopPropagation();
    openMenu(badge.dataset.entagFor || badge.dataset.entagAliasFor, event.clientX, event.clientY);
  }

  /* ------------------------------------------------------------------ */
  /* Mode pipette (apprentissage d'un sélecteur)                         */
  /* ------------------------------------------------------------------ */

  function selectorFor(el) {
    const tag = el.tagName.toLowerCase();
    const classes = Array.from(el.classList).filter((c) =>
      /^[A-Za-z][\w-]*$/.test(c) && c.length < 40 && !/\d{3,}/.test(c) && !c.startsWith('entag-'));
    const meaningful = classes.filter((c) => /nick|user|member|pseudo|author/i.test(c));
    if (meaningful.length) return tag + '.' + meaningful[0];
    if (classes.length) return tag + classes.map((c) => '.' + c).join('');
    if (el.id && /^[A-Za-z][\w-]*$/.test(el.id) && !/\d{3,}/.test(el.id)) return '#' + el.id;
    return null;
  }

  function setPickMode(enabled) {
    pickMode = enabled;
    document.documentElement.classList.toggle('entag-picking', enabled);
    if (enabled) toast('Mode pipette : clique sur un pseudo (Échap pour annuler)', 4000);
  }

  async function onPickClick(event) {
    if (!alive()) return;
    if (!pickMode) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.target instanceof Element ? event.target : null;
    setPickMode(false);
    if (!target) return;

    /* On remonte jusqu'à 3 niveaux pour trouver un élément dont le texte
       ressemble à un pseudo. */
    let el = target;
    for (let i = 0; i < 4 && el; i += 1) {
      const nick = extractNick(el);
      const sel = selectorFor(el);
      if (sel && isValidNick(nick)) {
        const settings = await S.saveSettings({
          customSelectors: Array.from(new Set((state.settings.customSelectors || []).concat(sel)))
        });
        state.settings = settings;
        buildSelector();
        scan(document.body);
        toast('Sélecteur ajouté : ' + sel + ' (pseudo détecté : ' + nick + ')', 5000);
        return;
      }
      el = el.parentElement;
    }
    toast('Aucun pseudo reconnu ici. Réessaie sur le texte du pseudo.', 4000);
  }

  /* ------------------------------------------------------------------ */
  /* Notifications                                                       */
  /* ------------------------------------------------------------------ */

  let toastEl = null;
  let toastTimer = 0;

  function toast(message, duration) {
    if (!toastEl || !toastEl.isConnected) {
      toastEl = document.createElement('div');
      toastEl.className = 'entag-toast';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-visible'), duration || 2500);
  }

  /* ------------------------------------------------------------------ */
  /* Démarrage                                                           */
  /* ------------------------------------------------------------------ */

  function onKeyDown(event) {
    if (!alive() || event.key !== 'Escape') return;
    if (archiveOpen) {
      archiveOpen = false;
      if (archivePanel) archivePanel.hidden = true;
    }
    if (quickOpen) {
      quickOpen = false;
      if (quickPanel) quickPanel.hidden = true;
    }
    if (filtersOpen) {
      filtersOpen = false;
      if (filtersPanel) filtersPanel.hidden = true;
      scheduleChipUpdate();
    }
    if (pickMode) setPickMode(false);
    if (menu && !menu.hidden) closeMenu();
  }

  function onDocumentPointerDown(event) {
    if (!alive()) return;
    if (triage && event.target.closest && event.target.closest(EDITABLE) && !event.target.closest(OWN_CLASSES)) pauseTriageKeys();
    if (archiveOpen && !event.target.closest('.entag-archive-panel, .entag-archive-chip')) {
      archiveOpen = false;
      if (archivePanel) archivePanel.hidden = true;
    }
    if (quickOpen && !event.target.closest('.entag-quick-panel, .entag-quick-chip')) {
      quickOpen = false;
      if (quickPanel) quickPanel.hidden = true;
    }
    if (filtersOpen && !event.target.closest('.entag-filters-panel, .entag-filters-chip')) {
      filtersOpen = false;
      if (filtersPanel) filtersPanel.hidden = true;
      scheduleChipUpdate();
    }
    if (menu && !menu.hidden && !event.target.closest('.entag-menu')) closeMenu();
  }

  function onStorageChanged(changes, area) {
    if (area !== 'local' || !alive()) return;
    /* L'historique des pseudos vus (clé « seen ») change souvent : il ne
       déclenche aucun rebalayage de la page. */
    let rescan = false;
    if (changes.tags) {
      state.tags = changes.tags.newValue || {};
      aliasCache.clear();
      rescan = true;
    }
    if (changes.settings) {
      state.settings = Object.assign({}, S.DEFAULT_SETTINGS, changes.settings.newValue || {});
      buildSelector();
      buildFilters();
      aliasCache.clear();
      rescan = true;
    }
    if (changes.aliasIgnore) {
      state.aliasIgnore = changes.aliasIgnore.newValue || {};
      aliasCache.clear();
      rescan = true;
    }
    if (changes.archived) {
      state.archived = changes.archived.newValue || {};
      rescan = true;
    }
    if (changes.contacts) {
      /* Nos propres écritures ne changent pas la liste ; un import, si. */
      const next = changes.contacts.newValue || {};
      const pending = Object.keys(contactsQueue);
      const before = contactsKnown.size;
      let differs = false;
      Array.from(contactsKnown.keys()).forEach((key) => {
        if (key in next || pending.includes(key)) return;
        contactsKnown.delete(key);
        differs = true;
      });
      Object.keys(next).forEach((key) => {
        if (!contactsKnown.has(key)) contactsKnown.set(key, (next[key] && next[key].last) || 0);
      });
      if (differs || contactsKnown.size !== before) rescan = true;
    }
    if (rescan) scheduleFullScan();
  }

  function onRuntimeMessage(message) {
    if (!alive() || !message || typeof message.type !== 'string') return undefined;
    if (message.type === 'entag:ping') {
      return Promise.resolve({ ok: true, tagged: Object.keys(state.tags).length });
    }
    if (message.type === 'entag:pick') {
      setPickMode(true);
      return Promise.resolve({ ok: true });
    }
    if (message.type === 'entag:triage') {
      /* Le message arrive dans chaque cadre : seul celui qui a la liste répond. */
      if (!leftRows.length) return undefined;
      return Promise.resolve({ ok: true, started: startTriage() });
    }
    if (message.type === 'entag:flush-seen') {
      return flushSeen().then((count) => ({ ok: true, count }));
    }
    if (message.type === 'entag:rescan') {
      buildSelector();
      buildFilters();
      scan(document.body);
      return Promise.resolve({ ok: true });
    }
    return undefined;
  }

  function onWindowScroll() {
    if (!alive()) return;
    closeMenu();
    scheduleChipUpdate();
  }

  function onWindowResize() {
    if (alive()) scheduleChipUpdate();
  }

  function onPageHide() {
    void flushSeen();
    void flushContacts();
  }

  api.storage.onChanged.addListener(onStorageChanged);
  api.runtime.onMessage.addListener(onRuntimeMessage);

  /* Un autre exemplaire du script a pris la main : on se met en veille. */
  function alive() {
    if (shutDown) return false;
    if (document.documentElement.getAttribute('data-entag-instance') === instanceId) return true;
    shutdownInstance();
    return false;
  }

  function shutdownInstance() {
    if (shutDown) return;
    shutDown = true;
    if (observer) observer.disconnect();
    clearTimeout(whisperTimer);
    clearTimeout(decorateTimer);
    decorateQueue.clear();
    clearTimeout(seenTimer);
    clearTimeout(contactsTimer);
    document.removeEventListener('contextmenu', onContextMenu, true);
    document.removeEventListener('click', onBadgeClick, true);
    document.removeEventListener('click', onPickClick, true);
    document.removeEventListener('mousedown', onDocumentPointerDown, true);
    window.removeEventListener('keydown', onTriageKey, true);
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('scroll', onWindowScroll, true);
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener('pagehide', onPageHide);
    try {
      api.storage.onChanged.removeListener(onStorageChanged);
      api.runtime.onMessage.removeListener(onRuntimeMessage);
    } catch (err) {
      /* contexte déjà invalidé */
    }
  }

  /* Restes d'une version précédente : quand on recharge l'extension sans recharger
     l'onglet, Firefox laisse dans la page les éléments ajoutés par l'ancienne version
     (boutons « Whisp masqués » fantômes, pastilles, attributs). On repart d'une page propre. */
  function cleanupLeftovers() {
    document.querySelectorAll(OWN_CLASSES).forEach((node) => node.remove());
    ['data-entag-hidden', 'data-entag-archived', 'data-entag-unread', 'data-entag-top', 'data-entag-order', 'data-entag-sorted',
      'data-entag-whispered', 'data-entag-nick', 'data-entag-list'].forEach((name) => {
      document.querySelectorAll('[' + name + ']').forEach((node) => node.removeAttribute(name));
    });
    document.querySelectorAll('.entag-nick').forEach((node) => node.classList.remove('entag-nick'));
  }

  async function init() {
    state = await S.loadAll();
    const seen = await S.loadSeen();
    const contacts = await S.loadContacts();
    if (!alive()) return;
    Object.keys(contacts).forEach((key) => contactsKnown.set(key, (contacts[key] && contacts[key].last) || 0));
    Object.keys(seen).forEach((key) => {
      const info = seen[key] || {};
      seenKnown.set(key, { nick: info.nick || key, age: info.age || null, city: info.city || null, sent: info.last || 0 });
    });
    buildSelector();
    buildFilters();
    cleanupLeftovers();
    ready = true;
    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('click', onBadgeClick, true);
    document.addEventListener('click', onPickClick, true);
    document.addEventListener('mousedown', onDocumentPointerDown, true);
    window.addEventListener('keydown', onTriageKey, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onWindowScroll, true);
    window.addEventListener('resize', onWindowResize);
    window.addEventListener('pagehide', onPageHide);
    startObserver();
    scan(document.body);
  }

  init();
})();
