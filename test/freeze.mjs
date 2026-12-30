/*
 * L'extension ne doit jamais figer la page : gros volumes (300 pseudos tagués, 200
 * conversations, 800 chatteurs) et un pseudo tagué présent deux fois avec un âge et une
 * ville différents (ce cas relançait l'analyse complète en boucle).
 *   node test/freeze.mjs [dossier de l'extension]
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright'));
const here = dirname(fileURLToPath(import.meta.url));
const dir = process.argv[2] || join(here, '..');
const MOCK_API = readFileSync(join(here, 'run-tests.mjs'), 'utf8').match(/const MOCK_API = `([\s\S]*?)`;\n/)[1];

const parts = ['ma', 'ri', 'lou', 'so', 'phi', 'an', 'ju', 'lie', 'ka', 'ren', 'to', 'mas', 'ni', 'co', 'las', 'na', 'ben', 'cha', 'lo', 'bru'];
let seed = 1;
const rnd = (n) => { seed = (seed * 16807) % 2147483647; return seed % n; };
const names = new Set();
while (names.size < 1300) names.add(Array.from({ length: 2 + rnd(3) }, () => parts[rnd(parts.length)]).join('') + '_' + (18 + rnd(60)));
const all = [...names];
const users = all.slice(0, 800);
const convs = all.slice(700, 900);
const tagged = all.slice(700, 1000);
const tags = Object.fromEntries(tagged.map((n, i) => [n, { nick: n, tag: ['green', 'yellow', 'red'][i % 3], note: '', updatedAt: 1 }]));
const row = (n, age, city) => `<div class="row"><span class="cell-username">${n}</span><span>${age}</span><span>${city}</span></div>`;
const html = `<!DOCTYPE html><meta charset="utf-8"><style>body{margin:0;display:flex;height:100vh}nav,.scroller{width:260px;overflow:auto}.row{display:flex;gap:8px}</style>
<nav class="kiwi-statebrowser"><div>${convs.map((n) => `<div class="kiwi-statebrowser-channel"><span class="kiwi-statebrowser-channel-name">${n}</span></div>`).join('')}</div></nav>
<main class="kiwi-messagelist" id="messages" style="flex:1"></main>
<aside><div class="scroller" id="list">${users.map((n, i) => row(n, 20 + i % 30, 'Lyon')).join('')}${row(tagged[0], 61, 'Marseille')}</div></aside>`;

const results = [];
const check = (name, ok, detail) => { results.push(Boolean(ok)); console.log((ok ? '  ok   ' : '  FAIL ') + 'gel : ' + name + ' (' + detail + ')'); };

const browser = await chromium.launch();
const page = await browser.newPage();
await page.addInitScript(MOCK_API);
await page.addInitScript(`Object.assign(globalThis.__entagStore, ${JSON.stringify({ tags })});
  window.__long = []; new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(Math.round(e.duration)))).observe({ entryTypes: ['longtask'] });`);
await page.route('http://freeze.local/', (r) => r.fulfill({ body: html, contentType: 'text/html; charset=utf-8' }));
await page.goto('http://freeze.local/');
await page.waitForTimeout(300);
await page.evaluate(() => { window.__long.length = 0; });
for (const f of ['common/store.js', 'common/alias.js', 'common/filters.js', 'content/content.js']) {
  await page.addScriptTag({ content: readFileSync(join(dir, 'src', f), 'utf8') });
}
const cdp = await page.context().newCDPSession(page);
await cdp.send('Performance.enable');
const scriptMs = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'ScriptDuration').value * 1000;
const worst = () => page.evaluate(() => Math.max(0, ...window.__long.splice(0)));

await page.waitForTimeout(3000);
let ms = await worst();
check('le chargement ne bloque jamais la page plus de 250 ms', ms < 250, 'pire blocage ' + ms + ' ms');
const decorated = await page.evaluate(() => document.querySelectorAll('#list .entag-nick').length);
check('toute la liste est quand même traitée', decorated === 801, decorated + ' / 801');
let before = await scriptMs();
await page.waitForTimeout(3000);
ms = Math.round(await scriptMs() - before);
check('au repos, l\'extension ne travaille plus (fiches contradictoires)', ms < 150, ms + ' ms de script en 3 s');
await worst();
await page.evaluate(async () => {
  for (let i = 0; i < 5; i += 1) { await globalThis.ENTag.setTag('nouveau_' + i, 'red'); await new Promise((r) => setTimeout(r, 200)); }
});
await page.waitForTimeout(1500);
ms = await worst();
check('taguer 5 personnes à la suite ne bloque pas la page', ms < 250, 'pire blocage ' + ms + ' ms');
await browser.close();
const ok = results.filter(Boolean).length;
console.log(ok + '/' + results.length + ' tests de gel réussis');
process.exit(ok === results.length ? 0 : 1);
