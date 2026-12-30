/*
 * Tests d'intégration du content script.
 *
 * On charge test/fixture.html dans Chromium (Playwright), on simule l'API
 * WebExtension (browser.storage / browser.runtime), puis on injecte
 * src/common/store.js et src/content/content.js exactement comme Firefox le
 * ferait sur la page du tchat.
 *
 *   node --experimental-default-type=module test/run-tests.mjs
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);

/* Playwright peut être installé localement ou globalement. */
function loadPlaywright() {
  try {
    return require('playwright');
  } catch (err) {
    const globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return require(join(globalRoot, 'playwright'));
  }
}
const { chromium } = loadPlaywright();

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log((ok ? '  ok   ' : '  FAIL ') + name + (ok || detail === undefined ? '' : ' → ' + JSON.stringify(detail)));
};

const MOCK_API = `
(() => {
  const listeners = { storage: [], message: [] };
  const data = { tags: {}, settings: {} };
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  globalThis.__entagStore = data;
  globalThis.browser = {
    storage: {
      local: {
        async get(defaults) {
          const out = {};
          for (const key of Object.keys(defaults || data)) {
            out[key] = data[key] === undefined ? defaults[key] : clone(data[key]);
          }
          return out;
        },
        async set(patch) {
          const changes = {};
          for (const [key, value] of Object.entries(patch)) {
            changes[key] = { oldValue: clone(data[key]), newValue: clone(value) };
            data[key] = clone(value);
          }
          listeners.storage.forEach((fn) => fn(changes, 'local'));
        }
      },
      onChanged: { addListener: (fn) => listeners.storage.push(fn) }
    },
    runtime: {
      onMessage: { addListener: (fn) => listeners.message.push(fn) },
      sendMessage: async (msg) => listeners.message.map((fn) => fn(msg))[0]
    }
  };
  globalThis.__entagSend = (msg) => listeners.message.map((fn) => fn(msg));
})();
`;

/* 0. Score d'alias (module pur, sans navigateur) ------------------------------ */
const aliasCtx = { };
aliasCtx.globalThis = aliasCtx;
vm.createContext(aliasCtx);
vm.runInContext(read('src/common/alias.js'), aliasCtx);
const EA = aliasCtx.ENAlias;
const sc = (a, b) => EA.score(a, b);

check('alias : « anais-24 » ~ « anais_24 » signalé',
  sc({ nick: 'anais-24' }, { nick: 'anais_24' }).score >= EA.THRESHOLD, sc({ nick: 'anais-24' }, { nick: 'anais_24' }));
check('alias : une lettre en plus + même nombre signalé',
  sc({ nick: 'anais-24' }, { nick: 'anaiss-24' }).score >= EA.THRESHOLD, sc({ nick: 'anais-24' }, { nick: 'anaiss-24' }));
check('alias : leet « m4itresse_75 » ~ « maitresse » signalé',
  sc({ nick: 'maitresse' }, { nick: 'm4itresse_75' }).score >= EA.THRESHOLD && EA.core('m4itresse_75') === 'maitresse');
check('alias : accents et casse ignorés (« Anaïs_24 » ~ « anais24 »)',
  sc({ nick: 'Anaïs_24' }, { nick: 'anais24' }).score >= EA.THRESHOLD);
check('alias : « Sophie_75 » ~ « Sophie_69 » seul : trop faible pour signaler',
  sc({ nick: 'Sophie_75' }, { nick: 'Sophie_69' }).score < EA.THRESHOLD, sc({ nick: 'Sophie_75' }, { nick: 'Sophie_69' }));
check('alias : même base + même ville + même âge = probable',
  sc({ nick: 'Sophie_75', city: 'Paris', age: 22 }, { nick: 'Sophie_69', city: 'paris', age: 22 }).level === 'probable');
check('alias : même âge + même ville SANS pseudo proche = rien',
  sc({ nick: 'Soraka', city: 'Paris', age: 22 }, { nick: 'Souestelle', city: 'Paris', age: 22 }).score === 0);
check('alias : même pseudo (casse différente) = même personne, pas un alias',
  sc({ nick: 'Louise_Stressee' }, { nick: 'louise_stressee' }).score === 0);
check('alias : noyau de moins de 4 lettres ignoré (« ana75017 »)',
  sc({ nick: 'ana75017' }, { nick: 'ana75018' }).score === 0);
check('alias : âge très différent = malus',
  sc({ nick: 'Cassandre_24', age: 24 }, { nick: 'Cassandre_24x', age: 45 }).score <
  sc({ nick: 'Cassandre_24', age: 24 }, { nick: 'Cassandre_24x', age: 24 }).score);
const cands = EA.findCandidates({ nick: 'anais-24', age: 24, city: 'paris' }, {
  'anais_24': { nick: 'anais_24', age: 24, city: 'Paris', last: 2 },
  'anaiss-24': { nick: 'anaiss-24', last: 1 },
  'leakitty': { nick: 'leakitty', age: 18, city: 'Rennes', last: 3 },
  'anais-24': { nick: 'anais-24', age: 24, city: 'paris', last: 4 }
}, (key) => key === 'anaiss-24');
check('alias : recherche dans l\'historique triée, sans le pseudo lui-même ni les écartés',
  cands.length === 1 && cands[0].nick === 'anais_24', cands.map((c) => c.nick));

/* 0b. Filtres de profils (module pur) ----------------------------------------- */
const filterCtx = {};
filterCtx.globalThis = filterCtx;
vm.createContext(filterCtx);
vm.runInContext(read('src/common/filters.js'), filterCtx);
const EF = filterCtx.ENFilter;
const defaults = { blockCouples: true, blockTrans: true, blockCustom: true, blockInLocation: true, ageFilter: true,
  ageMin: null, ageMax: 40, customWords: [],
  coupleWords: ['couple', 'cpl', 'lui et elle'],
  transWords: ['^trans', 'travesti', '=trav', '=travs', 'tgirl', 't girl', 'shemale', 'ladyboy'] };
const why = (nick, profile, over) => EF.blockedBy(EF.compile(Object.assign({}, defaults, over || {})), nick, profile || null);

check('filtres : « CPL_Paris », « Cpl69soumis », « AnaisCpl » sont des couples',
  ['CPL_Paris', 'Cpl69soumis', 'AnaisCpl'].every((n) => why(n) === 'couple'));
check('filtres : « CoupleSansCollier11 », « Lui_et_Elle », « LuiEtElle » sont des couples',
  ['CoupleSansCollier11', 'Lui_et_Elle', 'LuiEtElle'].every((n) => why(n) === 'couple'));
check('filtres : « Complexeee », « Marc_Plage », « Maitresse » ne sont PAS des couples',
  ['Complexeee', 'Marc_Plage', 'Maitresse', 'Sophie_75'].every((n) => why(n) === null));
check('filtres : « TravSoum_75-44 », « Camille-Travestie », « Transgirl », « T-Girl_69 » sont des trans',
  ['TravSoum_75-44', 'Camille-Travestie', 'Transgirl', 'T-Girl_69'].every((n) => why(n) === 'trans'));
check('filtres : « Travelgirl », « Travailleuse » ne sont PAS des trans',
  ['Travelgirl', 'Travailleuse'].every((n) => why(n) === null));
check('filtres : le mot est aussi cherché dans la localisation (« couple libertin »), pas « Marc plage »',
  why('Sophie_75', { age: 22, city: 'couple libertin' }) === 'couple' && why('Sophie_75', { age: 22, city: 'Marc plage' }) === null);
check('filtres : localisation ignorée si le réglage est coupé',
  why('Sophie_75', { age: 22, city: 'couple libertin' }, { blockInLocation: false }) === null);
check('filtres : âge maximum 40 inclus (40 affiché, 41 masqué)',
  why('Quadra', { age: 40 }) === null && why('Quadra', { age: 41 }) === 'age');
check('filtres : âge minimum', why('Ado', { age: 18 }, { ageMin: 20, ageMax: null }) === 'age' && why('Ado', { age: 20 }, { ageMin: 20, ageMax: null }) === null);
check('filtres : sans âge lu, le filtre d\'âge ne masque pas', why('Inconnu', { age: null, city: 'x' }) === null);
check('filtres : mots personnalisés et groupes désactivables',
  why('Marc_Plage', null, { customWords: ['marc'] }) === 'custom' &&
  why('CPL_Paris', null, { blockCouples: false }) === null && why('Transgirl', null, { blockTrans: false }) === null);
check('filtres : filtre d\'âge coupé = âges ignorés', why('Vieille', { age: 60 }, { ageFilter: false }) === null);

/* Les filtres de profils (couples, trans, âges) sont actifs par défaut : les anciens tests,
   qui ne les concernent pas, les coupent avant de charger le content script. */
let withFilters = false;
const NO_FILTERS = 'Object.assign(globalThis.ENTag.DEFAULT_SETTINGS, ' +
  '{ blockCouples: false, blockTrans: false, blockCustom: false, ageFilter: false });';
const noFilters = () => (withFilters ? Promise.resolve() : page.addScriptTag({ content: NO_FILTERS }));

const browser = await chromium.launch();
const page = await browser.newPage();
await page.addInitScript(MOCK_API);
await page.goto(pathToFileURL(join(here, 'fixture.html')).href);
await page.addStyleTag({ content: read('src/content/content.css') });
await page.addScriptTag({ content: read('src/common/store.js') });
await page.addScriptTag({ content: read('src/common/alias.js') });
await page.addScriptTag({ content: read('src/common/filters.js') });
await noFilters();
await page.addScriptTag({ content: read('src/content/content.js') });
await page.waitForTimeout(150);

/* 1. Extraction des pseudos ------------------------------------------------ */
const nicks = await page.evaluate(() =>
  Array.from(document.querySelectorAll('[data-entag-nick]')).map((el) => el.dataset.entagNick));
check('pseudo « Bigbi ♂ » nettoyé', nicks.includes('Bigbi'), nicks);
check('préfixe de mode « @Maitresse » retiré', nicks.includes('Maitresse'), nicks);
check('préfixe de mode « %Althanea » retiré', nicks.includes('Althanea'), nicks);
check('pseudo à tirets « __TravSoum_75-44 » reconnu', nicks.includes('__TravSoum_75-44'), nicks);
check('salon « #BDSM » ignoré', !nicks.includes('BDSM'), nicks);

/* 2. Aucune pastille tant que rien n'est tagué ----------------------------- */
check('aucune pastille au départ', (await page.locator('.entag-badge').count()) === 0);

/* 3. Pose de tags → pastilles dans les 3 zones ----------------------------- */
await page.evaluate(() => browser.storage.local.set({
  tags: {
    bigbi: { nick: 'Bigbi', tag: 'green', note: 'sympa', updatedAt: Date.now() },
    cassandre0075: { nick: 'cassandre0075', tag: 'yellow', note: '', updatedAt: Date.now() },
    _laura: { nick: '_laura', tag: 'red', note: 'arnaque', updatedAt: Date.now() }
  }
}));
await page.waitForTimeout(250);

const zone = (sel, cls) => page.locator(sel + ' ' + cls).count();
check('pastille verte dans le salon (Bigbi)',
  (await zone('#messages', '.entag-badge--green')) === 1);
check('pastille jaune dans le salon (cassandre0075)',
  (await zone('#messages', '.entag-badge--yellow')) === 1);
check('pastille jaune dans la barre latérale (cassandre0075)',
  (await zone('.kiwi-statebrowser', '.entag-badge--yellow')) === 1);
check('pastille rouge dans la liste des membres (_laura)',
  (await zone('#nicklist', '.entag-badge--red')) === 1);
check('aucune pastille en double',
  (await page.locator('.entag-badge').count()) === 4,
  await page.locator('.entag-badge').count());

