import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRecipeWithGemini, recipeFromGemini, recipeToText } from "./gemini.mjs";
import { runOcrWithEngine } from "./ocr.mjs";

const reply = (data) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(data) }] } }] });
const okResponse = (data) => ({ ok: true, status: 200, json: async () => reply(data), text: async () => "" });
const failure = (status, text = "") => ({ ok: false, status, json: async () => ({}), text: async () => text });

const recipe = {
  title: "Lebkuchen-Panna cotta",
  servings: "4 Personen",
  ingredients: ["5 dl Vollrahm", "½ EL Lebkuchengewürz", "2½ Blätter Gelatine"],
  instructions: ["Panna cotta: Rahm aufkochen. Gelatine unter den heißen Rahm rühren."],
  unsicher: [],
};

test("Gemini reply becomes a recipe with Swiss spelling and a plain serving count", () => {
  const result = recipeFromGemini(reply(recipe));
  assert.equal(result.servings, "4");
  assert.match(result.instructions[0], /heissen Rahm/);
  assert.equal(result.ingredients[2], "2½ Blätter Gelatine");
  assert.match(recipeToText(result), /^Lebkuchen-Panna cotta\nFür 4 Personen\nZutaten\n5 dl Vollrahm/);
  assert.throws(() => recipeFromGemini(reply({ title: "", servings: "", ingredients: [], instructions: [], unsicher: [] })), /kein Rezept/);
  assert.throws(() => recipeFromGemini({ candidates: [{ content: { parts: [{ text: "Entschuldigung" }] } }] }), /lesbare Antwort/);
});

test("Gemini retries an overload, moves on at once after a rate limit and stops when all models fail", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, key: init.headers["x-goog-api-key"] });
    if (calls.length === 1) return failure(503);
    if (url.includes("a-model")) return failure(429);
    return okResponse(recipe);
  };
  const seen = [];
  const result = await readRecipeWithGemini(Buffer.from("x"), {
    apiKey: "KEY", fetchImpl, retryDelaysMs: [1], models: ["a-model", "b-model"],
    onModel: (model) => seen.push(model),
  });
  assert.equal(result.model, "b-model");
  assert.deepEqual(seen, ["a-model", "b-model"]);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((call) => call.key === "KEY"));
  await assert.rejects(() => readRecipeWithGemini(Buffer.from("x"), {
    apiKey: "KEY", fetchImpl: async () => failure(429), retryDelaysMs: [], models: ["a", "b"],
  }), /Gemini 429/);
});

test("Gemini stops at once when the key is rejected", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return failure(403, "API key not valid");
  };
  await assert.rejects(() => readRecipeWithGemini(Buffer.from("x"), { apiKey: "BAD", fetchImpl, retryDelaysMs: [] }), /Gemini 403/);
  assert.equal(calls, 1);
  await assert.rejects(() => readRecipeWithGemini(Buffer.from("x"), { apiKey: "" }), /Schlüssel/);
});

test("OCR uses Gemini when a key is set and falls back to local reading when it fails", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-gemini-"));
  const imagePath = join(directory, "blank.png");
  await writeFile(imagePath, Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/P3sAAAAASUVORK5CYII=",
    "base64",
  ));
  try {
    const readers = [];
    const viaGemini = await runOcrWithEngine(imagePath, {
      geminiApiKey: "KEY",
      fetchImpl: async () => okResponse({ ...recipe, unsicher: [] }),
      onReader: (event) => readers.push(event.model),
    });
    assert.match(viaGemini.engine, /^gemini/);
    assert.ok(readers.includes("gemini-4-hydrogen"));

    const waited = [];
    let release = () => {};
    const gate = new Promise((resolve) => { release = resolve; });
    const reading = runOcrWithEngine(imagePath, {
      geminiApiKey: "KEY",
      geminiModels: ["slow-model"],
      clockMs: 20,
      retryDelaysMs: [],
      fetchImpl: async () => {
        await gate;
        return okResponse(recipe);
      },
      onReader: (event) => waited.push(event.model),
    });
    try {
      const deadline = Date.now() + 15000;
      while (!waited.includes("slow-model") && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.ok(waited.some((model) => /^slow-model · \d+:\d{2}$/.test(model)));
    } finally {
      release();
    }
    assert.equal((await reading).engine, "gemini (slow-model)");
    assert.equal(viaGemini.recipe.title, "Lebkuchen-Panna cotta");
    assert.equal(viaGemini.title, "Lebkuchen-Panna cotta");

    await assert.rejects(() => runOcrWithEngine(imagePath, {
      geminiApiKey: "KEY",
      allowTesseract: false,
      retryDelaysMs: [],
      fetchImpl: async () => failure(500),
    }), /OCR fehlgeschlagen|PaddleOCR|Windows OCR/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
