/* Page d'options. */
(function () {
  'use strict';

  const S = globalThis.ENTag;
  const api = S.api;
  const $ = (id) => document.getElementById(id);

  const BUILTIN_HOSTS = ['*://*.europnet.org/*', '*://europnet.org/*'];
  const CHECKBOXES = ['showInMessages', 'showInNicklist', 'showInSidebar', 'showWhisperFlag', 'hideWhispered', 'detectAliases', 'highlightUnread', 'unreadToTop', 'showNoteTooltip',
    'blockCouples', 'blockTrans', 'blockCustom', 'blockInLocation', 'ageFilter', 'quickReplies', 'quickSend', 'archiveEnabled', 'archiveShowUnread', 'showArchived', 'rememberContacts', 'contactsAsWhispered', 'triageEnabled', 'triageOpens', 'triageRedArchives', 'contextMenuEnabled'];

  const WORD_LISTS = ['coupleWords', 'transWords', 'customWords', 'quickMessages'];
  const AGE_FIELDS = ['ageMin', 'ageMax'];

  let settings = Object.assign({}, S.DEFAULT_SETTINGS);
  let statusTimer = 0;

  function status(message, isError) {
    const el = $('status');
    el.textContent = message || '';
    el.style.color = isError ? '#b91c1c' : '#2563eb';
    clearTimeout(statusTimer);
    if (message) statusTimer = setTimeout(() => { el.textContent = ''; }, 3000);
  }

  function validSelector(sel) {
    try {
      document.createDocumentFragment().querySelector(sel);
      return true;
    } catch (err) {
      return false;
    }
  }

  async function persist(patch) {
    settings = await S.saveSettings(patch);
    status('Enregistré');
  }

  /* -------------------------------------------------------------- */
  /* Rendu                                                            */
  /* -------------------------------------------------------------- */

  function renderDefaults() {
    const container = $('default-selectors');
    container.textContent = '';
    const disabled = new Set(settings.disabledSelectors || []);
    S.DEFAULT_SELECTORS.forEach((sel) => {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = !disabled.has(sel);
      box.addEventListener('change', async () => {
        const next = new Set(settings.disabledSelectors || []);
        if (box.checked) next.delete(sel);
        else next.add(sel);
        await persist({ disabledSelectors: Array.from(next) });
      });
      const text = document.createElement('span');
      text.textContent = sel;
      label.append(box, text);
      container.appendChild(label);
    });
  }

  async function renderHosts() {
    const list = $('hosts');
    list.textContent = '';
    const granted = await api.permissions.getAll();
    const origins = (granted.origins || []).filter((o) => !BUILTIN_HOSTS.includes(o));
    if (!origins.length) {
      const li = document.createElement('li');
      li.textContent = 'Aucun domaine supplémentaire.';
      list.appendChild(li);
      return;
    }
    origins.forEach((origin) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = origin;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'danger';
      button.textContent = 'Retirer';
      button.addEventListener('click', async () => {
        await api.permissions.remove({ origins: [origin] });
        await api.runtime.sendMessage({ type: 'entag:sync-hosts' }).catch(() => {});
        status(origin + ' retiré');
        renderHosts();
      });
      li.append(name, button);
      list.appendChild(li);
    });
  }

  async function renderSeenCount() {
    $('seen-count').textContent = Object.keys(await S.loadSeen()).length;
  }

  async function renderCount() {
    const info = await S.loadBackupInfo();
    $('tag-count').textContent = info.tags;
    $('contact-count').textContent = info.contacts;
    $('archive-count').textContent = info.archived;
    const days = info.lastBackupAt ? Math.floor((Date.now() - info.lastBackupAt) / 86400000) : null;
    const el = $('backup-info');
    el.textContent = days === null ? 'Jamais sauvegardé.' :
      'Dernière sauvegarde : ' + (days <= 0 ? "aujourd'hui" : 'il y a ' + days + ' jour' + (days > 1 ? 's' : '')) + '.';
    el.style.color = (days === null || days > 7) && info.tags + info.contacts + info.archived > 0 ? '#b45309' : '';
    el.style.fontWeight = el.style.color ? '600' : '';
  }

  function renderSettings() {
    CHECKBOXES.forEach((key) => { $(key).checked = settings[key] !== false; });
    $('badgeSize').value = settings.badgeSize || 10;
    $('badgeSizeValue').textContent = settings.badgeSize || 10;
    $('customSelectors').value = (settings.customSelectors || []).join('\n');
    $('unreadSelectors').value = (settings.unreadSelectors || []).join('\n');
    WORD_LISTS.forEach((key) => { $(key).value = (settings[key] || []).join('\n'); });
    AGE_FIELDS.forEach((key) => { $(key).value = settings[key] === null || settings[key] === undefined ? '' : settings[key]; });
    renderDefaults();
  }

  /* -------------------------------------------------------------- */
  /* Événements                                                       */
  /* -------------------------------------------------------------- */

  CHECKBOXES.forEach((key) => {
    $(key).addEventListener('change', (event) => persist({ [key]: event.target.checked }));
  });

  $('badgeSize').addEventListener('input', (event) => {
    $('badgeSizeValue').textContent = event.target.value;
  });
  $('badgeSize').addEventListener('change', (event) => persist({ badgeSize: Number(event.target.value) }));

  $('customSelectors').addEventListener('change', async (event) => {
    const lines = event.target.value.split('\n').map((l) => l.trim()).filter(Boolean);
    const invalid = lines.filter((line) => !validSelector(line));
    const error = $('selector-error');
    error.hidden = invalid.length === 0;
    error.textContent = invalid.length ? 'Sélecteur(s) invalide(s), ignoré(s) : ' + invalid.join(' | ') : '';
    await persist({ customSelectors: lines.filter(validSelector) });
  });

  WORD_LISTS.forEach((key) => {
    $(key).addEventListener('change', (event) => {
      const lines = event.target.value.split('\n').map((l) => l.trim()).filter(Boolean);
      return persist({ [key]: lines });
    });
  });

  AGE_FIELDS.forEach((key) => {
    $(key).addEventListener('change', (event) => {
      const value = parseInt(event.target.value, 10);
      return persist({ [key]: Number.isFinite(value) ? value : null });
    });
  });

  $('restore-archives').addEventListener('click', async () => {
    if (!window.confirm('Restaurer toutes les conversations archivées ?')) return;
    await S.clearArchived();
    status('Archives restaurées');
  });

  $('reset-quick').addEventListener('click', async () => {
    await persist({ quickMessages: S.DEFAULT_QUICK_MESSAGES.slice() });
    renderSettings();
  });

  $('reset-words').addEventListener('click', async () => {
    await persist({
      coupleWords: S.DEFAULT_COUPLE_WORDS.slice(),
      transWords: S.DEFAULT_TRANS_WORDS.slice()
    });
    renderSettings();
  });

  $('unreadSelectors').addEventListener('change', async (event) => {
    const lines = event.target.value.split('\n').map((l) => l.trim()).filter(Boolean);
    const invalid = lines.filter((line) => !validSelector(line));
    const error = $('selector-error');
    error.hidden = invalid.length === 0;
    error.textContent = invalid.length ? 'Sélecteur(s) invalide(s), ignoré(s) : ' + invalid.join(' | ') : '';
    await persist({ unreadSelectors: lines.filter(validSelector) });
  });

  $('host-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = $('host-input').value.trim();
    if (!value) return;
    try {
      const granted = await api.permissions.request({ origins: [value] });
      if (!granted) return status('Autorisation refusée', true);
      await api.runtime.sendMessage({ type: 'entag:sync-hosts' }).catch(() => {});
      $('host-input').value = '';
      status(value + ' autorisé — recharge l\'onglet du tchat');
      renderHosts();
    } catch (err) {
      status('Motif invalide (exemple : *://*.exemple.org/*)', true);
    }
  });

  $('export').addEventListener('click', async () => {
    const payload = await S.buildBackup();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'europnet-tags-sauvegarde-' + new Date().toISOString().slice(0, 10) + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    await S.markBackupDone();
    status('Sauvegarde générée : ' + Object.keys(payload.tags).length + ' tags, ' +
      Object.keys(payload.contacts).length + ' conversations, ' + Object.keys(payload.archived).length + ' archives');
    renderCount();
  });

  let importMode = 'merge';
  $('import').addEventListener('click', () => { importMode = 'merge'; $('import-file').click(); });
  $('import-replace').addEventListener('click', () => {
    if (!window.confirm('Remplacer tout (tags, archives, conversations, réglages…) par le contenu du fichier ?')) return;
    importMode = 'replace';
    $('import-file').click();
  });

  $('import-file').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      const summary = await S.importBackup(JSON.parse(await file.text()), importMode);
      const parts = [summary.tags + ' tags'];
      if (summary.contacts) parts.push(summary.contacts + ' conversations');
      if (summary.archived) parts.push(summary.archived + ' archives');
      if (summary.seen) parts.push(summary.seen + ' pseudos vus');
      if (summary.settings === 'restored') parts.push('réglages restaurés');
      if (summary.settings === 'kept') parts.push('réglages actuels conservés');
      status('Importé : ' + parts.join(', '));
      renderCount();
      renderSeenCount();
    } catch (err) {
      status('Fichier illisible ou non reconnu', true);
    }
    event.target.value = '';
  });

  $('clear-seen').addEventListener('click', async () => {
    if (!window.confirm("Effacer l'historique des pseudos vus et les alias écartés ?")) return;
    await S.clearSeen();
    status('Historique effacé');
    renderSeenCount();
  });

  $('wipe').addEventListener('click', async () => {
    if (!window.confirm('Supprimer définitivement tous les tags ?')) return;
    await S.replaceTags({});
    status('Tous les tags ont été supprimés');
    renderCount();
  });

  api.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.tags || changes.contacts || changes.archived || changes.lastBackupAt) renderCount();
    if (changes.seen) renderSeenCount();
    if (changes.settings) {
      settings = Object.assign({}, S.DEFAULT_SETTINGS, changes.settings.newValue || {});
      renderSettings();
    }
  });

  (async function init() {
    settings = await S.loadSettings();
    renderSettings();
    renderCount();
    renderSeenCount();
    renderHosts();
  })();
})();
