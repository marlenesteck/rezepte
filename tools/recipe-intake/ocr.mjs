import { spawn } from "node:child_process";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { platform } from "node:os";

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

async function runPaddleOcr(imagePath) {
  const service = await getPaddleService();
  const image = await readFile(resolve(imagePath));
  const bytes = image.buffer.slice(image.byteOffset, image.byteOffset + image.byteLength);
  const result = await service.recognizeDocument(bytes);
  const blocks = result.blocks.filter((block) => block.type !== "figure");
  const text = blocks.flatMap((block) =>
    block.lines?.length
      ? block.lines.map((line) => line.map((item) => item.text).join(" "))
      : [block.text || ""],
  ).join("\n").trim();
  if (!text) throw new Error("PaddleOCR returned no text.");
  const title = (blocks.find((block) => block.type === "heading")?.text || "")
    .replace(/\s*\n\s*/g, " ");
  return { text, title };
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

/**
 * OCR a recipe photo. Prefers PaddleOCR, then Windows.Media.Ocr on Windows, then Tesseract.
 * Returns { text, engine }.
 */
export async function runOcrWithEngine(imagePath, options = {}) {
  const prepared = await ensureRasterImage(imagePath);
  const errors = [];
  try {
    const engines = [
      ["paddle", () => runPaddleOcr(prepared.path)],
      ["windows", () => runWindowsOcr(prepared.path)],
      ["tesseract", () => runTesseractOcr(prepared.path, options)],
    ];
    for (const [engine, run] of engines) {
      if (engine === "windows" && platform() !== "win32") continue;
      if (engine === "tesseract" && options.allowTesseract === false) continue;
      try {
        const result = await run();
        return typeof result === "string" ? { text: result, engine } : { ...result, engine };
      } catch (error) {
        errors.push(`${engine}: ${error.message}`);
        console.warn(`OCR ${engine} fehlgeschlagen: ${error.message}`);
      }
    }
    throw new Error(`OCR fehlgeschlagen. ${errors.join(" | ")}`);
  } finally {
    await cleanupTemporary(prepared.temporary);
  }
}

/** Compatibility wrapper used by batch and review server. */
export async function runOcr(imagePath, options = {}) {
  const { text } = await runOcrWithEngine(imagePath, options);
  return text;
}
