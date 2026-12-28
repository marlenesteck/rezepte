import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateRecipePdf } from "./pdf.mjs";
import {
  nextRecipeCode,
  extractRecipeCandidates,
  inferRecipeTitle,
  inferTheme,
  normalizeKeywords,
  renderRecipeHtml,
  sanitizePdfFilename,
  validateRecipeDraft,
} from "./recipe.mjs";

test("keywords use the site's Swiss German-friendly normalization", () => {
  assert.equal(normalizeKeywords(["Kürbis", "Crème fraîche", "Kürbis"]), "kuerbis creme fraiche");
});

test("recipe numbering advances independently within each theme", () => {
  const recipes = [{ code: "05-065" }, { code: "08-012" }, { code: "11-999" }];
  assert.equal(nextRecipeCode(recipes, 5), "05-066");
  assert.equal(nextRecipeCode(recipes, 8), "08-013");
  assert.equal(nextRecipeCode(recipes, 0), "00-001");
  assert.throws(() => nextRecipeCode(recipes, 11), /No recipe numbers remain/);
  assert.throws(() => nextRecipeCode(recipes, 13), /between 0 and 12/);
});

test("theme inference scores Apéro snacks vs fish mains using the title", () => {
  assert.equal(inferTheme("Brioche mit Rührei und Lachsrogen"), 1);
  assert.equal(inferTheme({ title: "Brioche mit Lachsrogen", body: "Apéro für 8 Personen" }), 1);
  assert.equal(inferTheme("Lachsfilet mit Gemüse"), 6);
  assert.equal(inferTheme({ title: "Lachs mit Birnen und Meerrettich", body: "Zutaten\nBrioche optional" }), 6);
  assert.equal(inferTheme({ title: "Lachsfilet", body: "mit Brioche und Toast als Beilage" }), 6);
  assert.equal(inferTheme("Mandarinen-Lebkuchen-Trifle"), 10);
  assert.equal(inferTheme("Ein Gericht"), 0);
  assert.equal(inferTheme(""), 0);
});

test("theme zero label is German", async () => {
  const { THEMES } = await import("./recipe.mjs");
  assert.equal(THEMES[0], "Unklar – bitte prüfen");
});

test("recipe title inference ignores OCR noise and numbered preparation steps", () => {
  assert.equal(inferRecipeTitle([
    `» = T ”
rn in hw nn
Brioche mit Riloi und ern
Das brauchts für 8 Personen
1. Alles vermischen und servieren.`,
  ]), "Brioche mit Riloi und ern");
});

test("OCR candidates split ingredients and steps without asserting they are verified", () => {
  assert.deepEqual(extractRecipeCandidates(`Kürbis-Suppe
Zutaten für 4 Personen:
- 2 EL Öl
- 1 Zwiebel
Zubereitung:
1. Zwiebel schneiden.
2. Öl erhitzen.
Tipp:
Mit Kräutern servieren.`), {
    title: "Kürbis-Suppe",
    ingredients: ["2 EL Öl", "1 Zwiebel"],
    instructions: ["Zwiebel schneiden.", "Öl erhitzen."],
    servings: "4",
  });
});

test("OCR candidates handle noisy layouts without ingredient or method headings", () => {
  assert.deepEqual(extractRecipeCandidates(`Recipe section
| ab = Creamy =
- _ | Karotten-Pasta
Hauptgericht für 4 Personen
Laer SE 400 gKarotten -
## 2EL Öl
2,5 dl Milch
es ~~ Pfeffer |
1.Gemüse schneiden.
2. Öl erhitzen.`), {
    title: "Creamy Karotten-Pasta",
    ingredients: ["400 gKarotten", "2 EL Öl", "2,5 dl Milch", "Pfeffer"],
    instructions: ["Gemüse schneiden.", "Öl erhitzen."],
    servings: "4",
  });
});

