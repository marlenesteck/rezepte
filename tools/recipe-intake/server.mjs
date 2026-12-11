import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  IMAGE_TYPES,
  THEMES,
  extractRecipeCandidates,
  normalizeKeywords,
  nextRecipeCode,
  sanitizePdfFilename,
  supportedImageType,
  validateRecipeDraft,
} from "./recipe.mjs";
import { generateRecipePdf } from "./pdf.mjs";
import { createPullRequest, preparePullRequest } from "./publisher.mjs";
import { OneDriveClient } from "./onedrive.mjs";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const intakeRoot = resolve(process.env.REZEPTE_INTAKE_DIR || join(root, "data", "intake"));
const inbox = resolve(process.env.REZEPTE_INBOX || join(intakeRoot, "incoming"));
const jobsRoot = join(intakeRoot, "jobs");
const backupsRoot = join(intakeRoot, "backups");
const pdfOutput = resolve(process.env.REZEPTE_PDF_OUTPUT || join(intakeRoot, "output"));
const indexPath = resolve(process.env.REZEPTE_INDEX || join(root, "data", "recipes.json"));
const publicRoot = join(root, "tools", "recipe-intake", "public");
const port = Number(process.env.REZEPTE_INTAKE_PORT || 4173);
const tesseract = process.env.TESSERACT_CMD || "tesseract";
const ocrLanguage = process.env.REZEPTE_OCR_LANG || "deu+eng";
const oneDrive = new OneDriveClient({
  clientId: process.env.REZEPTE_GRAPH_CLIENT_ID || "",
  folder: process.env.REZEPTE_ONEDRIVE_FOLDER || "",
  linkScope: process.env.REZEPTE_ONEDRIVE_LINK_SCOPE || "",
});
const maxImageBytes = 15 * 1024 * 1024;
const stableFiles = new Map();
let scanning = false;
let inboxError = "";

for (const directory of [inbox, jobsRoot, backupsRoot, pdfOutput]) {
  await mkdir(directory, { recursive: true });
}

function jsonResponse(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
  });
  response.end(body);
}

function safeJobId(id) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid intake job ID.");
  return id;
}

function readBody(request, limit = 22 * 1024 * 1024) {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("Request is too large."));
        request.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    request.on("end", () => {
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Request body must be valid JSON."));
      }
    });
    request.on("error", reject);
  });
}

async function loadJob(id) {
  const jobDir = join(jobsRoot, safeJobId(id));
  const job = JSON.parse(await readFile(join(jobDir, "job.json"), "utf8"));
  return { jobDir, job };
}

async function saveJob(jobDir, job) {
  const temporary = join(jobDir, "job.json.tmp");
  await writeFile(temporary, `${JSON.stringify(job, null, 2)}\n`, "utf8");
  await rename(temporary, join(jobDir, "job.json"));
}

