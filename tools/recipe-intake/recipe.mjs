import { basename, extname } from "node:path";

export const THEMES = {
  0: "Unklar – bitte prüfen",
  1: "Apéro & Snacks",
  2: "Salate",
  3: "Suppen",
  4: "Vorspeisen & Carpaccio",
  5: "Fleisch & Geflügel",
  6: "Fisch",
  7: "Pasta, Reis & Getreide",
  8: "Vegetarisch",
  9: "Beilagen & Toppings",
  10: "Desserts",
  11: "Kuchen & Gebäck",
  12: "Drinks",
};

export const IMAGE_TYPES = new Map([
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".webp", "image/webp"],
  [".heic", "image/heic"],
  [".heif", "image/heif"],
]);

export function normalizeKeywords(values) {
  const words = values
    .join(" ")
    .toLocaleLowerCase("de-CH")
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((word) => !/^\d+$/.test(word)))].join(" ");
}

function countMatches(text, pattern) {
  const matches = String(text || "").match(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`));
  return matches ? matches.length : 0;
}

function scoreThemeSignals(normalizedTitle, normalizedBody) {
  const titleWeight = 4;
  const bodyWeight = 1;
  const score = (titlePattern, bodyPattern, weight = 1) =>
    (countMatches(normalizedTitle, titlePattern) * titleWeight +
      countMatches(normalizedBody, bodyPattern || titlePattern) * bodyWeight) * weight;

  const snackCarrier = /\b(?:apero|snack|fingerfood|brioche|toast|bruschetta|canape|haeppchen|sandwich|cracker|crostini)\w*\b/;
  const snackGarnish = /\b(?:lachsrogen|kaviar|tapenade|hummus|dip)\w*\b/;
  const fishMain = /\b(?:fisch|lachsfilet|lachsschnitte|salmon|forelle|thon|thunfisch|seeteufel|Kabeljau|eglifilet|egli|zander|crevette|garnele|meeresfruechte|meerrettich)\w*\b/;
  const fishWord = /\b(?:lachs|fisch|salmon|forelle|thon|thunfisch|crevette|garnele)\w*\b/;
  const meatMain = /\b(?:fleisch|poulet|huhn|chicken|rind|kalb|schwein|lamm|hackfleisch|braten|schnitzel|filet)\w*\b/;
  const scores = new Map([
    [1, score(snackCarrier, snackCarrier) + score(snackGarnish, snackGarnish, 0.5)],
    [2, score(/\b(?:salat|salade)\w*\b/)],
    [3, score(/\b(?:suppe|soup|bouillon)\w*\b/)],
    [4, score(/\b(?:vorspeise|carpaccio|antipasti)\w*\b/)],
    [10, score(/\b(?:dessert|mousse|glace|sorbet|pudding|panna|tiramisu|parfait|kompott|flan|trifle)\w*\b/)],
    [11, score(/\b(?:kuchen|cake|torte|gebaeck|biskuit)\w*\b/)],
    [12, score(/\b(?:drink|cocktail|smoothie|limonade|getraenk)\w*\b/)],
    [5, score(meatMain)],
    [6, score(fishMain, fishMain, 1.25) + score(fishWord, fishWord)],
    [7, score(/\b(?:pasta|nudel|reis|risotto|couscous|getreide)\w*\b/)],
    [8, score(/\b(?:vegetarisch|vegan|tofu|linse|kichererbse)\w*\b/)],
    [9, score(/\b(?:beilage|topping|garnitur)\w*\b/)],
  ]);

  // Snack carriers with caviar/roe stay Apéro; main-course fish/meat beat brioche/toast noise.
  const apero = scores.get(1) || 0;
  const fish = scores.get(6) || 0;
  const meat = scores.get(5) || 0;
  if (fish > 0 && apero > 0) {
    const titleHasSnack = snackCarrier.test(normalizedTitle);
    const titleHasFishMain = fishMain.test(normalizedTitle) || (fishWord.test(normalizedTitle) && !snackGarnish.test(normalizedTitle));
    if (titleHasFishMain && !titleHasSnack) scores.set(1, apero * 0.25);
    else if (titleHasSnack && snackGarnish.test(normalizedTitle + " " + normalizedBody)) scores.set(6, fish * 0.35);
    else if (fish >= apero) scores.set(1, apero * 0.4);
  }
  if (meat > 0 && apero > 0 && meat >= apero) scores.set(1, apero * 0.4);

  return scores;
}

/**
 * Infer theme from OCR text, or from { title, body } so the title weighs more.
 */
export function inferTheme(input) {
  let titleText = "";
  let bodyText = "";
  if (input && typeof input === "object" && !Array.isArray(input)) {
    titleText = String(input.title || "");
    bodyText = String(input.body || input.text || "");
  } else {
    bodyText = String(input || "");
  }
  const normalizedTitle = normalizeKeywords([titleText]);
  const normalizedBody = normalizeKeywords([bodyText]);
  if (!normalizedTitle && !normalizedBody) return 0;

  const scores = scoreThemeSignals(normalizedTitle, normalizedBody);
  let bestTheme = 0;
  let bestScore = 0;
  for (const [theme, value] of scores.entries()) {
    if (value > bestScore) {
      bestScore = value;
      bestTheme = theme;
    }
  }
  return bestScore > 0 ? bestTheme : 0;
}

export function inferRecipeTitle(ocrTexts, fallback = "") {
  const excluded = /^(?:zutaten|zutatenliste|das braucht|und so wird(?:['’]?s)?|zubereitung|zubereiten|für \d|tipp|quelle|nährwerte|nutrition|rezept(?:e)?)\b/i;
  const candidates = [];
  for (const [sourceIndex, text] of ocrTexts.entries()) {
    for (const [lineIndex, line] of String(text || "").split(/\r?\n/).entries()) {
      if (/^\s*(?:\d+[.)]|[-•*])\s*/.test(line)) continue;
      const title = line
        .replace(/[^\p{L}\p{N}\s-]/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
      const words = title.match(/\p{L}{2,}/gu) || [];
      if (title.length < 4 || title.length > 90 || words.length < 2 || words.length > 8 || excluded.test(title)) {
        continue;
      }
      if (/\b(?:kcal|minuten?|stunden?|personen|portionen|gramm|milliliter)\b/i.test(title)) continue;
      const score = Math.min(words.length, 6) * 3 - Math.max(0, words.length - 6) * 4 -
        Math.min(lineIndex, 30) / 10 - sourceIndex / 100;
      candidates.push({ title, score });
    }
  }
  candidates.sort((left, right) => right.score - left.score);
  return candidates[0]?.title || String(fallback).trim();
}

export function extractRecipeCandidates(ocrText) {
  const lines = String(ocrText || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const ingredientHeading = /^(zutaten(?:liste)?|zutaten für|das braucht(?:['’]?s)?|ingredients)\b/i;
  const instructionHeading = /^(zubereitung|zubereiten|und so wird(?:['’]?s)?|so wird(?:['’]?s)?|vorgehen|method)\b/i;
  const endHeading = /^(tipp|tips?|quelle|source|nährwerte|nutrition)\b/i;
  const ingredientIndex = lines.findIndex((line) => ingredientHeading.test(line));
  const instructionIndex = lines.findIndex((line) => instructionHeading.test(line));
  const markerIndex = lines.findIndex((line) =>
    /\b(?:hauptgericht|vorspeise|dessert|beilage|salat)\b.*\bfür\s+\d+\s+perso(?:n(?:en)?|ne)\b/i.test(line),
  );
  const stepMatch = (line) =>
    /(?:^|\s)\d{1,2}[.)](?:\s+|(?=\p{L}))(.+)/u.exec(line);
  const servingLine = lines.find((line) => /\bfür\s+\d+\s+perso(?:n(?:en)?|ne)\b/i.test(line)) || "";
  const servings = /\bfür\s+(\d+)\s+perso(?:n(?:en)?|ne)\b/i.exec(servingLine)?.[1] || "";
  const cleanTitleLine = (line) => line
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const titlePrefix = (line) => {
    const words = cleanTitleLine(line).split(/\s+/);
    const trailingTitleWords = [];
    for (const word of words.reverse()) {
      if (!/^\p{Lu}/u.test(word)) break;
      trailingTitleWords.unshift(word);
    }
    return trailingTitleWords.slice(-3).join(" ");
  };
  let title = lines.find((line) => !ingredientHeading.test(line) && !instructionHeading.test(line)) || "";
  if (markerIndex >= 0) {
    const windowStart = Math.max(0, markerIndex - 10);
    const titleLines = lines.slice(windowStart, markerIndex);
    const hyphenatedIndex = titleLines.findLastIndex((line) =>
      /[\p{L}]+-[\p{L}]+/u.test(cleanTitleLine(line)),
    );
    if (hyphenatedIndex >= 0) {
      const previous = titlePrefix(titleLines[hyphenatedIndex - 1] || "");
      const current = /[\p{L}]+-[\p{L}]+/u.exec(cleanTitleLine(titleLines[hyphenatedIndex]))?.[0] || "";
      title = [previous, current].filter(Boolean).join(" ");
    }
  }
  const inlineContent = (line) => {
    const colon = line.indexOf(":");
    if (colon < 0) return "";
    const content = line.slice(colon + 1).trim();
    return /^für\s+\d+\b/i.test(content) ? "" : content;
  };
  const beforeEndHeading = (section) => {
    const end = section.findIndex((line) => endHeading.test(line));
    return end < 0 ? section : section.slice(0, end);
  };
  const cleanIngredient = (line) => {
    const value = line.replace(/^[-•*]\s*/, "").trim();
    return /:$/.test(value) && !/^\d/.test(value) ? `## ${value.replace(/:$/, "").trim()}` : value;
  };
  const ingredientSection = ingredientIndex < 0
    ? []
    : [
        inlineContent(lines[ingredientIndex]),
        ...lines.slice(ingredientIndex + 1,
          instructionIndex > ingredientIndex ? instructionIndex : lines.length),
      ].filter(Boolean);
  const instructionSection = instructionIndex >= 0
    ? [
        inlineContent(lines[instructionIndex]),
        ...lines.slice(instructionIndex + 1,
          ingredientIndex > instructionIndex ? ingredientIndex : lines.length),
      ].filter(Boolean)
    : [];
  const stepIndex = lines.findIndex((line) => stepMatch(line));
  const looseIngredientLines = markerIndex < 0
    ? []
    : lines.slice(markerIndex + 1, stepIndex > markerIndex ? stepIndex : lines.length)
      .map((line) => {
        const unitAmount = /(?:^|\s)(\d+(?:[.,]\d+)?\s*(?:kg|mg|g|ml|cl|dl|l|el|tl|stk|bund|prise|dose)\s*\p{L}[\p{L}\p{N}]*)/iu.exec(line);
        const itemCount = /(?:^|\s)(\d+(?:[.,]\d+)?(?:\s+\p{Lu}[\p{L}\p{N}]{2,}|(?=\p{Lu})\p{Lu}[\p{L}\p{N}]{2,}))/u.exec(line);
        const spice = /\b(?:salz|pfeffer)\b/iu.exec(line);
        return unitAmount?.[1]?.trim() || itemCount?.[1]?.trim() || spice?.[0] || "";
      });
  const ingredientLine = (line) => {
    const value = line.replace(/^[-•*]\s*/, "").trim();
    if (/^\d{1,3}$/.test(value)) return false;
    if (/^(?:\d|[½¼¾]|wenig|etwas|einige|nach|öl|salz|pfeffer|ca\.?|\()/i.test(value)) return true;
    return /^\p{Ll}/u.test(value);
  };
  const ingredientLines = [];
  if (ingredientIndex >= 0) {
    let reachedNotes = false;
    for (const line of beforeEndHeading(ingredientSection).map(cleanIngredient)) {
      if (!line) continue;
      if (reachedNotes) continue;
      if (line.startsWith("## ") || ingredientLine(line)) ingredientLines.push(line);
      else reachedNotes = true;
    }
  }
  const ingredients = ingredientIndex >= 0
    ? ingredientLines
    : looseIngredientLines.map(cleanIngredient).filter(Boolean);
  let instructions = instructionIndex >= 0
    ? beforeEndHeading(instructionSection)
      .map((line) => line.replace(/^(?:\d+[.)]|[-•*])\s*/, "").trim())
      .filter((line) => line && !/^\d{1,3}$/.test(line))
    : [];
  if (instructions.length === 0 && stepIndex >= 0) {
    instructions = lines.slice(stepIndex)
      .map((line) => stepMatch(line)?.[1]?.trim() || "")
      .filter(Boolean);
  }
  return {
    title,
    ingredients: mergeIngredientLines(ingredients),
    instructions: mergeInstructionLines(instructions
      .map((line) => line.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, "").trim())
      .filter((line) => !advertisingLine.test(line))),
    servings,
  };
}

