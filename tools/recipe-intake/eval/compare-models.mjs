// Usage: node tools/recipe-intake/eval/compare-models.mjs <case-name> <model> [<model>...]
// Reads one test photo with each Gemini model and reports the word errors against the ground truth.
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { renderUprightJpegs } from "../image-prep.mjs";
import { readRecipeWithGemini, recipeToText } from "../gemini.mjs";
import { CASES, PHOTO_DIR } from "./cases.mjs";
import { scoreTranscription, wrongWords } from "./score.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const [name, ...models] = process.argv.slice(2);
const testCase = CASES.find((entry) => entry.name === name);
const truth = await readFile(join(here, "truth", testCase.truth), "utf8");
const [upright] = await renderUprightJpegs(join(PHOTO_DIR, testCase.photo), [0], { maxEdge: 3072 });

for (const model of models) {
  const started = Date.now();
  try {
    const { recipe } = await readRecipeWithGemini(upright, {
      apiKey: process.env.REZEPTE_GEMINI_API_KEY,
      models: [model],
      retryDelaysMs: [5000, 15000],
    });
    const text = recipeToText(recipe);
    const score = scoreTranscription(truth, text);
    console.log(`${model}: ${score.wordErrors} word errors, ${((Date.now() - started) / 1000).toFixed(0)}s | extra: ${wrongWords(truth, text).join(" ")}`);
    console.log(`  unsicher: ${recipe.unsicher.join(" ; ") || "-"}`);
  } catch (error) {
    console.log(`${model}: FAILED ${error.message.slice(0, 160)} (${((Date.now() - started) / 1000).toFixed(0)}s)`);
  }
}
