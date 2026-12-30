# EuropNet — Tags de fiabilité (extension Firefox)

Extension Firefox qui ajoute un **indicateur de fiabilité** (🟢 vert / 🟡 jaune / 🔴 rouge)
à côté des pseudos du tchat EuropNet, avec une liste de pseudos tagués conservée
localement dans le navigateur.

## Fonctionnalités

- **Clic droit sur un pseudo** (n'importe où dans le tchat) → menu pour poser
  ou retirer un tag et saisir une note libre.
- **Pastille affichée à la fin du pseudo** dans les trois zones de la page :
  - la **barre latérale gauche** (salons / messages privés — ex. `cassandre0075`) ;
  - le **salon au centre**, à chaque message écrit par la personne ;
  - la **liste des membres à droite**, y compris quand elle est filtrée par la recherche
    (la recherche réutilise la même liste, les tags suivent automatiquement).
- **Flag « whisp »** : quand une conversation privée est ouverte avec un pseudo
  (il figure dans la rubrique MESSAGES à gauche), une petite bulle bleue s'affiche
  sur ce même pseudo dans la liste des membres / la recherche à droite, avec sa
  pastille de fiabilité s'il est tagué. Le flag disparaît quand la conversation
  est fermée et se désactive dans les options.
- **Bouton « Masquer les whisp (N) »** en bas de la liste des membres : un clic
  masque de la liste tous les pseudos avec qui une conversation privée est déjà
  ouverte (la ligne entière disparaît), un second clic les réaffiche. Le compteur
  suit les ouvertures / fermetures de conversations ; le choix est mémorisé et
  réglable aussi dans les options. Le filtre ne masque que des **lignes d'une vraie liste** (un
  bloc isolé comme la barre d'écriture, l'en-tête d'une conversation ou une fiche de profil n'est
  jamais touché), jamais ton propre pseudo, et jamais un bloc qui contient une zone de saisie.
