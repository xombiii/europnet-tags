/*
 * Tests du tri rapide (à lancer à côté de run-tests.mjs, indépendants) :
 *   node test/triage.mjs
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch (err) {
  playwright = require(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright'));
}
const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, '..', p), 'utf8');
/* Même simulation de l'API WebExtension que la suite principale. */
const MOCK_API = read('test/run-tests.mjs').match(/const MOCK_API = `([\s\S]*?)`;\n/)[1];

const results = [];
const check = (name, ok, detail) => {
  results.push(Boolean(ok));
  console.log((ok ? '  ok   ' : '  FAIL ') + 'tri : ' + name + (ok || detail === undefined ? '' : ' → ' + JSON.stringify(detail)));
};

const browser = await playwright.chromium.launch();

/* Page neuve ; `store` = contenu initial, `autofocus` = le site met le curseur dans la
   zone d'écriture à chaque ouverture de conversation (comme un vrai client de tchat). */
async function open(store, { autofocus = true, unread = [] } = {}) {
  const page = await browser.newPage();
  page.on('pageerror', (err) => check('aucune erreur JavaScript', false, err.message));
  await page.addInitScript(MOCK_API);
  await page.addInitScript(`Object.assign(globalThis.__entagStore, ${JSON.stringify(store || {})});`);
  await page.goto(pathToFileURL(join(here, 'fixture-archive.html')).href);
  await page.evaluate(([focus, nicks]) => {
    window.__opened = [];
    document.querySelectorAll('#dms .kiwi-statebrowser-channel').forEach((row) => {
      const nick = row.textContent.trim();
      row.addEventListener('click', () => {
        window.__opened.push(nick);
        if (focus) document.getElementById('editor').focus();
      });
      if (nicks.includes(nick)) {
        const s = document.createElement('span');
        s.className = 'kiwi-statebrowser-channel-label';
        s.textContent = '2';
        row.appendChild(s);
      }
    });
  }, [autofocus, unread]);
  await page.addStyleTag({ content: read('src/content/content.css') });
  for (const f of ['src/common/store.js', 'src/common/alias.js', 'src/common/filters.js', 'src/content/content.js']) {
    await page.addScriptTag({ content: read(f) });
  }
  await page.waitForFunction(() => document.querySelector('.entag-archive-chip'), null, { timeout: 5000 });
  await page.waitForTimeout(150);
  return {
    page,
    chip: page.locator('.entag-triage-chip'),
    panel: page.locator('.entag-triage-panel'),
    nick: () => page.locator('.entag-triage-nick').textContent(),
    count: () => page.locator('.entag-triage-count').textContent(),
    store: () => page.evaluate(() => JSON.parse(JSON.stringify(globalThis.__entagStore))),
    opened: () => page.evaluate(() => window.__opened),
    editor: () => page.evaluate(() => document.getElementById('editor').textContent),
    settle: () => page.waitForTimeout(350)
  };
}

