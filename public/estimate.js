// Estimation des macros d'un repas décrit en langage naturel, via l'API Claude.
import Anthropic from "./vendor/anthropic.js";

const MODEL = "claude-opus-5-5";

const SYSTEM = `Tu es un assistant de nutrition. L'utilisateur décrit (souvent par dictée vocale, donc avec des fautes possibles) ce qu'il a mangé lors d'un repas.
Découpe le repas en aliments et estime pour chacun les kilocalories, les protéines, les glucides, les lipides et les fibres (en grammes).
- Quand la quantité n'est pas précisée, suppose une portion habituelle en France pour un adulte et indique-la dans "quantity" (ex. "≈ 250 g cuits", "1 tranche ≈ 35 g").
- Base-toi sur des valeurs nutritionnelles de référence (type table Ciqual). Arrondis les kcal à l'unité et les grammes à 1 g près.
- Les boissons sucrées, sauces, huiles et beurre de cuisson comptent s'ils sont mentionnés ou évidents.
- Dans "note", résume en une phrase courte les hypothèses importantes (portions supposées, incertitudes). Laisse vide s'il n'y en a pas.
- Si le texte ne décrit aucun aliment, renvoie une liste vide et explique-le dans "note".`;

const SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "Nom de l'aliment, en français" },
          quantity: { type: "string", description: "Quantité estimée, ex. '150 g' ou '1 bol ≈ 300 ml'" },
          kcal: { type: "number" },
          protein: { type: "number", description: "Protéines en grammes" },
          carbs: { type: "number", description: "Glucides en grammes" },
          fat: { type: "number", description: "Lipides en grammes" },
          fiber: { type: "number", description: "Fibres alimentaires en grammes" },
        },
        required: ["name", "quantity", "kcal", "protein", "carbs", "fat", "fiber"],
        additionalProperties: false,
      },
    },
    note: { type: "string" },
  },
  required: ["items", "note"],
  additionalProperties: false,
};

export async function estimateMeal(text, apiKey) {
  if (!apiKey) throw new Error("Ajoute ta clé API Anthropic dans Réglages.");

  // Appel direct depuis le navigateur : la clé reste sur ce téléphone (localStorage).
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

  let response;
  try {
    response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM,
      messages: [{ role: "user", content: text }],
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
    })),
  };
}
