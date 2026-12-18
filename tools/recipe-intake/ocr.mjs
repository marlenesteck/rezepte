import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, writeFile, unlink } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, platform, tmpdir } from "node:os";
import { renderUprightJpegs } from "./image-prep.mjs";
import { readRecipeWithGemini, recipeToText } from "./gemini.mjs";
import {
  fuseObservations,
  itemsToColumnText,
  repairLineOrder,
  largestHeading,
  polishRecipeText,
  readingOrderText,
} from "./ocr-fuse.mjs";

const windowsOcrScript = fileURLToPath(new URL("./Windows-Ocr.ps1", import.meta.url));
const macVisionSource = fileURLToPath(new URL("./Mac-Vision-Ocr.swift", import.meta.url));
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

function imageSize(buffer) {
  if (buffer.length >= 24 && buffer[0] === 0x89 && buffer[1] === 0x50) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  let offset = 2;
  while (offset + 8 < buffer.length) {
    if (buffer[offset] !== 0xff) break;
    const marker = buffer[offset + 1];
    if (marker === 0xd8 || marker === 0xd9) {
      offset += 2;
      continue;
    }
    const length = buffer.readUInt16BE(offset + 2);
    if (marker >= 0xc0 && marker <= 0xc3) {
      return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  throw new Error("Bildgrösse ist nicht lesbar.");
}

function paddleItems(lines, size) {
  return lines.flat().filter((item) => item.text?.trim() && item.box).map((item) => ({
    text: item.text.trim(),
    x: item.box.x / size.width,
    y: item.box.y / size.height,
    w: item.box.width / size.width,
    h: item.box.height / size.height,
  }));
}

async function runPaddleOcr(imagePath) {
  const service = await getPaddleService();
  const image = await readFile(resolve(imagePath));
  const bytes = image.buffer.slice(image.byteOffset, image.byteOffset + image.byteLength);
  const [platform, plain] = await Promise.all([
    readPlatformLines(imagePath),
    service.recognize(bytes).catch((error) => ({ error })),
  ]);
  if (platform?.lines.length) {
    const paddle = plain.error ? [] : paddleItems(plain.lines || [], imageSize(image));
    const ordered = readingOrderText(repairLineOrder(fuseObservations(paddle, platform.lines), paddle));
    const text = polishRecipeText(ordered.text);
    if (text) return { text, title: ordered.title, assist: platform.assist };
  }
  if (plain.error) throw plain.error;
  const candidates = [];
  try {
    const result = await service.recognizeDocument(bytes);
    const blocks = result.blocks.filter((block) => block.type !== "figure");
    const text = polishRecipeText(blocks.flatMap((block) =>
      block.lines?.length
        ? block.lines.map((line) => line.map((item) => item.text).join(" "))
        : [block.text || ""],
    ).join("\n"));
    const title = (blocks.find((block) => block.type === "heading")?.text || "")
      .replace(/\s*\n\s*/g, " ");
    if (text) candidates.push({ text, title });
  } catch (error) {
    console.warn(`PaddleOCR-Dokumentmodus fehlgeschlagen: ${error.message}`);
  }
  const columnText = polishRecipeText(itemsToColumnText(plain.lines || []));
  if (columnText) candidates.push({ text: columnText, title: largestHeading(plain.lines || []) });
  if (!candidates.length) throw new Error("PaddleOCR returned no text.");
  return candidates.sort((left, right) => scoreRecipeText(right.text) - scoreRecipeText(left.text))[0];
}


function altReadings(row) {
  const readings = Array.isArray(row.alts) ? row.alts : row.alts ? [row.alts] : [];
  const texts = readings.map((reading) => String(reading || "").replace(/\s+/g, " ").trim()).filter(Boolean);
  return texts.length ? texts : [String(row.text)];
}

function platformLines(payload) {
  const rows = Array.isArray(payload) ? payload : [payload];
  return rows.filter((row) => row && String(row.text || "").trim()).map((row) => ({
    text: String(row.text),
    alts: altReadings(row),
    x: Number(row.x) || 0,
    y: Number(row.y) || 0,
    w: Number(row.w) || 0,
    h: Number(row.h) || 0,
  })).filter((row) => row.w > 0 && row.h > 0);
}

async function macVisionBinary() {
  const source = await readFile(macVisionSource);
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 16);
  const directory = join(homedir(), ".cache", "rezepte");
  const binary = join(directory, `vision-ocr-${hash}`);
  try {
    await access(binary);
    return binary;
  } catch {
    await mkdir(directory, { recursive: true });
    const compiled = await spawnCapture("swiftc", ["-O", "-o", binary, macVisionSource]);
    if (compiled.code !== 0) {
      throw new Error(compiled.stderr || compiled.stdout || "swiftc failed");
    }
    return binary;
  }
}

async function readPlatformLines(imagePath) {
  try {
    if (platform() === "darwin") {
      const binary = await macVisionBinary();
      const result = await spawnCapture(binary, [resolve(imagePath)]);
      if (result.code !== 0 || !result.stdout) {
        throw new Error(result.stderr || "Apple Vision returned no text.");
      }
      return { assist: "vision", lines: platformLines(JSON.parse(result.stdout)) };
    }
    if (platform() === "win32") {
      const powershell = process.env.SystemRoot
        ? join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
        : "powershell.exe";
      const result = await spawnCapture(powershell, [
        "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", windowsOcrScript,
        "-ImagePath", resolve(imagePath), "-Format", "Json",
      ]);
      if (result.code !== 0 || !result.stdout) {
        throw new Error(result.stderr || result.stdout || "Windows OCR returned no text.");
      }
      return { assist: "windows", lines: platformLines(JSON.parse(result.stdout)) };
    }
  } catch (error) {
    console.warn(`Geräte-OCR übersprungen: ${error.message}`);
  }
  return null;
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
  const fractions = (String(text || "").match(/[½¼¾]|1½/g) || []).length;
  const broken = (String(text || "").match(/\bd[Ii1]\b|1\/\s*(?:EL|TL)/g) || []).length;
  return vocabulary * 5 + Math.min(words.length, 300) / 10 + fractions * 2 - broken * 3;
}

function formatElapsed(milliseconds) {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function attachReaderClock(options) {
  let label = "";
  let startedAt = 0;
  let active = false;
  const timer = setInterval(() => {
    if (!active || !label) return;
    options.onReader?.({ phase: "try", model: `${label} · ${formatElapsed(Date.now() - startedAt)}` });
  }, options.clockMs ?? 5000);
  timer.unref?.();
  return {
    report(event) {
      if (event?.phase === "try" && event.model) {
        const bare = String(event.model).replace(/ · \d+:\d{2}$/, "");
        if (bare !== label) {
          label = bare;
          startedAt = Date.now();
        }
        active = true;
      } else if (event && event.phase !== "try") {
        active = false;
      }
      options.onReader?.(event);
    },
    stop() {
      active = false;
      clearInterval(timer);
    },
  };
}

function reportReader(report, event) {
  report?.(event);
}

function geminiReason(error) {
  if (error.status === 429) return "Kontingent aufgebraucht";
  if (error.status >= 500) return "überlastet";
  if (error.status === 401 || error.status === 403) return "Schlüssel abgelehnt";
  return "";
}

async function recognizeBest(prepared, options, report) {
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
        reportReader(report, { phase: "try", model: engine });
        const result = await run(path);
        const merged = typeof result === "string" ? { text: result } : result;
        const assist = merged.assist ? `+${merged.assist}` : "";
        reportReader(report, { phase: "try", model: `${engine}${assist}` });
        return { ...merged, engine: `${engine}${assist}` };
      } catch (error) {
        errors.push(`${engine}: ${error.message}`);
        reportReader(report, { phase: "settle" });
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
        reportReader(report, { phase: "settle" });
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
      if (angles[0] === 0 && best) {
        reportReader(report, { phase: "settle" });
        console.log("Text wirkt unklar; Foto wird gedreht erneut gelesen.");
      }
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
 * Reads a recipe photo. With a Gemini API key (free tier) the photo is read by Gemini; if that is
 * missing or fails, the local readers take over: the photo is turned upright, tried in other
 * rotations when needed, and read with PaddleOCR plus the on-device reader (Apple Vision on Mac,
 * Windows OCR on Windows). Tesseract remains the last resort.
 * Returns { text, engine, title, recipe? } where `recipe` is set only for Gemini readings.
 */
export async function runOcrWithEngine(imagePath, options = {}) {
  const prepared = await ensureRasterImage(imagePath);
  const clock = attachReaderClock(options);
  try {
    const apiKey = options.geminiApiKey ?? process.env.REZEPTE_GEMINI_API_KEY ?? "";
    if (apiKey) {
      try {
        reportReader(clock.report, { phase: "try", model: "gemini" });
        const [upright] = await renderUprightJpegs(prepared.path, [0], { maxEdge: 3072 });
        const { recipe, model } = await readRecipeWithGemini(upright, {
          apiKey,
          models: options.geminiModels || (process.env.REZEPTE_GEMINI_MODEL ? process.env.REZEPTE_GEMINI_MODEL.split(",") : undefined),
          fetchImpl: options.fetchImpl,
          retryDelaysMs: options.retryDelaysMs,
          onModel: (name) => reportReader(clock.report, { phase: "try", model: name }),
        });
        if (recipe.unsicher.length) {
          reportReader(clock.report, { phase: "settle" });
          console.warn(`Bitte im PDF prüfen: ${recipe.unsicher.join("; ")}`);
        }
        return { text: recipeToText(recipe), title: recipe.title, engine: `gemini (${model})`, recipe };
      } catch (error) {
        const reason = geminiReason(error);
        reportReader(clock.report, { phase: "fallback", model: "lokal", reason });
        if (!reason) console.warn(`Gemini nicht verfügbar (${error.message}). Es wird die lokale Texterkennung verwendet.`);
      }
    } else {
      reportReader(clock.report, { phase: "try", model: "lokal" });
    }
    return await recognizeBest(prepared, options, clock.report);
  } finally {
    clock.stop();
    await cleanupTemporary(prepared.temporary);
  }
}

/** Compatibility wrapper used by batch and review server. */
export async function runOcr(imagePath, options = {}) {
  const { text } = await runOcrWithEngine(imagePath, options);
  return text;
}