- **Messages privés non lus** : dans la barre de gauche, la conversation qui contient des
  messages non lus **brille en bleu**, et un petit panneau **« Non lus (N) »** est épinglé en
  haut de la zone qui défile (nom, couleur du tag, nombre de messages) : un clic ouvre la
  conversation. Il reste visible même quand la liste est très longue et défilée ; la liste du
  site n'est ni déplacée ni réordonnée. Dans la liste de droite, la bulle du pseudo passe en
  orange (l'infobulle donne le nombre). Dès que tu lis le message, tout redevient normal.
  Le non-lu est repéré dans la barre de gauche : compteur à côté du pseudo, classe de type
  « unread » / « highlight », ou le sélecteur CSS que tu peux indiquer dans les options.
  La conversation ouverte n'est jamais « non lue » et quelqu'un qui vient d'écrire n'est jamais
  masqué de la liste de droite par le bouton « Masquer les whisp ». Glow et panneau se règlent
  séparément dans les options ; le glow est fixe, sans animation, pour ne pas alourdir la page.
- **Rechargement de l'extension** : quand tu recharges l'extension dans `about:debugging` sans
  recharger l'onglet du tchat, Firefox laisse dans la page les éléments de l'ancienne version
  (boutons fantômes en bas à droite). La nouvelle version les efface au chargement et une seule
  copie du script reste active par page.
- **Filtres de profils (liste des membres et recherche)** : le bouton **« Filtres · N masqués »**
  (en bas de la liste, au-dessus du bouton whisp) ouvre un petit panneau pour masquer :
  - les **couples** (pseudo ou localisation contenant « couple », « cpl », « lui et elle »…) ;
  - les **trans** (« trans… », « travesti », « trav », « tgirl »…) ;
  - **tes propres mots** (page d'options) ;
  - les **âges hors d'une fourchette** (par défaut : plus de 40 ans masqués ; minimum et maximum
    réglables). L'âge est lu dans la colonne « Age » de la liste.
  Chaque filtre se coche / décoche avec son compteur ; les mots se modifient dans les options
  (syntaxe : `couple` = contient, `=trav` = exactement, `^trans` = commence par, `lui et elle` =
  suite de mots ; accents et majuscules ignorés). Un pseudo tagué « Fiable », ton propre pseudo et
  quelqu'un qui vient de t'écrire ne sont jamais masqués ; ni la barre de gauche, ni les messages
  du salon, ni l'en-tête de la liste (« Nick / Age / Location ») ne sont touchés.
- **Tri rapide** : bouton **« Trier (N) »** en bas de la barre de gauche (ou popup → « Trier »). Les
  conversations sans tag défilent une par une, avec âge, ville, note et alias possible.
  - Touches <kbd>1</kbd> Fiable, <kbd>2</kbd> Prudence, <kbd>3</kbd> À éviter, <kbd>4</kbd> Archiver,
    <kbd>→</kbd> passer, <kbd>←</kbd> annuler, <kbd>Échap</kbd> arrêter (ou les boutons, à la souris).
  - Les touches se mettent en pause dès que tu écris un message ; un clic sur le panneau les réactive.
  - Les conversations non lues sont laissées de côté : les ouvrir les marquerait comme lues.
  - Options : ouvrir ou non chaque conversation, archiver aussi les rouges, cacher le bouton.
- **Archives (barre de gauche, rubrique MESSAGES)** : pour ne plus voir les conversations avec
  des gens dont tu ne veux plus entendre parler. Clic droit sur un pseudo de la barre de gauche
  → **« Archiver la conversation »** : sa ligne disparaît de la liste (rien n'est supprimé du site).
  Le bouton **« 🗄 Archives (N) »**, en bas de la liste, ouvre un panneau pour :
  - voir les conversations archivées (clic sur un nom = ouvre la conversation) et les **restaurer**
    une à une ou **tout restaurer** ;
  - **les afficher grisées** dans la liste au lieu de les masquer ;
  - **archiver d'un coup toutes les conversations tagguées « À éviter »** (rouge) ;
  - choisir de **réafficher** une conversation archivée quand un nouveau message arrive (par défaut
    oui : tu ne rates rien, elle apparaît aussi dans « Non lus », puis se remasque une fois lue).
  La conversation ouverte en ce moment n'est jamais masquée, ni une conversation seule dans la
  liste, ni le salon, les titres ou la barre d'écriture. Les archives restent dans le navigateur
  (`storage.local`, clé `archived`) et sont incluses dans la sauvegarde JSON. Réglages dans les
  options (section « Archives »).
- **Réponses rapides (messages privés)** : une icône **« ⚡ Réponses rapides »** apparaît juste
  au-dessus de la zone d'écriture, à gauche, quand tu es dans une conversation privée. Un clic
  ouvre la liste de tes messages préparés ; cliquer sur l'un d'eux l'envoie (zone d'écriture
  remplie puis touche Entrée simulée, avec repli sur le bouton d'envoi du site).
  - Le panneau permet d'**ajouter** un message (champ + « Ajouter ») ou d'en **supprimer** (×).
    La liste se modifie aussi dans les options (un message par ligne). `{nick}` est remplacé par
    le pseudo de la conversation (« Salut {nick}, ça va ? » → « Salut Soraka, ça va ? »).
  - **Un seul message par clic**, jamais d'envoi en série ni automatique. Si la zone d'écriture
    contient déjà un brouillon, rien n'est envoyé (message d'avertissement).
  - Dans un **salon** (`#BDSM`…), l'icône n'apparaît pas. Si l'extension ne sait pas dans quelle
    conversation tu es, l'icône passe en orange et le message est seulement **déposé** dans la
    zone d'écriture : tu vérifies le destinataire et tu appuies sur Entrée.
  - Réglages : afficher l'icône, « envoyer directement » (sinon le message est seulement déposé).
- **Détecteur d'alias** : quand un pseudo ressemble à l'un de tes pseudos tagués, un
  **anneau creux de la couleur de ce tag** apparaît à côté (infobulle : « Alias probable
  de X — 98 % », avec les raisons). Clic droit sur le pseudo → **Appliquer son tag** (le
  pseudo reçoit le même tag, avec la note « Alias de X ») ou **Ce n'est pas lui** (écarté
  pour tout le groupe d'alias). Dans le popup, le bouton **Alias** sur chaque pseudo tagué
  liste les alias possibles parmi tous les pseudos déjà vus, avec score, raisons et date.
  Le score repose sur la ressemblance des pseudos (« anais-24 » / « anais_24 », leet,
  accents, lettre en plus), le même nombre, la même ville et le même âge lus dans la
  liste des chatteurs ; un âge et une ville identiques ne suffisent jamais seuls. C'est un
  indice, jamais une preuve.
- **Infobulle** au survol de la pastille : pseudo, niveau de fiabilité et note.
- **Clic gauche sur une pastille** → rouvre le menu pour modifier le tag.
- **Popup de l'extension** : liste complète des pseudos tagués, recherche, filtres
  par couleur, édition des notes, ajout manuel, suppression, sauvegarde / restauration JSON.
- **Sauvegarde complète (JSON)** : popup → « Sauvegarder », ou options → « Sauvegarder tout ».
  Le fichier contient tags et notes, archives, **gens avec qui tu as une conversation** (pseudo,
  première et dernière date, jamais le texte des messages), alias écartés, historique des pseudos
  vus et réglages. Le popup rappelle la date de la dernière sauvegarde (orange après 7 jours).
  « Restaurer » fusionne avec l'existant (les réglages ne sont repris que sur un profil neuf) ;
  « Remplacer tout » (options) remet l'état du fichier. Les anciens exports restent lisibles.
  Restaurer ne recrée pas les conversations sur le site ; l'option « Traiter toutes ces personnes
  comme déjà whispées » permet de continuer à les signaler / masquer dans la liste de droite.
- **Page d'options** : zones d'affichage, taille de la pastille, sélecteurs CSS,
  domaines supplémentaires, gestion des données.

Les tags sont stockés dans `browser.storage.local` : rien n'est envoyé sur le réseau.

## Installation

### Test rapide (chargement temporaire)

1. Ouvre `about:debugging#/runtime/this-firefox` dans Firefox.
2. « Charger un module complémentaire temporaire… ».
3. Sélectionne le fichier `manifest.json` de ce dossier.
4. Ouvre le tchat EuropNet : les pastilles apparaissent après le chargement de la page.

L'extension temporaire disparaît à la fermeture de Firefox (les tags, eux, restent).

### Installation permanente

Firefox n'accepte les extensions non signées que sur Developer Edition, Nightly ou ESR
(avec `xpinstall.signatures.required = false` dans `about:config`). Sinon, il faut
soumettre le paquet à Mozilla (signature « self-distribution », gratuite) :

```bash
zip -r -FS ../europnet-tags.zip . -x '*.git*' 'test/*'
# puis https://addons.mozilla.org/developers/addon/submit/distribution → « On your own »
```

## Utilisation

| Action | Où |
| --- | --- |
| Taguer un pseudo | Clic droit sur le pseudo → Fiable / Prudence / À éviter |
| Ajouter une note | Champ « Note » du menu, validé par <kbd>Entrée</kbd> |
| Retirer un tag | Clic droit → « Retirer le tag » |
| Voir qui j'ai déjà whispé | Bulle bleue dans la liste des membres (conversation ouverte dans MESSAGES) |
| Voir qui m'a écrit sans que j'aie ouvert | Panneau « Non lus » en haut de la barre de gauche (et conversation qui brille) |
| Trouver les alias d'un pseudo tagué | Popup → bouton « Alias » sur sa ligne (ou anneau dans le tchat) |
| Cacher ceux avec qui j'ai déjà une conversation | Bouton « Masquer les whisp » en bas de la liste des membres |
| Voir / gérer tous les tags | Icône de l'extension dans la barre d'outils |
| Tout sauvegarder | Popup → « Sauvegarder » (fichier JSON) |
| Tout récupérer | Popup → « Restaurer », puis choisir le fichier |

## Performances

`node test/bench.mjs` charge une page lourde (800 chatteurs, 60 conversations, 400 messages)
avec de l'activité continue et mesure le temps passé dans les scripts : l'extension doit rester
de l'ordre de la centaine de millisecondes sur 6 secondes. Les changements de la barre de gauche
sont regroupés (150 ms) et ne redécorent que les pseudos concernés ; le glow est fixe, sans
animation sur les lignes.

## Données et vie privée

Tout reste dans le navigateur (`storage.local`) ; rien n'est envoyé ailleurs. Pour la
recherche d'alias, l'extension garde un **historique des pseudos vus** (pseudo, âge et
ville quand la liste les affiche, première / dernière vue), limité à 5 000 pseudos. Il se
désactive (case « Repérer les alias… ») et s'efface (« Effacer l'historique des pseudos
vus ») dans les options. Les gens avec qui une conversation est ouverte sont aussi mémorisés (pseudo et dates ; réglable).
La sauvegarde JSON contient toutes ces données en clair : garde le fichier pour toi.