const placement = await page.evaluate(() => {
  const nick = document.querySelector('#nicklist .kiwi-nicklist-user-nick + .gender')
    ? Array.from(document.querySelectorAll('#nicklist .kiwi-nicklist-user-nick')).find((el) => el.dataset.entagNick === '_laura')
    : null;
  return nick ? nick.lastElementChild && nick.lastElementChild.classList.contains('entag-badge') : false;
});
check('pastille placée à la fin du pseudo', placement);

const tooltip = await page.getAttribute('#nicklist .entag-badge--red', 'title');
check('infobulle = pseudo + libellé + note', /_laura/.test(tooltip) && /éviter/i.test(tooltip) && /arnaque/.test(tooltip), tooltip);

/* 4. Message ajouté dynamiquement (MutationObserver) ----------------------- */
await page.evaluate(() => {
  const row = document.createElement('div');
  row.className = 'kiwi-messagelist-message';
  row.innerHTML = '<span class="kiwi-messagelist-nick">_laura <i class="gender">♀</i></span>' +
    '<div class="kiwi-messagelist-body">coucou</div>';
  document.getElementById('messages').appendChild(row);
});
await page.waitForTimeout(250);
check('nouveau message tagué automatiquement',
  (await zone('#messages', '.entag-badge--red')) === 1);

/* 4b. Flag « whisp » : conversation privée à gauche → flag dans la liste de droite */
const whisperFlags = () => page.evaluate(() =>
  Array.from(document.querySelectorAll('.entag-whisper')).map((el) => ({
    nick: el.dataset.entagWhisperFor,
    zone: el.closest('#nicklist') ? 'nicklist'
      : el.closest('.kiwi-statebrowser') ? 'sidebar'
      : el.closest('#messages') ? 'messages' : 'other'
  })));

let flags = await whisperFlags();
check('flag whisp sur %Althanea (conversation privée ouverte) dans la liste des membres',
  flags.some((f) => f.nick === 'Althanea' && f.zone === 'nicklist'), flags);
check('un seul flag whisp au départ (ni à gauche, ni dans le salon)', flags.length === 1, flags);

/* Ouverture d'une conversation privée avec _laura (déjà taguée en rouge). */
await page.evaluate(() => {
  const row = document.createElement('div');
  row.className = 'kiwi-statebrowser-channel';
  row.innerHTML = '<span class="kiwi-statebrowser-channel-name">_laura</span>';
  document.querySelector('.kiwi-statebrowser').appendChild(row);
});
await page.waitForTimeout(400);
flags = await whisperFlags();
check('flag whisp ajouté sur _laura dès l\'ouverture de la conversation',
  flags.some((f) => f.nick === '_laura' && f.zone === 'nicklist'), flags);
check('aucun flag whisp dans la barre de gauche ni dans le salon',
  flags.every((f) => f.zone === 'nicklist'), flags);

const order = await page.evaluate(() => {
  const nick = Array.from(document.querySelectorAll('#nicklist .kiwi-nicklist-user-nick'))
    .find((el) => el.dataset.entagNick === '_laura');
  const kids = Array.from(nick.children).map((c) => c.className.split(' ')[0]);
  return kids;
});
check('ordre à la fin du pseudo : pastille puis flag whisp',
  order.join(',') === 'entag-badge,entag-whisper', order);

/* Fermeture de la conversation privée. */
await page.evaluate(() => {
  const names = Array.from(document.querySelectorAll('.kiwi-statebrowser-channel-name'));
  const row = names.find((el) => el.textContent.trim() === '_laura').closest('.kiwi-statebrowser-channel');
  row.remove();
});
await page.waitForTimeout(400);
flags = await whisperFlags();
check('flag whisp retiré à la fermeture de la conversation',
  !flags.some((f) => f.nick === '_laura') && flags.length === 1, flags);
check('la pastille de _laura reste en place',
  (await zone('#nicklist', '.entag-badge--red')) === 1);

/* Réglage : flag désactivable. */
await page.evaluate(() => browser.storage.local.set({ settings: { showWhisperFlag: false } }));
await page.waitForTimeout(300);
check('flag whisp masqué quand le réglage est coupé', (await whisperFlags()).length === 0);
await page.evaluate(() => browser.storage.local.set({ settings: {} }));
await page.waitForTimeout(300);
check('flag whisp de retour quand le réglage est réactivé', (await whisperFlags()).length === 1);

/* 4c. Filtre : masquer de la liste les pseudos en conversation privée -------- */
const rowHidden = (nick) => page.evaluate((n) => {
  const el = Array.from(document.querySelectorAll('#nicklist .kiwi-nicklist-user-nick'))
    .find((e) => e.dataset.entagNick === n);
  return getComputedStyle(el.closest('.kiwi-nicklist-user')).display === 'none';
}, nick);
const allNicks = ['Maitresse', 'Althanea', '_laura', '__TravSoum_75-44', 'coeur_de_dragon'];
const hiddenNow = async () => {
  const out = [];
  for (const n of allNicks) if (await rowHidden(n)) out.push(n);
  return out;
};
const chip = page.locator('.entag-filter');

check('bouton de filtre affiché avec le nombre de whisp (1)',
  (await chip.isVisible()) && /\(1\)/.test(await chip.textContent()), await chip.textContent());
const placed = await page.evaluate(() => {
  const c = document.querySelector('.entag-filter').getBoundingClientRect();
  const l = document.getElementById('nicklist').getBoundingClientRect();
  return c.left >= l.left - 1 && c.right <= l.right + 1 && c.top >= l.top && c.bottom <= l.bottom + 1;
});
check('bouton placé dans le cadre de la liste des membres', placed);
check('aucune ligne masquée tant que le filtre est coupé', (await hiddenNow()).length === 0, await hiddenNow());

await chip.click();
await page.waitForTimeout(300);
check('filtre actif : la ligne entière de %Althanea est masquée',
  JSON.stringify(await hiddenNow()) === JSON.stringify(['Althanea']), await hiddenNow());
check('filtre actif : la liste elle-même reste affichée',
  await page.evaluate(() => getComputedStyle(document.getElementById('nicklist')).display !== 'none'));
check('réglage enregistré (hideWhispered)',
  await page.evaluate(() => globalThis.__entagStore.settings.hideWhispered === true));
check('bouton en mode actif', /masqués \(1\)/.test(await chip.textContent()), await chip.textContent());

/* Ouverture / fermeture d'une conversation privée avec le filtre actif. */
await page.evaluate(() => {
  const row = document.createElement('div');
  row.className = 'kiwi-statebrowser-channel';
  row.innerHTML = '<span class="kiwi-statebrowser-channel-name">_laura</span>';
  document.querySelector('.kiwi-statebrowser').appendChild(row);
});
await page.waitForTimeout(400);
check('nouvelle conversation privée : _laura disparaît de la liste',
  JSON.stringify(await hiddenNow()) === JSON.stringify(['Althanea', '_laura']), await hiddenNow());
check('compteur du bouton mis à jour (2)', /\(2\)/.test(await chip.textContent()), await chip.textContent());

await page.evaluate(() => {
  const names = Array.from(document.querySelectorAll('.kiwi-statebrowser-channel-name'));
  names.find((el) => el.textContent.trim() === '_laura').closest('.kiwi-statebrowser-channel').remove();
});
await page.waitForTimeout(400);
check('conversation fermée : _laura réapparaît dans la liste',
  JSON.stringify(await hiddenNow()) === JSON.stringify(['Althanea']), await hiddenNow());

/* Désactivation depuis le bouton. */
await chip.click();
await page.waitForTimeout(300);
check('filtre coupé : toutes les lignes sont de nouveau visibles', (await hiddenNow()).length === 0, await hiddenNow());
check('bouton revenu à « Masquer »', /^Masquer/.test(await chip.textContent()), await chip.textContent());

/* Le réglage fonctionne aussi depuis la page d'options (stockage partagé). */
await page.evaluate(() => browser.storage.local.set({ settings: { hideWhispered: true } }));
await page.waitForTimeout(400);
check('filtre activé via les options', JSON.stringify(await hiddenNow()) === JSON.stringify(['Althanea']), await hiddenNow());
await page.evaluate(() => browser.storage.local.set({ settings: {} }));
await page.waitForTimeout(400);
check('filtre désactivé via les options', (await hiddenNow()).length === 0, await hiddenNow());

/* 5. Menu au clic droit ---------------------------------------------------- */
await page.locator('#nicklist .kiwi-nicklist-user-nick', { hasText: 'coeur_de_dragon' }).click({ button: 'right' });
await page.waitForTimeout(120);
check('menu ouvert au clic droit', await page.locator('.entag-menu:not([hidden])').isVisible());
check('menu titré avec le pseudo',
  (await page.locator('.entag-menu__nick').textContent()) === 'coeur_de_dragon');

await page.locator('.entag-menu__input').fill('à surveiller');
await page.locator('.entag-menu__item[data-tag="yellow"]').click();
await page.waitForTimeout(250);

const stored = await page.evaluate(() => globalThis.__entagStore.tags.coeur_de_dragon);
check('tag enregistré depuis le menu', stored && stored.tag === 'yellow', stored);
check('note enregistrée depuis le menu', stored && stored.note === 'à surveiller', stored);
check('pastille appliquée immédiatement',
  (await zone('#nicklist', '.entag-badge--yellow')) === 1);
check('menu refermé après le choix', await page.locator('.entag-menu').isHidden());

/* 6. Retrait d'un tag ------------------------------------------------------ */
await page.locator('#nicklist .kiwi-nicklist-user-nick', { hasText: 'coeur_de_dragon' }).click({ button: 'right' });
await page.locator('.entag-menu__item[data-action="clear"]').click();
await page.waitForTimeout(250);
check('pastille retirée après suppression du tag',
  (await zone('#nicklist', '.entag-badge--yellow')) === 0);

/* 7. Mode pipette ---------------------------------------------------------- */
await page.evaluate(() => globalThis.__entagSend({ type: 'entag:pick' }));
await page.waitForTimeout(120);
check('mode pipette actif', await page.evaluate(() => document.documentElement.classList.contains('entag-picking')));
await page.locator('.kiwi-messagelist-time').first().click();
await page.waitForTimeout(200);
check('mode pipette désactivé après le clic',
  !(await page.evaluate(() => document.documentElement.classList.contains('entag-picking'))));

/* 8. Onglet « Chatteurs » : liste à colonnes, classes différentes de Kiwi ----- */
await page.goto(pathToFileURL(join(here, 'fixture-chatteurs.html')).href);
await page.addStyleTag({ content: read('src/content/content.css') });
await page.addScriptTag({ content: read('src/common/store.js') });
await page.addScriptTag({ content: read('src/common/alias.js') });
await page.addScriptTag({ content: read('src/common/filters.js') });
await noFilters();
await page.addScriptTag({ content: read('src/content/content.js') });
await page.waitForTimeout(400);

const chatterRows = () => page.evaluate(() =>
  Array.from(document.querySelectorAll('#chatters .row')).map((row) => ({
    nick: row.querySelector('.cell-username').dataset.entagNick || row.querySelector('.cell-username').textContent.trim(),
    hidden: getComputedStyle(row).display === 'none'
  })));
const hiddenChatters = async () => (await chatterRows()).filter((r) => r.hidden).map((r) => r.nick);

const chip2 = page.locator('.entag-filter');
check('chatteurs : flag whisp sur Soraka, anais-24 et _petitebrune',
  (await page.locator('#chatters .entag-whisper').count()) === 3, await page.locator('#chatters .entag-whisper').count());
check('chatteurs : bouton de filtre visible avec le compteur (3)',
  (await chip2.isVisible()) && /\(3\)/.test(await chip2.textContent()), await chip2.textContent());
