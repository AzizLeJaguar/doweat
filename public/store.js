// Stockage local (copie de travail sur le téléphone), synchronisé avec GitHub par sync.js.
// Seul le texte des repas part vers l'API Claude ; la clé API et le token GitHub ne quittent jamais l'appareil.
const KEY = "doweat:v1";

// Nutriments suivis : clé, libellés, unité, couleur (variable CSS), objectif par défaut.
export const NUTRIENTS = [
  { key: "kcal", label: "Kilocalories", short: "kcal", unit: "kcal", color: "var(--series-kcal)", goal: 2200 },
  { key: "protein", label: "Protéines", short: "Prot.", unit: "g", color: "var(--series-protein)", goal: 140 },
  { key: "carbs", label: "Glucides", short: "Gluc.", unit: "g", color: "var(--series-carbs)", goal: 250 },
  { key: "fat", label: "Lipides", short: "Lip.", unit: "g", color: "var(--series-fat)", goal: 70 },
  { key: "fiber", label: "Fibres", short: "Fib.", unit: "g", color: "var(--series-fiber)", goal: 30 },
];
export const KEYS = NUTRIENTS.map((n) => n.key);

const EPOCH = "1970-01-01T00:00:00.000Z";
const DEFAULTS = {
  settings: {
    apiKey: "",
    sync: { repo: "", token: "" },
    goals: Object.fromEntries(NUTRIENTS.map((n) => [n.key, n.goal])),
    profile: { sex: "m", age: 30, height: 175, activity: 1.55, objective: "maintain", proteinPerKg: 1.6 },
    prefsUpdatedAt: EPOCH, // date de dernière modification des objectifs / du profil
  },
  meals: [], // { id, ts, updatedAt, type, text, items: [{ name, quantity, kcal, protein, carbs, fat, fiber }] }
  deletedMeals: {}, // { id: date de suppression } : pour propager les suppressions entre appareils
  weights: [], // { date: "2026-11-27", kg: 72.4 | null (supprimé), updatedAt }
  dirty: false, // modifications locales pas encore envoyées sur GitHub
  version: 0, // compteur de modifications locales
};

let state = load();
const listeners = new Set();

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY));
    if (!raw) return structuredClone(DEFAULTS);
    const d = DEFAULTS.settings;
    return {
      ...structuredClone(DEFAULTS),
      ...raw,
      settings: {
        ...d, ...raw.settings,
        sync: { ...d.sync, ...raw.settings?.sync },
        goals: { ...d.goals, ...raw.settings?.goals },
        profile: { ...d.profile, ...raw.settings?.profile },
      },
      meals: Array.isArray(raw.meals) ? raw.meals : [],
      deletedMeals: raw.deletedMeals || {},
      weights: Array.isArray(raw.weights) ? raw.weights : [],
    };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

function persist() {
  localStorage.setItem(KEY, JSON.stringify(state));
}

// Appelé après toute modification de données synchronisées.
function changed() {
  state.dirty = true;
  state.version++;
  persist();
  for (const fn of listeners) fn();
}

export const onChange = (fn) => listeners.add(fn);
export const now = () => new Date().toISOString();

/* ---------- Réglages ---------- */

export const getSettings = () => state.settings;
export function setSettings(patch) {
  const s = state.settings;
  const prefsChanged = "goals" in patch || "profile" in patch;
  state.settings = {
    ...s, ...patch,
    sync: { ...s.sync, ...patch.sync },
    goals: { ...s.goals, ...patch.goals },
    profile: { ...s.profile, ...patch.profile },
  };
  if (prefsChanged) {
    state.settings.prefsUpdatedAt = now();
    changed();
  } else {
    persist();
  }
}

/* ---------- Repas ---------- */

export const getMeals = () => state.meals;
export function upsertMeal(meal) {
  meal = { ...meal, updatedAt: now() };
  const i = state.meals.findIndex((m) => m.id === meal.id);
  if (i >= 0) state.meals[i] = meal;
  else state.meals.push(meal);
  state.meals.sort((a, b) => a.ts.localeCompare(b.ts));
  changed();
}
export function deleteMeal(id) {
  state.meals = state.meals.filter((m) => m.id !== id);
  state.deletedMeals[id] = now();
  changed();
}

