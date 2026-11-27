// Graphique en barres SVG minimal : une barre par jour + ligne d'objectif en pointillés.
// Toucher (ou survoler) une colonne affiche la valeur du jour dans le libellé au-dessus.

const NS = "http://www.w3.org/2000/svg";
const el = (tag, attrs = {}) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};

const fmtDay = (d) => d.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });

function niceMax(v) {
  if (v <= 0) return 10;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/**
 * @param {HTMLElement} container
 * @param {{ title: string, unit: string, color: string, goal: number,
 *           days: { date: Date, value: number }[] }} opts
 */
export function barChart(container, { title, unit, color, goal, days }) {
  const W = 340, H = 170, L = 34, R = 6, T = 10, B = 22;
  const pw = W - L - R, ph = H - T - B;
  const max = niceMax(Math.max(goal || 0, ...days.map((d) => d.value)) * 1.05);
  const y = (v) => T + ph - (v / max) * ph;
  const slot = pw / days.length;
  const gap = days.length > 40 ? 1 : 2;
  const bw = Math.max(1, slot - gap);

  const logged = days.filter((d) => d.value > 0);
  const avg = logged.length ? Math.round(logged.reduce((s, d) => s + d.value, 0) / logged.length) : 0;

  container.innerHTML = `
    <div class="row" style="justify-content:space-between">
      <h2 style="flex:none;margin:0"><span class="swatch" style="background:${color}"></span>${title}</h2>
      <span class="small muted" style="flex:none">moy. ${avg.toLocaleString("fr-FR")} ${unit} · objectif ${goal.toLocaleString("fr-FR")}</span>
    </div>
    <div class="readout">&nbsp;</div>`;
  const readout = container.querySelector(".readout");

  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `${title} par jour` });

  // Grille et axe Y (3 graduations)
  for (const v of [0, max / 2, max]) {
    svg.append(el("line", { class: "grid", x1: L, x2: W - R, y1: y(v), y2: y(v) }));
    const t = el("text", { class: "axis", x: L - 4, y: y(v) + 3, "text-anchor": "end" });
    t.textContent = Math.round(v).toLocaleString("fr-FR");
    svg.append(t);
  }

  // Barres (coins supérieurs arrondis de 4px, base plate sur l'axe)
  const bars = [];
  days.forEach((d, i) => {
    const x = L + i * slot + gap / 2;
    const h = Math.max(0, T + ph - y(d.value));
    if (h > 0) {
      const r = Math.min(4, bw / 2, h);
      const top = T + ph - h;
      const path = el("path", {
        d: `M${x},${T + ph} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${T + ph} Z`,
        fill: color,
      });
      svg.append(path);
      bars[i] = path;
    }
  });

  // Ligne d'objectif
  if (goal > 0) {
    svg.append(el("line", { class: "goal", x1: L, x2: W - R, y1: y(goal), y2: y(goal) }));
  }

  // Étiquettes X : toutes pour 7 jours, sinon environ 6
  const step = days.length <= 7 ? 1 : Math.ceil(days.length / 6);
  days.forEach((d, i) => {
    if (i % step !== 0 && i !== days.length - 1) return;
    const t = el("text", { class: "axis", x: L + i * slot + slot / 2, y: H - 6, "text-anchor": "middle" });
    t.textContent = days.length <= 7
      ? d.date.toLocaleDateString("fr-FR", { weekday: "narrow" })
      : `${d.date.getDate()}/${d.date.getMonth() + 1}`;
    svg.append(t);
  });

  // Zones de toucher, plus larges que les barres
  const select = (i) => {
    bars.forEach((b, j) => b && b.classList.toggle("sel", i >= 0 && j !== i));
    if (i < 0) { readout.innerHTML = "&nbsp;"; return; }
    const d = days[i];
    readout.textContent = `${fmtDay(d.date)} : ${d.value.toLocaleString("fr-FR")} ${unit}` +
      (goal ? ` (${Math.round((d.value / goal) * 100)} % de l'objectif)` : "");
  };
  days.forEach((d, i) => {
    const hit = el("rect", { class: "hit", x: L + i * slot, y: T, width: slot, height: ph });
    hit.addEventListener("pointerenter", () => select(i));
    hit.addEventListener("pointerdown", () => select(i));
    svg.append(hit);
  });
  svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") select(-1); });

  container.append(svg);
}

