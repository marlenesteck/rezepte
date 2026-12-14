import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