// Clé de jour en heure locale : "2026-11-27"
export function dayKey(date) {
  const d = new Date(date);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const zero = () => Object.fromEntries(KEYS.map((k) => [k, 0]));

export function sumItems(items) {
  const t = zero();
  for (const it of items) for (const k of KEYS) t[k] += +it[k] || 0;
  return t;
}

// Totaux par jour : Map("2026-11-27" -> { kcal, protein, carbs, fat, fiber, meals: [...] })
export function totalsByDay() {
  const map = new Map();
  for (const m of state.meals) {
    const k = dayKey(m.ts);
    const t = map.get(k) || { ...zero(), meals: [] };
    const s = sumItems(m.items);
    for (const key of KEYS) t[key] += s[key];
    t.meals.push(m);
    map.set(k, t);
  }
  return map;
}

// Repas les plus souvent saisis sur les 60 derniers jours (dédoublonnés par contenu).
export function frequentMeals(limit = 8) {
  const since = Date.now() - 60 * 864e5;
  const groups = new Map();
  for (const m of state.meals) {
    if (new Date(m.ts).getTime() < since || !m.items.length) continue;
    const sig = m.items.map((it) => `${it.name.trim().toLowerCase()}|${it.quantity.trim().toLowerCase()}`).sort().join(";");
    const g = groups.get(sig) || { count: 0, last: m };
    g.count++;
    if (m.ts > g.last.ts) g.last = m;
    groups.set(sig, g);
  }
  return [...groups.values()]
    .sort((a, b) => b.count - a.count || b.last.ts.localeCompare(a.last.ts))
    .slice(0, limit)
    .map((g) => ({ ...g.last, count: g.count }));
}

/* ---------- Poids ---------- */

export const getWeights = () => state.weights.filter((w) => w.kg > 0);
export function setWeight(date, kg) {
  state.weights = state.weights.filter((w) => w.date !== date);
  state.weights.push({ date, kg: kg > 0 ? kg : null, updatedAt: now() });
  state.weights.sort((a, b) => a.date.localeCompare(b.date));
  changed();
}
export const latestWeight = () => getWeights().at(-1)?.kg ?? null;

/* ---------- Objectifs ---------- */

// Estimation des besoins : Mifflin-St Jeor × activité, puis répartition des macros.
export function computeGoals({ sex, age, height, weight, activity, objective, proteinPerKg }) {
  const bmr = 10 * weight + 6.25 * height - 5 * age + (sex === "f" ? -161 : 5);
  const factor = { lose: 0.85, maintain: 1, gain: 1.1 }[objective] ?? 1;
  const kcal = Math.round((bmr * activity * factor) / 10) * 10;
  const protein = Math.round(weight * proteinPerKg);
  const fat = Math.round((kcal * 0.3) / 9); // 30 % de l'énergie
  const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4));
  return { kcal, protein, carbs, fat, fiber: 30 };
}

/* ---------- Document synchronisé ---------- */

// Ce qui est envoyé sur GitHub : jamais la clé API ni le token.
export function getDoc() {
  const { goals, profile, prefsUpdatedAt } = state.settings;
  return { format: 1, meals: state.meals, deletedMeals: state.deletedMeals, weights: state.weights, goals, profile, prefsUpdatedAt };
}

const newer = (a, b) => (a || EPOCH) >= (b || EPOCH);
const stamp = (m) => m.updatedAt || m.ts || EPOCH;

// Fusionne deux documents : pour chaque repas / pesée, la version la plus récente gagne ;
// une suppression gagne sur toute version antérieure du repas.
export function mergeDocs(a, b) {
  const deletedMeals = { ...a.deletedMeals };
  for (const [id, t] of Object.entries(b.deletedMeals || {})) if (newer(t, deletedMeals[id])) deletedMeals[id] = t;

  const meals = new Map();
  for (const m of [...(a.meals || []), ...(b.meals || [])]) {
    const cur = meals.get(m.id);
    if (!cur || stamp(m) > stamp(cur)) meals.set(m.id, m);
  }
  for (const [id, m] of meals) if (deletedMeals[id] && newer(deletedMeals[id], stamp(m))) meals.delete(id);

  const weights = new Map();
  for (const w of [...(a.weights || []), ...(b.weights || [])]) {
    const cur = weights.get(w.date);
    if (!cur || (w.updatedAt || EPOCH) > (cur.updatedAt || EPOCH)) weights.set(w.date, w);
  }

  const prefs = newer(a.prefsUpdatedAt, b.prefsUpdatedAt) ? a : b;
  return {
    format: 1,
    meals: [...meals.values()].sort((x, y) => x.ts.localeCompare(y.ts) || x.id.localeCompare(y.id)),
    deletedMeals,
    weights: [...weights.values()].sort((x, y) => x.date.localeCompare(y.date)),
    goals: { ...DEFAULTS.settings.goals, ...prefs.goals },
    profile: { ...DEFAULTS.settings.profile, ...prefs.profile },
    prefsUpdatedAt: prefs.prefsUpdatedAt || EPOCH,
  };
}

// Remplace les données locales par un document fusionné (sans déclencher de nouvelle synchro).
export function applyDoc(doc) {
  state.meals = doc.meals;
  state.deletedMeals = doc.deletedMeals;
  state.weights = doc.weights;
  state.settings = { ...state.settings, goals: doc.goals, profile: doc.profile, prefsUpdatedAt: doc.prefsUpdatedAt };
  persist();
}

export const isDirty = () => state.dirty;
export const getVersion = () => state.version;
// Marque comme envoyé, seulement si rien n'a changé depuis le début de la synchro.
export function markSynced(version) {
  if (state.version === version) {
    state.dirty = false;
    persist();
  }
}

/* ---------- Export / import ---------- */

export function exportJSON() {
  return JSON.stringify({ exportedAt: now(), ...getDoc() }, null, 2);
}

export function importJSON(text) {
  const data = JSON.parse(text);
  if (!Array.isArray(data.meals)) throw new Error("Fichier invalide : pas de liste « meals ».");
  const incoming = {
    meals: data.meals.filter((m) => m.id && m.ts && Array.isArray(m.items)),
    deletedMeals: data.deletedMeals || {},
    weights: (data.weights || []).filter((w) => w.date),
    goals: data.goals || {},
    profile: data.profile || {},
    prefsUpdatedAt: data.prefsUpdatedAt || EPOCH,
  };
  applyDoc(mergeDocs(getDoc(), incoming));
  changed();
  return incoming.meals.length;
}