const placed2 = await page.evaluate(() => {
  const c = document.querySelector('.entag-filter').getBoundingClientRect();
  const l = document.querySelector('.side-panel').getBoundingClientRect();
  return c.left >= l.left - 1 && c.right <= l.right + 1 && c.top >= l.top && c.bottom <= l.bottom + 1;
});
check('chatteurs : bouton placé dans le panneau de droite', placed2);

await chip2.click();
await page.waitForTimeout(300);
check('chatteurs : les 3 lignes entières (pseudo + âge + ville) sont masquées',
  JSON.stringify(await hiddenChatters()) === JSON.stringify(['Soraka', 'anais-24', '_petitebrune']), await hiddenChatters());
check('chatteurs : les autres chatteurs restent visibles',
  (await chatterRows()).filter((r) => !r.hidden).length === 4);
check('chatteurs : les filtres (champ Nick, cases) ne sont pas masqués',
  await page.evaluate(() => getComputedStyle(document.getElementById('filter-input')).display !== 'none' &&
    getComputedStyle(document.querySelector('.filters')).display !== 'none'));
check('chatteurs : une fiche isolée (Soraka + bouton) n\'est pas masquée',
  await page.evaluate(() => getComputedStyle(document.getElementById('card')).display !== 'none'));
check('chatteurs : le bouton reste affiché quand tout est masqué',
  (await chip2.isVisible()) && /masqués \(3\)/.test(await chip2.textContent()), await chip2.textContent());

await chip2.click();
await page.waitForTimeout(300);
check('chatteurs : filtre coupé, toutes les lignes reviennent', (await hiddenChatters()).length === 0, await hiddenChatters());

/* 9. Alias des pseudos tagués (liste « Chatteurs » avec âge et ville) --------- */
await page.evaluate(() => browser.storage.local.set({
  tags: { 'anais-24': { nick: 'anais-24', tag: 'red', note: 'arnaque', updatedAt: Date.now() } }
}));
await page.waitForTimeout(300);

const addChatter = (nick, age, city) => page.evaluate(([n, a, c]) => {
  const row = document.createElement('div');
  row.className = 'row';
  row.innerHTML = '<span class="cell-username"></span><span class="cell"></span><span class="cell-city"></span>';
  row.children[0].textContent = n;
  row.children[1].textContent = a;
  row.children[2].textContent = c;
  document.getElementById('chatters').appendChild(row);
}, [nick, age, city]);

const aliasMarkers = () => page.evaluate(() =>
  Array.from(document.querySelectorAll('.entag-alias')).map((el) => ({
    nick: el.dataset.entagAliasFor, cls: el.className, title: el.title })));

await addChatter('anais_24', 24, 'Paris');
await addChatter('anaiss-25', 19, 'Lyon');
await page.waitForTimeout(500);
let markers = await aliasMarkers();
check('alias : « anais_24 » (même âge, même ville) reçoit un anneau rouge',
  markers.length === 1 && markers[0].nick === 'anais_24' && /entag-alias--red/.test(markers[0].cls), markers);
check('alias : l\'infobulle cite le pseudo tagué, le score et les raisons',
  /anais-24/.test(markers[0].title) && /probable/.test(markers[0].title) && /même ville/.test(markers[0].title), markers[0] && markers[0].title);
check('alias : « anaiss-25 » (âge très différent) et les autres pseudos ne sont pas signalés', markers.length === 1, markers);

/* Menu : bloc « alias » puis application du tag. */
await page.locator('#chatters .cell-username', { hasText: /^anais_24$/ }).click({ button: 'right' });
await page.waitForTimeout(150);
check('alias : le menu affiche le bloc « Alias probable de anais-24 »',
  (await page.locator('.entag-menu__alias').isVisible()) &&
  /Alias probable de anais-24/.test(await page.locator('.entag-menu__alias-text').textContent()));
await page.locator('[data-action="alias-apply"]').click();
await page.waitForTimeout(400);
const linked = await page.evaluate(() => globalThis.__entagStore.tags['anais_24']);
check('alias : le tag de anais-24 est appliqué et le lien enregistré',
  linked && linked.tag === 'red' && linked.aliasOf === 'anais-24' && /^Alias de anais-24 — arnaque/.test(linked.note), linked);
check('alias : l\'anneau laisse place à la pastille rouge',
  (await aliasMarkers()).length === 0 && (await page.locator('#chatters .entag-badge--red').count()) === 2);

/* « Ce n'est pas lui » : le candidat est écarté durablement. */
await addChatter('anaiis_24', 24, 'paris');
await page.waitForTimeout(400);
check('alias : « anaiis_24 » est signalé', (await aliasMarkers()).some((m) => m.nick === 'anaiis_24'), await aliasMarkers());
await page.locator('#chatters .cell-username', { hasText: /^anaiis_24$/ }).click({ button: 'right' });
await page.locator('[data-action="alias-ignore"]').click();
await page.waitForTimeout(500);
check('alias : écarté, l\'anneau disparaît',
  !(await aliasMarkers()).some((m) => m.nick === 'anaiis_24'), await aliasMarkers());
check('alias : l\'alias écarté est mémorisé',
  await page.evaluate(() => Boolean(globalThis.__entagStore.aliasIgnore && globalThis.__entagStore.aliasIgnore['anaiis_24|anais-24'])));

/* Réglage : détection coupée puis rétablie. */
await page.evaluate(() => browser.storage.local.set({ settings: { detectAliases: false } }));
await addChatter('anais__24', 24, 'Paris');
await page.waitForTimeout(500);
check('alias : aucun anneau quand la détection est coupée', (await aliasMarkers()).length === 0, await aliasMarkers());
await page.evaluate(() => browser.storage.local.set({ settings: {} }));
await page.waitForTimeout(500);
check('alias : anneau de retour quand la détection est rétablie',
  (await aliasMarkers()).some((m) => m.nick === 'anais__24'), await aliasMarkers());

/* Historique des pseudos vus (âge / ville lus dans la liste). */
await page.evaluate(() => Promise.all(globalThis.__entagSend({ type: 'entag:flush-seen' })));
const seenStore = await page.evaluate(() => globalThis.__entagStore.seen || {});
check('historique : âge et ville de anais-24 appris depuis la liste',
  seenStore['anais-24'] && seenStore['anais-24'].age === 24 && seenStore['anais-24'].city === 'paris', seenStore['anais-24']);
check('historique : ville « Massy » de Soraka apprise', seenStore['soraka'] && seenStore['soraka'].city === 'Massy', seenStore['soraka']);
check('historique : ville à plusieurs mots (« Avec le loups »)', seenStore['signit'] && seenStore['signit'].city === 'Avec le loups', seenStore['signit']);

/* 10. Popup : panneau « Alias » sous un pseudo tagué ------------------------- */
const popup = await browser.newPage();
await popup.addInitScript(MOCK_API);
await popup.addInitScript(`Object.assign(globalThis.__entagStore, {
  tags: { 'anais-24': { nick: 'anais-24', tag: 'red', note: 'arnaque', updatedAt: 1 } },
  seen: {
    'anais-24': { nick: 'anais-24', age: 24, city: 'paris', last: ${Date.now()} },
    'anais_24': { nick: 'anais_24', age: 24, city: 'Paris', last: ${Date.now() - 3600000} },
    'anaiss-24': { nick: 'anaiss-24', last: ${Date.now() - 86400000 * 3} },
    'leakitty': { nick: 'leakitty', age: 18, city: 'Rennes', last: ${Date.now()} }
  }
});`);
await popup.goto(pathToFileURL(join(root, 'src/popup/popup.html')).href);
await popup.waitForTimeout(250);
await popup.locator('[data-action="alias"]').click();
await popup.waitForTimeout(150);
const candNicks = await popup.locator('.cand').evaluateAll((els) => els.map((e) => e.dataset.nick));
check('popup : le panneau liste les alias possibles, le plus probable d\'abord',
  candNicks.length === 2 && candNicks[0] === 'anais_24' && candNicks[1] === 'anaiss-24', candNicks);
check('popup : profil connu affiché (24 ans · paris)', /24 ans · paris/.test(await popup.locator('.alias-head').textContent()));
check('popup : score, raisons et dernière vue affichés',
  /\d+ %/.test(await popup.locator('.cand').first().textContent()) && /vu il y a/.test(await popup.locator('.cand').first().textContent()));
await popup.locator('.cand[data-nick="anais_24"] [data-action="link"]').click();
await popup.waitForTimeout(250);
const popupLinked = await popup.evaluate(() => globalThis.__entagStore.tags['anais_24']);
check('popup : « Lier » crée l\'alias avec le même tag',
  popupLinked && popupLinked.tag === 'red' && popupLinked.aliasOf === 'anais-24', popupLinked);
check('popup : la ligne de l\'alias indique « alias de anais-24 »', /alias de anais-24/.test(await popup.locator('.list').textContent()));
check('popup : l\'alias lié n\'est plus proposé comme candidat',
  (await popup.locator('.cand').evaluateAll((els) => els.map((e) => e.dataset.nick))).join() === 'anaiss-24');
await popup.locator('.cand[data-nick="anaiss-24"] [data-action="ignore"]').click();
await popup.waitForTimeout(250);
check('popup : « Ce n\'est pas lui » retire le candidat',
  (await popup.locator('.cand').count()) === 0 &&
  await popup.evaluate(() => Boolean(globalThis.__entagStore.aliasIgnore['anaiss-24|anais-24'])));

/* 11. Ordre d'apparition : le candidat est listé AVANT le pseudo tagué ------- */
await page.goto(pathToFileURL(join(here, 'fixture-chatteurs.html')).href);
await page.evaluate(() => {
  globalThis.__entagStore.tags = { 'anais-24': { nick: 'anais-24', tag: 'yellow', note: '', updatedAt: 1 } };
  const row = document.createElement('div');
  row.className = 'row';
  row.innerHTML = '<span class="cell-username">anais_24</span><span class="cell">24</span><span class="cell-city">Paris</span>';
  document.getElementById('chatters').insertBefore(row, document.getElementById('chatters').firstChild);
});
await page.addStyleTag({ content: read('src/content/content.css') });
await page.addScriptTag({ content: read('src/common/store.js') });
await page.addScriptTag({ content: read('src/common/alias.js') });
await page.addScriptTag({ content: read('src/common/filters.js') });
await noFilters();
await page.addScriptTag({ content: read('src/content/content.js') });
await page.waitForTimeout(900);
const early = await aliasMarkers();
check('alias : détecté même si le candidat est listé avant le pseudo tagué',
  early.length === 1 && early[0].nick === 'anais_24' && /entag-alias--yellow/.test(early[0].cls), early);
check('alias : le score tient compte de l\'âge et de la ville du pseudo tagué',
  /même ville/.test(early[0] && early[0].title) && /même âge/.test(early[0] && early[0].title), early[0] && early[0].title);

/* 12. Messages privés non lus : glow + panneau « Non lus » épinglé (barre de gauche) */
const inject = async () => {
  await page.addStyleTag({ content: read('src/content/content.css') });
  await page.addScriptTag({ content: read('src/common/store.js') });
  await page.addScriptTag({ content: read('src/common/alias.js') });
  await page.addScriptTag({ content: read('src/common/filters.js') });
await noFilters();
  await page.addScriptTag({ content: read('src/content/content.js') });
};
await page.goto(pathToFileURL(join(here, 'fixture-chatteurs.html')).href);
await inject();
await page.waitForTimeout(400);

