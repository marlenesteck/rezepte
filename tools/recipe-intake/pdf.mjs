import { readFile, rename } from "node:fs/promises";
import { extname } from "node:path";
import { chromium } from "playwright";
import { IMAGE_TYPES, renderRecipeHtml } from "./recipe.mjs";

export async function generateRecipePdf(recipe, heroPath, destination) {
  const heroDataUrl = heroPath
    ? `data:${IMAGE_TYPES.get(extname(heroPath).toLowerCase())};base64,${(await readFile(heroPath)).toString("base64")}`
    : null;
  const temporary = `${destination}.${process.pid}.tmp.pdf`;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(renderRecipeHtml(recipe, heroDataUrl), { waitUntil: "load" });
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
