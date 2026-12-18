// Usage: node tools/recipe-intake/eval/baseline.mjs
// Scores the current pipeline (Gemini when REZEPTE_GEMINI_API_KEY is set, else local OCR) against
// hand-checked transcriptions in eval/truth (kept local, not in Git).
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runOcrWithEngine } from "../ocr.mjs";
import { CASES, PHOTO_DIR } from "./cases.mjs";
import { scoreTranscription, wrongWords } from "./score.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "out", "ocr");
await mkdir(out, { recursive: true });

let totalErrors = 0;
for (const testCase of CASES) {
  const truth = await readFile(join(here, "truth", testCase.truth), "utf8");
  const started = Date.now();
  const result = await runOcrWithEngine(join(PHOTO_DIR, testCase.photo));
  await writeFile(join(out, `${testCase.name}.txt`), result.text, "utf8");
  const score = scoreTranscription(truth, result.text);
  totalErrors += score.wordErrors;
  console.log(
    `${testCase.name}: char ${(score.charRate * 100).toFixed(1)}% word ${(score.wordRate * 100).toFixed(1)}% ` +
      `(${score.wordErrors} word errors, ${((Date.now() - started) / 1000).toFixed(0)}s, ${result.engine})`,
  );
  console.log(`  wrong: ${wrongWords(truth, result.text).slice(0, 40).join(" | ")}`);
}
console.log(`total word errors: ${totalErrors}`);
