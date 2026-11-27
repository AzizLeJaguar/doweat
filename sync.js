// Synchronisation avec un fichier data.json dans un dépôt GitHub privé (API « contents »).
// Récupère à l'ouverture, envoie après chaque modification, fusionne si un autre appareil a écrit entre-temps.
import * as store from "./store.js";

const API = "https://api.github.com";
const FILE = "data.json";
const DEBOUNCE_MS = 2500;

let status = { state: "off", message: "", at: null }; // off | syncing | ok | pending | error
let running = null;
let timer = null;
const statusListeners = new Set();
const dataListeners = new Set();

export const getStatus = () => status;
export const onStatus = (fn) => statusListeners.add(fn);
// Appelé quand la synchro a apporté des données venues d'un autre appareil.
export const onRemoteData = (fn) => dataListeners.add(fn);

function setStatus(state, message = "") {
  status = { state, message, at: state === "ok" ? new Date() : status.at };
  for (const fn of statusListeners) fn(status);
}

export function isConfigured() {
  const { repo, token } = store.getSettings().sync;
  return /^[\w.-]+\/[\w.-]+$/.test(repo || "") && !!token;
}

class SyncError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

async function gh(method, path, body) {
  const { repo, token } = store.getSettings().sync;
  let res;
  try {
    res = await fetch(`${API}/repos/${repo}${path}`, {
      method,
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new SyncError("Pas de connexion à GitHub.", 0);
  }
  if (res.ok) return res.json();
  if (res.status === 404 && method === "GET") return null;
  const msg = {
    401: "Token GitHub refusé ou expiré. Crée-en un nouveau dans Réglages.",
    403: "Le token n'a pas le droit d'écrire dans ce dépôt (permission « Contents : Read and write »).",
    404: "Dépôt introuvable, ou le token n'y a pas accès.",
  }[res.status];
  throw new SyncError(msg || `Erreur GitHub ${res.status}.`, res.status);
}

// Base64 <-> texte UTF-8 (atob/btoa ne gèrent que le Latin-1).
function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function fromBase64(b64) {
  const bin = atob(b64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

async function pull() {
  const file = await gh("GET", `/contents/${FILE}`);
  if (!file) return { doc: null, sha: null };
  // Au-delà de 1 Mo, l'API « contents » ne renvoie pas le contenu : on passe par l'API « blobs ».
  const content = file.content || (await gh("GET", `/git/blobs/${file.sha}`)).content;
  return { doc: JSON.parse(fromBase64(content)), sha: file.sha };
}

async function push(doc, sha) {
  const meals = doc.meals.length;
  await gh("PUT", `/contents/${FILE}`, {
    message: `Synchro Doweat (${meals} repas)`,
    content: toBase64(JSON.stringify(doc, null, 1)),
    ...(sha ? { sha } : {}),
  });
}

async function run() {
  setStatus("syncing");
  for (let attempt = 0; attempt < 3; attempt++) {
    const version = store.getVersion();
    const before = JSON.stringify(store.getDoc());
    const remote = await pull();
    const merged = remote.doc ? store.mergeDocs(store.getDoc(), remote.doc) : store.getDoc();
    const mergedText = JSON.stringify(merged);

    if (mergedText !== before) {
      store.applyDoc(merged);
      for (const fn of dataListeners) fn();
    }
    if (!remote.doc || mergedText !== JSON.stringify(remote.doc)) {
      try {
        await push(merged, remote.sha);
      } catch (err) {
        // 409 / 422 : un autre appareil a écrit entre notre lecture et notre écriture → on recommence.
        if (err.status === 409 || err.status === 422) continue;
        throw err;
      }
    }
    store.markSynced(version);
    return;
  }
  throw new SyncError("Conflit d'écriture répété, réessaie plus tard.", 409);
}

// Lance une synchronisation (une seule à la fois).
export function syncNow() {
  if (!isConfigured()) { setStatus("off"); return Promise.resolve(); }
  clearTimeout(timer);
  if (running) return running;
  running = run()
    .then(() => setStatus(store.isDirty() ? "pending" : "ok"))
    .catch((err) => setStatus("error", err.message || String(err)))
    .finally(() => {
      running = null;
      if (store.isDirty() && status.state !== "error") schedule();
    });
  return running;
}

// Synchronise quelques secondes après la dernière modification.
export function schedule() {
  if (!isConfigured()) return;
  clearTimeout(timer);
  if (status.state !== "syncing") setStatus("pending");
  timer = setTimeout(syncNow, DEBOUNCE_MS);
}

export function start() {
  store.onChange(schedule);
  window.addEventListener("online", () => syncNow());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncNow();
    // En quittant l'app, on tente d'envoyer tout de suite ce qui reste.
    else if (store.isDirty()) syncNow();
  });
  return syncNow();
}
