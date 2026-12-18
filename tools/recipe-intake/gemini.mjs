// Reads a recipe photo with Google's Gemini API. The free tier needs only an API key from
// https://aistudio.google.com/apikey (no payment details). Any failure makes the caller fall back
// to the local OCR, so the intake never depends on this service.

const endpoint = "https://generativelanguage.googleapis.com/v1beta";
// Measured on the test photos: these read every word correctly; the lite models drop or garble
// sentences, so they come last. The aliases keep working when model names change.
const DEFAULT_MODELS = [
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.5-flash",
  "gemini-flash-latest",
  "gemini-3.1-flash-lite",
  "gemini-flash-lite-latest",
];

const SYSTEM = [
  "Du bist ein genauer Abschreiber für Schweizer Rezepte aus Zeitschriften und Zeitungen.",
  "Übernimm den gedruckten Text Zeichen für Zeichen. Korrigiere, kürze, übersetze oder ergänze nichts.",
  "Schweizer Rechtschreibung: kein ß, immer ss (heiss, giessen, Guetzli).",
  "Brüche als ½ ¼ ¾ übernehmen (1½ bleibt 1½). Einheiten wie EL, TL, dl, g, Min., Std. unverändert.",
  "Zeilenumbrüche mit Trennstrich zusammenfügen (Lebkuchen-/gewürz wird Lebkuchengewürz, aber Caramel-Guetzli bleibt).",
  "Die Zutatenliste ist oft mit Punkten (•) getrennt: jede Zutat ist ein eigener Eintrag mit Menge und Zusatz.",
  "Jeder Schritt der Zubereitung ist ein eigener Eintrag und beginnt mit seiner fettgedruckten Überschrift (z. B. «Panna cotta: …»).",
  "Weglassen: Seitenzahlen, Kalorien, Zeitangaben, Werbung, QR-Codes, Bildunterschriften, Fotonachweise, Slogans.",
  "Was nicht sicher lesbar ist, übernimmst du trotzdem bestmöglich und trägst die Stelle unter «unsicher» ein.",
].join(" ");

const SCHEMA = {
  type: "OBJECT",
  properties: {
    title: { type: "STRING" },
    servings: { type: "STRING", description: "Nur die Zahl der Personen, sonst leer." },
    ingredients: { type: "ARRAY", items: { type: "STRING" } },
    instructions: { type: "ARRAY", items: { type: "STRING" } },
    unsicher: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: ["title", "servings", "ingredients", "instructions", "unsicher"],
};

const swiss = (text) => String(text || "").replace(/ß/g, "ss").replace(/\s+/g, " ").trim();
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function generate({ apiKey, model, images, fetchImpl, timeoutMs, retryDelaysMs }) {
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: SYSTEM }] },
    contents: [{
      role: "user",
      parts: [
        { text: "Schreibe das Rezept auf diesem Foto ab." },
        ...images.map((image) => ({ inlineData: { mimeType: "image/jpeg", data: image.toString("base64") } })),
      ],
    }],
    generationConfig: { temperature: 0, responseMimeType: "application/json", responseSchema: SCHEMA },
  });
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetchImpl(`${endpoint}/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) return response.json();
    // A rate limit (429) is per model, so the next model is tried at once; only overload is retried.
    const retryable = response.status >= 500;
    if (!retryable || attempt >= retryDelaysMs.length) {
      const detail = (await response.text().catch(() => "")).slice(0, 300);
      const error = new Error(`Gemini ${response.status}: ${detail}`);
      error.status = response.status;
      throw error;
    }
    await wait(retryDelaysMs[attempt]);
  }
}

export function recipeFromGemini(payload) {
  const text = (payload?.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join("");
  if (!text) throw new Error("Gemini hat keinen Text geliefert.");
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Gemini hat keine lesbare Antwort geliefert.");
  }
  const lines = (values) => (Array.isArray(values) ? values : []).map(swiss).filter(Boolean);
  const recipe = {
    title: swiss(data.title),
    servings: swiss(data.servings).match(/\d+/)?.[0] || "",
    ingredients: lines(data.ingredients),
    instructions: lines(data.instructions),
    unsicher: lines(data.unsicher),
  };
  if (!recipe.title && !recipe.ingredients.length && !recipe.instructions.length) {
    throw new Error("Gemini hat kein Rezept auf dem Foto erkannt.");
  }
  return recipe;
}

/** Text in the same shape the OCR engines produce, for the theme and title heuristics. */
export function recipeToText(recipe) {
  return [
    recipe.title,
    recipe.servings ? `Für ${recipe.servings} Personen` : "",
    "Zutaten",
    ...recipe.ingredients,
    "Zubereitung",
    ...recipe.instructions,
  ].filter(Boolean).join("\n");
}

/**
 * @param {Buffer} image upright JPEG of the recipe page
 * @returns {Promise<{ recipe, model }>}
 */
export async function readRecipeWithGemini(image, {
  apiKey,
  models = DEFAULT_MODELS,
  fetchImpl = fetch,
  timeoutMs = 120_000,
  retryDelaysMs = [3_000, 10_000],
  onModel,
} = {}) {
  if (!apiKey) throw new Error("Kein Gemini-API-Schlüssel eingerichtet.");
  let lastError;
  for (const model of models) {
    onModel?.(model);
    try {
      const payload = await generate({ apiKey, model, images: [image], fetchImpl, timeoutMs, retryDelaysMs });
      return { recipe: recipeFromGemini(payload), model };
    } catch (error) {
      lastError = error;
      // A wrong key or blocked request fails the same way on every model.
      if ([400, 401, 403].includes(error.status)) break;
    }
  }
  throw lastError;
}
