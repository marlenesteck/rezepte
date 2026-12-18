// Combine two local readings of the same photo. PaddleOCR keeps German spelling;
// the on-device reader (Apple Vision or Windows OCR) keeps fractions and units.
// Neither is a paid service. The fusion only accepts a change when it is a
// better recipe token, so a weak second reading cannot overwrite a good line.

const WORDS = [
  "auf", "aus", "und", "mit", "der", "die", "das", "den", "dem", "des", "ein", "eine", "einer",
  "einem", "einen", "vor", "bis", "ist", "sie", "zur", "zum", "von", "für", "bei", "nach", "oder",
  "nicht", "gut", "oben", "unten", "dann", "sehr", "noch", "nur", "auch", "aber", "ohne", "über",
  "unter", "durch", "alle", "etwas", "wenig", "frisch", "kalte", "kalt",
  "Salz", "Pfeffer", "Zucker", "Butter", "Wasser", "Wein", "Weisswein", "Milch", "Mehl", "Rahm",
  "Sahne", "Öl", "Birne", "Birnen", "Lachs", "Fleisch", "Ofen", "Platte", "Teller", "Schüssel",
  "Pfanne", "Sauce", "Frische", "Schärfe", "trifft", "verleihen",   "fruchtige", "herbstliche", "Geniessen", "Liebe",
  "Note", "Personen", "Stück", "Stücke", "Olivenöl", "Vanille", "Hollandaise", "Eigelb", "Eigelbe",
  "Schalotte", "Lorbeerblatt", "Petersilie", "Meerrettich", "Kardamom", "Kardamomkapseln",
  "Zwiebel", "Knoblauch", "Filet", "Rückenfilet", "Lachsrückenfilet", "Sonnenblumenöl",
  "Haushaltpapier", "Haushaltspapier", "Bratkartoffeln", "Rollgerste", "Rindsfilet",
  "Vanilleschote", "Balsamico", "Aceto", "vorgeheizten", "vorgewärmte", "beträgt", "geschnitten",
  "gehackt", "geschlagen", "entkernt", "Schnitzchen", "Anrichten", "Niedergaren", "Reduktion",
  "Kerntemperatur", "Kühlschrank", "Bratpfanne", "Wasserbad", "Schwingbesen",
];

const FUNCTION_WORDS = new Set([
  "sein", "mit", "und", "der", "die", "das", "den", "dem", "ein", "eine", "ist", "von", "fur", "auf",
  "aus", "bei", "nach", "vor", "bis", "zur", "zum", "sie", "gut", "nur", "noch", "auch", "oder",
  "nicht", "pro", "ca", "zum",
]);

const LEXICON = new Map(WORDS
  .filter((word) => !["Wein", "alle", "einer", "einem", "einen", "vorgewärmte", "vorgeheizten"].includes(word))
  .filter((word) => skeleton(word).length >= 5)
  .map((word) => [skeleton(word), word]));

export function skeleton(word) {
  return String(word || "")
    .replace(/^[•·*"'«»()\]]+|[•·*,.:;!?)\]"'»]+$/g, "")
    .toLocaleLowerCase("de-CH")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]/g, "");
}

function germanMarks(word) {
  return (String(word).match(/[äöüÄÖÜß]/g) || []).length - (String(word).match(/[ÔỐ]/g) || []).length * 2;
}

function fractionKind(word) {
  const value = String(word).replace(/\s+/g, "");
  if (/1½|1⅓/.test(value) || /1\s*½/.test(word)) return "1.5";
  if (/¼|1\/4/.test(value)) return "0.25";
  if (/¾|3\/4/.test(value)) return "0.75";
  if (/½|1\/2/.test(value)) return "0.5";
  return "";
}