/**
 * Courbe (poids) : l'axe Y ne part pas de zéro, les jours sans mesure sont sautés.
 * @param {HTMLElement} target  élément qui reçoit le SVG et le libellé
 * @param {{ unit: string, color: string, days: { date: Date, value: number|null }[] }} opts
 */
export function lineChart(target, { unit, color, days }) {
  const W = 340, H = 170, L = 34, R = 8, T = 10, B = 22;
  const pw = W - L - R, ph = H - T - B;
  const pts = days.map((d, i) => ({ ...d, i })).filter((d) => d.value != null);

  target.innerHTML = `<div class="readout">&nbsp;</div>`;
  const readout = target.querySelector(".readout");
  if (!pts.length) {
    readout.textContent = "Aucune pesée sur la période.";
    return;
  }

  let lo = Math.min(...pts.map((p) => p.value)), hi = Math.max(...pts.map((p) => p.value));
  const pad = Math.max(0.5, (hi - lo) * 0.15);
  lo = Math.floor(lo - pad); hi = Math.ceil(hi + pad);
  const slot = pw / days.length;
  const x = (i) => L + i * slot + slot / 2;
  const y = (v) => T + ph - ((v - lo) / (hi - lo)) * ph;

  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Poids par jour" });
  for (const v of [lo, (lo + hi) / 2, hi]) {
    svg.append(el("line", { class: "grid", x1: L, x2: W - R, y1: y(v), y2: y(v) }));
    const t = el("text", { class: "axis", x: L - 4, y: y(v) + 3, "text-anchor": "end" });
    t.textContent = (Math.round(v * 10) / 10).toLocaleString("fr-FR");
    svg.append(t);
  }
  const step = days.length <= 7 ? 1 : Math.ceil(days.length / 6);
  days.forEach((d, i) => {
    if (i % step !== 0 && i !== days.length - 1) return;
    const t = el("text", { class: "axis", x: x(i), y: H - 6, "text-anchor": "middle" });
    t.textContent = days.length <= 7
      ? d.date.toLocaleDateString("fr-FR", { weekday: "narrow" })
      : `${d.date.getDate()}/${d.date.getMonth() + 1}`;
    svg.append(t);
  });

  const cross = el("line", { class: "cross", y1: T, y2: T + ph, visibility: "hidden" });
  svg.append(cross);
  svg.append(el("path", { class: "line", stroke: color, d: pts.map((p, k) => `${k ? "L" : "M"}${x(p.i)},${y(p.value)}`).join(" ") }));
  for (const p of pts) svg.append(el("circle", { class: "dot", cx: x(p.i), cy: y(p.value), r: 4, fill: color }));

  const first = pts[0], last = pts.at(-1);
  const diff = Math.round((last.value - first.value) * 10) / 10;
  const summary = `Dernière pesée : ${last.value.toLocaleString("fr-FR")} ${unit}` +
    (pts.length > 1 ? ` · ${diff > 0 ? "+" : ""}${diff.toLocaleString("fr-FR")} ${unit} sur la période` : "");
  readout.textContent = summary;

  const select = (i) => {
    if (i < 0) { cross.setAttribute("visibility", "hidden"); readout.textContent = summary; return; }
    cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
    const d = days[i];
    readout.textContent = `${fmtDay(d.date)} : ` + (d.value != null ? `${d.value.toLocaleString("fr-FR")} ${unit}` : "pas de pesée");
  };
  days.forEach((d, i) => {
    const hit = el("rect", { class: "hit", x: L + i * slot, y: T, width: slot, height: ph });
    hit.addEventListener("pointerenter", () => select(i));
    hit.addEventListener("pointerdown", () => select(i));
    svg.append(hit);
  });
  svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") select(-1); });
  target.append(svg);
}