const entry = (nick, code) => page.evaluate(([n, body]) => {
  const names = Array.from(document.querySelectorAll('.kiwi-statebrowser-channel-name'));
  const box = names.find((el) => el.textContent.trim() === n).closest('.kiwi-statebrowser-channel');
  return new Function('box', body)(box);
}, [nick, code]);
const glow = (nick) => entry(nick, "return box.hasAttribute('data-entag-unread');");
const panelState = () => page.evaluate(() => {
  const panel = document.querySelector('.entag-unread-panel');
  if (!panel || panel.hidden || getComputedStyle(panel).display === 'none') return { visible: false, items: [] };
  const r = panel.getBoundingClientRect();
  return {
    visible: true,
    top: r.top, left: r.left, right: r.right,
    items: Array.from(panel.querySelectorAll('.entag-unread-item')).map((b) => ({
      key: b.dataset.entagKey, name: b.querySelector('.entag-unread-name').textContent,
      count: b.querySelector('.entag-unread-count').textContent
    }))
  };
});
const rightBubble = (nick) => page.evaluate((n) => {
  const el = Array.from(document.querySelectorAll('#chatters .cell-username')).find((e) => e.dataset.entagNick === n);
  const bubble = el.querySelector('.entag-whisper');
  return { unread: Boolean(bubble && bubble.classList.contains('entag-whisper--unread')), title: bubble ? bubble.title : '' };
}, nick);
const counter = (n) => "const s = document.createElement('span'); s.className = 'kiwi-statebrowser-channel-label'; s.textContent = '" + n + "'; box.appendChild(s);";
const noCounter = "const l = box.querySelector('.kiwi-statebrowser-channel-label'); if (l) l.remove();";

check('non lu : au départ, ni panneau ni glow',
  !(await panelState()).visible && (await page.locator('[data-entag-unread]').count()) === 0);

/* a. Compteur sur la dernière conversation. */
await entry('_petitebrune', counter(3));
await page.waitForTimeout(500);
let ps = await panelState();
check('non lu (compteur) : la conversation _petitebrune brille', await glow('_petitebrune'));
check('non lu : le panneau « Non lus » liste _petitebrune avec son nombre (3)',
  ps.visible && ps.items.length === 1 && ps.items[0].name === '_petitebrune' && ps.items[0].count === '3', ps);
const navTop = await page.evaluate(() => document.querySelector('.kiwi-statebrowser').getBoundingClientRect().top);
check('non lu : le panneau est épinglé en haut de la barre de gauche', ps.visible && Math.abs(ps.top - navTop) < 2, { ps, navTop });
check('non lu : la liste du site n\'a pas été modifiée (ordre DOM, aucun attribut d\'ordre)',
  await page.evaluate(() => Array.from(document.querySelectorAll('.kiwi-statebrowser-channel-name')).map((e) => e.textContent.trim()).join() === 'Soraka,anais-24,_petitebrune' &&
    document.querySelectorAll('[data-entag-order], [data-entag-sorted], [data-entag-top]').length === 0));
const bubble = await rightBubble('_petitebrune');
check('non lu : à droite, seule la bulle du pseudo passe en « non lu » (avec le nombre)',
  bubble.unread && /non lu/.test(bubble.title) && /\(3\)/.test(bubble.title), bubble);
check('non lu : la liste de droite n\'est ni réordonnée ni illuminée',
  (await page.evaluate(() => document.querySelectorAll('#chatters [data-entag-unread]').length)) === 0);

/* b. Un clic sur le panneau ouvre la conversation (clic relayé sur l'entrée du site). */
await page.evaluate(() => {
  const names = Array.from(document.querySelectorAll('.kiwi-statebrowser-channel-name'));
  names.find((el) => el.textContent.trim() === '_petitebrune').closest('.kiwi-statebrowser-channel')
    .addEventListener('click', () => { window.__opened = '_petitebrune'; });
});
await page.locator('.entag-unread-item').first().click();
check('non lu : un clic sur le panneau ouvre la conversation',
  (await page.evaluate(() => window.__opened)) === '_petitebrune');

/* c. Classe « unread » (changement d'attribut seulement). */
await entry('anais-24', "box.classList.add('kiwi-statebrowser-channel-unread');");
await page.waitForTimeout(500);
ps = await panelState();
check('non lu (classe) : deux conversations dans le panneau (le plus de messages d\'abord)',
  ps.items.length === 2 && ps.items[0].name === '_petitebrune', ps);

/* d. Conversation ouverte en ce moment : rien de non lu. */
await entry('anais-24', "box.classList.add('kiwi-statebrowser-channel-active');");
await page.waitForTimeout(500);
ps = await panelState();
check('non lu : la conversation ouverte (active) quitte le panneau et ne brille plus',
  ps.items.length === 1 && !(await glow('anais-24')), ps);

/* e. Le filtre « masquer les whisp » ne masque jamais quelqu'un qui vient d'écrire. */
await page.evaluate(() => browser.storage.local.set({ settings: { hideWhispered: true } }));
await page.waitForTimeout(500);
check('non lu : _petitebrune (a écrit) reste visible à droite, Soraka (silencieux) est masqué',
  await page.evaluate(() => {
    const row = (n) => Array.from(document.querySelectorAll('#chatters .cell-username'))
      .find((e) => e.dataset.entagNick === n).closest('.row');
    return getComputedStyle(row('_petitebrune')).display !== 'none' && getComputedStyle(row('Soraka')).display === 'none';
  }));
await page.evaluate(() => browser.storage.local.set({ settings: {} }));
await page.waitForTimeout(400);

/* f. Message lu : tout redevient exactement comme avant. */
await entry('_petitebrune', noCounter);
await page.waitForTimeout(500);
check('non lu : une fois lu, plus de panneau ni de glow',
  !(await panelState()).visible && (await page.locator('[data-entag-unread]').count()) === 0);

/* g. Réglages indépendants : glow seul / panneau seul. */
await entry('_petitebrune', counter(1));
await page.evaluate(() => browser.storage.local.set({ settings: { unreadToTop: false } }));
await page.waitForTimeout(500);
check('réglage « panneau » coupé : ça brille mais pas de panneau',
  (await glow('_petitebrune')) && !(await panelState()).visible);
await page.evaluate(() => browser.storage.local.set({ settings: { highlightUnread: false } }));
await page.waitForTimeout(500);
check('réglage « glow » coupé : le panneau reste, sans glow',
  !(await glow('_petitebrune')) && (await panelState()).visible);
await page.evaluate(() => browser.storage.local.set({ settings: {} }));
await page.waitForTimeout(400);
await entry('_petitebrune', noCounter);
await page.waitForTimeout(400);

/* h. Sélecteur « non lu » donné dans les options (issue de secours). */
await entry('Soraka', "const i = document.createElement('i'); i.className = 'my-dot'; box.appendChild(i);");
await page.waitForTimeout(400);
check('non lu : sans sélecteur personnalisé, un point inconnu ne compte pas', !(await glow('Soraka')));
await page.evaluate(() => browser.storage.local.set({ settings: { unreadSelectors: ['.my-dot'] } }));
await page.waitForTimeout(500);
check('non lu : sélecteur personnalisé (.my-dot) reconnu', await glow('Soraka'));
await page.evaluate(() => browser.storage.local.set({ settings: {} }));
await page.waitForTimeout(300);

/* i. Une seule conversation dans la barre de gauche. */
await page.evaluate(() => {
  Array.from(document.querySelectorAll('.kiwi-statebrowser-channel-name'))
    .filter((e) => e.textContent.trim() !== 'Soraka').forEach((e) => e.closest('.kiwi-statebrowser-channel').remove());
});
await entry('Soraka', "box.querySelector('.my-dot').remove();" + counter(4));
await page.waitForTimeout(500);
check('non lu : détecté même avec une seule conversation (glow, panneau, bulle « 4 »)',
  (await glow('Soraka')) && (await panelState()).items.length === 1 && /\(4\)/.test((await rightBubble('Soraka')).title));

/* 13. Longue liste défilée : le panneau reste visible en haut -------------------- */
await page.goto(pathToFileURL(join(here, 'fixture-chatteurs.html')).href);
await page.evaluate(() => {
  const nav = document.querySelector('.kiwi-statebrowser');
  nav.style.cssText = 'height:220px;overflow:auto;box-sizing:border-box';
  for (let i = 0; i < 150; i += 1) {
    const row = document.createElement('div');
    row.className = 'kiwi-statebrowser-channel';
    row.innerHTML = '<span class="kiwi-statebrowser-channel-name">conv' + String(i).padStart(3, '0') + 'zz</span>';
    nav.appendChild(row);
  }
});
await inject();
await page.waitForTimeout(500);
await entry('conv120zz', counter(2));
await page.evaluate(() => { document.querySelector('.kiwi-statebrowser').scrollTop = 99999; });
await page.waitForTimeout(600);
const longList = await page.evaluate(() => {
  const nav = document.querySelector('.kiwi-statebrowser').getBoundingClientRect();
  const panel = document.querySelector('.entag-unread-panel');
  const names = Array.from(document.querySelectorAll('.kiwi-statebrowser-channel-name'));
  const row = names.find((e) => e.textContent.trim() === 'conv120zz').closest('.kiwi-statebrowser-channel').getBoundingClientRect();
  return {
    panelVisible: Boolean(panel) && !panel.hidden,
    panelInNav: panel ? panel.getBoundingClientRect().top >= nav.top - 1 && panel.getBoundingClientRect().bottom <= nav.bottom : false,
    rowOutOfView: row.bottom < nav.top || row.top > nav.bottom,
    items: panel ? panel.querySelectorAll('.entag-unread-item').length : 0
  };
});
check('longue liste défilée : la conversation non lue est hors de vue',
  longList.rowOutOfView, longList);
check('longue liste défilée : le panneau « Non lus » reste épinglé et visible dans la barre',
  longList.panelVisible && longList.panelInNav && longList.items === 1, longList);

/* 14. Boutons fantômes d'une ancienne version + double injection ---------------- */
await page.goto(pathToFileURL(join(here, 'fixture-chatteurs.html')).href);
await page.evaluate(() => {
  globalThis.__entagStore.tags = { 'anais-24': { nick: 'anais-24', tag: 'red', note: '', updatedAt: 1 } };
  /* restes d'une version précédente, laissés dans la page */
  const ghost = document.createElement('button');
  ghost.className = 'entag-filter is-active';
  ghost.textContent = 'Whisp masqués (0) — afficher';
  document.body.appendChild(ghost);
  const ghostPanel = document.createElement('div');
  ghostPanel.className = 'entag-unread-panel';
  document.body.appendChild(ghostPanel);
  document.querySelector('.kiwi-statebrowser').setAttribute('data-entag-sorted', 'block');
  document.querySelector('.kiwi-statebrowser-channel').setAttribute('data-entag-order', '5');
  document.querySelector('#chatters .row').setAttribute('data-entag-hidden', '');
});
await inject();
await page.waitForTimeout(600);
await page.addScriptTag({ content: read('src/content/content.js') });   // injection en double
await page.waitForTimeout(900);
const dupes = await page.evaluate(() => ({
  chips: document.querySelectorAll('.entag-filter').length,
  panels: document.querySelectorAll('.entag-unread-panel').length,
  badgesAnais: Array.from(document.querySelectorAll('.entag-badge')).filter((b) => b.dataset.entagFor === 'anais-24').length,
  flags: document.querySelectorAll('#chatters .entag-whisper').length,
  leftovers: document.querySelectorAll('[data-entag-order], [data-entag-sorted]').length,
  firstRowHidden: getComputedStyle(document.querySelector('#chatters .row')).display === 'none'
}));
check('doublons : un seul bouton de filtre (le fantôme est effacé, pas de double instance)', dupes.chips === 1, dupes);
check('doublons : aucun panneau fantôme, aucune pastille ni flag en double',
  dupes.panels <= 1 && dupes.badgesAnais === 2 && dupes.flags === 3, dupes);
check('doublons : attributs résiduels d\'une ancienne version supprimés',
  dupes.leftovers === 0 && !dupes.firstRowHidden, dupes);
await page.locator('.entag-filter').click();
await page.waitForTimeout(500);
check('doublons : un clic sur le bouton bascule bien le filtre (pas deux fois)',
  (await page.locator('#chatters .row').evaluateAll((rows) => rows.filter((r) => getComputedStyle(r).display === 'none').length)) === 3);