const advertisingLine = /fooby|betty\s*bossi|qr-?code|zusammenarbeit|\bwww\.|https?:\/\/|rezepte für jeden tag|direkt zum rezept|^[^\p{L}]*$/iu;

function normalizeAmount(line) {
  return line
    .replace(/^(\d+)\s*\/\s*2(?=\s|\p{L}|$)/u, "½")
    .replace(/^(\d+(?:[.,]\d+)?)(?=\p{L})/u, "$1 ")
    .replace(/^½(?=\p{L})/u, "½ ");
}

// Photos wrap text, so a line that continues the previous one is appended to it.
function mergeIngredientLines(lines) {
  const quantityWord = /^(?:wenig|etwas|einige|nach|ca|evtl|ein|eine|einen|prise|bund|handvoll|zum|zur|nur)\b/i;
  const merged = [];
  for (const line of lines) {
    const previous = merged.at(-1);
    const continues = previous && !previous.startsWith("## ") && !line.startsWith("## ") &&
      (/^\(/.test(line) || (/^\p{Ll}/u.test(line) && !quantityWord.test(line)) || /,$/.test(previous));
    if (continues) merged[merged.length - 1] = `${previous} ${line}`;
    else merged.push(line.startsWith("## ") ? line : normalizeAmount(line));
  }
  return merged;
}

function mergeInstructionLines(lines) {
  const startsStep = /^(?:\d+[.)]|[-•*])\s|^\p{Lu}[\p{L}\s-]{2,25}:/u;
  const merged = [];
  for (const line of lines) {
    const previous = merged.at(-1);
    if (previous && !startsStep.test(line) && !/[.!?]$/.test(previous)) {
      merged[merged.length - 1] = /\p{L}-$/u.test(previous) && /^\p{Ll}/u.test(line)
        ? `${previous.slice(0, -1)}${line}`
        : `${previous} ${line}`;
    } else {
      merged.push(line);
    }
  }
  return merged;
}

