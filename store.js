// Stockage local (sur le téléphone). Rien n'est envoyé ailleurs, sauf le texte du repas à Claude.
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

const DEFAULTS = {
  settings: {
    apiKey: "",
    goals: Object.fromEntries(NUTRIENTS.map((n) => [n.key, n.goal])),
    profile: { sex: "m", age: 30, height: 175, activity: 1.55, objective: "maintain", proteinPerKg: 1.6 },
  },
  meals: [], // { id, ts, type, text, items: [{ name, quantity, kcal, protein, carbs, fat, fiber }] }
  weights: [], // { date: "2026-11-27", kg: 72.4 }
};

let state = load();

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY));
    if (!raw) return structuredClone(DEFAULTS);
    const d = DEFAULTS.settings;
    return {
      settings: {
        ...d, ...raw.settings,
        goals: { ...d.goals, ...raw.settings?.goals },
        profile: { ...d.profile, ...raw.settings?.profile },
      },
      meals: Array.isArray(raw.meals) ? raw.meals : [],
      weights: Array.isArray(raw.weights) ? raw.weights : [],
    };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

function save() {
  localStorage.setItem(KEY, JSON.stringify(state));
}

export const getSettings = () => state.settings;
export function setSettings(patch) {
  const s = state.settings;
  state.settings = {
    ...s, ...patch,
    goals: { ...s.goals, ...patch.goals },
    profile: { ...s.profile, ...patch.profile },
  };
  save();
}

/* ---------- Repas ---------- */

export const getMeals = () => state.meals;
export function upsertMeal(meal) {
  const i = state.meals.findIndex((m) => m.id === meal.id);
  if (i >= 0) state.meals[i] = meal;
  else state.meals.push(meal);
  state.meals.sort((a, b) => a.ts.localeCompare(b.ts));
  save();
}
export function deleteMeal(id) {
  state.meals = state.meals.filter((m) => m.id !== id);
  save();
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

export const getWeights = () => state.weights;
export function setWeight(date, kg) {
  state.weights = state.weights.filter((w) => w.date !== date);
  if (kg > 0) state.weights.push({ date, kg });
  state.weights.sort((a, b) => a.date.localeCompare(b.date));
  save();
}
export const latestWeight = () => state.weights.at(-1)?.kg ?? null;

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

/* ---------- Export / import ---------- */

export function exportJSON() {
  const { goals, profile } = state.settings;
  return JSON.stringify({ exportedAt: new Date().toISOString(), meals: state.meals, weights: state.weights, goals, profile }, null, 2);
}

export function importJSON(text) {
  const data = JSON.parse(text);
  if (!Array.isArray(data.meals)) throw new Error("Fichier invalide : pas de liste « meals ».");
  const byId = new Map(state.meals.map((m) => [m.id, m]));
  for (const m of data.meals) if (m.id && m.ts && Array.isArray(m.items)) byId.set(m.id, m);
  state.meals = [...byId.values()].sort((a, b) => a.ts.localeCompare(b.ts));
  if (Array.isArray(data.weights)) {
    const byDate = new Map(state.weights.map((w) => [w.date, w]));
    for (const w of data.weights) if (w.date && w.kg > 0) byDate.set(w.date, w);
    state.weights = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  }
  if (data.goals) state.settings.goals = { ...state.settings.goals, ...data.goals };
  if (data.profile) state.settings.profile = { ...state.settings.profile, ...data.profile };
  save();
  return data.meals.length;
}