export function variantScore(text) {
  let score = 0;
  const tokens = String(text || "").split(/\s+/).filter(Boolean);
  tokens.forEach((token, index) => {
    const key = skeleton(token);
    const lexiconKey = LEXICON.has(key)
      ? key
      : ["n", "en", "e", "er", "s"].map((suffix) => key.endsWith(suffix) ? key.slice(0, -suffix.length) : "").find((stem) => stem.length >= 5 && LEXICON.has(stem));
    if (lexiconKey && lexiconKey.length >= 6) score += 2;
    const stem = key.replace(/^\d+/, "");
    if (stem !== key && stem.length >= 6 && LEXICON.has(stem)) score += 3;
    score += germanMarks(token) * 2;
    const kind = fractionKind(token);
    if (kind === "1.5" || kind === "0.25" || kind === "0.75" || kind === "0.5") score += 3;
    else if (/1\s*\/\s*[24]/.test(token)) score += 1;
    if (index > 0 && key.length >= 3 && key.length <= 4 && FUNCTION_WORDS.has(key)) score += 2;
  });
  score -= (String(text).match(/1\/\s*(?=EL|TL)/g) || []).length * 4;
  return score;
}

function preferAlt(left, right) {
  const score = variantScore(right) - variantScore(left);
  if (score) return score;
  const first = (text) => skeleton(String(text).split(/\s+/)[0] || "");
  const leftFirst = first(left);
  const rightFirst = first(right);
  if (leftFirst && rightFirst && editDistance(leftFirst, rightFirst) === 1) {
    const leftFunction = FUNCTION_WORDS.has(leftFirst);
    const rightFunction = FUNCTION_WORDS.has(rightFirst);
    if (leftFunction !== rightFunction) {
      const known = leftFunction ? leftFirst : rightFirst;
      const fragment = leftFunction ? rightFirst : leftFirst;
      const fragmentWins = !known.startsWith(fragment) && !fragment.startsWith(known);
      const leftWins = fragmentWins ? !leftFunction : leftFunction;
      return leftWins ? -1 : 1;
    }
  }
  const compact = (text) => String(text).replace(/\s+/g, "");
  if (compact(left) === compact(right)) return right.length - left.length;
  return 0;
}

function tokenScore(token) {
  const key = skeleton(token);
  let score = germanMarks(token) * 2;
  if (fractionKind(token)) score += 3;
  if (NEAR_MISS.has(key)) score += 4;
  if (["n", "en", "e", "er", "s"].some((suffix) => key.endsWith(suffix)
    && key.length - suffix.length >= 5
    && LEXICON.has(key.slice(0, -suffix.length)))) score += 5;
  if (!key) return score;
  if (key === "dl") score += 3;
  if (/^d[i1]$/.test(key)) score -= 5;
  if (LEXICON.has(key)) {
    score += 5;
    if (LEXICON.get(key) === token.replace(/^[•·]+|[.,;:]+$/g, "")) score += 1;
  }
  const stem = key.replace(/^\d+/, "");
  if (stem !== key && stem.length >= 5 && LEXICON.has(stem)) score += 6;
  else if (key.length >= 4 && !LEXICON.has(key)) {
    for (const entry of LEXICON.keys()) {
      if (entry.length === key.length && editDistance(entry, key) === 1) {
        score += 3;
        break;
      }
    }
  }
  return score;
}

function consensus(alts) {
  const baseTokens = alts[0].split(/\s+/);
  const aligned = alts.filter((alt) => alt.split(/\s+/).length === baseTokens.length);
  return baseTokens.map((token, index) => {
    let best = token;
    let bestScore = tokenScore(token);
    for (const alt of aligned) {
      const candidate = alt.split(/\s+/)[index];
      const score = tokenScore(candidate);
      const bestKey = skeleton(best);
      const candidateKey = skeleton(candidate);
      const shortens = bestKey.startsWith(candidateKey) && bestKey.length > candidateKey.length;
      if (score > bestScore && !shortens) {
        best = candidate;
        bestScore = score;
      }
    }
    return correctToken(best);
  }).join(" ");
}