export function nextRecipeCode(recipes, theme) {
  const themeCode = String(theme).padStart(2, "0");
  if (!/^(0[0-9]|1[0-2])$/.test(themeCode)) {
    throw new Error("Recipe theme must be between 0 and 12.");
  }
  const codes = recipes.map((recipe) => recipe.code);
  const maximum = codes.reduce((current, code) => {
    const match = new RegExp(`^${themeCode}-(\\d{3})$`).exec(String(code));
    return match ? Math.max(current, Number(match[1])) : current;
  }, 0);
  if (maximum >= 999) throw new Error(`No recipe numbers remain in theme ${themeCode}.`);
  const result = `${themeCode}-${String(maximum + 1).padStart(3, "0")}`;
  if (codes.includes(result)) throw new Error(`Recipe code ${result} already exists.`);
  return result;
}

export function sanitizePdfFilename(code, title) {
  const stem = String(title)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
    .replace(/\s+/g, "_")
    .replace(/[^\p{L}\p{N}_.()-]/gu, "")
    .replace(/^[._ ]+|[._ ]+$/g, "");
  if (!stem) throw new Error("Recipe title does not produce a valid filename.");
  return `${code} ${stem}.pdf`;
}

export function validateRecipeDraft(draft) {
  const title = String(draft.title ?? "").trim();
  const theme = Number(draft.theme);
  const ingredients = String(draft.ingredients ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const instructions = String(draft.instructions ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (!title) throw new Error("Enter a recipe title.");
  if (!Number.isInteger(theme) || theme < 0 || theme > 12) {
    throw new Error("Choose a recipe theme.");
  }
  if (!ingredients.some((line) => !line.startsWith("## "))) {
    throw new Error("Enter at least one ingredient.");
  }
  if (!instructions.length) throw new Error("Enter at least one preparation step.");
  if (!["confirmed", "partial", "not-verified"].includes(draft.sourceStatus)) {
    throw new Error("Choose a valid source-check status.");
  }
  if (draft.sourceAcknowledged !== true) {
    throw new Error("Confirm that the source and review status have been checked.");
  }
  if (!draft.heroPhotoApproved && !draft.noHeroPhotoConfirmed) {
    throw new Error("Confirm the featured photo or explicitly confirm that no photo is available.");
  }
  if (draft.heroPhotoApproved && draft.noHeroPhotoConfirmed) {
    throw new Error("Choose either a confirmed featured photo or a confirmed missing photo, not both.");
  }
  if (draft.sourceUrl) {
    let url;
    try {
      url = new URL(draft.sourceUrl);
    } catch {
      throw new Error("Source URL must be a valid HTTP or HTTPS URL.");
    }
    if (!["http:", "https:"].includes(url.protocol)) {
      throw new Error("Source URL must use HTTP or HTTPS.");
    }
  }
  if (draft.pdfUrl) {
    let url;
    try {
      url = new URL(draft.pdfUrl);
    } catch {
      throw new Error("PDF link must be a valid HTTPS URL.");
    }
    if (url.protocol !== "https:") throw new Error("PDF link must use HTTPS.");
  }
  return {
    ...draft,
    title,
    theme,
    ingredients,
    instructions,
    keywords: normalizeKeywords([
      String(draft.keywords ?? "").trim() ||
        [title, ...ingredients.filter((line) => !line.startsWith("## "))].join(" "),
    ]),
  };
}

export function renderRecipeHtml(recipe, heroDataUrl, sourcePageDataUrls = []) {
  const escape = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[character]);
  const metadata = [
    THEMES[recipe.theme],
    recipe.servings && `Portionen: ${recipe.servings}`,
    recipe.preparationTime && `Zubereitung: ${recipe.preparationTime}`,
    recipe.totalTime && `Gesamtzeit: ${recipe.totalTime}`,
    recipe.diet,
  ].filter(Boolean);
  const grouped = [];
  let group = { title: "", items: [] };
  for (const line of recipe.ingredients) {
    if (line.startsWith("## ")) {
      if (group.items.length) grouped.push(group);
      group = { title: line.slice(3).trim(), items: [] };
    } else {
      group.items.push(line);
    }
  }
  if (group.items.length) grouped.push(group);
  const ingredients = grouped.map((item) => `
    ${item.title ? `<h3>${escape(item.title)}</h3>` : ""}
    <ul>${item.items.map((line) => `<li>${escape(line)}</li>`).join("")}</ul>
  `).join("");
  const photo = heroDataUrl
    ? `<img class="hero-photo" src="${heroDataUrl}" alt="${escape(recipe.title)}">`
    : `<p class="missing-photo">Kein Foto vorhanden (bewusst bestätigt).</p>`;
  const sourceStatus = {
    confirmed: "mit Vorlage abgeglichen",
    partial: "teilweise bestätigt",
    "not-verified": "noch nicht verifiziert",
  }[recipe.sourceStatus];
  const sourcePages = sourcePageDataUrls.map((dataUrl, index) => `
    <section class="source-page">
      <img src="${dataUrl}" alt="Originalfoto ${index + 2}">
      <p>Originalfoto ${index + 2}</p>
    </section>
  `).join("");
  return `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><style>
@page { size: A4; margin: 18mm 20mm; }
* { box-sizing: border-box; }
body { color: #242820; font: 11pt/1.48 Georgia, "Times New Roman", serif; }
h1 { color: #315a3a; font: bold 28pt/1.12 Georgia, "Times New Roman", serif; margin: 0 0 12pt; }
h2 { color: #315a3a; font: bold 16pt/1.2 Georgia, "Times New Roman", serif; margin: 20pt 0 8pt; break-after: avoid; }
h3 { color: #315a3a; font: bold 12pt/1.2 Georgia, "Times New Roman", serif; margin: 12pt 0 4pt; break-after: avoid; }
.hero-photo { display: block; width: 100%; max-height: 165mm; object-fit: contain; object-position: center; margin: 0 auto 5pt; break-inside: avoid; }
.photo-credit, .source-note { color: #555; font-size: 9pt; }
.source-page { break-before: page; page-break-before: always; text-align: center; }
.source-page img { display: block; width: 100%; max-height: 245mm; object-fit: contain; margin: 0 auto; }
.source-page p { color: #555; font-size: 9pt; }
.metadata { color: #b55f26; font: bold 10pt/1.4 Arial, sans-serif; margin: 10pt 0; }
p { margin: 5pt 0; }
ul, ol { margin: 3pt 0 10pt; padding-left: 22pt; }
li { margin: 2pt 0 5pt; padding-left: 2pt; break-inside: avoid; }
ul li::marker, ol li::marker { color: #c76b2b; font-weight: bold; }
.source-note { border-top: 1px solid #d5d8d0; margin-top: 20pt; padding-top: 8pt; break-inside: avoid; }
.missing-photo { color: #666; font-style: italic; }
</style></head><body>
<h1>${escape(recipe.title)}</h1>
${photo}
<p class="photo-credit">Bildquelle: ${escape(recipe.imageCredit || "Bildquelle nicht angegeben")}</p>
<p class="metadata">${metadata.map(escape).join(" · ")}</p>
${recipe.description ? `<p>${escape(recipe.description)}</p>` : ""}
<h2>Zutaten</h2>${ingredients}
<h2>Zubereitung</h2>
<ol>${recipe.instructions.map((line) => `<li>${escape(line)}</li>`).join("")}</ol>
${recipe.tips ? `<h2>Tipp</h2><p>${escape(recipe.tips)}</p>` : ""}
<p class="source-note">Quelle: ${escape(recipe.source || "nicht angegeben")}${recipe.sourceUrl ? ` · ${escape(recipe.sourceUrl)}` : ""}<br>
Quellenprüfung: ${sourceStatus}.${recipe.sourceCheckNotes ? `<br>Prüfnotiz: ${escape(recipe.sourceCheckNotes)}` : ""}</p>
${sourcePages}
</body></html>`;
}

export function supportedImageType(filename) {
  return IMAGE_TYPES.get(extname(basename(filename)).toLowerCase()) ?? null;
}
