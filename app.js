import * as store from "./store.js";
import { NUTRIENTS, KEYS } from "./store.js";
import { estimateMeal, testKey, normalizeKey } from "./estimate.js";
import { barChart, lineChart } from "./charts.js";
import * as sync from "./sync.js";

const view = document.getElementById("view");
const MEAL_TYPES = ["Petit-déjeuner", "Déjeuner", "Collation", "Dîner"];
const MACROS = NUTRIENTS.filter((n) => n.key !== "kcal");
const ACTIVITY = [
  [1.2, "Sédentaire (peu ou pas de sport)"],
  [1.375, "Légère (1 à 3 séances / semaine)"],
  [1.55, "Modérée (3 à 5 séances / semaine)"],
  [1.725, "Élevée (6 à 7 séances / semaine)"],
  [1.9, "Très élevée (travail physique + sport)"],
];
const OBJECTIVES = [["lose", "Perte de poids (≈ −15 %)"], ["maintain", "Maintien"], ["gain", "Prise de masse (≈ +10 %)"]];

let tab = "today";
let draft = null; // repas en cours de saisie / modification
let chartRange = 7;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n) => Math.round(n).toLocaleString("fr-FR");
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
const APP_VERSION = "6 (objectifs auto)";
const parseNum = (v) => parseFloat(String(v).replace(",", ".")) || 0;
const macroLine = (t) => MACROS.map((n) => `${n.short} ${fmt(t[n.key])} g`).join(" · ");

function defaultMealType(date = new Date()) {
  const h = date.getHours() + date.getMinutes() / 60;
  if (h < 10.5) return "Petit-déjeuner";
  if (h < 15) return "Déjeuner";
  if (h < 18.5) return "Collation";
  return "Dîner";
}

