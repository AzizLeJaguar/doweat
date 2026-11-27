// Estimation des valeurs nutritionnelles d'un repas décrit en langage naturel, via l'API Claude.
// Pour les produits de marque, Claude peut chercher la fiche produit dans Open Food Facts (outil exécuté ici, dans l'app).
import Anthropic from "./vendor/anthropic.js";
import { searchProducts } from "./off.js";

const MODEL = "claude-opus-5-5";
const MAX_TURNS = 5; // appels successifs à Claude au maximum (recherches comprises)

const SYSTEM = `Tu es un assistant de nutrition. L'utilisateur décrit (souvent par dictée vocale, donc avec des fautes possibles) ce qu'il a mangé lors d'un repas.
Découpe le repas en aliments et estime pour chacun les kilocalories, les protéines, les glucides, les lipides et les fibres (en grammes).

Produits de marque :
- Quand l'utilisateur cite une marque ou un produit commercial précis (ex. « salade de pâtes au surimi Pierre Martinet », « Skyr Siggi's », « Pépito »), cherche-le avec l'outil search_open_food_facts (marque + nom du produit, en quelques mots). Si rien ne correspond, reformule une fois (nom plus court, sans la marque, ou synonyme), puis abandonne. Si la recherche échoue (erreur), n'insiste pas : estime et signale-le dans "note".
- Si un résultat correspond bien au produit, calcule les valeurs à partir de ses valeurs pour 100 g et de la quantité mangée. « La barquette », « le paquet », « un pot » = la quantité indiquée sur le produit. Mets source = "openfoodfacts" et le nom exact du produit trouvé dans "product".
- Ne cherche pas pour les aliments génériques ou faits maison (pâtes bolognaise, pomme, steak…) : estime directement.

Estimations :
- Quand la quantité n'est pas précisée, suppose une portion habituelle en France pour un adulte et indique-la dans "quantity" (ex. "≈ 250 g cuits", "1 tranche ≈ 35 g").
- Base-toi sur des valeurs de référence (type table Ciqual). Mets source = "estimate" et "product" vide.
- Arrondis les kcal à l'unité et les grammes à 1 g près. Les boissons sucrées, sauces, huiles et beurre de cuisson comptent s'ils sont mentionnés ou évidents.

Dans "note", résume en une phrase courte les hypothèses importantes (portions supposées, produit trouvé ou non). Laisse vide s'il n'y en a pas.
Si le texte ne décrit aucun aliment, renvoie une liste vide et explique-le dans "note".`;

const TOOLS = [
  {
    name: "search_open_food_facts",
    description:
      "Cherche un produit alimentaire du commerce dans Open Food Facts (base de données d'étiquettes, très fournie pour la France). " +
      "Renvoie jusqu'à 5 produits avec leur marque, leur quantité (poids de l'emballage), la taille de portion et les valeurs nutritionnelles pour 100 g " +
      "(kcal, protéines, glucides, lipides, fibres ; null si non renseigné). À utiliser uniquement pour des produits de marque ou commerciaux précis.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Quelques mots : marque + nom du produit, ex. « pierre martinet torti surimi »" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
];

const SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "Nom de l'aliment, en français" },
          quantity: { type: "string", description: "Quantité, ex. '150 g' ou '1 barquette (300 g)'" },
          kcal: { type: "number" },
          protein: { type: "number", description: "Protéines en grammes" },
          carbs: { type: "number", description: "Glucides en grammes" },
          fat: { type: "number", description: "Lipides en grammes" },
          fiber: { type: "number", description: "Fibres alimentaires en grammes" },
          source: { type: "string", enum: ["estimate", "openfoodfacts"] },
          product: { type: "string", description: "Nom et marque du produit Open Food Facts utilisé, sinon vide" },
        },
        required: ["name", "quantity", "kcal", "protein", "carbs", "fat", "fiber", "source", "product"],
        additionalProperties: false,
      },
    },
    note: { type: "string" },
  },
  required: ["items", "note"],
  additionalProperties: false,
};

async function runTool(block) {
  if (block.name !== "search_open_food_facts" || typeof block.input?.query !== "string") {
    return { type: "tool_result", tool_use_id: block.id, is_error: true, content: "Outil ou paramètres inconnus." };
  }
  try {
    const products = await searchProducts(block.input.query);
    return {
      type: "tool_result",
      tool_use_id: block.id,
      content: products.length ? JSON.stringify(products) : "Aucun produit trouvé pour cette recherche.",
    };
  } catch (err) {
    return { type: "tool_result", tool_use_id: block.id, is_error: true, content: `Recherche impossible : ${err.message}` };
  }
}

/**
 * @param {string} text  description du repas
 * @param {string} apiKey
 * @param {(msg: string) => void} [onProgress]  appelé pendant les recherches
 */
export async function estimateMeal(text, apiKey, onProgress = () => {}) {
  if (!apiKey) throw new Error("Ajoute ta clé API Anthropic dans Réglages.");

  // Appel direct depuis le navigateur : la clé reste sur ce téléphone (localStorage).
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const messages = [{ role: "user", content: text }];

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    let response;
    try {
      response = await client.beta.messages.create({
        model: MODEL,
        max_tokens: 16000,
        system: SYSTEM,
        tools: TOOLS,
        messages,
        output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
        // Si un filtre de sécurité refuse à tort la requête, l'API la relance sur un autre modèle.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) throw new Error("Clé API refusée. Vérifie-la dans Réglages.");
      if (err instanceof Anthropic.RateLimitError) throw new Error("Trop de requêtes, réessaie dans un instant.");
      if (err instanceof Anthropic.APIConnectionError) throw new Error("Pas de connexion à l'API. Vérifie ton réseau.");
      if (err instanceof Anthropic.APIError) throw new Error(`Erreur API (${err.status ?? "?"}) : ${err.message}`);
      throw err;
    }

    if (response.stop_reason === "refusal") throw new Error("La demande a été refusée par le modèle. Reformule le repas.");
    if (response.stop_reason === "max_tokens") throw new Error("Réponse incomplète, réessaie.");

    if (response.stop_reason === "tool_use") {
      // On renvoie la réponse telle quelle (réflexion comprise), puis tous les résultats dans un seul message.
      messages.push({ role: "assistant", content: response.content });
      const calls = response.content.filter((b) => b.type === "tool_use");
      onProgress(`Recherche : ${calls.map((c) => `« ${c.input?.query} »`).join(", ")}…`);
      messages.push({ role: "user", content: await Promise.all(calls.map(runTool)) });
      continue;
    }

    const textBlock = response.content.findLast((b) => b.type === "text");
    if (!textBlock) throw new Error("Réponse vide du modèle.");
    const data = JSON.parse(textBlock.text);
    return {
      note: data.note || "",
      items: data.items.map((it) => ({
        name: it.name,
        quantity: it.quantity,
        kcal: Math.round(it.kcal),
        protein: Math.round(it.protein),
        carbs: Math.round(it.carbs),
        fat: Math.round(it.fat),
        fiber: Math.round(it.fiber),
        source: it.source === "openfoodfacts" ? "openfoodfacts" : "estimate",
        product: it.product || "",
      })),
    };
  }
  throw new Error("Trop de recherches pour ce repas. Précise la description et réessaie.");
}