/* 15. Filtre actif : la barre de saisie, l'en-tête et les fiches ne sont JAMAIS masqués ---- */
for (const query of ['', '?nick=MagicWand']) {
  const label = query ? 'avec ?nick= dans l\'adresse' : 'pseudo lu près de la zone de saisie';
  await page.goto(pathToFileURL(join(here, 'fixture-composer.html')).href + query);
  await page.evaluate(() => { globalThis.__entagStore.settings = { hideWhispered: true }; });
  await inject();
  await page.waitForTimeout(700);
  const ui = await page.evaluate(() => {
    const shown = (el) => getComputedStyle(el).display !== 'none' && !el.closest('[data-entag-hidden]');
    return {
      composer: shown(document.getElementById('composer')),
      editor: shown(document.getElementById('editor')),
      header: shown(document.getElementById('conv-header')),
      profile: shown(document.getElementById('profile-card')),
      userCard: shown(document.querySelector('.kiwi-statebrowser-user')),
      hiddenTypes: Array.from(document.querySelectorAll('[data-entag-hidden]')).map((e) => e.classList.contains('row') ? 'row' : (e.id || e.className)),
      hiddenNicks: Array.from(document.querySelectorAll('#chatters .row')).filter((r) => getComputedStyle(r).display === 'none')
        .map((r) => r.querySelector('.cell-username').textContent),
      ownFlags: document.querySelectorAll('.kiwi-controlinput .entag-whisper, .kiwi-statebrowser-user .entag-whisper').length
    };
  });
  check('filtre actif (' + label + ') : la barre de saisie et la zone d\'écriture restent visibles',
    ui.composer && ui.editor, ui);
  check('filtre actif (' + label + ') : l\'en-tête de conversation, la fiche de profil et ta fiche restent visibles',
    ui.header && ui.profile && ui.userCard, ui);
  check('filtre actif (' + label + ') : seules les 3 lignes de la liste sont masquées',
    ui.hiddenTypes.join() === 'row,row,row' && ui.hiddenNicks.join() === 'Soraka,anais-24,_petitebrune', ui);
  check('filtre actif (' + label + ') : ton propre pseudo n\'est pas marqué comme une conversation', ui.ownFlags === 0, ui);
  await page.locator('#editor').click();
  await page.keyboard.type('coucou');
  check('filtre actif (' + label + ') : on peut toujours écrire un message',
    (await page.evaluate(() => document.getElementById('editor').textContent)).includes('coucou'));
}

/* 16. Filtres dans la liste et la recherche (couples, trans, âges) -------------- */
withFilters = true;
await page.goto(pathToFileURL(join(here, 'fixture-filters.html')).href);
await page.evaluate(() => {
  globalThis.__entagStore.tags = { fiablecouple_cpl: { nick: 'FiableCouple_cpl', tag: 'green', note: '', updatedAt: 1 } };
  /* Ecrit_CPL a une conversation non lue (compteur dans la barre de gauche) */
  const names = Array.from(document.querySelectorAll('.kiwi-statebrowser-channel-name'));
  const box = names.find((e) => e.textContent.trim() === 'Ecrit_CPL').closest('.kiwi-statebrowser-channel');
  const c = document.createElement('span'); c.className = 'kiwi-statebrowser-channel-label'; c.textContent = '2'; box.appendChild(c);
});
await inject();
await page.waitForTimeout(800);

const listState = () => page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('#chatters .row')).map((r) => {
    const hiddenEl = r.hasAttribute('data-entag-hidden') ? r : null;
    return { nick: r.querySelector('.cell-username').textContent, hidden: getComputedStyle(r).display === 'none',
      reason: hiddenEl ? hiddenEl.getAttribute('data-entag-hidden') : null };
  });
  return {
    hidden: rows.filter((r) => r.hidden).map((r) => r.nick),
    reasons: rows.reduce((acc, r) => { if (r.reason) acc[r.reason] = (acc[r.reason] || 0) + 1; return acc; }, {}),
    header: getComputedStyle(document.querySelector('#chatters .thead')).display !== 'none',
    nativeSearch: getComputedStyle(document.getElementById('native-search')).display !== 'none'
  };
});
let ls = await listState();
check('défauts : les filtres couples, trans et âge (max 40) sont actifs',
  await page.evaluate(() => ENTag.DEFAULT_SETTINGS.blockCouples === true && ENTag.DEFAULT_SETTINGS.blockTrans === true &&
    ENTag.DEFAULT_SETTINGS.ageFilter === true && ENTag.DEFAULT_SETTINGS.ageMax === 40));
check('filtres : couples, trans et plus de 40 ans sont masqués dans la liste',
  JSON.stringify(ls.hidden) === JSON.stringify(['CPL_Paris', 'Sophie_75', 'CoupleSansCollier11', 'TravSoum_75-44', 'Transgirl', 'Vieille_Dame', 'Quadra41']), ls);
check('filtres : les faux amis restent visibles (Complexeee, Marc_Plage, Travelgirl, 40 ans, 18 ans)',
  !ls.hidden.some((n) => ['Complexeee', 'Marc_Plage', 'Travelgirl', 'Quadra40', 'Ado18', 'Anais_24'].includes(n)), ls);
check('filtres : un pseudo tagué « Fiable » et quelqu\'un qui vient d\'écrire ne sont jamais masqués',
  !ls.hidden.includes('FiableCouple_cpl') && !ls.hidden.includes('Ecrit_CPL'), ls);
check('filtres : l\'en-tête « Nick / Age / Location » et la recherche native restent affichés', ls.header && ls.nativeSearch, ls);
check('filtres : raisons enregistrées par type (3 couples, 2 trans, 2 âges)',
  ls.reasons.couple === 3 && ls.reasons.trans === 2 && ls.reasons.age === 2, ls.reasons);

/* Bouton « Filtres » et panneau de réglages. */
const fchip = page.locator('.entag-filters-chip');
check('bouton « Filtres » affiché avec le total (7 masqués)',
  (await fchip.isVisible()) && /7 masqués/.test(await fchip.textContent()), await fchip.textContent());
await fchip.click();
await page.waitForTimeout(200);
const panel = page.locator('.entag-filters-panel');
check('panneau : ouvert, avec les compteurs couples (3), trans (2), âge (2)',
  (await panel.isVisible()) && /\(3\)/.test(await panel.locator('[data-count="couple"]').textContent()) &&
  /\(2\)/.test(await panel.locator('[data-count="trans"]').textContent()) &&
  /\(2\)/.test(await panel.locator('[data-count="age"]').textContent()));
check('panneau : dans la fenêtre et sans masquer le bouton',
  await page.evaluate(() => {
    const r = document.querySelector('.entag-filters-panel').getBoundingClientRect();
    const c = document.querySelector('.entag-filters-chip').getBoundingClientRect();
    return r.top >= 0 && r.bottom <= c.top + 1 && r.right <= window.innerWidth;
  }));

await panel.locator('[data-setting="blockCouples"]').uncheck();
await page.waitForTimeout(500);
ls = await listState();
check('panneau : décocher « Couples » réaffiche les couples, pas les trans ni les âges',
  !ls.hidden.includes('CPL_Paris') && !ls.hidden.includes('Sophie_75') && ls.hidden.includes('Transgirl') && ls.hidden.includes('Quadra41'), ls);
check('panneau : le réglage est enregistré', await page.evaluate(() => globalThis.__entagStore.settings.blockCouples === false));
await panel.locator('[data-setting="blockCouples"]').check();
await page.waitForTimeout(400);

await panel.locator('[data-age="ageMax"]').fill('45');
await panel.locator('[data-age="ageMax"]').press('Tab');
await page.waitForTimeout(500);
ls = await listState();
check('panneau : âge max 45 → 41 ans visible, 52 ans toujours masqué',
  !ls.hidden.includes('Quadra41') && ls.hidden.includes('Vieille_Dame'), ls);
await panel.locator('[data-age="ageMax"]').fill('');
await panel.locator('[data-age="ageMin"]').fill('20');
await panel.locator('[data-age="ageMin"]').press('Tab');
await page.waitForTimeout(500);
ls = await listState();
check('panneau : âge min 20, sans max → 18 ans masqué, 52 ans visible',
  ls.hidden.includes('Ado18') && !ls.hidden.includes('Vieille_Dame'), ls);
await panel.locator('[data-age="ageMin"]').fill('');
await panel.locator('[data-age="ageMax"]').fill('40');
await panel.locator('[data-age="ageMax"]').press('Tab');
await page.waitForTimeout(400);
await panel.locator('[data-setting="ageFilter"]').uncheck();
await page.waitForTimeout(500);
ls = await listState();
check('panneau : « Âge » décoché → plus aucun âge filtré', !ls.hidden.includes('Vieille_Dame') && !ls.hidden.includes('Quadra41'), ls);
await panel.locator('[data-setting="ageFilter"]').check();
await page.waitForTimeout(400);

/* Fermeture du panneau (clic ailleurs). */
await page.mouse.click(300, 300);
await page.waitForTimeout(200);
check('panneau : se ferme au clic ailleurs', !(await panel.isVisible()));

/* Mots personnalisés et localisation (réglages de la page d'options). */
await page.evaluate(() => browser.storage.local.set({ settings: Object.assign({}, ENTag.DEFAULT_SETTINGS, { customWords: ['marc'] }) }));
await page.waitForTimeout(500);
ls = await listState();
check('mots personnalisés : « marc » masque Marc_Plage (raison « custom »)',
  ls.hidden.includes('Marc_Plage') && ls.reasons.custom === 1, ls);
await page.evaluate(() => browser.storage.local.set({ settings: Object.assign({}, ENTag.DEFAULT_SETTINGS, { blockInLocation: false }) }));
await page.waitForTimeout(500);
ls = await listState();
check('localisation coupée : « couple libertin » ne masque plus Sophie_75, le pseudo CPL_Paris reste masqué',
  !ls.hidden.includes('Sophie_75') && ls.hidden.includes('CPL_Paris'), ls);
await page.evaluate(() => browser.storage.local.set({ settings: Object.assign({}, ENTag.DEFAULT_SETTINGS) }));
await page.waitForTimeout(500);

/* Nouvelle ligne qui arrive (recherche, nouvel arrivant). */
await page.evaluate(() => {
  const add = (n, a, l) => {
    const row = document.createElement('div'); row.className = 'row';
    row.innerHTML = '<span class="cell-username"></span><span class="cell"></span><span class="cell-loc"></span>';
    row.children[0].textContent = n; row.children[1].textContent = a; row.children[2].textContent = l;
    document.getElementById('chatters').appendChild(row);
  };
  add('Cpl_Nouveau', 23, 'Paris'); add('Normale_Nouvelle', 23, 'Paris');
});
await page.waitForTimeout(600);
ls = await listState();
check('nouvelle ligne : le couple qui arrive est masqué, la personne normale est affichée',
  ls.hidden.includes('Cpl_Nouveau') && !ls.hidden.includes('Normale_Nouvelle'), ls);

/* Ne touche ni aux messages du salon ni à la barre de gauche. */
check('barre de gauche : les conversations (dont Ecrit_CPL) ne sont jamais masquées',
  await page.evaluate(() => Array.from(document.querySelectorAll('.kiwi-statebrowser-channel'))
    .every((e) => getComputedStyle(e).display !== 'none')));

/* Tout couper : plus rien de masqué. */
await page.evaluate(() => browser.storage.local.set({ settings: Object.assign({}, ENTag.DEFAULT_SETTINGS,
  { blockCouples: false, blockTrans: false, blockCustom: false, ageFilter: false }) }));
await page.waitForTimeout(600);
ls = await listState();
check('tous les filtres coupés : plus aucune ligne masquée', ls.hidden.length === 0, ls);
check('tous les filtres coupés : le bouton indique « aucun actif »',
  /aucun actif/.test(await page.locator('.entag-filters-chip').textContent()));