// "2026-11-27T12:30" pour <input type="datetime-local">
function toLocalInput(iso) {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${store.dayKey(d)}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function newDraft() {
  const now = new Date();
  return { id: null, ts: now.toISOString(), type: defaultMealType(now), text: "", items: [], note: "", error: "", loading: false };
}

const emptyItem = () => ({ name: "", quantity: "", ...Object.fromEntries(KEYS.map((k) => [k, 0])) });

/* ---------- Navigation ---------- */

document.querySelectorAll(".tabs button").forEach((b) =>
  b.addEventListener("click", () => go(b.dataset.tab)),
);

function go(next) {
  tab = next;
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  render();
  window.scrollTo(0, 0);
}

function render() {
  if (tab === "today") renderToday();
  else if (tab === "history") renderHistory();
  else if (tab === "charts") renderCharts();
  else renderSettings();
}

/* ---------- État de la synchronisation ---------- */

function syncLabel(s = sync.getStatus()) {
  if (!sync.isConfigured()) return "Données seulement sur cet appareil · configure la synchro dans Réglages";
  const time = s.at ? s.at.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "";
  return {
    off: "Synchronisation inactive",
    syncing: "Synchronisation…",
    pending: "Modifications en attente d'envoi",
    ok: `Synchronisé avec GitHub à ${time}`,
    error: `⚠️ Synchro en échec : ${s.message}`,
  }[s.state];
}

function updateSyncStatus() {
  document.querySelectorAll("[data-sync-status]").forEach((el) => {
    el.textContent = syncLabel();
    el.classList.toggle("error", sync.getStatus().state === "error");
  });
}
sync.onStatus(updateSyncStatus);

// Des données sont arrivées d'un autre appareil : on rafraîchit l'écran, sauf pendant une saisie.
sync.onRemoteData(() => {
  const typing = document.activeElement?.matches?.("input, textarea, select");
  if (!typing) render();
});

/* ---------- Aujourd'hui ---------- */

function ringSVG(value, goal) {
  const r = 58, c = 2 * Math.PI * r;
  const pct = goal > 0 ? Math.min(1, value / goal) : 0;
  const rest = goal - value;
  const sub = rest >= 0 ? `reste ${fmt(rest)}` : `+${fmt(-rest)} au-dessus`;
  return `
    <svg class="ring" viewBox="0 0 140 140" role="img" aria-label="${fmt(value)} kcal sur ${fmt(goal)}">
      <circle class="track" cx="70" cy="70" r="${r}" fill="none" stroke-width="12"/>
      <circle class="value" cx="70" cy="70" r="${r}" fill="none" stroke-width="12" stroke-linecap="round"
        stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct)}" transform="rotate(-90 70 70)"/>
      <text x="70" y="66" text-anchor="middle" font-size="24" font-weight="700">${fmt(value)}</text>
      <text x="70" y="84" text-anchor="middle" class="sub">/ ${fmt(goal)} kcal</text>
      <text x="70" y="99" text-anchor="middle" class="sub">${sub}</text>
    </svg>`;
}

function barHTML(n, value, goal) {
  const pct = goal > 0 ? Math.min(100, (value / goal) * 100) : 0;
  return `
    <div class="bar">
      <div class="head"><span><span class="swatch" style="background:${n.color}"></span>${n.label}</span>
        <span><b>${fmt(value)}</b> <span class="muted">/ ${fmt(goal)} ${n.unit}</span></span></div>
      <div class="track"><div class="fill" style="width:${pct}%;background:${n.color}"></div></div>
    </div>`;
}

// Part de l'énergie apportée par chaque macro (4 / 4 / 9 kcal par gramme).
function splitHTML(t) {
  const e = { protein: t.protein * 4, carbs: t.carbs * 4, fat: t.fat * 9 };
  const total = e.protein + e.carbs + e.fat;
  if (!total) return "";
  const pct = (k) => Math.round((e[k] / total) * 100);
  return `<div class="split">Répartition de l'énergie : protéines ${pct("protein")} % · glucides ${pct("carbs")} % · lipides ${pct("fat")} %</div>`;
}

function mealHTML(m, { actions = true } = {}) {
  const s = store.sumItems(m.items);
  const time = new Date(m.ts).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  return `
    <div class="meal" data-id="${m.id}">
      <div class="top">
        <div><b>${esc(m.type)}</b> <span class="muted small">${time}</span></div>
        <div><b>${fmt(s.kcal)}</b> kcal</div>
      </div>
      <div class="macros">${macroLine(s)}</div>
      <ul>${m.items.map((it) => `<li>${esc(it.name)} <span class="muted">${esc(it.quantity)}</span>${it.source === "openfoodfacts" ? ` <span title="Valeurs d'étiquette (Open Food Facts)">📦</span>` : ""}</li>`).join("")}</ul>
      ${actions ? `<div class="row" style="justify-content:flex-end;gap:12px;margin-top:4px">
        <button class="link" data-copy="${m.id}" style="flex:none">Reprendre</button>
        <button class="link" data-edit="${m.id}" style="flex:none">Modifier</button>
        <button class="link danger" data-del="${m.id}" style="flex:none">Supprimer</button>
      </div>` : ""}
    </div>`;
}

// D'où viennent les valeurs d'un aliment (rien pour une saisie manuelle).
function sourceHTML(it) {
  if (it.source === "openfoodfacts") return `<div class="source off">📦 Étiquette Open Food Facts${it.product ? ` : ${esc(it.product)}` : ""}</div>`;
  if (it.source === "estimate") return `<div class="source">≈ Estimation</div>`;
  return "";
}

// Copie les aliments d'un repas existant dans un nouveau brouillon (date et heure actuelles).
function reuseMeal(m) {
  draft = { ...newDraft(), text: m.text, items: structuredClone(m.items) };
}

function bindMealActions(root) {
  const find = (id) => store.getMeals().find((x) => x.id === id);
  root.querySelectorAll("[data-copy]").forEach((b) =>
    b.addEventListener("click", () => { const m = find(b.dataset.copy); if (m) { reuseMeal(m); go("today"); } }),
  );
  root.querySelectorAll("[data-edit]").forEach((b) =>
    b.addEventListener("click", () => {
      const m = find(b.dataset.edit);
      if (!m) return;
      draft = { ...structuredClone(m), note: "", error: "", loading: false };
      go("today");
    }),
  );
  root.querySelectorAll("[data-del]").forEach((b) =>
    b.addEventListener("click", () => {
      if (!confirm("Supprimer ce repas ?")) return;
      store.deleteMeal(b.dataset.del);
      render();
    }),
  );
}

function renderToday() {
  const { goals, apiKey } = store.getSettings();
  const empty = { ...Object.fromEntries(KEYS.map((k) => [k, 0])), meals: [] };
  const today = store.totalsByDay().get(store.dayKey(new Date())) || empty;
  if (!draft) draft = newDraft();

  const dateLabel = new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });

  view.innerHTML = `
    <h1 style="margin-bottom:2px">${dateLabel.charAt(0).toUpperCase() + dateLabel.slice(1)}</h1>
    <p class="small muted" data-sync-status style="margin:0 0 10px"></p>

    <section class="card">
      <div class="summary">
        ${ringSVG(today.kcal, goals.kcal)}
        <div class="bars">${MACROS.map((n) => barHTML(n, today[n.key], goals[n.key])).join("")}</div>
      </div>
      ${splitHTML(today)}
    </section>

    <section class="card" id="editor"></section>

    <section class="card">
      <h2>Repas du jour</h2>
      ${today.meals.length ? [...today.meals].reverse().map((m) => mealHTML(m)).join("") : `<p class="muted">Aucun repas enregistré aujourd'hui.</p>`}
    </section>

    ${apiKey ? "" : `<p class="small secondary">Pour l'estimation automatique, ajoute ta clé API dans <b>Réglages</b>.</p>`}
  `;
  renderEditor();
  bindMealActions(view);
  updateSyncStatus();
}

function renderEditor() {
  const box = document.getElementById("editor");
  const d = draft;
  const total = store.sumItems(d.items);
  const frequent = d.id || d.items.length ? [] : store.frequentMeals();

  box.innerHTML = `
    <h2>${d.id ? "Modifier le repas" : "Ajouter un repas"}</h2>
    <div class="row">
      <select id="d-type">${MEAL_TYPES.map((t) => `<option ${t === d.type ? "selected" : ""}>${t}</option>`).join("")}</select>
      <input id="d-ts" type="datetime-local" value="${toLocalInput(d.ts)}">
    </div>
    <label for="d-text">Qu'as-tu mangé ? <span class="muted">(touche 🎤 sur le clavier pour dicter)</span></label>
    <textarea id="d-text" placeholder="Ex. : une assiette de pâtes bolognaise, un yaourt nature et une pomme">${esc(d.text)}</textarea>
    <button class="btn" id="d-estimate" ${d.loading ? "disabled" : ""}>${d.loading ? esc(d.progress || "Estimation en cours…") : d.items.length ? "Réestimer à partir du texte" : "Estimer les macros"}</button>
    ${d.error ? `<div class="error">${esc(d.error)}</div>` : ""}

    ${frequent.length ? `
      <details class="fold">
        <summary>Reprendre un repas fréquent</summary>
        <div class="chips">
          ${frequent.map((m, i) => {
            const s = store.sumItems(m.items);
            return `<button class="chip" data-freq="${i}">${esc(m.items.map((it) => it.name).join(", "))}
              <div class="muted">${fmt(s.kcal)} kcal · ${macroLine(s)}${m.count > 1 ? ` · ${m.count} fois` : ""}</div></button>`;
          }).join("")}
        </div>
      </details>` : ""}

    ${d.items.map((it, i) => `
      <div class="item" data-i="${i}">
        <div class="name-row">
          <input data-f="name" value="${esc(it.name)}" placeholder="Aliment" aria-label="Aliment">
          <button class="link danger" data-rm="${i}" aria-label="Retirer cet aliment">✕</button>
        </div>
        <input data-f="quantity" class="qty" value="${esc(it.quantity)}" placeholder="Quantité" aria-label="Quantité">
        ${sourceHTML(it)}
        <div class="nutri">
          ${NUTRIENTS.map((n) => `<div><label>${n.short}</label><input data-f="${n.key}" inputmode="decimal" value="${it[n.key] ?? 0}" aria-label="${n.label}"></div>`).join("")}
        </div>
      </div>`).join("")}
    ${d.items.length ? `
      <div class="totals">${NUTRIENTS.map((n) => `<div><small>${n.short}</small><b id="t-${n.key}">${fmt(total[n.key])}</b></div>`).join("")}</div>
      ${d.note ? `<div class="note">ℹ️ ${esc(d.note)}</div>` : ""}` : ""}

    <button class="btn ghost" id="d-add">+ Ajouter un aliment à la main</button>
    ${d.items.length ? `<button class="btn" id="d-save">Enregistrer le repas</button>` : ""}
    ${d.id || d.items.length || d.text ? `<button class="btn ghost" id="d-cancel">Annuler</button>` : ""}
  `;

  box.querySelector("#d-type").onchange = (e) => (d.type = e.target.value);
  box.querySelector("#d-ts").onchange = (e) => { if (e.target.value) d.ts = new Date(e.target.value).toISOString(); };
  box.querySelector("#d-text").oninput = (e) => (d.text = e.target.value);

  box.querySelector("#d-estimate").onclick = async () => {
    if (!d.text.trim()) { d.error = "Décris d'abord ton repas."; renderEditor(); return; }
    d.loading = true; d.error = ""; renderEditor();
    try {
      d.progress = "";
      const res = await estimateMeal(d.text.trim(), store.getSettings().apiKey, (p) => {
        d.progress = p;
        const btn = draft === d && tab === "today" && document.getElementById("d-estimate");
        if (btn) btn.textContent = p;
      });
      d.items = res.items;
      d.note = res.note;
      if (!res.items.length) d.error = res.note || "Aucun aliment reconnu.";
    } catch (err) {
      d.error = err.message || String(err);
    } finally {
      d.loading = false;
      if (draft === d && tab === "today") renderEditor();
    }
  };

  box.querySelectorAll("[data-freq]").forEach((b) =>
    b.addEventListener("click", () => { reuseMeal(frequent[+b.dataset.freq]); d.type && (draft.type = d.type); renderEditor(); }),
  );

  box.querySelectorAll(".item input").forEach((inp) =>
    inp.addEventListener("input", () => {
      const it = d.items[+inp.closest(".item").dataset.i];
      const f = inp.dataset.f;
      it[f] = KEYS.includes(f) ? parseNum(inp.value) : inp.value;
      const t = store.sumItems(d.items);
      for (const k of KEYS) box.querySelector(`#t-${k}`).textContent = fmt(t[k]);
    }),
  );
  box.querySelectorAll("[data-rm]").forEach((b) =>
    b.addEventListener("click", () => { d.items.splice(+b.dataset.rm, 1); renderEditor(); }),
  );
  box.querySelector("#d-add").onclick = () => { d.items.push(emptyItem()); renderEditor(); };
  const save = box.querySelector("#d-save");
  if (save) save.onclick = () => {
    const items = d.items.filter((it) => it.name.trim() || KEYS.some((k) => it[k]));
    if (!items.length) { d.error = "Le repas est vide."; renderEditor(); return; }
    store.upsertMeal({ id: d.id || uid(), ts: d.ts, type: d.type, text: d.text.trim(), items });
    draft = newDraft();
    renderToday();
  };
  const cancel = box.querySelector("#d-cancel");
  if (cancel) cancel.onclick = () => { draft = newDraft(); renderToday(); };
}

