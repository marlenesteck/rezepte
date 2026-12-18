import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { chromium } from "playwright";
import { IMAGE_TYPES } from "./recipe.mjs";

const MAX_EDGE = 4096;

/**
 * Returns upright JPEG buffers for the given clockwise rotations (degrees).
 * Chromium applies the photo's EXIF orientation, which the OCR engines ignore.
 */
export async function renderUprightJpegs(imagePath, rotations = [0], { maxEdge = MAX_EDGE } = {}) {
  const type = IMAGE_TYPES.get(extname(imagePath).toLowerCase());
  if (!type) throw new Error(`Unsupported image type: ${extname(imagePath)}`);
  const dataUrl = `data:${type};base64,${(await readFile(imagePath)).toString("base64")}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const encoded = await page.evaluate(async ({ source, angles, maxEdge }) => {
      const image = new Image();
      image.src = source;
      await image.decode();
      const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
      const width = Math.round(image.naturalWidth * scale);
      const height = Math.round(image.naturalHeight * scale);
      return angles.map((angle) => {
        const turned = angle % 180 !== 0;
        const canvas = document.createElement("canvas");
        canvas.width = turned ? height : width;
        canvas.height = turned ? width : height;
        const context = canvas.getContext("2d");
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.translate(canvas.width / 2, canvas.height / 2);
        context.rotate((angle * Math.PI) / 180);
        context.drawImage(image, -width / 2, -height / 2, width, height);
        return canvas.toDataURL("image/jpeg", 0.92).split(",")[1];
      });
    }, { source: dataUrl, angles: rotations, maxEdge });
    return encoded.map((value) => Buffer.from(value, "base64"));
  } finally {
    await browser.close();
  }
}
