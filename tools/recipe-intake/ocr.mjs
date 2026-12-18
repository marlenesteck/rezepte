import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, unlink } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { platform, tmpdir } from "node:os";
import { renderUprightJpegs } from "./image-prep.mjs";

const windowsOcrScript = fileURLToPath(new URL("./Windows-Ocr.ps1", import.meta.url));
const heicExtensions = new Set([".heic", ".heif"]);

let paddleServicePromise = null;

function spawnCapture(command, args, { env } = {}) {
  return new Promise((resolveProcess, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      shell: false,
      env: env ? { ...process.env, ...env } : process.env,
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.once("error", (error) => reject(error));
    child.once("close", (code) => {
      resolveProcess({
        code,
        stdout: Buffer.concat(stdout).toString("utf8").trim(),
        stderr: Buffer.concat(stderr).toString("utf8").trim(),
      });
    });
  });
}

async function ensureRasterImage(imagePath) {
  const absolute = resolve(imagePath);
  const extension = extname(absolute).toLowerCase();
  if (!heicExtensions.has(extension)) {
    return { path: absolute, temporary: null };
  }
  const convert = (await import("heic-convert")).default;
  const inputBuffer = await readFile(absolute);
  const outputBuffer = await convert({ buffer: inputBuffer, format: "JPEG", quality: 0.92 });
  const temporary = join(dirname(absolute), `${basename(absolute, extension)}.ocr-${process.pid}.jpg`);
  await writeFile(temporary, Buffer.from(outputBuffer));
  return { path: temporary, temporary };
}

