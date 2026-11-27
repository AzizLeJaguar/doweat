// Recherche de produits dans Open Food Facts (base collaborative et gratuite, données d'étiquette).
// Moteur principal : recherche classique (meilleurs résultats), limitée à ~10 recherches/minute et parfois en 503.
// En cas d'échec, on bascule sur le nouveau moteur « search-a-licious ».
const LEGACY = "https://world.openfoodfacts.org/cgi/search.pl";
const MODERN = "https://search.openfoodfacts.org/search";
const FIELDS = "code,product_name,product_name_fr,brands,quantity,serving_size,nutriments";

const num = (v) => (v === undefined || v === null || v === "" ? null : Math.round(Number(v) * 10) / 10);

async function getJSON(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { "X-User-Agent": "Doweat/1.0 (application personnelle)" } });
    if (!res.ok) throw new Error(`Open Food Facts a répondu ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function rawSearch(query, size) {
  const legacy = `${LEGACY}?${new URLSearchParams({ search_terms: query, search_simple: "1", json: "1", page_size: String(size), fields: FIELDS, lc: "fr" })}`;
  try {
    return (await getJSON(legacy)).products || [];
  } catch {
    await new Promise((r) => setTimeout(r, 2000)); // une seconde tentative après une courte pause
  }
  try {
    return (await getJSON(legacy)).products || [];
  } catch (err) {
    const data = await getJSON(`${MODERN}?${new URLSearchParams({ q: query, page_size: String(size), fields: FIELDS, langs: "fr" })}`).catch(() => { throw err; });
    return data.hits || [];
  }
}

/**
 * @returns {Promise<Array<{ code, name, brand, quantity, serving_size, per_100g }>>}
 */
export async function searchProducts(query, limit = 5) {
  return (await rawSearch(query, limit * 2))
      .map((p) => {
        const n = p.nutriments || {};
        return {
          code: p.code,
          name: p.product_name_fr || p.product_name || "",
          brand: (Array.isArray(p.brands) ? p.brands.join(", ") : p.brands || "").replace(/^xx:/, ""),
          quantity: p.quantity || "",
          serving_size: p.serving_size || "",
          per_100g: {
            kcal: num(n["energy-kcal_100g"]),
            protein: num(n.proteins_100g),
            carbs: num(n.carbohydrates_100g),
            fat: num(n.fat_100g),
            fiber: num(n.fiber_100g),
          },
        };
      })
      .filter((p) => p.name && p.per_100g.kcal !== null)
      .slice(0, limit);
}
