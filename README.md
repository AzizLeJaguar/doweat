# Doweat

Application web installable (PWA) pour suivre les **kcal, protéines, glucides, lipides et fibres**.
On dicte ce qu'on a mangé, Claude estime les valeurs, on corrige si besoin et on enregistre.

- **Aujourd'hui** : anneau kcal par rapport à l'objectif, barres pour les protéines, glucides, lipides et fibres, répartition de l'énergie en %, saisie d'un repas, reprise d'un repas fréquent en un geste
- **Historique** : jours, totaux et détail des repas (reprendre / modifier / supprimer)
- **Courbes** : saisie et courbe du poids, barres par jour pour chaque nutriment sur 7, 30 ou 90 jours, avec la ligne d'objectif
- **Réglages** : objectifs (saisis à la main ou calculés à partir du profil : Mifflin-St Jeor × activité), clé API, export / import JSON

Les données sont gardées dans le navigateur (`localStorage`, copie de travail hors ligne) et synchronisées dans un dépôt GitHub **privé** (voir « Synchronisation »). Seul le texte du repas part vers l'API Claude. La clé API et le token GitHub ne quittent jamais l'appareil.

## Structure

```
public/            ← l'app (c'est ce dossier qui est publié)
  index.html, styles.css
  app.js           écrans et interactions
  store.js         stockage local, totaux, export/import
  estimate.js      appel à Claude (modèle, prompt, schéma JSON, boucle d'outils)
  off.js           recherche de produits dans Open Food Facts
  sync.js          synchronisation avec le dépôt GitHub privé
  charts.js        graphiques SVG
  sw.js            service worker (ouverture hors ligne)
  vendor/anthropic.js   SDK Anthropic embarqué (généré par `npm run build`)
scripts/           build du SDK et génération des icônes
```

## Tester en local

```bash
npm run serve
```

Puis ouvre http://localhost:8080. La dictée et l'installation sur l'écran d'accueil demandent la version publiée en HTTPS (voir plus bas).

## Publier (GitHub Pages, gratuit)

L'app est publiée depuis la branche `gh-pages`, qui contient uniquement le dossier `public/`. Le dépôt est public (obligatoire pour GitHub Pages avec un compte gratuit) : le code est visible, mais **ni ta clé ni tes données** n'y sont.

Après une modification :

```bash
git add -A && git commit -m "…" && git push && npm run deploy
```

`npm run deploy` pousse le contenu de `public/` sur `gh-pages`. GitHub Pages republie en une à deux minutes.

Netlify ou Cloudflare Pages marchent aussi : il suffit de publier le dossier `public/`.

## Installer sur l'iPhone

1. Ouvre l'URL publiée dans **Safari**.
2. Bouton Partager → **Sur l'écran d'accueil**.
3. Ouvre l'app depuis l'icône, va dans **Réglages** et colle ta clé API.

Pour dicter : touche le champ « Qu'as-tu mangé ? », puis le 🎤 du clavier iOS.

## Clé API et coût

- Crée une clé sur https://console.anthropic.com, de préférence **dédiée à cette app**, avec une **limite de dépense mensuelle**.
- La clé est stockée seulement sur le téléphone et envoyée directement à `api.anthropic.com`. C'est acceptable pour une app personnelle. Ne partage pas l'app installée avec ta clé dedans.
- Modèle : `claude-opus-5-5` (4 $ / 20 $ par million de tokens en entrée / sortie, tarif à vérifier sur la page des prix). Un repas coûte environ 1 à 3 centimes, réflexion comprise (estimation, non mesurée). Pour réduire le coût, change `MODEL` dans `public/estimate.js` (par exemple `claude-haiku-5-5`, moins précis mais bien moins cher ; dans ce cas, retire `betas` et `fallbacks`, que Haiku ne prend pas en charge).
- Le fallback côté serveur (`fallbacks: "default"`) est activé : si un filtre de sécurité refuse à tort la requête, l'API la relance sur un autre modèle.

## Produits de marque (Open Food Facts)

Quand tu cites une marque ou un produit du commerce (« salade de pâtes au surimi Pierre Martinet, la barquette »), Claude appelle l'outil `search_open_food_facts` (`public/off.js`). L'app interroge [Open Food Facts](https://world.openfoodfacts.org), une base gratuite de données d'étiquettes, et renvoie à Claude les valeurs pour 100 g et le poids de l'emballage. Claude calcule ensuite selon la quantité mangée.

- Chaque aliment indique sa source : **📦 Étiquette Open Food Facts : <produit>** ou **≈ Estimation**.
- Pas de recherche pour les aliments génériques ou faits maison.
- Gratuit, mais le moteur de recherche d'Open Food Facts est limité à environ 10 recherches par minute et répond parfois en erreur 503. L'app réessaie une fois, puis bascule sur leur nouveau moteur. Si tout échoue, Claude estime et le signale dans la note.
- Précise la quantité (« la moitié de la barquette ») : c'est la principale source d'erreur restante.

## Synchronisation (dépôt GitHub privé)

`public/sync.js` lit et écrit `data.json` dans le dépôt privé `doweat-data` via l'API GitHub :

- **à l'ouverture** de l'app (et quand elle revient au premier plan ou que le réseau revient) : récupération et fusion ;
- **2–3 s après chaque modification** : envoi, sous la forme d'un commit, ce qui donne un historique complet ;
- **fusion** repas par repas (identifiant + date de modification) ; les suppressions sont propagées. Deux appareils peuvent donc écrire sans rien perdre ;
- **hors ligne** : l'app fonctionne avec la copie locale et envoie au retour du réseau.

L'état s'affiche sous la date sur l'écran Aujourd'hui.

**Configurer un appareil** : Réglages → Synchronisation GitHub → dépôt `utilisateur/doweat-data` + token. Le token est un *fine-grained personal access token* limité à ce seul dépôt, avec la permission **Contents : Read and write** (les étapes sont détaillées dans l'app). À l'expiration du token, l'app affiche une erreur : il suffit d'en créer un nouveau.

**Restaurer une ancienne version** : sur GitHub, ouvre l'historique de `data.json`, copie une version, puis utilise Réglages → Importer.

**Export / import JSON** : restent disponibles comme copie hors ligne ; l'import fusionne avec les données existantes.

## Mettre à jour le SDK

```bash
npm install
npm run build
```

## Idées pour la suite

- Photo du repas (Claude lit les images : il suffirait d'ajouter un bloc `image` au message dans `estimate.js`)
- Suivi de l'eau
- Synchronisation avec l'app Santé d'iOS (impossible depuis une PWA : il faudrait une app native)
