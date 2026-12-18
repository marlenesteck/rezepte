import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { IMAGE_TYPES, supportedImageType } from "./recipe.mjs";

test("HEIC and HEIF are accepted as supported intake photos", () => {
  assert.equal(supportedImageType("phone.HEIC"), "image/heic");
  assert.equal(supportedImageType("scan.heif"), "image/heif");
  assert.equal(IMAGE_TYPES.get(".heic"), "image/heic");
});

test("OCR module exports engine-aware and compatibility wrappers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-ocr-api-"));
  const imagePath = join(directory, "blank.png");
  await writeFile(imagePath, Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/P3sAAAAASUVORK5CYII=",
    "base64",
  ));
  try {
    const ocr = await import("./ocr.mjs");
    assert.equal(typeof ocr.runOcr, "function");
    assert.equal(typeof ocr.runOcrWithEngine, "function");
    // Without models/network this may fail; the API must still reject with a German OCR error.
    await assert.rejects(() => ocr.runOcrWithEngine(imagePath, { allowTesseract: false }), /OCR fehlgeschlagen|PaddleOCR|Windows OCR/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("OCR reads a local image with Paddle and the Windows fallback", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-ocr-image-"));
  const imagePath = join(directory, "recipe.png");
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 900, height: 500 } });
    await page.setContent(`
      <body style="font: 32px Arial; background: white; color: black; padding: 24px">
        <h1>Tomatensuppe</h1>
        <p>Zutaten für 4 Personen</p><p>500 g Tomaten</p>
        <p>Zubereitung</p><p>Tomaten kochen.</p>
      </body>`);
    await page.screenshot({ path: imagePath });
    const { runOcrWithEngine } = await import("./ocr.mjs");
    const result = await runOcrWithEngine(imagePath, { allowTesseract: false });
    assert.match(result.engine, /^paddle/);
    assert.match(result.text, /Tomaten/i);
    if (process.platform === "win32") {
      const script = fileURLToPath(new URL("./Windows-Ocr.ps1", import.meta.url));
      const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const text = execFileSync(powershell, [
        "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-ImagePath", imagePath,
      ], { encoding: "utf8" });
      assert.match(text, /Tomaten/i);
    }
  } finally {
    if (browser) await browser.close();
    await rm(directory, { recursive: true, force: true });
  }
});