withFilters = false;

/* 17. Réponses rapides : un clic envoie un message préparé (conversation privée) --- */
const dmUrl = (query) => pathToFileURL(join(here, 'fixture-dm.html')).href + (query || '');
const loadDm = async (query) => {
  await page.goto(dmUrl(query));
  await inject();
  await page.waitForTimeout(700);
};
const sentMessages = () => page.evaluate(() => Array.from(document.querySelectorAll('#messages .kiwi-messagelist-message'))
  .filter((r) => r.querySelector('.kiwi-messagelist-nick').textContent === 'MagicWand')
  .map((r) => r.querySelector('.body').textContent));
const editorText = () => page.evaluate(() => {
  const e = document.getElementById('editor');
  return e.tagName === 'TEXTAREA' ? e.value : e.textContent;
});
const toastText = () => page.evaluate(() => (document.querySelector('.entag-toast') || {}).textContent || '');
const qchip = page.locator('.entag-quick-chip');
const qpanel = page.locator('.entag-quick-panel');

await loadDm('');
check('réponses rapides : l\'icône apparaît dans une conversation privée',
  (await qchip.isVisible()) && /Réponses rapides/.test(await qchip.textContent()));
const place = await page.evaluate(() => {
  const c = document.querySelector('.entag-quick-chip').getBoundingClientRect();
  const e = document.getElementById('editor').getBoundingClientRect();
  return { above: c.bottom <= e.top, aligned: Math.abs(c.left - e.left) < 6 };
});
check('réponses rapides : l\'icône est juste au-dessus de la zone d\'écriture, alignée à gauche', place.above && place.aligned, place);
await qchip.click();
await page.waitForTimeout(200);
const items = await page.locator('.entag-qitem').allTextContents();
check('réponses rapides : le panneau liste les 3 messages, {nick} remplacé par Soraka',
  (await qpanel.isVisible()) && items.length === 3 && items[0] === 'Salut Soraka, ça va ?' && !items.some((x) => x.includes('{nick}')), items);
check('réponses rapides : le panneau annonce le destinataire', /Envoyer à Soraka/.test(await qpanel.locator('.entag-quick-panel__title').textContent()));

await page.locator('.entag-qitem').first().click();
await page.waitForTimeout(700);
check('réponses rapides : un clic envoie le message (zone d\'écriture modifiable)',
  (await sentMessages()).join('|') === 'Salut Soraka, ça va ?' && (await editorText()) === '', await sentMessages());
check('réponses rapides : le panneau se referme et une confirmation s\'affiche',
  !(await qpanel.isVisible()) && /Envoyé à Soraka/.test(await toastText()), await toastText());

/* Garde anti double-clic. */
await page.waitForTimeout(1700);
await qchip.click();
await page.waitForTimeout(150);
await page.evaluate(() => { const b = document.querySelector('.entag-qitem'); b.click(); b.click(); });
await page.waitForTimeout(700);
check('réponses rapides : un double clic n\'envoie qu\'un seul message', (await sentMessages()).length === 2, await sentMessages());

/* Brouillon : jamais écrasé ni envoyé avec le message. */
await page.waitForTimeout(1700);
await page.locator('#editor').click();
await page.keyboard.type('mon brouillon');
await qchip.click();
await page.waitForTimeout(150);
await page.locator('.entag-qitem').nth(1).click();
await page.waitForTimeout(600);
check('réponses rapides : un brouillon dans la zone d\'écriture est préservé, rien n\'est envoyé',
  (await editorText()) === 'mon brouillon' && (await sentMessages()).length === 2 && /brouillon/.test(await toastText()), { t: await editorText(), n: (await sentMessages()).length });

/* Variante : <textarea>. */
await loadDm('?editor=textarea');
await qchip.click();
await page.waitForTimeout(150);
await page.locator('.entag-qitem').nth(1).click();
await page.waitForTimeout(700);
check('réponses rapides : fonctionne aussi avec un <textarea>',
  (await sentMessages()).join('|') === 'Coucou ! Tu cherches quoi sur le chat ?' && (await editorText()) === '', await sentMessages());

/* Variante : Entrée ignorée par le site → repli sur le bouton d'envoi. */
await loadDm('?editor=button');
await qchip.click();
await page.waitForTimeout(150);
await page.locator('.entag-qitem').nth(2).click();
await page.waitForTimeout(900);
check('réponses rapides : si Entrée ne suffit pas, le bouton d\'envoi est utilisé',
  (await sentMessages()).join('|') === 'Désolé, je ne pense pas que ça matche. Bonne soirée !', await sentMessages());

/* Variante : pas de pseudo près de la zone d'écriture → zone de saisie la plus basse. */
await loadDm('?nonick=1');
check('réponses rapides : la zone d\'écriture est trouvée même sans pseudo à côté', await qchip.isVisible());

/* Salon : l'icône n'apparaît pas. */
await loadDm('?mode=channel');
check('réponses rapides : aucune icône dans un salon (#BDSM)', !(await qchip.isVisible()));

/* Conversation non identifiée : dépose le message sans l'envoyer. */
await loadDm('?mode=unknown');
check('réponses rapides : conversation non identifiée → icône d\'avertissement', (await qchip.isVisible()) && /is-unsure/.test(await qchip.getAttribute('class')));
await qchip.click();
await page.waitForTimeout(150);
const itemsUnknown = await page.locator('.entag-qitem').allTextContents();
await page.locator('.entag-qitem').first().click();
await page.waitForTimeout(600);
check('réponses rapides : non identifiée → le message est déposé SANS être envoyé',
  (await editorText()) === 'Salut, ça va ?' && (await sentMessages()).length === 0 && /non identifiée/.test(await toastText()),
  { t: await editorText(), n: (await sentMessages()).length, toast: await toastText() });
check('réponses rapides : {nick} inconnu → retiré proprement (« Salut, ça va ? »)', itemsUnknown[0] === 'Salut, ça va ?', itemsUnknown);

/* Réglages. */
await loadDm('');
await page.evaluate(() => browser.storage.local.set({ settings: Object.assign({}, ENTag.DEFAULT_SETTINGS, { quickSend: false }) }));
await page.waitForTimeout(400);
await qchip.click();
await page.waitForTimeout(150);
await page.locator('.entag-qitem').first().click();
await page.waitForTimeout(600);
check('réglage « envoyer directement » coupé : le message est seulement déposé',
  (await editorText()) === 'Salut Soraka, ça va ?' && (await sentMessages()).length === 0, await editorText());
await page.evaluate(() => browser.storage.local.set({ settings: Object.assign({}, ENTag.DEFAULT_SETTINGS, { quickReplies: false }) }));
await page.waitForTimeout(600);
check('réglage « icône » coupé : plus d\'icône', !(await qchip.isVisible()));
await page.evaluate(() => browser.storage.local.set({ settings: Object.assign({}, ENTag.DEFAULT_SETTINGS) }));
await page.waitForTimeout(500);

/* Ajout / suppression de messages depuis le panneau. */
await page.evaluate(() => { document.getElementById('editor').textContent = ''; });
await qchip.click();
await page.waitForTimeout(150);
await qpanel.locator('.entag-quick-add input').fill('Message test 42');
await qpanel.locator('.entag-quick-add input').press('Enter');
await page.waitForTimeout(500);
check('panneau : un message ajouté apparaît et est enregistré',
  (await page.locator('.entag-qitem').allTextContents()).includes('Message test 42') &&
  (await page.evaluate(() => globalThis.__entagStore.settings.quickMessages.includes('Message test 42'))));
await page.locator('.entag-qdel').first().click();
await page.waitForTimeout(500);
check('panneau : la croix supprime un message (enregistré)',
  !(await page.locator('.entag-qitem').allTextContents()).includes('Salut Soraka, ça va ?') &&
  (await page.evaluate(() => !globalThis.__entagStore.settings.quickMessages.includes('Salut {nick}, ça va ?'))));
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
check('panneau : Échap le ferme', !(await qpanel.isVisible()));

/* 18. Archives : masquer les conversations de la barre de gauche --------------- */
const archUrl = (query) => pathToFileURL(join(here, 'fixture-archive.html')).href + (query || '');
const loadArch = async (query) => {
  await page.goto(archUrl(query));
  await inject();
  await page.waitForTimeout(700);
};
const aRow = (nick) => page.evaluate((n) => {
  const el = Array.from(document.querySelectorAll('.kiwi-statebrowser-channel-name')).find((e) => e.textContent.trim() === n);
  const row = el.closest('.kiwi-statebrowser-channel');
  return { display: getComputedStyle(row).display, attr: row.getAttribute('data-entag-archived'), opacity: getComputedStyle(row).opacity };
}, nick);
const aHidden = async (nick) => (await aRow(nick)).display === 'none';
const aStore = () => page.evaluate(() => Object.keys((globalThis.__entagStore.archived) || {}).sort());
const archChip = page.locator('.entag-archive-chip');
const archPanel = page.locator('.entag-archive-panel');
const rightClick = async (nick) => {
  await page.locator('.kiwi-statebrowser-channel-name', { hasText: new RegExp('^' + nick + '$') }).click({ button: 'right' });
  await page.waitForTimeout(150);
};
const archiveViaMenu = async (nick) => {
  await rightClick(nick);
  await page.locator('.entag-menu__archive button').click();
  await page.waitForTimeout(450);
};

await loadArch('');
check('archives : le bouton « Archives (0) » apparaît en bas de la liste de gauche',
  (await archChip.isVisible()) && /Archives \(0\)/.test(await archChip.textContent()), await archChip.textContent().catch(() => null));
const chipPos = await page.evaluate(() => {
  const c = document.querySelector('.entag-archive-chip').getBoundingClientRect();
  const s = document.getElementById('scroll').getBoundingClientRect();
  return { inside: c.left >= s.left && c.right <= s.right + 1 && c.bottom <= s.bottom + 1 && c.top >= s.top };
});
check('archives : le bouton est dans la zone de la liste, pas sur la barre d\'écriture', chipPos.inside, chipPos);

await rightClick('anais-24');
check('archives : le menu clic droit propose « Archiver la conversation » pour une conversation ouverte',
  (await page.locator('.entag-menu__archive button').isVisible()) && /Archiver la conversation/.test(await page.locator('.entag-menu__archive button').textContent()));
await page.keyboard.press('Escape');
await page.locator('.kiwi-messagelist-nick').click({ button: 'right' });
await page.waitForTimeout(150);
check('archives : pas de bouton d\'archivage pour un pseudo sans conversation (Inconnu_42)',
  !(await page.locator('.entag-menu__archive button').isVisible()));
await page.keyboard.press('Escape');

await archiveViaMenu('anais-24');
check('archives : « Archiver » masque la conversation, les autres restent', (await aHidden('anais-24')) && !(await aHidden('Soraka')) && !(await aHidden('luna_75')), await aRow('anais-24'));
check('archives : enregistré dans le stockage', (await aStore()).join(',') === 'anais-24', await aStore());
check('archives : le compteur passe à 1', /Archives \(1\)/.test(await archChip.textContent()), await archChip.textContent());
const kept = await page.evaluate(() => ({
  h1: getComputedStyle(document.getElementById('h-messages')).display,
  h2: getComputedStyle(document.getElementById('h-channels')).display,
  chan: getComputedStyle(document.getElementById('chan')).display,
  composer: getComputedStyle(document.getElementById('composer')).display,
  editor: getComputedStyle(document.getElementById('editor')).display
}));
check('archives : titres, salon et barre d\'écriture ne sont jamais masqués', Object.values(kept).every((v) => v !== 'none'), kept);