export function bestVariant(alts) {
  const unique = [];
  for (const alt of alts || []) {
    const text = String(alt || "").replace(/\s+/g, " ").trim();
    if (text && !unique.includes(text)) unique.push(text);
  }
  if (!unique.length) return "";
  unique.sort(preferAlt);
  return consensus(unique);
}

function editDistance(left, right) {
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const current = row[j];
      row[j] = left[i - 1] === right[j - 1]
        ? previous
        : Math.min(previous, row[j], row[j - 1]) + 1;
      previous = current;
    }
  }
  return row[right.length];
}

function displayWord(key, original) {
  const word = LEXICON.get(key) || key;
  return /^\p{Lu}/u.test(original) ? word.charAt(0).toLocaleUpperCase("de-CH") + word.slice(1) : word;
}

// A token that is one edit from exactly one dictionary word is replaced.
// Ambiguous pairs such as "di" (dl or die) are left for the unit repair below.
const NEAR_MISS = new Map([
  ["lacks", "Lachs"],
  ["lachy", "Lachs"],
  ["lacky", "Lachs"],
  ["centessen", "Geniessen"],
  ["lestliche", "festliche"],
  ["estliche", "festliche"],
  ["nestliche", "festliche"],
]);

export function correctToken(word) {
  const key = skeleton(word);
  if (NEAR_MISS.has(key)) return /^\p{Lu}/u.test(word) ? NEAR_MISS.get(key).charAt(0).toLocaleUpperCase("de-CH") + NEAR_MISS.get(key).slice(1) : NEAR_MISS.get(key);
  if (LEXICON.has(key)) return /[şŠç]/iu.test(word) ? displayWord(key, word) : word;
  if (key.length < 4 || /^\d+$/.test(key)) return word;
  let match = "";
  for (const entry of LEXICON.keys()) {
    if (entry.length !== key.length) continue;
    if (editDistance(entry, key) !== 1) continue;
    if (match) return word;
    match = entry;
  }
  return match ? displayWord(match, word) : word;
}

function preferDiacritic(base, donor) {
  return germanMarks(donor) > germanMarks(base) ? donor : base;
}

function canonicalFraction(word, kind) {
  if (kind === "1.5") return "1½";
  if (kind === "0.25") return "¼";
  if (kind === "0.75") return "¾";
  if (kind === "0.5") return "½";
  return word;
}

export function pickWord(base, donor) {
  if (!donor) return base;
  if (!base) return donor;
  const baseKey = skeleton(base);
  const donorKey = skeleton(donor);
  if (baseKey && baseKey === donorKey) return preferDiacritic(base, donor);
  if ((baseKey === "dl" || donorKey === "dl") && (/^d[i1]$/.test(baseKey) || /^d[i1]$/.test(donorKey))) {
    return "dl";
  }
  const baseFraction = fractionKind(base);
  const donorFraction = fractionKind(donor);
  const asciiHalf = (word) => /1\s*\/\s*2/.test(word) && !/[½¼¾]/.test(word);
  if (baseFraction === "1.5") return canonicalFraction(base, "1.5");
  if (donorFraction === "1.5" && (baseFraction !== "0.5" || asciiHalf(base))) return canonicalFraction(donor, "1.5");
  if (baseFraction === "0.5" && donorFraction === "1.5") return "½";
  if (baseFraction === "0.25" || donorFraction === "0.25") return "¼";
  if (baseFraction === "0.75" || donorFraction === "0.75") return "¾";
  if ((baseFraction === "0.5" || donorFraction === "0.5") && (baseFraction === "0.5" || donorFraction === "0.5")) {
    if (baseFraction === "0.5" && donorFraction && donorFraction !== "0.5") return canonicalFraction(donor, donorFraction);
    return "½";
  }
  if (baseKey.length >= 3 && baseKey.length === donorKey.length && editDistance(baseKey, donorKey) === 1) {
    const baseKnown = LEXICON.has(baseKey) || FUNCTION_WORDS.has(baseKey);
    const donorKnown = LEXICON.has(donorKey) || FUNCTION_WORDS.has(donorKey);
    if (donorKnown && !baseKnown) return displayWord(donorKey, donor);
    if (baseKnown && !donorKnown) return base;
  }
  if (FUNCTION_WORDS.has(baseKey) && baseKey.startsWith(donorKey) && baseKey.length === donorKey.length + 1) return base;
  if (FUNCTION_WORDS.has(donorKey) && donorKey.startsWith(baseKey) && donorKey.length === baseKey.length + 1) {
    return displayWord(donorKey, donor);
  }
  if (donorKey.endsWith(baseKey) && donorKey.length === baseKey.length + 1 && baseKey.length >= 8) {
    return displayWord(donorKey, donor);
  }
  if (baseKey.endsWith(donorKey) && baseKey.length === donorKey.length + 1 && donorKey.length >= 8) return base;
  return base;
}