test("OCR candidates recognize Swiss recipe headings without apostrophes", () => {
  assert.deepEqual(extractRecipeCandidates(`Brioche
Das brauchts für 8 Personen
400 g Weissmehl
1 TL Salz
Und so wirds gemacht
Teig: Mehl und Salz mischen.
Backen: Bei 180 °C backen.`), {
    title: "Brioche",
    ingredients: ["400 g Weissmehl", "1 TL Salz"],
    instructions: ["Teig: Mehl und Salz mischen.", "Backen: Bei 180 °C backen."],
    servings: "8",
  });
});

test("PDF filename sanitization keeps the stable code and removes path characters", () => {
  assert.equal(sanitizePdfFilename("02-021", "../Crème: salée"), "02-021 Crème_salée.pdf");
  assert.throws(() => sanitizePdfFilename("02-021", " /// "), /valid filename/);
});

test("draft validation blocks unreviewed content and invalid links", () => {
  const draft = {
    title: "Test recipe",
    theme: "2",
    ingredients: "## Dressing\n2 EL Öl",
    instructions: "Mix the dressing",
    sourceStatus: "not-verified",
    heroPhotoApproved: true,
    sourceAcknowledged: true,
    pdfUrl: "https://1drv.ms/example",
  };
  assert.equal(validateRecipeDraft(draft).keywords, "test recipe el oel");
  assert.equal(validateRecipeDraft({ ...draft, keywords: "vegetarisch tomate" }).keywords, "vegetarisch tomate");
  assert.throws(() => validateRecipeDraft({ ...draft, sourceAcknowledged: false }), /Confirm/);
  assert.throws(() => validateRecipeDraft({ ...draft, pdfUrl: "http://1drv.ms/example" }), /HTTPS/);
  assert.throws(() => validateRecipeDraft({ ...draft, ingredients: "## Only a heading" }), /ingredient/);
  assert.throws(() => validateRecipeDraft({ ...draft, noHeroPhotoConfirmed: true }), /either/);
});

test("PDF HTML escapes recipe text and lays out each step as a separate list item", () => {
  const html = renderRecipeHtml({
    title: "<img src=x onerror=alert(1)>",
    theme: 2,
    servings: "",
    preparationTime: "",
    totalTime: "",
    diet: "",
    ingredients: ["## Dressing", "2 EL Öl"],
    instructions: ["First step", "Second step"],
    imageCredit: "",
    source: "",
    sourceUrl: "",
    sourceStatus: "not-verified",
    sourceCheckNotes: "",
    description: "",
    tips: "",
  }, null);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<h1><img/);
  assert.match(html, /<li>First step<\/li><li>Second step<\/li>/);
  assert.match(html, /break-inside: avoid/);
  const withOriginalPage = renderRecipeHtml({
    title: "Test recipe",
    theme: 2,
    ingredients: [],
    instructions: [],
    sourceStatus: "not-verified",
  }, null, ["data:image/png;base64,ZmFrZQ=="]);
  assert.match(withOriginalPage, /Originalfoto 2/);
  assert.match(withOriginalPage, /break-before: page/);
});

test("Chromium generates a real A4 PDF", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-intake-test-"));
  const destination = join(directory, "recipe.pdf");
  const imagePath = join(directory, "source.png");
  try {
    await writeFile(imagePath, Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/P3sAAAAASUVORK5CYII=",
      "base64",
    ));
    await generateRecipePdf({
      title: "Test recipe",
      theme: 2,
      ingredients: ["200 g Tomaten"],
      instructions: ["Cut the tomatoes.", "Serve."],
      imageCredit: "",
      source: "",
      sourceUrl: "",
      sourceStatus: "not-verified",
      sourceCheckNotes: "",
      description: "",
      tips: "",
      servings: "",
      preparationTime: "",
      totalTime: "",
      diet: "",
    }, imagePath, destination, [imagePath]);
    const pdf = await readFile(destination);
    assert.ok(pdf.length > 1000);
    assert.equal(pdf.subarray(0, 5).toString("ascii"), "%PDF-");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
