import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { chromium } from "playwright";

function freePort() {
  return new Promise((resolvePort, reject) => {
    const listener = createServer();
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const { port } = listener.address();
      listener.close((error) => error ? reject(error) : resolvePort(port));
    });
  });
}

test("local intake scans an image, generates a PDF and adds an index record", async (t) => {
  if (spawnSync("tesseract", ["--version"], { stdio: "ignore" }).status !== 0) {
    t.skip("Tesseract is not installed.");
    return;
  }
  const directory = await mkdtemp(join(tmpdir(), "recipe-intake-e2e-"));
  const inbox = join(directory, "incoming");
  const output = join(directory, "pdf");
  const intake = join(directory, "state");
  const index = join(directory, "recipes.json");
  const port = await freePort();
  await Promise.all([mkdir(inbox), mkdir(output), mkdir(intake)]);
  await writeFile(index, JSON.stringify({ themes: {}, recipes: [] }));

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
    await page.setContent(`<main style="font: bold 42px Arial; padding: 60px">
      KUCHENREZEPT<br><br>Zutaten: 2 EL Zucker<br>Zubereitung: Rühren
    </main>`);
    await page.screenshot({ path: join(inbox, "sample.png") });
  } finally {
    await browser.close();
  }

  const serverPath = resolve("tools/recipe-intake/server.mjs");
  const child = spawn(process.execPath, [serverPath], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      REZEPTE_INTAKE_PORT: String(port),
      REZEPTE_INTAKE_DIR: intake,
      REZEPTE_INBOX: inbox,
      REZEPTE_PDF_OUTPUT: output,
      REZEPTE_INDEX: index,
      REZEPTE_OCR_LANG: "deu+eng",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverOutput = "";
  child.stdout.on("data", (chunk) => { serverOutput += chunk.toString(); });
  child.stderr.on("data", (chunk) => { serverOutput += chunk.toString(); });
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    let response;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      try {
        response = await fetch(`${baseUrl}/api/status`);
        if (response.ok) break;
      } catch {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
      }
    }
    assert.ok(response?.ok, `Server failed to start: ${serverOutput}`);

    let job;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const result = await fetch(`${baseUrl}/api/jobs`).then((res) => res.json());
      job = result.jobs[0];
      if (job) break;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
    }
    assert.ok(job, `Photo was not recognized: ${serverOutput}`);
    assert.equal(job.status, "needs-review", job.ocrError);
    assert.match(job.ocrText, /KUCHENREZEPT/i);
    assert.deepEqual(job.ingredients, ["2 EL Zucker"], `OCR text: ${job.ocrText}`);
    assert.deepEqual(job.instructions, ["Rühren"], `OCR text: ${job.ocrText}`);

    const heroBytes = await readFile(join(inbox, "sample.png"));
    const heroUpload = await fetch(`${baseUrl}/api/jobs/${job.id}/hero`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ extension: ".png", imageBase64: heroBytes.toString("base64") }),
    });
    const heroUploadResult = await heroUpload.json();
    assert.equal(heroUpload.status, 200, heroUploadResult.error);
    const heroResponse = await fetch(`${baseUrl}/api/jobs/${job.id}/hero`);
    assert.equal(heroResponse.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await heroResponse.arrayBuffer()), heroBytes);

    const uiBrowser = await chromium.launch({ headless: true });
    try {
      const page = await uiBrowser.newPage();
      const pageErrors = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await page.goto(baseUrl);
      await page.waitForFunction(() => document.querySelector("#status").textContent.includes("Watching"));
      assert.equal(await page.title(), "Recipe photo intake");
      assert.deepEqual(pageErrors, []);
    } finally {
      await uiBrowser.close();
    }

    const finalized = await fetch(`${baseUrl}/api/jobs/${job.id}/finalize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Test recipe",
        theme: "2",
        source: "Integration test",
        sourceStatus: "not-verified",
        sourceAcknowledged: true,
        useSourceAsHero: true,
        heroPhotoApproved: true,
        noHeroPhotoConfirmed: false,
        ingredients: "2 cups flour",
        instructions: "Mix and bake.",
        imageCredit: "Test image",
        pdfUrl: "https://1drv.ms/test",
      }),
    });
    const prepared = await finalized.json();
    assert.equal(finalized.status, 200, prepared.error);
    assert.equal(prepared.status, "pdf-ready");
    assert.equal(prepared.code, "02-001");

    const indexed = await fetch(`${baseUrl}/api/jobs/${job.id}/finalize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Test recipe",
        theme: "2",
        source: "Integration test",
        sourceStatus: "not-verified",
        sourceAcknowledged: true,
        useSourceAsHero: true,
        heroPhotoApproved: true,
        noHeroPhotoConfirmed: false,
        ingredients: "2 cups flour",
        instructions: "Mix and bake.",
        imageCredit: "Test image",
        pdfUrl: "https://1drv.ms/test",
        keywords: prepared.keywords,
        keywordsReviewed: true,
      }),
    });
    const result = await indexed.json();
    assert.equal(indexed.status, 201, result.error);
    assert.equal(result.code, "02-001");

    const updatedIndex = JSON.parse(await readFile(index, "utf8"));
    assert.equal(updatedIndex.recipes[0].pdfUrl, "https://1drv.ms/test");
    assert.equal(updatedIndex.recipes[0].keywords, "test recipe cups flour");
    const pdf = await readFile(join(output, result.pdfFileName));
    assert.equal(pdf.subarray(0, 5).toString("ascii"), "%PDF-");
    assert.ok((await readdir(join(intake, "backups"))).length === 1);
  } finally {
    child.kill("SIGTERM");
    await Promise.race([once(child, "exit"), new Promise((resolveDelay) => setTimeout(resolveDelay, 3000))]);
    await rm(directory, { recursive: true, force: true });
  }
});