/* 1. Parcours au clavier. */
async function keyboard() {
  const t = await open({ tags: { kevin33: { nick: 'Kevin33', tag: 'green', note: '' }, 'marie-jo': { nick: 'Marie-Jo', tag: null, note: 'Lyon' } },
    archived: { luna_75: { nick: 'luna_75', at: 1 } } }, { unread: ['Clara_prpvs57'] });
  check('le bouton compte les conversations sans tag (ni taguées, ni archivées, ni non lues)', /Trier \(4\)/.test(await t.chip.textContent()), await t.chip.textContent());
  const pos = await t.page.evaluate(() => {
    const a = document.querySelector('.entag-archive-chip').getBoundingClientRect();
    const b = document.querySelector('.entag-triage-chip').getBoundingClientRect();
    return { apart: b.left >= a.right || b.bottom <= a.top, right: b.right, bar: document.getElementById('scroll').getBoundingClientRect().right };
  });
  check('le bouton est à côté de « Archives », sans chevauchement ni débordement', pos.apart && pos.right <= pos.bar + 1, pos);
  await t.chip.click();
  await t.settle();
  check('démarre sur la première conversation et l\'ouvre', (await t.nick()) === 'Soraka' && (await t.opened()).join() === 'Soraka' && /1 \/ 4/.test(await t.count()), { n: await t.nick(), o: await t.opened() });
  check('le bouton disparaît pendant le tri', !(await t.chip.isVisible()));

  await t.page.keyboard.press('Digit1');
  await t.settle();
  check('touche 1 : tag vert, conversation suivante ouverte', (await t.store()).tags.soraka.tag === 'green' && (await t.nick()) === 'anais-24' && (await t.opened()).at(-1) === 'anais-24');
  check('les touches n\'écrivent rien dans la zone d\'écriture', (await t.editor()) === '', await t.editor());
  await t.page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '"', code: 'Digit3', bubbles: true, cancelable: true })));
  await t.settle();
  check('clavier AZERTY : la touche « 3 » sans Maj tague en rouge', (await t.store()).tags['anais-24'].tag === 'red' && (await t.nick()) === 'Prin_Cesse');
  check('rouge n\'archive pas par défaut', !(await t.store()).archived['anais-24']);

  await t.page.keyboard.press('ArrowLeft');
  await t.settle();
  check('← annule : tag retiré, retour sur la personne', !(await t.store()).tags['anais-24'] && (await t.nick()) === 'anais-24', (await t.store()).tags);
  await t.page.keyboard.press('Digit4');
  await t.settle();
  check('touche 4 : archive sans taguer', (await t.store()).archived['anais-24'] && !(await t.store()).tags['anais-24'] && (await t.nick()) === 'Prin_Cesse');
  await t.page.keyboard.press('ArrowLeft');
  await t.settle();
  check('← annule aussi l\'archivage, sans toucher aux autres archives', !(await t.store()).archived['anais-24'] && Boolean((await t.store()).archived.luna_75));
  await t.page.keyboard.press('ArrowRight');
  await t.settle();
  check('→ passe sans rien enregistrer', !(await t.store()).tags['anais-24'] && (await t.nick()) === 'Prin_Cesse');
  await t.page.keyboard.press('Digit2');
  await t.settle();
  check('dernière : Marie-Jo, sa note est affichée', (await t.nick()) === 'Marie-Jo' && /Lyon/.test(await t.page.locator('.entag-triage-info').textContent()));
  await t.page.keyboard.press('Digit3');
  await t.settle();
  const end = await t.store();
  check('la note existante est conservée', end.tags['marie-jo'].tag === 'red' && end.tags['marie-jo'].note === 'Lyon', end.tags['marie-jo']);
  check('fin : le panneau se ferme et annonce le bilan (3)', !(await t.panel.isVisible()) && /3 conversations triées/.test(await t.page.locator('.entag-toast').textContent()), await t.page.locator('.entag-toast').textContent());
  await t.page.waitForTimeout(500);
  check('ensuite il ne reste que la personne passée', /Trier \(1\)/.test(await t.chip.textContent()), await t.chip.textContent());
  check('la conversation non lue n\'a jamais été ouverte', !(await t.opened()).includes('Clara_prpvs57'), await t.opened());
  await t.page.close();
}

/* 2. Écrire un message pendant le tri ne tague personne. */
async function typing() {
  const t = await open();
  await t.chip.click();
  await t.settle();
  await t.page.keyboard.type('salut 1 2 3 4');
  await t.settle();
  check('écrire juste après l\'ouverture : tout va dans le message, aucun tag', (await t.editor()) === 'salut 1 2 3 4' && !Object.keys((await t.store()).tags).length, { e: await t.editor(), s: (await t.store()).tags });
  check('le panneau indique que le clavier est en pause', /en pause/.test(await t.page.locator('.entag-triage-hint').textContent()));
  await t.page.locator('.entag-triage-hint').click();
  await t.page.keyboard.press('Digit1');
  await t.settle();
  check('clic sur le panneau : les touches reprennent, le brouillon reste intact',
    (await t.store()).tags.soraka && (await t.nick()) === 'anais-24' && (await t.editor()) === 'salut 1 2 3 4', await t.editor());
  await t.page.keyboard.press('Digit1');
  await t.settle();
  check('curseur revenu dans un brouillon : pause automatique, personne n\'est tagué', !(await t.store()).tags['anais-24'] && /en pause/.test(await t.page.locator('.entag-triage-hint').textContent()));
  await t.page.evaluate(() => { document.getElementById('editor').textContent = ''; });
  await t.page.locator('#editor').click();
  await t.page.keyboard.type('3');
  await t.settle();
  check('clic dans la zone d\'écriture puis « 3 » : écrit, ne tague pas', (await t.editor()) === '3' && !(await t.store()).tags['anais-24']);
  await t.page.keyboard.press('Escape');
  await t.settle();
  check('Échap arrête le tri', !(await t.panel.isVisible()));
  await t.page.keyboard.press('Digit1');
  check('après l\'arrêt, les touches redeviennent normales', (await t.editor()) === '31' || (await t.editor()) === '13', await t.editor());
  await t.page.close();
}