async function cleanupTemporary(temporary) {
  if (!temporary) return;
  try {
    await unlink(temporary);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function getPaddleService() {
  if (!paddleServicePromise) {
    paddleServicePromise = (async () => {
      const { PaddleOcrService, V6_SMALL_MODEL } = await import("ppu-paddle-ocr");
      const service = new PaddleOcrService({
        model: V6_SMALL_MODEL,
        document: { enabled: true, tables: false, formulas: false, textlineOrientation: false },
        debugging: { debug: false, verbose: false },
      });
      await service.initialize();
      return service;
    })();
  }
  return paddleServicePromise;
}

// The recipe title is the largest mixed-case type; shouty labels like WEEKEND or page numbers are ignored.
function largestHeading(lines) {
  const items = lines.flat().filter((item) => item.text?.trim() && item.box);
  const eligible = items.filter((item) => {
    const letters = item.text.match(/\p{L}/gu) || [];
    return letters.length >= 4 && item.text !== item.text.toUpperCase();
  });
  if (!eligible.length) return "";
  const tallest = Math.max(...eligible.map((item) => item.box.height));
  const heading = eligible
    .filter((item) => item.box.height >= tallest * 0.75)
    .sort((a, b) => a.box.y - b.box.y);
  const first = heading[0];
  const connected = heading.filter((item) => item.box.y - first.box.y <= tallest * 3);
  return connected.map((item) => item.text.trim()).join(" ").replace(/\s+/g, " ");
}

function itemsToColumnText(lines) {
  const items = lines.flat().filter((item) => item.text?.trim() && item.box);
  if (!items.length) return "";
  const minX = Math.min(...items.map((item) => item.box.x));
  const maxX = Math.max(...items.map((item) => item.box.x + item.box.width));
  const span = Math.max(1, maxX - minX);
  const centerY = (item) => item.box.y + item.box.height / 2;
  const sorted = [...items].sort((a, b) => centerY(a) - centerY(b));
  const output = [];

  const rowsOf = (group) => {
    const rows = [];
    for (const item of [...group].sort((a, b) => centerY(a) - centerY(b))) {
      const row = rows.at(-1);
      if (row && Math.abs(centerY(item) - row.y) <= 0.6 * Math.min(item.box.height, row.height)) {
        row.items.push(item);
      } else {
        rows.push({ y: centerY(item), height: item.box.height, items: [item] });
      }
    }
    return rows.map((row) => row.items.sort((a, b) => a.box.x - b.box.x).map((item) => item.text.trim()).join(" "));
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
    // Within each sparse stretch the gutter is the emptiest, widest part (where the other column's text ends).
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
    // Headings may sit across the gutter, so a few crossing items are tolerated and act as separators.
    const gutters = findGutters(band, Math.max(2, Math.ceil(band.length * 0.06)));
    const crossing = new Set(band.filter((item) => gutters.some((gutter) =>
      Math.min(gutter - item.box.x, item.box.x + item.box.width - gutter) > item.box.width * 0.25)));
    let segment = [];
    for (const item of [...band].sort((a, b) => centerY(a) - centerY(b))) {
      if (crossing.has(item)) {
        flushColumns(segment, gutters);
        segment = [];
        output.push(item.text.trim());
      } else {
        segment.push(item);
      }
    }
    flushColumns(segment, gutters);
  };

  flushBand(items);
  return output.join("\n").trim();
}

async function runPaddleOcr(imagePath) {
  const service = await getPaddleService();
  const image = await readFile(resolve(imagePath));
  const bytes = image.buffer.slice(image.byteOffset, image.byteOffset + image.byteLength);
  const candidates = [];
  try {
    const result = await service.recognizeDocument(bytes);
    const blocks = result.blocks.filter((block) => block.type !== "figure");
    const text = blocks.flatMap((block) =>
      block.lines?.length
        ? block.lines.map((line) => line.map((item) => item.text).join(" "))
        : [block.text || ""],
    ).join("\n").trim();
    const title = (blocks.find((block) => block.type === "heading")?.text || "")
      .replace(/\s*\n\s*/g, " ");
    if (text) candidates.push({ text, title });
  } catch (error) {
    console.warn(`PaddleOCR-Dokumentmodus fehlgeschlagen: ${error.message}`);
  }
  // Document layout detection can fail on cluttered photos; plain recognition with column ordering is the fallback.
  const plain = await service.recognize(bytes);
  const columnText = itemsToColumnText(plain.lines || []);
  if (columnText) candidates.push({ text: columnText, title: largestHeading(plain.lines || []) });
  if (!candidates.length) throw new Error("PaddleOCR returned no text.");
  return candidates.sort((a, b) => scoreRecipeText(b.text) - scoreRecipeText(a.text))[0];
}

async function runWindowsOcr(imagePath) {
  if (platform() !== "win32") {
    throw new Error("Windows OCR is only available on Windows.");
  }
  const powershell = process.env.SystemRoot
    ? join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : "powershell.exe";
  const result = await spawnCapture(powershell, [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    windowsOcrScript,
    "-ImagePath",
    resolve(imagePath),
  ]);
  if (result.code !== 0) {
    throw new Error(`Windows OCR failed (${result.code}): ${result.stderr || result.stdout}`);
  }
  if (!result.stdout) throw new Error("Windows OCR returned no text.");
  return result.stdout;
}

async function runTesseractOcr(imagePath, { command = "tesseract", language = "deu+eng" } = {}) {
  const env = { ...process.env };
  // An empty custom TESSDATA_PREFIX breaks language loading; prefer the installer default.
  if (env.TESSDATA_PREFIX) {
    const { access } = await import("node:fs/promises");
    const { constants } = await import("node:fs");
    try {
      await access(env.TESSDATA_PREFIX, constants.R_OK);
    } catch {
      delete env.TESSDATA_PREFIX;
    }
  }
  const result = await spawnCapture(command, [resolve(imagePath), "stdout", "-l", language, "--psm", "6"], { env });
  if (result.code !== 0) {
    throw new Error(`Tesseract failed (${result.code}): ${result.stderr || result.stdout}`);
  }
  if (/failed loading language|error opening data file/i.test(result.stderr)) {
    throw new Error(`Tesseract language data is missing: ${result.stderr}`);
  }
  if (!result.stdout) throw new Error("Tesseract returned no text.");
  return result.stdout;
}

const recipeWords = /\b(?:g|kg|ml|dl|l|el|tl|prise|salz|pfeffer|zucker|mehl|butter|öl|oel|wasser|milch|eier?|zwiebeln?|knoblauch|minuten|min|std|ofen|backen|rühren|ruehren|zutaten|zubereitung|portionen|personen|cups?|tbsp|tsp|oven|minutes|salt|sugar|flour)\b/gi;

export function scoreRecipeText(text) {
  const words = String(text || "").match(/[\p{L}]{3,}/gu) || [];
  const vocabulary = String(text || "").match(recipeWords)?.length || 0;
  return vocabulary * 5 + Math.min(words.length, 300) / 10;
}

async function recognizeBest(prepared, options) {
  const errors = [];
  const engines = [
    ["paddle", (path) => runPaddleOcr(path)],
    ["windows", (path) => runWindowsOcr(path)],
    ["tesseract", (path) => runTesseractOcr(path, options)],
  ];
  const attempt = async (path) => {
    for (const [engine, run] of engines) {
      if (engine === "windows" && platform() !== "win32") continue;
      if (engine === "tesseract" && options.allowTesseract === false) continue;
      try {
        const result = await run(path);
        return typeof result === "string" ? { text: result, engine } : { ...result, engine };
      } catch (error) {
        errors.push(`${engine}: ${error.message}`);
        console.warn(`OCR ${engine} fehlgeschlagen: ${error.message}`);
      }
    }
    return null;
  };

  const directory = await mkdtemp(join(tmpdir(), "recipe-ocr-"));
  try {
    let best = null;
    let bestScore = -1;
    // EXIF-aware upright copy first; other rotations only when the text does not look like a recipe.
    for (const angles of [[0], [90, 180, 270]]) {
      let buffers;
      try {
        buffers = await renderUprightJpegs(prepared.path, angles);
      } catch (error) {
        errors.push(`bild: ${error.message}`);
        console.warn(`Bild konnte nicht gedreht werden: ${error.message}`);
        break;
      }
      for (const [index, buffer] of buffers.entries()) {
        const path = join(directory, `rotation-${angles[index]}.jpg`);
        await writeFile(path, buffer);
        const result = await attempt(path);
        if (!result) continue;
        const score = scoreRecipeText(result.text);
        if (score > bestScore) {
          best = result;
          bestScore = score;
        }
      }
      if (bestScore >= 25) return best;
      if (angles[0] === 0 && best) console.log("Text wirkt unklar; Foto wird gedreht erneut gelesen.");
    }
    if (best && bestScore >= 8) return best;
    if (!best) {
      // Image preparation failed; fall back to the unmodified photo.
      const fallback = await attempt(prepared.path);
      if (fallback) return fallback;
    }
    throw new Error(`OCR fehlgeschlagen oder Foto nicht lesbar. ${errors.join(" | ")}`.trim());
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * OCR a recipe photo. Applies EXIF orientation, tries rotations when needed, and prefers
 * PaddleOCR, then Windows.Media.Ocr on Windows, then Tesseract. Returns { text, engine }.
 */
export async function runOcrWithEngine(imagePath, options = {}) {
  const prepared = await ensureRasterImage(imagePath);
  try {
    return await recognizeBest(prepared, options);
  } finally {
    await cleanupTemporary(prepared.temporary);
  }
}

/** Compatibility wrapper used by batch and review server. */
export async function runOcr(imagePath, options = {}) {
  const { text } = await runOcrWithEngine(imagePath, options);
  return text;
}