/* Nouveau message : la conversation archivée réapparaît, puis se remasque. */
await page.evaluate(() => {
  const box = Array.from(document.querySelectorAll('.kiwi-statebrowser-channel-name')).find((e) => e.textContent.trim() === 'anais-24').closest('.kiwi-statebrowser-channel');
  const s = document.createElement('span'); s.className = 'kiwi-statebrowser-channel-label'; s.textContent = '2'; box.appendChild(s);
});
await page.waitForTimeout(600);
check('archives : un nouveau message réaffiche la conversation archivée', !(await aHidden('anais-24')) && (await aRow('anais-24')).attr === 'show', await aRow('anais-24'));
check('archives : elle apparaît aussi dans le panneau « Non lus »', /anais-24/.test(await page.locator('.entag-unread-panel').textContent().catch(() => '')));
await page.evaluate(() => document.querySelectorAll('.kiwi-statebrowser-channel-label').forEach((e) => e.remove()));
await page.waitForTimeout(600);
check('archives : une fois lue, elle se remasque', await aHidden('anais-24'), await aRow('anais-24'));

/* Conversation ouverte en ce moment : jamais masquée. */
await archiveViaMenu('luna_75');
await page.locator('.kiwi-statebrowser-channel-name', { hasText: /^Soraka$/ }).click();
await page.evaluate(() => document.querySelectorAll('.kiwi-statebrowser-channel-active').forEach((e) => e.classList.remove('kiwi-statebrowser-channel-active')));
await page.evaluate(() => {
  Array.from(document.querySelectorAll('.kiwi-statebrowser-channel-name')).find((e) => e.textContent.trim() === 'luna_75').closest('.kiwi-statebrowser-channel').classList.add('kiwi-statebrowser-channel-active');
});
await page.waitForTimeout(600);
check('archives : la conversation ouverte reste visible', !(await aHidden('luna_75')), await aRow('luna_75'));
await page.evaluate(() => document.querySelectorAll('.kiwi-statebrowser-channel-active').forEach((e) => e.classList.remove('kiwi-statebrowser-channel-active')));
await page.waitForTimeout(600);
check('archives : et se remasque quand on la quitte', await aHidden('luna_75'), await aRow('luna_75'));

/* Panneau. */
await archChip.click();
await page.waitForTimeout(250);
const archItems = await page.locator('.entag-aitem').allTextContents();
check('archives : le panneau liste les conversations archivées (ordre alphabétique)',
  (await archPanel.isVisible()) && archItems.join('|') === 'anais-24|luna_75', archItems);
check('archives : le panneau est dans la fenêtre et juste au-dessus du bouton', await page.evaluate(() => {
  const p = document.querySelector('.entag-archive-panel').getBoundingClientRect();
  const c = document.querySelector('.entag-archive-chip').getBoundingClientRect();
  return p.top >= 0 && p.left >= 0 && p.right <= window.innerWidth && p.bottom <= c.top + 1;
}));

await archPanel.locator('input[data-action="reveal"]').check();
await page.waitForTimeout(500);
check('archives : « Afficher les archives » : visibles, grisées', !(await aHidden('anais-24')) && Number((await aRow('anais-24')).opacity) < 1, await aRow('anais-24'));
await archPanel.locator('input[data-action="reveal"]').uncheck();
await page.waitForTimeout(500);
check('archives : décocher les remasque', await aHidden('anais-24') && await aHidden('luna_75'));

await archPanel.locator('.entag-arestore', { hasText: 'Restaurer' }).first().click();
await page.waitForTimeout(500);
check('archives : « Restaurer » réaffiche la conversation et met le stockage à jour',
  !(await aHidden('anais-24')) && (await aStore()).join(',') === 'luna_75', await aStore());

/* Ouvrir une conversation archivée depuis le panneau. */
await archPanel.locator('.entag-aitem', { hasText: 'luna_75' }).click();
await page.waitForTimeout(500);
check('archives : cliquer un nom du panneau ouvre la conversation', (await page.evaluate(() => document.body.dataset.opened)) === 'luna_75');
check('archives : le panneau se referme', !(await archPanel.isVisible()));
await page.evaluate(() => document.querySelectorAll('.kiwi-statebrowser-channel-active').forEach((e) => e.classList.remove('kiwi-statebrowser-channel-active')));
await page.waitForTimeout(500);

/* Archiver d'un coup les « pas fiable ». */
await page.evaluate(() => browser.storage.local.set({ tags: {
  prin_cesse: { nick: 'Prin_Cesse', tag: 'red', note: '' }, kevin33: { nick: 'Kevin33', tag: 'green', note: '' }
} }));
await page.waitForTimeout(500);
await archChip.click();
await page.waitForTimeout(250);
check('archives : le bouton propose d\'archiver les « pas fiable » (1)', /\(1\)/.test(await archPanel.locator('button[data-action="red"]').textContent()), await archPanel.locator('button[data-action="red"]').textContent());
await archPanel.locator('button[data-action="red"]').click();
await page.waitForTimeout(600);
check('archives : seuls les rouges sont archivés (Prin_Cesse oui, Kevin33 non)',
  (await aHidden('Prin_Cesse')) && !(await aHidden('Kevin33')), { p: await aRow('Prin_Cesse'), k: await aRow('Kevin33') });

/* Tout restaurer. */
await page.keyboard.press('Escape');
await archChip.click();
await page.waitForTimeout(250);
await archPanel.locator('button[data-action="restore-all"]').click();
await page.waitForTimeout(500);
check('archives : « Tout restaurer » vide les archives', (await aStore()).length === 0 && !(await aHidden('Prin_Cesse')) && !(await aHidden('luna_75')), await aStore());

/* Synchronisation par le stockage (autre fenêtre) : tout archiver, rien d'autre ne disparaît. */
await page.evaluate(() => browser.storage.local.set({ archived: Object.fromEntries(
  ['Soraka', 'anais-24', 'luna_75', 'Prin_Cesse', 'Clara_prpvs57', 'Kevin33', 'Marie-Jo'].map((n) => [n.toLowerCase(), { nick: n, at: 1 }])) }));
await page.waitForTimeout(700);
const allHidden = await page.evaluate(() => Array.from(document.querySelectorAll('#dms .kiwi-statebrowser-channel')).every((e) => getComputedStyle(e).display === 'none'));
const survivors = await page.evaluate(() => ({
  chan: getComputedStyle(document.getElementById('chan')).display,
  hm: getComputedStyle(document.getElementById('h-messages')).display,
  composer: getComputedStyle(document.getElementById('composer')).display,
  editor: getComputedStyle(document.getElementById('editor')).display,
  header: getComputedStyle(document.getElementById('conv-header')).display
}));
await page.waitForTimeout(600);
check('archives : tout archiver masque les 7 conversations…', allHidden);
check('archives : … mais pas le salon, les titres ni la barre d\'écriture', Object.values(survivors).every((v) => v !== 'none'), survivors);
check('archives : le bouton reste accessible pour les retrouver', (await archChip.isVisible()) && /Archives \(7\)/.test(await archChip.textContent()), await archChip.textContent());

/* Réglage coupé. */
await page.evaluate(() => browser.storage.local.set({ settings: Object.assign({}, ENTag.DEFAULT_SETTINGS, { archiveEnabled: false }) }));
await page.waitForTimeout(700);
check('archives : réglage coupé → tout réapparaît et le bouton disparaît',
  !(await aHidden('Soraka')) && !(await aHidden('Marie-Jo')) && !(await archChip.isVisible()));
await page.evaluate(() => browser.storage.local.set({ settings: Object.assign({}, ENTag.DEFAULT_SETTINGS, { archiveShowUnread: false }) }));
await page.waitForTimeout(700);
await page.evaluate(() => {
  const box = Array.from(document.querySelectorAll('.kiwi-statebrowser-channel-name')).find((e) => e.textContent.trim() === 'Soraka').closest('.kiwi-statebrowser-channel');
  const s = document.createElement('span'); s.className = 'kiwi-statebrowser-channel-label'; s.textContent = '3'; box.appendChild(s);
});
await page.waitForTimeout(600);
check('archives : « réafficher si nouveau message » coupé → elle reste masquée', await aHidden('Soraka'), await aRow('Soraka'));

/* Une conversation seule n'est jamais masquée. */
await loadArch('?lone=1');
await page.evaluate(() => browser.storage.local.set({ archived: { soraka: { nick: 'Soraka', at: 1 } } }));
await page.waitForTimeout(700);
check('archives : une conversation seule n\'est pas masquée (on ne risque pas de vider la liste)', !(await aHidden('Soraka')), await aRow('Soraka'));

/* 19. Sauvegarde complète (JSON) et mémorisation des conversations ------------ */
const bk = await browser.newPage();
await bk.addInitScript(MOCK_API);
await bk.goto(pathToFileURL(join(here, 'fixture.html')).href);
await bk.addScriptTag({ content: read('src/common/store.js') });
const bkRun = (fn, arg) => bk.evaluate(fn, arg);
const SAMPLE = {
  tags: { 'anais-24': { nick: 'anais-24', tag: 'red', note: 'arnaque', updatedAt: 5 },
          'soraka': { nick: 'Soraka', tag: 'green', note: '', updatedAt: 6 } },
  archived: { 'luna_75': { nick: 'luna_75', at: 10 } },
  contacts: { 'soraka': { nick: 'Soraka', first: 100, last: 300 }, 'kevin33': { nick: 'Kevin33', first: 120, last: 200 } },
  aliasIgnore: { 'anais_24|anais-24': 7 },
  seen: { 'anais_24': { nick: 'anais_24', age: 24, city: 'Paris', first: 1, last: 2, count: 3 } },
  settings: { ageMax: 35, quickMessages: ['Coucou {nick}'], coupleWords: ['couple', 'cpl'] }
};
await bkRun((s) => Object.assign(globalThis.__entagStore, JSON.parse(JSON.stringify(s))), SAMPLE);
const exported = await bkRun(async () => JSON.parse(JSON.stringify(await ENTag.buildBackup())));
check('sauvegarde : format v2 avec toutes les parties',
  exported.format === 'europnet-tags' && exported.version === 2 &&
  ['tags', 'archived', 'contacts', 'aliasIgnore', 'seen', 'settings'].every((k) => exported[k] && Object.keys(exported[k]).length),
  Object.keys(exported));
check('sauvegarde : contient les gens avec qui j\'ai discuté et les tags',
  exported.contacts.kevin33 && exported.tags['anais-24'].note === 'arnaque');

/* Aller-retour : tout effacer puis restaurer sur un profil neuf. */
await bkRun(() => { const d = globalThis.__entagStore; Object.keys(d).forEach((k) => delete d[k]); d.tags = {}; d.settings = {}; });
const roundTrip = await bkRun(async (data) => {
  const summary = await ENTag.importBackup(data, 'merge');
  const d = JSON.parse(JSON.stringify(globalThis.__entagStore));
  return { summary, d };
}, exported);
/* Comparaison indépendante de l'ordre des clés. */
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));
check('restauration (profil neuf) : tags, archives, conversations, alias écartés, vus, réglages',
  ['tags', 'archived', 'contacts', 'aliasIgnore', 'seen', 'settings'].every((k) => canon(roundTrip.d[k]) === canon(SAMPLE[k])),
  ['tags', 'archived', 'contacts', 'aliasIgnore', 'seen', 'settings'].filter((k) => canon(roundTrip.d[k]) !== canon(SAMPLE[k])));
check('restauration : le résumé annonce les réglages restaurés (profil neuf)',
  roundTrip.summary.settings === 'restored' && roundTrip.summary.tags === 2 && roundTrip.summary.contacts === 2 && roundTrip.summary.archived === 1, roundTrip.summary);

