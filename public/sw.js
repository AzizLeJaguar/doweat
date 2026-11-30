// Service worker : met l'app en cache pour qu'elle s'ouvre hors ligne.
// Incrémente VERSION si tu ajoutes ou renommes des fichiers dans SHELL.
const VERSION = "doweat-v6";
const SHELL = [
  "./",
  "index.html",
  "styles.css",
  "app.js",
  "store.js",
  "estimate.js",
  "charts.js",
  "sync.js",
  "off.js",
  "vendor/anthropic.js",
  "manifest.webmanifest",
  "icons/icon-192.png",
  "icons/apple-touch-icon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // On ne touche qu'aux fichiers de l'app ; l'appel à l'API Claude passe directement.
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  // Réseau d'abord (les mises à jour arrivent tout de suite), cache si hors ligne.
  e.respondWith(
    // "no-cache" : on redemande toujours au serveur s'il y a plus récent (sinon iOS garde jusqu'à 10 min l'ancienne version).
    fetch(e.request, { cache: "no-cache" })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })),
  );
});