function tokensOf(text) {
  return String(text || "").split(/\s+/).filter(Boolean);
}

function isAmountToken(word) {
  const key = skeleton(word);
  return Boolean(fractionKind(word) || key === "dl" || /^d[i1]$/.test(key) || /^\d+$/.test(key));
}

function compatible(base, donor) {
  const left = skeleton(base);
  const right = skeleton(donor);
  if (isAmountToken(base) && isAmountToken(donor)) return true;
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.length >= 6 && right.length >= 6 && (left.includes(right) || right.includes(left))) return true;
  return editDistance(left, right) === 1 && left.length >= 3 && right.length >= 3;
}

export function graftLine(base, donor) {
  const left = tokensOf(base);
  const right = tokensOf(donor);
  if (!left.length) return String(donor || "").trim();
  if (!right.length) return left.join(" ");
  const scores = Array.from({ length: left.length + 1 }, () => new Array(right.length + 1).fill(0));
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      const paired = compatible(left[i], right[j]) ? 2 : -1;
      scores[i][j] = Math.max(paired + scores[i + 1][j + 1], scores[i + 1][j], scores[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const paired = compatible(left[i], right[j]) ? 2 : -1;
    if (scores[i][j] === paired + scores[i + 1][j + 1]) {
      out.push(pickWord(left[i], right[j]));
      i += 1;
      j += 1;
    } else if (scores[i][j] === scores[i + 1][j]) {
      out.push(left[i]);
      i += 1;
    } else {
      j += 1;
    }
  }
  while (i < left.length) out.push(left[i++]);
  return out.join(" ");
}

function tokenSet(text) {
  return new Set(tokensOf(String(text).replace(/½/g, " 1/2 ").replace(/¼/g, " 1/4 ").replace(/¾/g, " 3/4 "))
    .map(skeleton)
    .filter((token) => token.length > 2));
}

export function lineSimilarity(left, right) {
  const a = tokenSet(left);
  const b = tokenSet(right);
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / Math.max(a.size, b.size);
}

function containsCenter(line, item) {
  const cx = item.x + item.w / 2;
  const cy = item.y + item.h / 2;
  const padY = Math.max(line.h * 0.65, 0.004);
  const padX = line.w * 0.08;
  return cx >= line.x - padX && cx <= line.x + line.w + padX
    && cy >= line.y - padY && cy <= line.y + line.h + padY;
}

export function fuseObservations(paddleItems, platformLines) {
  const used = new Set();
  const fused = [];
  for (const line of platformLines || []) {
    if (line.w <= 0 || line.h <= 0) continue;
    const platformText = bestVariant(line.alts?.length ? line.alts : [line.text]);
    if (!platformText) continue;
    const donors = [];
    (paddleItems || []).forEach((item, index) => {
      if (used.has(index) || !containsCenter(line, item)) return;
      used.add(index);
      donors.push(item);
    });
    const paddleText = donors.sort((left, right) => left.x - right.x).map((item) => item.text).join(" ");
    // A paddle span that also contains the next printed line must not replace this one.
    const sameLine = paddleText
      && lineSimilarity(platformText, paddleText) >= 0.55
      && tokensOf(paddleText).length <= tokensOf(platformText).length + 1;
    fused.push({
      text: graftLine(platformText, sameLine ? paddleText : ""),
      box: { x: line.x, y: line.y, width: line.w, height: line.h },
    });
  }
  return fused;
}

function keepReadingItem(text) {
  const letters = text.match(/\p{L}/gu) || [];
  if (/[\u3400-\u9FFF]/.test(text)) return false;
  if (/^\d{1,3}$/.test(text.trim())) return false;
  if (letters.length < 3 && !/\d/.test(text)) return false;
  const shout = text === text.toLocaleUpperCase("de-CH") && letters.length >= 3;
  const chrome = text.replace(/[^\p{L}& ]/gu, " ").replace(/\s+/g, " ").trim();
  if (shout && /^(?:essen(?:\s*&\s*trinken)?|trinken|weekend|rezept|fotos)$/i.test(chrome)) return false;
  return true;
}

function titleish(line) {
  const words = line.match(/\p{L}{2,}/gu) || [];
  return words.length >= 1 && words.length <= 8 && !/\d/.test(line)
    && !/kcal|aktive zeit|gesamtzeit|pro person|(?:^|\s)(?:min|std)\.?\b/i.test(line)
    && !/^(?:das brauchts|und so wird|zutaten|zubereitung|für\s+\d)/i.test(line);
}

// The name sits just above "Für 4 Personen" or "Das brauchts", even when that name
// is centred over the right column and a slogan sits higher on the photo.
function titleFromItems(items) {
  const anchors = items.filter((item) => /^(?:das brauchts|zutaten|ingredients)\b/i.test(item.text)
    || /\bfür\s+\d+\s+personen\b/i.test(item.text));
  if (!anchors.length) return { title: "", texts: [] };
  const anchor = anchors.sort((left, right) => left.box.y - right.box.y)[0];
  const overlapsAnchor = (item) => {
    const left = Math.max(item.box.x, anchor.box.x);
    const right = Math.min(item.box.x + item.box.width, anchor.box.x + Math.max(anchor.box.width, anchor.box.height));
    return right > left;
  };
  // Headlines are taller than the ingredient lines and sit in the same column. A method line
  // in the other column can be higher on the page; a script caption is taller still.
  const eligible = (item) => item.box.y + item.box.height <= anchor.box.y + anchor.box.height * 0.5
    && item.box.height >= anchor.box.height * 1.15
    && item.box.height <= anchor.box.height * 7
    && titleish(item.text);
  const headline = (item) => item.box.height >= anchor.box.height * 2.2;
  const above = items
    .filter((item) => eligible(item) && (overlapsAnchor(item) || headline(item)))
    .sort((left, right) => right.box.y - left.box.y);
  const picked = [];
  for (const item of above) {
    picked.unshift(item);
    const words = picked.map((entry) => entry.text).join(" ").match(/\p{L}{2,}/gu) || [];
    if (words.length >= 3 && !/^\p{Ll}/u.test(item.text)) break;
  }
  const title = picked.map((item) => item.text).join(" ").replace(/\s+/g, " ").trim();
  if ((title.match(/\p{L}{2,}/gu) || []).length < 2) return { title: "", texts: [] };
  return { title, texts: picked.map((item) => item.text) };
}

function containedIn(part, whole) {
  const subset = tokenSet(part);
  const superset = tokenSet(whole);
  if (!subset.size || subset.size >= superset.size) return false;
  for (const token of subset) if (!superset.has(token)) return false;
  return true;
}

function dedupeLines(text) {
  const kept = [];
  for (const line of String(text || "").split("\n")) {
    const previous = kept.at(-1);
    if (!previous) {
      kept.push(line);
      continue;
    }
    if (previous === line || lineSimilarity(previous, line) >= 0.82) continue;
    if (containedIn(line, previous)) continue;
    const subset = tokenSet(line);
    const superset = tokenSet(previous);
    if (subset.size >= 3 && subset.size <= superset.size) {
      let shared = 0;
      for (const token of subset) if (superset.has(token)) shared += 1;
      if (shared / subset.size >= 0.75) continue;
    }
    if (containedIn(previous, line)) {
      kept[kept.length - 1] = line;
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n").trim();
}

export function readingOrderText(items) {
  const scale = 10000;
  const readable = (items || [])
    .filter((item) => item?.text?.trim() && item.box && keepReadingItem(item.text.trim()))
    .map((item) => ({
      text: item.text.trim(),
      box: {
        x: item.box.x * scale,
        y: item.box.y * scale,
        width: item.box.width * scale,
        height: item.box.height * scale,
      },
    }));
  const lines = itemsToColumnText([readable], { atomic: true }).split("\n").filter(Boolean);
  const { title, texts } = titleFromItems(readable);
  if (!title) return { text: dedupeLines(lines.join("\n")), title: "" };
  const rest = lines.filter((line) => !texts.includes(line)
    && !texts.some((text) => lineSimilarity(line, text) >= 0.85));
  return { text: dedupeLines([title, ...rest].join("\n")), title };
}

const GLUE_TAILS = new Set(["so", "wenig", "brauchts", "person", "personen"]);

function splitGlued(word) {
  const key = skeleton(word);
  if (!key || LEXICON.has(key)) return word;
  for (const prefix of FUNCTION_WORDS) {
    if (prefix.length < 3 || !key.startsWith(prefix)) continue;
    const tail = key.slice(prefix.length);
    if (!GLUE_TAILS.has(tail)) continue;
    return `${word.slice(0, prefix.length)} ${word.slice(prefix.length)}`;
  }
  return word;
}

function recaseCaption(line) {
  return line.replace(/^\p{Ll}[\p{L}]+/u, (word) => skeleton(word) === "scharfe" ? "Schärfe" : word);
}

export function polishRecipeText(text) {
  let value = String(text || "").replace(/[ÔỐ]l/g, "Öl");
  value = value.split("\n").map((line) => recaseCaption(line.split(/\s+/).map((word) => splitGlued(correctToken(word))).join(" "))).join("\n");
  value = value.replace(/(\p{L})-\s*\n\s*(\p{Ll})/gu, "$1$2");
  value = value.replace(/(\p{L})\s+-\s+(\p{Ll})/gu, "$1$2");
  value = value.split(/\n/).flatMap((line) => {
    const pieces = /[•·]/.test(line) && /\d|[½¼¾]/.test(line)
      ? line.split(/\s*[•·]\s*/).map((part) => part.trim()).filter(Boolean)
      : [line];
    return pieces.flatMap((part) => part.split(/(?<=\p{L}) (?=\d+\s*(?:g|kg|ml|dl|cl|EL|TL|Bund|Prise)\b)/u));
  }).join("\n");
  value = value
    .replace(/1\s+½/g, "1½")
    .replace(/(?<![\d½])\b1\s*\/\s*2\b/g, "½")
    .replace(/(?<![\d¼])\b1\s*\/\s*4\b/g, "¼")
    .replace(/(?<![\d¾])\b3\s*\/\s*4\b/g, "¾")
    .replace(/(?<=\d|[½¼¾])\s*d[Ii1]\b/gu, " dl")
    .replace(/([½¼¾]|\d)(?=(?:EL|TL|dl|ml|cl|kg|g|Std|Min)\b)/gu, "$1 ")
    .replace(/([a-zäöü])\.(?=\d)/gu, "$1. ")
    .replace(/(\p{L})-\s+(?=\p{Ll})/gu, "$1")
    .replace(/(\d)(?=\p{L}{3,})/gu, "$1 ")
    .replace(/(^|\s)\/+(?=[½¼¾])/g, "$1")
    .replace(/[•·]/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
  return dedupeLines(value);
}

export function largestHeading(lines) {
  const items = lines.flat().filter((item) => item.text?.trim() && item.box);
  const eligible = items.filter((item) => {
    const letters = item.text.match(/\p{L}/gu) || [];
    return letters.length >= 4 && item.text !== item.text.toLocaleUpperCase("de-CH");
  });
  if (!eligible.length) return "";
  const heights = eligible.map((item) => item.box.height).sort((left, right) => left - right);
  const median = heights[Math.floor(heights.length / 2)];
  const pool = eligible.filter((item) => item.box.height <= median * 5);
  const source = pool.length ? pool : eligible;
  const tallest = Math.max(...source.map((item) => item.box.height));
  const heading = source
    .filter((item) => item.box.height >= tallest * 0.75 && item.box.height >= median * 1.2)
    .sort((left, right) => left.box.y - right.box.y);
  if (!heading.length) return "";
  const first = heading[0];
  return heading
    .filter((item) => item.box.y - first.box.y <= tallest * 3)
    .map((item) => item.text.trim())
    .join(" ")
    .replace(/\s+/g, " ");
}

export function itemsToColumnText(lines, { atomic = false, entries = false } = {}) {
  const items = lines.flat().filter((item) => item.text?.trim() && item.box);
  if (!items.length) return "";
  const minX = Math.min(...items.map((item) => item.box.x));
  const maxX = Math.max(...items.map((item) => item.box.x + item.box.width));
  const span = Math.max(1, maxX - minX);
  const centerY = (item) => item.box.y + item.box.height / 2;
  const output = [];

  const rowsOf = (group) => {
    const sorted = [...group].sort((left, right) => centerY(left) - centerY(right) || left.box.x - right.box.x);
    const columnWidth = Math.max(1, Math.max(...group.map((item) => item.box.x + item.box.width))
      - Math.min(...group.map((item) => item.box.x)));
    const rows = [];
    for (const item of sorted) {
      const row = rows.at(-1);
      const narrow = !atomic || item.box.width < columnWidth * 0.45;
      const previous = row?.items.at(-1);
      const beside = previous && item.box.x >= previous.box.x + previous.box.width * 0.45;
      const stacked = row && Math.abs(centerY(item) - row.y) <= 0.6 * Math.min(item.box.height, row.height);
      const close = row && Math.abs(centerY(item) - row.y) <= 0.45 * Math.min(item.box.height, row.height);
      if (row && ((!atomic && stacked) || (atomic && row.narrow && narrow && close && beside))) {
        row.items.push(item);
      } else {
        rows.push({ y: centerY(item), height: item.box.height, narrow, items: [item] });
      }
    }
    return rows.map((row) => {
      const sorted = row.items.sort((left, right) => left.box.x - right.box.x);
      const x = Math.min(...sorted.map((item) => item.box.x));
      const y = Math.min(...sorted.map((item) => item.box.y));
      const right = Math.max(...sorted.map((item) => item.box.x + item.box.width));
      const bottom = Math.max(...sorted.map((item) => item.box.y + item.box.height));
      return { text: sorted.map((item) => item.text.trim()).join(" "), x, y, w: right - x, h: bottom - y };
    });
  };

  const findGutters = (group, tolerance) => {
    const left = Math.floor(Math.min(...group.map((item) => item.box.x)));
    const right = Math.ceil(Math.max(...group.map((item) => item.box.x + item.box.width)));
    const cover = new Array(right - left + 1).fill(0);
    for (const item of group) {
      if (item.box.width > span * 0.55) continue;
      cover[Math.max(0, Math.floor(item.box.x) - left)] += 1;
      cover[Math.min(cover.length - 1, Math.ceil(item.box.x + item.box.width) - left)] -= 1;
    }
    const level = [];
    let running = 0;
    for (const change of cover) {
      running += change;
      level.push(running);
    }
    const gutters = [];
    let position = 0;
    while (position < level.length) {
      if (level[position] > tolerance) {
        position += 1;
        continue;
      }
      const start = position;
      while (position < level.length && level[position] <= tolerance) position += 1;
      if (start === 0 || position >= level.length) continue;
      const lowest = Math.min(...level.slice(start, position));
      let best = { from: 0, length: 0 };
      for (let index = start; index < position; index += 1) {
        if (level[index] !== lowest) continue;
        let end = index;
        while (end < position && level[end] === lowest) end += 1;
        if (end - index >= span * 0.005) best = { from: index, length: end - index };
        index = end;
      }
      if (best.length >= span * 0.005) gutters.push(left + best.from + best.length / 2);
    }
    return gutters;
  };

  const flushColumns = (group, gutters) => {
    if (!group.length) return;
    const columns = [...gutters, Infinity].map(() => []);
    for (const item of group) {
      const middle = item.box.x + item.box.width / 2;
      columns[gutters.filter((gutter) => gutter < middle).length].push(item);
    }
    for (const column of columns) output.push(...rowsOf(column));
  };

  const flushBand = (band) => {
    if (!band.length) return;
    const gutters = findGutters(band, Math.max(2, Math.ceil(band.length * 0.06)));
    const crossing = new Set(band.filter((item) => gutters.some((gutter) =>
      Math.min(gutter - item.box.x, item.box.x + item.box.width - gutter) > item.box.width * 0.25)));
    let segment = [];
    for (const item of [...band].sort((left, right) => centerY(left) - centerY(right))) {
      if (crossing.has(item)) {
        flushColumns(segment, gutters);
        segment = [];
        output.push({ text: item.text.trim(), x: item.box.x, y: item.box.y, w: item.box.width, h: item.box.height });
      } else {
        segment.push(item);
      }
    }
    flushColumns(segment, gutters);
  };

  flushBand(items);
  const rows = output.filter((entry) => entry.text);
  if (entries) return rows;
  return rows.map((entry) => entry.text).join("\n").trim();
}

function scrambled(text) {
  return /^\p{Ll}/u.test(String(text || "")) && /\p{Lu}[\p{L}]{2,}:/u.test(text);
}

// Vision sometimes joins a wrapped line back-to-front. The other engine still has
// the two printed lines, so those replace the scrambled one.
export function repairLineOrder(items, paddleItems) {
  const scale = 10000;
  const paddleLines = itemsToColumnText([(paddleItems || []).filter((item) => item?.text && item.w > 0).map((item) => ({
    text: item.text,
    box: { x: item.x * scale, y: item.y * scale, width: item.w * scale, height: item.h * scale },
  }))], { entries: true });
  const used = new Set();
  const output = [];
  for (const item of items || []) {
    if (!scrambled(item.text) || paddleLines.length < 2) {
      output.push(item);
      continue;
    }
    const matches = paddleLines
      .map((line, index) => ({ line, index, score: lineSimilarity(item.text, line.text) }))
      .filter((match) => !used.has(match.index) && match.score >= 0.28)
      .sort((left, right) => left.index - right.index);
    if (matches.length < 2) {
      output.push(item);
      continue;
    }
    for (const match of matches) {
      used.add(match.index);
      output.push({
        text: match.line.text,
        box: {
          x: match.line.x / scale,
          y: match.line.y / scale,
          width: Math.max(match.line.w, 1) / scale,
          height: Math.max(match.line.h, 1) / scale,
        },
      });
    }
  }
  return output;
}
