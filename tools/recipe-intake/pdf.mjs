import { readFile, rename } from "node:fs/promises";
import { extname } from "node:path";
import { chromium } from "playwright";
import { IMAGE_TYPES, renderRecipeHtml } from "./recipe.mjs";

async function imageDataUrl(imagePath) {
  const imageType = IMAGE_TYPES.get(extname(imagePath).toLowerCase());
  if (!imageType) throw new Error(`Unsupported PDF image type: ${extname(imagePath)}`);
  return `data:${imageType};base64,${(await readFile(imagePath)).toString("base64")}`;
}

export async function generateRecipePdf(recipe, heroPath, destination, sourcePaths = []) {
  const heroDataUrl = heroPath ? await imageDataUrl(heroPath) : null;
  const sourcePageDataUrls = await Promise.all(sourcePaths.map(imageDataUrl));
  const temporary = `${destination}.${process.pid}.tmp.pdf`;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(renderRecipeHtml(recipe, heroDataUrl, sourcePageDataUrls), { waitUntil: "load" });
    await page.pdf({
      path: temporary,
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
      margin: { top: "18mm", right: "20mm", bottom: "18mm", left: "20mm" },
    });
  } finally {
    await browser.close();
  }
  await rename(temporary, destination);
}