/* ---------- Historique ---------- */

function renderHistory() {
  const { goals } = store.getSettings();
  const days = [...store.totalsByDay().entries()].sort((a, b) => b[0].localeCompare(a[0]));

  view.innerHTML = `
    <h1>Historique</h1>
    ${days.length ? "" : `<p class="muted">Rien pour l'instant. Ajoute un repas depuis l'onglet Aujourd'hui.</p>`}
    ${days.map(([k, t]) => {
      const date = new Date(k + "T12:00:00");
      const label = date.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
      const pct = goals.kcal ? Math.round((t.kcal / goals.kcal) * 100) : 0;
      return `
        <details class="card day">
          <summary>
            <div class="daytop"><b>${label}</b><span><b>${fmt(t.kcal)}</b> kcal <span class="muted small">${pct} %</span></span></div>
            <div class="macros small secondary">${macroLine(t)} · ${t.meals.length} repas</div>
          </summary>
          <div style="margin-top:8px">${t.meals.map((m) => mealHTML(m)).join("")}</div>
        </details>`;
    }).join("")}
  `;
  bindMealActions(view);
}

/* ---------- Courbes ---------- */

function renderCharts() {
  const { goals } = store.getSettings();
  const totals = store.totalsByDay();
  const weights = new Map(store.getWeights().map((w) => [w.date, w.kg]));
  const days = [];
  const today = new Date(); today.setHours(12, 0, 0, 0);
  for (let i = chartRange - 1; i >= 0; i--) {
    const d = new Date(today); d.setDate(d.getDate() - i);
    const k = store.dayKey(d);
    days.push({ date: d, t: totals.get(k), kg: weights.get(k) ?? null });
  }
  const todayKey = store.dayKey(new Date());

  view.innerHTML = `
    <h1>Courbes</h1>
    <div class="seg">${[7, 30, 90].map((n) => `<button data-n="${n}" class="${n === chartRange ? "active" : ""}">${n} jours</button>`).join("")}</div>

    <section class="card chart">
      <h2><span class="swatch" style="background:var(--series-weight)"></span>Poids</h2>
      <div class="row">
        <input id="w-date" type="date" value="${todayKey}" max="${todayKey}" aria-label="Date de la pesée">
        <input id="w-kg" inputmode="decimal" placeholder="kg" value="${weights.get(todayKey) ?? ""}" aria-label="Poids en kg">
        <button class="btn" id="w-save" style="margin:0;flex:none;width:auto">OK</button>
      </div>
      <div id="c-weight" style="margin-top:8px"></div>
    </section>

    ${NUTRIENTS.map((n) => `<section class="card chart" id="c-${n.key}"></section>`).join("")}
    <p class="small muted">Ligne pointillée : objectif. Touche une barre pour voir la valeur du jour. La moyenne ignore les jours sans saisie.</p>
  `;
  view.querySelectorAll(".seg button").forEach((b) =>
    b.addEventListener("click", () => { chartRange = +b.dataset.n; renderCharts(); }),
  );
  const wDate = view.querySelector("#w-date"), wKg = view.querySelector("#w-kg");
  wDate.onchange = () => { wKg.value = weights.get(wDate.value) ?? ""; };
  view.querySelector("#w-save").onclick = () => {
    if (!wDate.value) return;
    store.setWeight(wDate.value, Math.round(parseNum(wKg.value) * 10) / 10);
    renderCharts();
  };

  lineChart(document.getElementById("c-weight"), {
    unit: "kg", color: "var(--series-weight)",
    days: days.map((d) => ({ date: d.date, value: d.kg })),
  });
  for (const n of NUTRIENTS) {
    barChart(document.getElementById(`c-${n.key}`), {
      title: n.label, unit: n.unit, color: n.color, goal: goals[n.key],
      days: days.map((d) => ({ date: d.date, value: Math.round(d.t?.[n.key] || 0) })),
    });
  }
}

/* ---------- Réglages ---------- */

function renderSettings() {
  const s = store.getSettings();
  const p = s.profile;
  const weight = store.latestWeight() ?? p.weight ?? "";
  const opt = (list, cur) => list.map(([v, l]) => `<option value="${v}" ${String(v) === String(cur) ? "selected" : ""}>${l}</option>`).join("");

  view.innerHTML = `
    <h1>Réglages</h1>

    <section class="card">
      <h2>Objectifs quotidiens</h2>
      <div class="row" style="flex-wrap:wrap">
        ${NUTRIENTS.map((n) => `<div style="flex:1 1 30%"><label for="g-${n.key}">${n.key === "kcal" ? "Calories" : n.label} (${n.unit})</label><input id="g-${n.key}" inputmode="numeric" value="${s.goals[n.key]}"></div>`).join("")}
      </div>
      <p class="small muted" id="goal-split"></p>
      <button class="btn" id="save-goals">Enregistrer les objectifs</button>

      <details class="fold">
        <summary>Calculer mes objectifs à partir de mon profil</summary>
        <div class="row">
          <div><label for="p-sex">Sexe</label><select id="p-sex">${opt([["m", "Homme"], ["f", "Femme"]], p.sex)}</select></div>
          <div><label for="p-age">Âge</label><input id="p-age" inputmode="numeric" value="${p.age}"></div>
        </div>
        <div class="row">
          <div><label for="p-height">Taille (cm)</label><input id="p-height" inputmode="numeric" value="${p.height}"></div>
          <div><label for="p-weight">Poids (kg)</label><input id="p-weight" inputmode="decimal" value="${weight}"></div>
        </div>
        <label for="p-activity">Activité</label><select id="p-activity">${opt(ACTIVITY, p.activity)}</select>
        <label for="p-objective">Objectif</label><select id="p-objective">${opt(OBJECTIVES, p.objective)}</select>
        <label for="p-ppk">Protéines (g par kg de poids)</label><input id="p-ppk" inputmode="decimal" value="${p.proteinPerKg}">
        <p class="small muted">Repères usuels : 0,8 g/kg pour une personne sédentaire, 1,6 à 2 g/kg en musculation ou en perte de poids.</p>
        <button class="btn ghost" id="calc">Calculer et remplir les objectifs</button>
        <p class="small secondary" id="calc-out"></p>
        <p class="small muted">Formule de Mifflin-St Jeor × niveau d'activité. Lipides ≈ 30 % de l'énergie, glucides = le reste, fibres 30 g (repère ANSES). C'est une estimation de départ : ajuste-la selon l'évolution de ton poids sur 2 à 3 semaines. Ce n'est pas un avis médical.</p>
      </details>
    </section>

    <section class="card">
      <h2>Synchronisation GitHub</h2>
      <p class="small secondary">Tes données sont copiées dans un fichier <code>data.json</code> d'un dépôt GitHub privé : récupérées à l'ouverture, envoyées après chaque modification, avec un historique de chaque version.</p>
      <label for="s-repo">Dépôt (utilisateur/nom)</label>
      <input id="s-repo" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="utilisateur/doweat-data" value="${esc(s.sync.repo)}">
      <label for="s-token">Token d'accès (fine-grained)</label>
      <input id="s-token" type="password" autocomplete="off" placeholder="github_pat_…" value="${esc(s.sync.token)}">
      <button class="btn" id="s-save">Enregistrer et synchroniser</button>
      <p class="small" data-sync-status style="margin-top:8px"></p>
      <details class="fold">
        <summary>Comment créer le token</summary>
        <ol class="small secondary" style="padding-left:18px">
          <li>Sur github.com : photo de profil → <b>Settings</b> → <b>Developer settings</b> → <b>Personal access tokens</b> → <b>Fine-grained tokens</b> → <b>Generate new token</b>.</li>
          <li>Nom : « Doweat », expiration au choix (l'app te préviendra quand il expirera).</li>
          <li><b>Repository access</b> : <i>Only select repositories</i> → ton dépôt de données.</li>
          <li><b>Permissions</b> → <b>Contents</b> : <i>Read and write</i>. Rien d'autre.</li>
          <li>Génère, copie le token et colle-le ci-dessus.</li>
        </ol>
      </details>
    </section>

    <section class="card">
      <h2>Clé API Anthropic</h2>
      <p class="small secondary">Stockée uniquement sur ce téléphone. Crée une clé dédiée sur console.anthropic.com avec une limite de dépense mensuelle.</p>
      <input id="api-key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="sk-ant-api03-…" value="${esc(s.apiKey)}">
      <p class="small muted" id="key-hint">${s.apiKey ? `Clé enregistrée : ${esc(s.apiKey.slice(0, 14))}…${esc(s.apiKey.slice(-4))} (${s.apiKey.length} caractères)` : ""}</p>
      <button class="btn" id="save-key">Enregistrer et tester la clé</button>
      <p class="small" id="key-test"></p>
    </section>

    <section class="card">
      <h2>Sauvegarde</h2>
      <p class="small secondary">${store.getMeals().length} repas et ${store.getWeights().length} pesées enregistrés. ${sync.isConfigured() ? "Ils sont aussi synchronisés sur GitHub ; l'export reste utile comme copie hors ligne." : "Sans synchronisation, exporte régulièrement : les données ne vivent que dans ce navigateur."}</p>
      <button class="btn ghost" id="export">Exporter (JSON)</button>
      <label class="btn ghost" style="text-align:center;margin-top:10px;font-weight:600;color:var(--accent);border:1px solid var(--border);border-radius:10px;padding:12px">
        Importer un fichier JSON<input id="import" type="file" accept="application/json,.json" hidden>
      </label>
    </section>
    <p class="small muted" id="msg"></p>
    <p class="small muted">Version ${APP_VERSION}</p>
  `;
  const $ = (id) => view.querySelector(id);
  const msg = (t) => ($("#msg").textContent = t);
  const num = (id) => Math.max(0, parseNum($(id).value));

  // Changer les calories recalcule protéines, glucides et lipides en gardant la même répartition de l'énergie.
  // Modifier un macronutriment à la main change cette répartition. Les fibres restent fixes.
  const ENERGY = { protein: 4, carbs: 4, fat: 9 };
  const macroKeys = Object.keys(ENERGY);
  let shares;
  const readShares = () => {
    const e = Object.fromEntries(macroKeys.map((k) => [k, num(`#g-${k}`) * ENERGY[k]]));
    const total = macroKeys.reduce((a, k) => a + e[k], 0);
    shares = total > 0 ? Object.fromEntries(macroKeys.map((k) => [k, e[k] / total])) : { protein: 0.25, carbs: 0.45, fat: 0.3 };
  };
  const showSplit = () => {
    const e = macroKeys.map((k) => num(`#g-${k}`) * ENERGY[k]);
    const total = e.reduce((a, b) => a + b, 0);
    const pct = (i) => (total ? Math.round((e[i] / total) * 100) : 0);
    $("#goal-split").textContent = `Répartition : protéines ${pct(0)} % · glucides ${pct(1)} % · lipides ${pct(2)} % (≈ ${fmt(Math.round(total))} kcal). Changer les calories ajuste les trois en gardant ces proportions.`;
  };
  readShares();
  showSplit();
  $("#g-kcal").addEventListener("input", () => {
    const kcal = num("#g-kcal");
    for (const k of macroKeys) $(`#g-${k}`).value = Math.round((kcal * shares[k]) / ENERGY[k]);
    showSplit();
  });
  for (const k of macroKeys) $(`#g-${k}`).addEventListener("input", () => { readShares(); showSplit(); });

  $("#save-goals").onclick = () => {
    store.setSettings({ goals: Object.fromEntries(KEYS.map((k) => [k, num(`#g-${k}`)])) });
    msg("Objectifs enregistrés.");
  };
  $("#calc").onclick = () => {
    const profile = {
      sex: $("#p-sex").value, age: num("#p-age"), height: num("#p-height"), weight: num("#p-weight"),
      activity: +$("#p-activity").value, objective: $("#p-objective").value, proteinPerKg: num("#p-ppk"),
    };
    if (!profile.age || !profile.height || !profile.weight) { $("#calc-out").textContent = "Renseigne l'âge, la taille et le poids."; return; }
    store.setSettings({ profile });
    const g = store.computeGoals(profile);
    for (const k of KEYS) $(`#g-${k}`).value = g[k];
    readShares();
    showSplit();
    $("#calc-out").textContent = `Proposition : ${fmt(g.kcal)} kcal, ${macroLine(g)}. Vérifie les champs ci-dessus puis « Enregistrer les objectifs ».`;
  };
  $("#s-save").onclick = async () => {
    store.setSettings({ sync: { repo: $("#s-repo").value.trim().replace(/^https:\/\/github\.com\//, "").replace(/\/$/, ""), token: $("#s-token").value.trim() } });
    if (!sync.isConfigured()) { msg("Renseigne le dépôt (utilisateur/nom) et le token."); updateSyncStatus(); return; }
    await sync.syncNow();
    if (sync.getStatus().state === "ok") renderSettings();
  };
  updateSyncStatus();
  $("#save-key").onclick = async () => {
    const key = normalizeKey($("#api-key").value);
    store.setSettings({ apiKey: key });
    $("#api-key").value = key;
    $("#key-hint").textContent = key ? `Clé enregistrée : ${key.slice(0, 14)}…${key.slice(-4)} (${key.length} caractères)` : "";
    const out = $("#key-test");
    out.className = "small muted";
    out.textContent = "Test en cours…";
    const r = await testKey(key);
    out.className = r.ok ? "small secondary" : "small error";
    out.textContent = r.message;
  };
  $("#export").onclick = async () => {
    const name = `doweat-${store.dayKey(new Date())}.json`;
    const file = new File([store.exportJSON()], name, { type: "application/json" });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return; } catch { /* annulé */ }
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $("#import").onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try { msg(`${store.importJSON(await f.text())} repas importés.`); }
    catch (err) { msg(`Import impossible : ${err.message}`); }
  };
}

/* ---------- Démarrage ---------- */

render();
sync.start();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).catch(() => {});
navigator.storage?.persist?.().catch(() => {});