## Si aucune pastille n'apparaît

Le tchat EuropNet est dérivé de Kiwi IRC : l'extension connaît ses classes CSS
(`kiwi-messagelist-nick`, `kiwi-nicklist-user-nick`, `kiwi-statebrowser-channel-name`…)
et applique aussi des motifs génériques (`[class*="nick"]`, `[data-nick]`, …).
Si la page utilise d'autres noms de classes :

1. Ouvre le tchat, puis le popup de l'extension → bouton **Pipette**.
2. Clique sur un pseudo dans la page.
3. L'extension déduit le sélecteur CSS correspondant, l'enregistre et rafraîchit
   immédiatement l'affichage. Le sélecteur est ensuite modifiable dans les options.

Si le tchat est servi par un autre domaine que `europnet.org` (sous-domaine dédié,
autre extension de domaine…), ajoute-le dans **Options → Domaines supplémentaires**
(motif du type `*://*.exemple.org/*`), puis recharge l'onglet.

## Développement

```
manifest.json                  Manifest V3 (Firefox 115+)
src/common/store.js            Stockage partagé (tags + réglages)
src/content/content.js         Détection des pseudos, pastilles, menu, pipette, alias
src/common/alias.js            Score d'alias (module pur, partagé content script / popup)
src/common/filters.js          Filtres de profils : couples, trans, mots, âges (module pur)
src/content/content.css        Styles injectés dans la page
src/background/background.js   Enregistrement des domaines supplémentaires
src/popup/                     Popup de gestion de la liste
src/options/                   Page d'options
test/fixture.html              Page de test reproduisant la structure du tchat
test/run-tests.mjs             Tests d'intégration (Playwright)
test/triage.mjs                Tests du tri rapide
test/freeze.mjs                Vérifie que l'extension ne fige jamais la page
```