/* 3. Souris, réglages, touches très rapides, popup. */
async function options() {
  const t = await open({ settings: { triageOpens: false } });
  await t.chip.click();
  await t.settle();
  check('réglage « ouvrir » coupé : aucune conversation ouverte', (await t.opened()).length === 0 && (await t.nick()) === 'Soraka');
  await t.page.locator('[data-setting="triageRedArchives"]').check();
  await t.page.locator('[data-triage="red"]').click();
  await t.settle();
  let s = await t.store();
  check('« rouge archive aussi » : tag rouge et archive, réglage mémorisé', s.tags.soraka.tag === 'red' && s.archived.soraka && s.settings.triageRedArchives === true, s);
  await t.page.locator('[data-triage="undo"]').click();
  await t.settle();
  s = await t.store();
  check('annuler défait le tag et l\'archive', !s.tags.soraka && !s.archived.soraka, s);
  await t.page.evaluate(() => {
    for (const n of [1, 2, 3, 1, 2]) document.body.dispatchEvent(new KeyboardEvent('keydown', { key: String(n), code: 'Digit' + n, bubbles: true, cancelable: true }));
  });
  await t.settle();
  s = await t.store();
  check('5 touches d\'affilée sans pause : les 5 tags sont enregistrés', Object.keys(s.tags).length === 5, Object.fromEntries(Object.entries(s.tags).map(([k, v]) => [k, v.tag])));
  await t.page.evaluate(() => {
    const e = new KeyboardEvent('keydown', { key: '1', code: 'Digit1', bubbles: true, cancelable: true, repeat: true });
    document.body.dispatchEvent(e);
  });
  await t.settle();
  check('touche maintenue enfoncée : ignorée', Object.keys((await t.store()).tags).length === 5);
  await t.page.locator('[data-triage="close"]').click();
  await t.page.evaluate(() => browser.storage.local.set({ settings: { triageEnabled: false } }));
  await t.page.waitForTimeout(900);
  check('réglage coupé : plus de bouton', !(await t.chip.isVisible()));
  const answer = await t.page.evaluate(() => globalThis.__entagSend({ type: 'entag:triage' })[0]);
  check('le popup peut lancer le tri', answer && answer.started === true && (await t.panel.isVisible()), answer);
  await t.page.close();

  const all = Object.fromEntries(['Soraka', 'anais-24', 'luna_75', 'Prin_Cesse', 'Clara_prpvs57', 'Kevin33', 'Marie-Jo'].map((n) => [n.toLowerCase(), { nick: n, tag: 'green', note: '' }]));
  const u = await open({ tags: all });
  const none = await u.page.evaluate(() => globalThis.__entagSend({ type: 'entag:triage' })[0]);
  check('tout est déjà tagué : pas de bouton, et le tri ne démarre pas', !(await u.chip.isVisible()) && none && none.started === false, none);
  await u.page.close();
}

await Promise.all([keyboard(), typing(), options()]);
await browser.close();
const ok = results.filter(Boolean).length;
console.log(ok + '/' + results.length + ' tests de tri réussis');
process.exit(ok === results.length ? 0 : 1);