function runOcr(imagePath) {
  return new Promise((resolveOcr, reject) => {
    const child = spawn(tesseract, [imagePath, "stdout", "-l", ocrLanguage, "--psm", "6"], {
      windowsHide: true,
      shell: false,
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.once("error", (error) => reject(new Error(`Could not start Tesseract: ${error.message}`)));
    child.once("close", (code) => {
      if (code !== 0) {
        reject(new Error(`Tesseract failed (${code}): ${Buffer.concat(stderr).toString("utf8").trim()}`));
      } else {
        resolveOcr(Buffer.concat(stdout).toString("utf8").trim());
      }
    });
  });
}

async function createDraft(sourcePath, fileName) {
  const contents = await readFile(sourcePath);
  if (contents.length > maxImageBytes) throw new Error(`${fileName} exceeds the 15 MB limit.`);
  const id = createHash("sha256").update(contents).digest("hex");
  const jobDir = join(jobsRoot, id);
  try {
    await stat(join(jobDir, "job.json"));
    return;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await mkdir(jobDir, { recursive: true });
  const extension = extname(fileName).toLowerCase();
  const sourceName = `source${extension}`;
  const sourceTarget = join(jobDir, sourceName);
  await copyFile(sourcePath, sourceTarget);
  let ocrText = "";
  let ocrError = "";
  try {
    ocrText = await runOcr(sourceTarget);
  } catch (error) {
    ocrError = error.message;
  }
  const candidates = extractRecipeCandidates(ocrText);
  await saveJob(jobDir, {
    id,
    status: ocrError ? "ocr-error" : "needs-review",
    sourceName: fileName,
    sourceImage: sourceName,
    heroImage: null,
    title: candidates.title.slice(0, 160),
    ingredients: candidates.ingredients,
    instructions: candidates.instructions,
    servings: candidates.servings,
    keywords: normalizeKeywords([candidates.title, ...candidates.ingredients]),
    ocrText,
    ocrError,
    createdAt: new Date().toISOString(),
  });
}

async function scanInbox() {
  if (scanning) return;
  scanning = true;
  try {
    for (const entry of await readdir(inbox, { withFileTypes: true })) {
      if (!entry.isFile() || !supportedImageType(entry.name)) continue;
      const filePath = join(inbox, entry.name);
      const fileStat = await stat(filePath);
      const previous = stableFiles.get(filePath);
      const key = `${fileStat.size}:${fileStat.mtimeMs}`;
      if (!previous || previous.key !== key) {
        stableFiles.set(filePath, { key, count: 1, processed: false });
        continue;
      }
      if (previous.processed) continue;
      previous.count += 1;
      if (previous.count < 3) continue;
      try {
        await createDraft(filePath, entry.name);
        previous.processed = true;
        inboxError = "";
      } catch (error) {
        previous.processed = true;
        inboxError = `${entry.name}: ${error.message}`;
        console.error(`Inbox scan failed: ${inboxError}`);
      }
    }
  } catch (error) {
    inboxError = error.message;
    console.error(`Inbox scan failed: ${inboxError}`);
  } finally {
    scanning = false;
  }
}

async function listJobs() {
  const entries = await readdir(jobsRoot, { withFileTypes: true });
  const jobs = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
    try {
      const { job } = await loadJob(entry.name);
      jobs.push(job);
    } catch (error) {
      console.error(`Could not load intake job ${entry.name}: ${error.message}`);
    }
  }
  return jobs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

async function loadIndex() {
  const data = JSON.parse(await readFile(indexPath, "utf8"));
  if (!Array.isArray(data.recipes) || !data.themes) {
    throw new Error("Recipe index has an unexpected schema.");
  }
  return data;
}

async function writeIndex(data) {
  await mkdir(backupsRoot, { recursive: true });
  const now = new Date().toISOString().replaceAll(":", "-");
  await copyFile(indexPath, join(backupsRoot, `recipes-${now}.json`));
  const temporary = `${indexPath}.tmp`;
  await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  await rename(temporary, indexPath);
}

async function serveFile(response, path, contentType) {
  const details = await stat(path);
  response.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": details.size,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
  });
  createReadStream(path).pipe(response);
}

async function handle(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || "127.0.0.1"}`);
  if (request.method === "GET" && url.pathname === "/api/status") {
    return jsonResponse(response, 200, {
      inbox,
      inboxError,
      pdfOutput,
      tesseract,
      ocrLanguage,
      oneDrive: {
        configured: oneDrive.configured,
        folder: process.env.REZEPTE_ONEDRIVE_FOLDER || "",
        linkScope: process.env.REZEPTE_ONEDRIVE_LINK_SCOPE || "",
      },
      themes: THEMES,
    });
  }
  if (request.method === "GET" && url.pathname === "/api/onedrive/login") {
    return jsonResponse(response, 200, {
      configured: oneDrive.configured,
      ...oneDrive.loginStatus(),
    });
  }
  if (request.method === "POST" && url.pathname === "/api/onedrive/login") {
    return jsonResponse(response, 200, {
      configured: oneDrive.configured,
      ...(await oneDrive.startLogin()),
      status: "pending",
    });
  }
  if (request.method === "GET" && url.pathname === "/api/jobs") {
    await scanInbox();
    return jsonResponse(response, 200, { jobs: await listJobs() });
  }
  const photoMatch = /^\/api\/jobs\/([a-f0-9]{64})\/(source|hero)$/.exec(url.pathname);
  if (request.method === "GET" && photoMatch) {
    const { jobDir, job } = await loadJob(photoMatch[1]);
    const fileName = photoMatch[2] === "source" ? job.sourceImage : job.heroImage;
    if (!fileName) return jsonResponse(response, 404, { error: "No featured photo uploaded." });
    const contentType = IMAGE_TYPES.get(extname(fileName).toLowerCase());
    if (!contentType) return jsonResponse(response, 415, { error: "Unsupported image type." });
    return serveFile(response, join(jobDir, fileName), contentType);
  }
  const heroMatch = /^\/api\/jobs\/([a-f0-9]{64})\/hero$/.exec(url.pathname);
  if (request.method === "POST" && heroMatch) {
    const payload = await readBody(request);
    const extension = String(payload.extension || "").toLowerCase();
    if (!IMAGE_TYPES.has(extension)) return jsonResponse(response, 400, { error: "Use JPG, PNG, or WEBP for the featured photo." });
    const bytes = Buffer.from(String(payload.imageBase64 || ""), "base64");
    if (!bytes.length || bytes.length > maxImageBytes) return jsonResponse(response, 413, { error: "Featured photo is empty or exceeds 15 MB." });
    const { jobDir, job } = await loadJob(heroMatch[1]);
    const name = `hero${extension}`;
    await writeFile(join(jobDir, name), bytes, { flag: "wx" }).catch(async (error) => {
      if (error.code !== "EEXIST") throw error;
      await writeFile(join(jobDir, name), bytes);
    });
    job.heroImage = name;
    await saveJob(jobDir, job);
    return jsonResponse(response, 200, { imageUrl: `/api/jobs/${job.id}/hero` });
  }
  const finalizeMatch = /^\/api\/jobs\/([a-f0-9]{64})\/finalize$/.exec(url.pathname);
  if (request.method === "POST" && finalizeMatch) {
    const payload = await readBody(request, 1024 * 1024);
    const { jobDir, job } = await loadJob(finalizeMatch[1]);
    if (job.status === "indexed") return jsonResponse(response, 409, { error: "This intake job has already been indexed." });
    if (payload.noHeroPhotoConfirmed && payload.useSourceAsHero) {
      return jsonResponse(response, 400, { error: "Do not select a featured photo and confirm that no photo is available at the same time." });
    }
    const draft = validateRecipeDraft({
      ...payload,
      heroPhotoApproved: Boolean(payload.useSourceAsHero || job.heroImage) && payload.heroPhotoApproved === true,
      noHeroPhotoConfirmed: payload.noHeroPhotoConfirmed === true,
    });
    const index = await loadIndex();
    const reservedJobs = (await listJobs())
      .filter((other) => other.id !== job.id && ["pdf-ready", "indexed"].includes(other.status) && other.code)
      .map((other) => ({ code: other.code }));
    const themeCode = String(draft.theme).padStart(2, "0");
    const assignedCode = job.code?.startsWith(`${themeCode}-`) ? job.code : null;
    const code = assignedCode || nextRecipeCode([...index.recipes, ...reservedJobs], draft.theme);
    const pdfFileName = sanitizePdfFilename(code, draft.title);
    const pdfPath = join(pdfOutput, pdfFileName);
    try {
      await stat(pdfPath);
      if (job.pdfPath !== pdfPath) {
        return jsonResponse(response, 409, { error: `Refusing to overwrite an existing PDF: ${pdfFileName}` });
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const heroPath = draft.noHeroPhotoConfirmed ? null : draft.useSourceAsHero
      ? join(jobDir, job.sourceImage)
      : job.heroImage ? join(jobDir, job.heroImage) : null;
    await generateRecipePdf(draft, heroPath, pdfPath);

    job.status = "pdf-ready";
    job.code = code;
    job.pdfFileName = pdfFileName;
    job.pdfPath = pdfPath;
    job.reviewedDraft = draft;
    await saveJob(jobDir, job);
    if (payload.keywordsReviewed !== true) {
      return jsonResponse(response, 200, {
        status: job.status,
        code,
        pdfFileName,
        pdfPath,
        keywords: draft.keywords,
        message: "PDF generated. Review the search tags and confirm them before indexing.",
      });
    }

    let pdfUrl = String(draft.pdfUrl || "").trim();
    if (!pdfUrl && oneDrive.configured) {
      try {
        if (!job.oneDriveItemId) {
          const item = await oneDrive.uploadPdf(pdfPath, pdfFileName);
          if (!item.id) throw new Error("Microsoft Graph did not return a OneDrive file ID.");
          job.oneDriveItemId = item.id;
          job.status = "onedrive-uploaded";
          await saveJob(jobDir, job);
        }
        pdfUrl = await oneDrive.createShareLink(job.oneDriveItemId);
        job.pdfUrl = pdfUrl;
        await saveJob(jobDir, job);
      } catch (error) {
        const status = /Sign in to OneDrive/.test(error.message) ? 409 : 502;
        return jsonResponse(response, status, { error: error.message, code, pdfFileName });
      }
    }
    if (!pdfUrl) {
      job.reviewedDraft = draft;
      await saveJob(jobDir, job);
      return jsonResponse(response, 200, {
        status: job.status,
        code,
        pdfFileName,
        pdfPath,
        keywords: draft.keywords,
        message: "PDF created. Add its OneDrive HTTPS share link and submit again to update the website index.",
      });
    }

    const duplicate = index.recipes.some((recipe) => recipe.code === code);
    if (duplicate) return jsonResponse(response, 409, { error: `Recipe code ${code} already exists.` });
    const publication = process.env.REZEPTE_GITHUB_PUBLISH === "1"
      ? await preparePullRequest(root, indexPath, code, process.env.REZEPTE_GITHUB_BASE || "main")
      : null;
    index.recipes.push({
      code,
      title: draft.title,
      theme: draft.theme,
      keywords: draft.keywords,
      documentType: "recipe",
      formatStatus: "standardized",
      pdfUrl,
    });
    index.recipes.sort((left, right) => left.code.localeCompare(right.code, "de", { numeric: true }));
    await writeIndex(index);
    job.status = "indexed";
    job.code = code;
    job.pdfFileName = pdfFileName;
    job.pdfPath = pdfPath;
    job.pdfUrl = pdfUrl;
    job.reviewedDraft = draft;
    await saveJob(jobDir, job);
    let pullRequestUrl = "";
    if (publication) {
      try {
        pullRequestUrl = await createPullRequest(root, publication, code);
      } catch (error) {
        return jsonResponse(response, 502, {
          error: `The local index was updated on branch ${publication.branch}, but GitHub publication failed: ${error.message}`,
          code,
          branch: publication.branch,
        });
      }
    }
    return jsonResponse(response, 201, {
      status: job.status,
      code,
      pdfFileName,
      pdfPath,
      pdfUrl,
      keywords: draft.keywords,
      pullRequestUrl,
      message: publication
        ? "Recipe index updated, committed and submitted as a GitHub pull request."
        : "Recipe index updated with a backup. Publish the change through a reviewed GitHub pull request.",
    });
  }
  if (request.method === "GET" && url.pathname === "/") {
    return serveFile(response, join(publicRoot, "index.html"), "text/html; charset=utf-8");
  }
  if (request.method === "GET" && ["/client.js", "/styles.css"].includes(url.pathname)) {
    const isScript = url.pathname.endsWith(".js");
    return serveFile(response, join(publicRoot, url.pathname.slice(1)), isScript ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8");
  }
  return jsonResponse(response, 404, { error: "Not found." });
}

const server = createServer((request, response) => {
  handle(request, response).catch((error) => {
    console.error(error);
    if (!response.headersSent) jsonResponse(response, 500, { error: error.message });
    else response.destroy(error);
  });
});
server.listen(port, "127.0.0.1", () => {
  console.log(`Recipe intake ready at http://127.0.0.1:${port}`);
  console.log(`Watching images in: ${inbox}`);
  console.log(`PDF output folder: ${pdfOutput}`);
});

setInterval(() => {
  scanInbox().catch((error) => console.error(`Inbox scan failed: ${error.message}`));
}, 2000).unref();