Lancer les tests (nécessite `playwright` et un Chromium installé) :

```bash
node test/run-tests.mjs
node test/triage.mjs
node test/freeze.mjs
```

Ils vérifient le nettoyage des pseudos (`Bigbi ♂`, `@Maitresse`, `%Althanea`),
l'exclusion des salons (`#BDSM`), l'affichage des pastilles dans les trois zones,
l'absence de doublons, la prise en compte des nouveaux messages, le menu du clic
droit, l'enregistrement des tags et notes, le flag « whisp » (ouverture et fermeture
d'une conversation privée, ordre pastille / flag, réglage), le filtre qui masque
les lignes de la liste (bouton, compteur, réglage des options ; barre de saisie, en-tête et fiches jamais masqués), le score d'alias
(cas typiques, faux positifs évités, historique, panneau du popup, « Ce n'est pas lui »),
les messages non lus dans la barre de gauche (compteur, classe, sélecteur personnalisé,
conversation ouverte, glow, panneau « Non lus » épinglé même liste défilée, clic qui ouvre la
conversation, réglages, conversation unique), l'instance unique et le nettoyage des restes, les filtres de profils (mots-clés, faux amis comme
« Complexeee » ou « Travelgirl », âges min / max, localisation, exemptions, bouton et panneau)
les archives (menu clic droit, bouton et panneau, nouveau message qui réaffiche, conversation ouverte, tout archiver / restaurer, « À éviter » en un clic, liste qui ne se vide jamais, synchronisation par le stockage, réglages),
les réponses rapides (icône en conversation privée, absente dans un salon, envoi par Entrée ou par le bouton du site,
brouillon protégé, {nick}, ajout / suppression, réglages, doublon de clic) et le mode pipette.