/* Fusion sur un profil qui a déjà des données : le fichier complète, ne détruit rien. */
await bkRun(() => {
  const d = globalThis.__entagStore;
  d.tags = { 'zoe': { nick: 'Zoe', tag: 'yellow', note: 'locale', updatedAt: 1 }, 'soraka': { nick: 'Soraka', tag: 'red', note: 'ancienne', updatedAt: 1 } };
  d.contacts = { 'soraka': { nick: 'Soraka', first: 50, last: 900 }, 'zoe': { nick: 'Zoe', first: 5, last: 6 } };
  d.archived = { 'marie-jo': { nick: 'Marie-Jo', at: 3 } };
  d.settings = { ageMax: 50 };
});
const merged = await bkRun(async (data) => {
  const summary = await ENTag.importBackup(data, 'merge');
  return { summary, d: JSON.parse(JSON.stringify(globalThis.__entagStore)) };
}, exported);
check('fusion : les pseudos locaux sont conservés, ceux du fichier ajoutés, le fichier gagne en cas de conflit',
  merged.d.tags.zoe && merged.d.tags['anais-24'] && merged.d.tags.soraka.tag === 'green', merged.d.tags);
check('fusion : archives et conversations complétées (première vue la plus ancienne, dernière la plus récente)',
  merged.d.archived['marie-jo'] && merged.d.archived['luna_75'] && merged.d.contacts.soraka.first === 50 && merged.d.contacts.soraka.last === 900 &&
  merged.d.contacts.zoe && merged.d.contacts.kevin33, { a: merged.d.archived, c: merged.d.contacts });
check('fusion : les réglages déjà personnalisés sont conservés et le dit', merged.d.settings.ageMax === 50 && merged.summary.settings === 'kept', merged.summary);

/* Remplacement. */
const replaced = await bkRun(async (data) => {
  const summary = await ENTag.importBackup(data, 'replace');
  return { summary, d: JSON.parse(JSON.stringify(globalThis.__entagStore)) };
}, exported);
check('remplacement : tout redevient identique au fichier (pseudos locaux retirés, réglages restaurés)',
  !replaced.d.tags.zoe && !replaced.d.archived['marie-jo'] && !replaced.d.contacts.zoe && replaced.d.settings.ageMax === 35 && replaced.summary.settings === 'restored', replaced.d);

/* Anciens fichiers et fichiers invalides. */
await bkRun(() => { const d = globalThis.__entagStore; d.archived = { 'x': { nick: 'X', at: 1 } }; d.contacts = { 'x': { nick: 'X', first: 1, last: 1 } }; d.settings = { ageMax: 50 }; });
const legacy = await bkRun(async () => {
  const summary = await ENTag.importBackup({ format: 'europnet-tags', version: 1, exportedAt: 'x', tags: { 'vieux': { nick: 'Vieux', tag: 'green', note: 'v1' } } }, 'merge');
  return { summary, d: JSON.parse(JSON.stringify(globalThis.__entagStore)) };
});
check('ancien export (v1, tags seulement) : les tags sont importés, archives et conversations intactes',
  legacy.d.tags.vieux && legacy.d.archived.x && legacy.d.contacts.x && legacy.summary.archived === 0 && legacy.summary.settings === 'absent', legacy.summary);
const bare = await bkRun(async () => (await ENTag.importBackup({ 'nu': { nick: 'Nu', tag: 'red', note: '' } }, 'merge')).tags);
check('table de tags brute : importée', bare === 1);
const bad = await bkRun(async () => {
  const out = [];
  for (const sample of [[1, 2], 'texte', null, { foo: 1 }, 42]) {
    try { await ENTag.importBackup(sample, 'merge'); out.push('accepté'); } catch (err) { out.push('refusé'); }
  }
  return out;
});
check('fichier invalide (liste, texte, null, objet inconnu, nombre) : refusé sans rien modifier', bad.every((x) => x === 'refusé'), bad);
const sanitised = await bkRun(() => ENTag.parseBackup({
  format: 'europnet-tags', version: 2, tags: {},
  settings: { ageMax: 'abc', ageMin: null, quickMessages: 'pas une liste', coupleWords: ['ok', 5], inconnu: true, hideWhispered: true, badgeSize: 12 }
}).settings);
check('réglages importés : clés inconnues et types faux écartés',
  sanitised.ageMin === null && sanitised.hideWhispered === true && sanitised.badgeSize === 12 &&
  !('ageMax' in sanitised) && !('quickMessages' in sanitised) && !('inconnu' in sanitised) && sanitised.coupleWords.join('|') === 'ok|5', sanitised);

/* Date de dernière sauvegarde. */
const info0 = await bkRun(() => ENTag.loadBackupInfo());
await bkRun(() => ENTag.markBackupDone());
const info1 = await bkRun(() => ENTag.loadBackupInfo());
check('dernière sauvegarde : « jamais » puis datée', info0.lastBackupAt === 0 && Date.now() - info1.lastBackupAt < 5000, { info0, info1 });
const noBackupDate = await bkRun(async () => 'lastBackupAt' in (await ENTag.buildBackup()));
check('dernière sauvegarde : n\'est pas elle-même dans la sauvegarde', !noBackupDate);

/* Mémorisation des conversations de la barre de gauche. */
await loadArch('');
await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
await page.waitForTimeout(400);
const contactsStored = await page.evaluate(() => Object.keys(globalThis.__entagStore.contacts || {}).sort());
check('conversations : les 7 personnes de la barre de gauche sont mémorisées (pas toi, pas le salon)',
  contactsStored.join(',') === 'anais-24,clara_prpvs57,kevin33,luna_75,marie-jo,prin_cesse,soraka', contactsStored);
const contactInfo = await page.evaluate(() => globalThis.__entagStore.contacts.soraka);
check('conversations : première et dernière vue enregistrées', contactInfo && contactInfo.nick === 'Soraka' && contactInfo.first > 0 && contactInfo.last >= contactInfo.first, contactInfo);

const pc = await browser.newPage();
await pc.addInitScript(MOCK_API);
await pc.addInitScript(`Object.assign(globalThis.__entagStore, { settings: { rememberContacts: false } });`);
await pc.goto(archUrl(''));
await pc.addStyleTag({ content: read('src/content/content.css') });
for (const f of ['src/common/store.js', 'src/common/alias.js', 'src/common/filters.js']) await pc.addScriptTag({ content: read(f) });
await pc.evaluate(() => { Object.assign(ENTag.DEFAULT_SETTINGS, { blockCouples: false, blockTrans: false, blockCustom: false, ageFilter: false }); });
await pc.addScriptTag({ content: read('src/content/content.js') });
await pc.waitForTimeout(700);
await pc.evaluate(() => window.dispatchEvent(new Event('pagehide')));
await pc.waitForTimeout(300);
check('conversations : réglage coupé → rien n\'est mémorisé', (await pc.evaluate(() => Object.keys(globalThis.__entagStore.contacts || {}).length)) === 0);
await pc.close();

/* Popup : bouton Sauvegarder / Restaurer et rappel. */
const pp = await browser.newPage();
await pp.addInitScript(MOCK_API);
await pp.addInitScript(`Object.assign(globalThis.__entagStore, {
  tags: { 'anais-24': { nick: 'anais-24', tag: 'red', note: 'x', updatedAt: 1 } },
  contacts: { 'soraka': { nick: 'Soraka', first: 1, last: 2 }, 'kevin33': { nick: 'Kevin33', first: 1, last: 2 } },
  archived: { 'luna_75': { nick: 'luna_75', at: 1 } }
});`);
await pp.goto(pathToFileURL(join(root, 'src/popup/popup.html')).href);
await pp.waitForTimeout(300);
const infoText = await pp.locator('#backup-info').textContent();
check('popup : le rappel annonce le contenu et « jamais sauvegardé » (en alerte)',
  /1 tag/.test(infoText) && /2 conversations/.test(infoText) && /1 archive/.test(infoText) && /jamais sauvegardé/.test(infoText) &&
  (await pp.locator('#backup-info').getAttribute('class')).includes('is-warn'), infoText);
const [download] = await Promise.all([pp.waitForEvent('download'), pp.locator('#export').click()]);
const downloaded = JSON.parse(readFileSync(await download.path(), 'utf8'));
check('popup : « Sauvegarder » télécharge un JSON complet',
  /^europnet-tags-sauvegarde-\d{4}-\d{2}-\d{2}\.json$/.test(download.suggestedFilename()) && downloaded.version === 2 &&
  downloaded.tags['anais-24'] && downloaded.contacts.soraka && downloaded.archived.luna_75, download.suggestedFilename());
await pp.waitForTimeout(300);
const infoAfter = await pp.locator('#backup-info').textContent();
check('popup : après sauvegarde, « aujourd\'hui » et plus d\'alerte',
  /dernière sauvegarde aujourd'hui/.test(infoAfter) && !(await pp.locator('#backup-info').getAttribute('class')).includes('is-warn'), infoAfter);
await pp.evaluate(() => { globalThis.__entagStore.tags = {}; globalThis.__entagStore.contacts = {}; globalThis.__entagStore.archived = {}; });
await pp.locator('#import-file').setInputFiles({ name: 'sauvegarde.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(downloaded)) });
await pp.waitForTimeout(400);
const restored = await pp.evaluate(() => ({ t: Object.keys(globalThis.__entagStore.tags), c: Object.keys(globalThis.__entagStore.contacts), a: Object.keys(globalThis.__entagStore.archived) }));
check('popup : « Restaurer » relit le fichier (tags, conversations, archives)',
  restored.t.join() === 'anais-24' && restored.c.length === 2 && restored.a.join() === 'luna_75' && /Importé : 1 tags, 2 conversations, 1 archives/.test(await pp.locator('#status').textContent()), restored);
await pp.locator('#import-file').setInputFiles({ name: 'nimporte-quoi.json', mimeType: 'application/json', buffer: Buffer.from('[1,2,3]') });
await pp.waitForTimeout(300);
check('popup : un fichier invalide est refusé avec un message', /illisible ou non reconnu/.test(await pp.locator('#status').textContent()));
await pp.close();
await bk.close();

/* Conversations restaurées : utilisables à droite même si MESSAGES est vide (réglage). */
await page.goto(pathToFileURL(join(here, 'fixture-chatteurs.html')).href);
await inject();
await page.waitForTimeout(500);
const target = await page.evaluate(() => {
  const el = Array.from(document.querySelectorAll('#chatters .cell-username')).find((e) => e.dataset.entagNick && !e.querySelector('.entag-whisper'));
  return el && el.dataset.entagNick;
});
const contactView = () => page.evaluate((n) => {
  const el = Array.from(document.querySelectorAll('#chatters .cell-username')).find((e) => e.dataset.entagNick === n);
  const b = el.querySelector('.entag-whisper');
  return { title: b ? b.title : null, hidden: Boolean(el.closest('[data-entag-hidden="whisp"]')) };
}, target);
const setContacts = async (settings) => {
  await page.evaluate(([n, s]) => browser.storage.local.set({
    contacts: { [n.toLowerCase()]: { nick: n, first: 1, last: 2 } }, settings: Object.assign({}, ENTag.DEFAULT_SETTINGS, s)
  }), [target, settings]);
  await page.waitForTimeout(900);
};
await setContacts({});
check('conversations restaurées : par défaut, aucun effet dans la liste de droite', Boolean(target) && (await contactView()).title === null, await contactView());
await setContacts({ contactsAsWhispered: true });
check('conversations restaurées : réglage actif → bulle « Déjà discuté »', /Déjà discuté avec/.test((await contactView()).title || ''), await contactView());
await setContacts({ contactsAsWhispered: true, hideWhispered: true });
check('conversations restaurées : réglage actif → « Masquer les whisp » les masque', (await contactView()).hidden, await contactView());
await page.evaluate(() => browser.storage.local.set({ contacts: {} }));
await page.waitForTimeout(900);
check('conversations restaurées : retirées du stockage → la ligne réapparaît', !(await contactView()).hidden, await contactView());

await browser.close();

const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' tests réussis');
process.exit(failed.length ? 1 : 0);
