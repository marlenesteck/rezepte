import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { copyFile, mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  IMAGE_TYPES,
  extractRecipeCandidates,
  inferRecipeTitle,
  inferTheme,
  normalizeKeywords,
  nextRecipeCode,
  sanitizePdfFilename,
  supportedImageType,
} from "./recipe.mjs";
import { generateRecipePdf } from "./pdf.mjs";
import { runOcr } from "./ocr.mjs";
import {
  assertMainWorkingTreeClean,
  commitIndexToMain,
  getMainHeadIndex,
  pushMain,
} from "./publisher.mjs";
import { OneDriveLinkPrompt } from "./onedrive-link.mjs";

const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const maxImageBytes = 15 * 1024 * 1024;
const maxBatchBytes = 100 * 1024 * 1024;
const maxBatchPhotos = 20;
const lockMaxAgeMs = 6 * 60 * 60 * 1000;

function hash(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

function batchSignature(photos) {
  return hash(Buffer.from(JSON.stringify(photos.map(({ name, sha256 }) => [name, sha256]))));
}

async function hashFile(path) {
  return hash(await readFile(path));
}

async function fileExists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function removeStagedPdf(directory, manifest) {
  if (!manifest.pdfFileName) return;
  try {
    await unlink(join(directory, manifest.pdfFileName));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function logProgress(label, complete = 0, total = 0) {
  const width = 24;
  const ratio = total ? Math.min(1, complete / total) : 0;
  const filled = Math.round(ratio * width);
  const bar = `${"=".repeat(filled)}${" ".repeat(width - filled)}`;
  console.log(`[${bar}] ${label}`);
}

async function acquireLock(lockPath) {
  await mkdir(dirname(lockPath), { recursive: true });
  const token = randomUUID();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(lockPath, "wx");
      await handle.writeFile(JSON.stringify({ token, pid: process.pid, createdAt: Date.now() }));
      await handle.close();
      return async () => {
        try {
          const current = JSON.parse(await readFile(lockPath, "utf8"));
          if (current.token === token) await unlink(lockPath);
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let stale = false;
      try {
        const [contents, details] = await Promise.all([readFile(lockPath, "utf8"), stat(lockPath)]);
        const lock = JSON.parse(contents);
        const age = Date.now() - details.mtimeMs;
        if (age > lockMaxAgeMs) {
          stale = true;
        } else if (Number.isInteger(lock.pid)) {
          try {
            process.kill(lock.pid, 0);
          } catch (processError) {
            stale = processError.code === "ESRCH";
          }
        }
      } catch (readError) {
        if (readError.code === "ENOENT") continue;
        if (readError instanceof SyntaxError) {
          const details = await stat(lockPath);
          stale = Date.now() - details.mtimeMs > lockMaxAgeMs;
        } else {
          throw readError;
        }
      }
      if (!stale) throw new Error("Recipe intake is already running. Wait for the other terminal window to finish.");
      await unlink(lockPath);
    }
  }
  throw new Error("Could not acquire the recipe intake lock.");
}

async function snapshotPhotos(inbox) {
  const photos = [];
  let totalBytes = 0;
  for (const entry of await readdir(inbox, { withFileTypes: true })) {
    if (!entry.isFile() || !supportedImageType(entry.name)) continue;
    const path = join(inbox, entry.name);
    const before = await stat(path);
    if (before.size <= 0) throw new Error(`Input photo '${entry.name}' is empty.`);
    if (before.size > maxImageBytes) throw new Error(`Input photo '${entry.name}' exceeds the 15 MB limit.`);
    totalBytes += before.size;
    if (totalBytes > maxBatchBytes) throw new Error("The photo batch exceeds the 100 MB total limit.");
    const digest = await hashFile(path);
    const after = await stat(path);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
      throw new Error(`Input photo '${entry.name}' changed while the batch was being prepared.`);
    }
    photos.push({
      name: entry.name,
      size: before.size,
      mtimeMs: before.mtimeMs,
      sha256: digest,
    });
  }
  if (!photos.length) {
    throw new Error(`No supported photo found in incoming folder: ${inbox}`);
  }
  if (photos.length > maxBatchPhotos) {
    throw new Error(`Found ${photos.length} photos; the maximum batch size is ${maxBatchPhotos}.`);
  }
  photos.sort((left, right) => left.mtimeMs - right.mtimeMs || left.name.localeCompare(right.name, "de", { numeric: true }));
  return photos;
}

async function listManifests(batchesRoot) {
  const manifests = [];
  for (const entry of await readdir(batchesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(batchesRoot, entry.name, "batch.json");
    try {
      manifests.push({ path, directory: dirname(path), value: JSON.parse(await readFile(path, "utf8")) });
    } catch (error) {
      if (error.code !== "ENOENT") throw new Error(`Could not read recipe batch state '${path}': ${error.message}`);
    }
  }
  return manifests;
}

async function saveManifest(path, manifest) {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}

async function matchingInputPaths(photos, inbox) {
  const sources = [];
  for (const photo of photos) {
    const path = join(inbox, photo.name);
    try {
      if (await hashFile(path) !== photo.sha256) {
        throw new Error(`'${photo.name}' changed after the batch snapshot; it was not deleted.`);
      }
      sources.push({ path, photo });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return sources;
}

async function resumePendingDeletion(batchesRoot, inbox) {
  const manifests = await listManifests(batchesRoot);
  for (const { path, value: manifest } of manifests) {
    if (!["pushed", "deleting"].includes(manifest.status)) continue;
    console.log(`Finishing cleanup for already published recipe ${manifest.code}.`);
    manifest.status = "deleting";
    await saveManifest(path, manifest);
    const sources = await matchingInputPaths(manifest.photos, inbox);
    for (const { path: sourcePath, photo } of sources) {
      try {
        if (await hashFile(sourcePath) !== photo.sha256) {
          throw new Error(`'${photo.name}' changed after publication; it was not deleted.`);
        }
        await unlink(sourcePath);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    await removeStagedPdf(dirname(path), manifest);
    manifest.status = "done";
    manifest.completedAt = new Date().toISOString();
    await saveManifest(path, manifest);
    console.log(`Cleanup complete for ${manifest.code}.`);
    return true;
  }
  return false;
}

async function findPendingBatch(batchesRoot, photos) {
  const byName = new Map(photos.map((photo) => [photo.name, photo]));
  const pending = (await listManifests(batchesRoot))
    .filter(({ value }) => !["done", "pushed", "deleting"].includes(value.status))
    .sort((left, right) => String(left.value.createdAt).localeCompare(String(right.value.createdAt)));
  for (const entry of pending) {
    const manifestPhotos = entry.value.photos || [];
    if (!manifestPhotos.length) continue;
    const matches = manifestPhotos.every((expected) => {
      const current = byName.get(expected.name);
      return current && current.sha256 === expected.sha256;
    });
    if (matches) {
      if (batchSignature(manifestPhotos) !== entry.value.signature) {
        throw new Error(`Saved batch state '${entry.value.id}' does not match its photo manifest.`);
      }
      return entry;
    }
    const overlapping = manifestPhotos.find((expected) => byName.has(expected.name));
    if (overlapping) {
      throw new Error(`An unfinished batch contains '${overlapping.name}', but its saved photo set no longer matches. Restore the original input files before retrying.`);
    }
  }
  return null;
}

async function createBatch(batchesRoot, inbox, photos) {
  const id = randomUUID();
  const directory = join(batchesRoot, id);
  await mkdir(join(directory, "sources"), { recursive: true });
  const savedPhotos = [];
  for (const [index, photo] of photos.entries()) {
    const extension = extname(photo.name).toLowerCase();
    if (!IMAGE_TYPES.has(extension)) throw new Error(`Unsupported photo type: ${photo.name}`);
    const workingName = `source-${String(index + 1).padStart(2, "0")}${extension}`;
    const workingPath = join(directory, "sources", workingName);
    await copyFile(join(inbox, photo.name), workingPath);
    if (await hashFile(workingPath) !== photo.sha256) {
      throw new Error(`Input photo '${photo.name}' changed while it was being copied.`);
    }
    savedPhotos.push({ ...photo, workingName });
  }
  const manifest = {
    id,
    signature: batchSignature(photos),
    status: "snapshotted",
    createdAt: new Date().toISOString(),
    photos: savedPhotos,
  };
  const manifestPath = join(directory, "batch.json");
  await saveManifest(manifestPath, manifest);
  return { path: manifestPath, directory, value: manifest };
}

function uniqueLines(lines) {
  const found = new Set();
  return lines.map((line) => String(line).trim()).filter((line) => {
    if (!line) return false;
    const key = line.toLocaleLowerCase("de-CH");
    if (found.has(key)) return false;
    found.add(key);
    return true;
  });
}

async function buildRecipe(manifest, directory, indexPath, tesseract, ocrLanguage, ocr) {
  const texts = [];
  for (const [index, photo] of manifest.photos.entries()) {
    logProgress(`Reading photo ${index + 1} of ${manifest.photos.length}: ${photo.name}`, index, manifest.photos.length);
    texts.push(await ocr(join(directory, "sources", photo.workingName), {
      command: tesseract,
      language: ocrLanguage,
    }));
  }
  logProgress(`OCR complete for ${manifest.photos.length} photo${manifest.photos.length === 1 ? "" : "s"}`, manifest.photos.length, manifest.photos.length);
  const candidates = texts.map(extractRecipeCandidates);
  const ingredients = uniqueLines(candidates.flatMap((candidate) => candidate.ingredients));
  const instructions = uniqueLines(candidates.flatMap((candidate) => candidate.instructions));
  const title = inferRecipeTitle(texts, candidates.find((candidate) => candidate.title)?.title || "") || "Unbenanntes Rezept";
  const theme = inferTheme([title, ...texts].join("\n"));
  const index = JSON.parse(await readFile(indexPath, "utf8"));
  const code = nextRecipeCode(index.recipes, theme);
  return {
    code,
    title: title.slice(0, 160),
    theme,
    servings: candidates.find((candidate) => candidate.servings)?.servings || "",
    ingredients,
    instructions,
    keywords: normalizeKeywords([title, ...ingredients.filter((line) => !line.startsWith("## "))]),
    source: "Automatisch aus Foto(s) übernommen",
    sourceStatus: "not-verified",
    sourceCheckNotes: "Automatisch per OCR erfasst; nicht manuell geprüft.",
    imageCredit: "",
    formatStatus: "standardized",
  };
}

function findArrayEnd(text, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === "\"") inString = false;
    } else if (character === "\"") {
      inString = true;
    } else if (character === "[") {
      depth += 1;
    } else if (character === "]" && --depth === 0) {
      return index;
    }
  }
  throw new Error("Could not locate the end of the recipes array in data/recipes.json.");
}

function appendRecipeRecord(currentText, recipeCount, recipeRecord) {
  const recipesKey = currentText.indexOf("\"recipes\"");
  const arrayStart = currentText.indexOf("[", recipesKey);
  if (recipesKey < 0 || arrayStart < 0) {
    throw new Error("Could not locate the recipes array in data/recipes.json.");
  }
  const arrayEnd = findArrayEnd(currentText, arrayStart);
  const record = JSON.stringify(recipeRecord);
  if (recipeCount === 0) {
    const body = currentText.slice(arrayStart + 1, arrayEnd);
    if (!body.includes("\n")) {
      return `${currentText.slice(0, arrayStart + 1)}${record}${currentText.slice(arrayEnd)}`;
    }
    const closingLineStart = currentText.lastIndexOf("\n", arrayEnd) + 1;
    const closingIndent = currentText.slice(closingLineStart, arrayEnd);
    return `${currentText.slice(0, arrayStart + 1)}\n${closingIndent}  ${record}\n${closingIndent}${currentText.slice(arrayEnd)}`;
  }

  let lastValue = arrayEnd - 1;
  while (/\s/.test(currentText[lastValue])) lastValue -= 1;
  const firstRecord = currentText.indexOf("{", arrayStart + 1);
  const firstRecordLine = currentText.lastIndexOf("\n", firstRecord) + 1;
  const itemIndent = currentText.slice(firstRecordLine, firstRecord);
  const separator = currentText.slice(arrayStart + 1, arrayEnd).includes("\n")
    ? `,\n${itemIndent}`
    : ",";
  const insertionPoint = lastValue + 1;
  return `${currentText.slice(0, insertionPoint)}${separator}${record}${currentText.slice(insertionPoint)}`;
}

async function writeIndexEntry(indexPath, backupsRoot, manifest, manifestPath) {
  const currentText = await readFile(indexPath, "utf8");
  const index = JSON.parse(currentText);
  const recipeRecord = {
    code: manifest.recipe.code,
    title: manifest.recipe.title,
    theme: manifest.recipe.theme,
    pdfUrl: manifest.pdfUrl,
    keywords: manifest.recipe.keywords,
    documentType: "recipe",
    formatStatus: "standardized",
  };
  const existing = index.recipes.find((recipe) => recipe.code === manifest.recipe.code);
  let updated = currentText;
  if (existing) {
    const sameEntry = Object.entries(recipeRecord).every(([key, value]) => existing[key] === value);
    if (!sameEntry) throw new Error(`Recipe code ${manifest.recipe.code} already exists with different data.`);
  } else {
    const backupName = `${new Date().toISOString().replaceAll(":", "-")}-recipes.json`;
    await writeFile(join(backupsRoot, backupName), currentText, "utf8");
    updated = appendRecipeRecord(currentText, index.recipes.length, recipeRecord);
  }
  manifest.indexBeforeSha256 = hash(Buffer.from(currentText));
  manifest.indexAfterSha256 = hash(Buffer.from(updated));
  manifest.indexContent = updated;
  manifest.status = "index-written";
  await saveManifest(manifestPath, manifest);
  if (updated !== currentText) {
    if (await hashFile(indexPath) !== manifest.indexBeforeSha256) {
      throw new Error("data/recipes.json changed while the recipe entry was being prepared.");
    }
    const temporary = `${indexPath}.${process.pid}.tmp`;
    await writeFile(temporary, updated, "utf8");
    await rename(temporary, indexPath);
  }
}

async function processStages(context, batch, dependencies) {
  const manifest = batch.value;
  const { directory, path: manifestPath } = batch;
  const save = () => saveManifest(manifestPath, manifest);
  const {
    repoPath,
    indexPath,
    pdfOutput,
    oneDrive,
    tesseract,
    ocrLanguage,
    publishEnabled,
  } = context;
  const ocr = dependencies.ocr || runOcr;
  const makePdf = dependencies.generatePdf || generateRecipePdf;
  const checkClean = dependencies.assertMainWorkingTreeClean || assertMainWorkingTreeClean;
  const commitIndex = dependencies.commitIndexToMain || commitIndexToMain;
  const push = dependencies.pushMain || pushMain;

  if (!manifest.recipe) {
    manifest.recipe = await buildRecipe(manifest, directory, indexPath, tesseract, ocrLanguage, ocr);
    manifest.pdfFileName = sanitizePdfFilename(manifest.recipe.code, manifest.recipe.title);
    manifest.pdfPath = join(pdfOutput, manifest.pdfFileName);
    manifest.status = "extracted";
    await save();
  }
  if (manifest.status === "extracted") {
    logProgress(`Generating ${manifest.pdfFileName}`, 0, 1);
    const stagedPdfPath = join(directory, manifest.pdfFileName);
    if (!(await fileExists(stagedPdfPath))) {
      const temporaryPdfPath = `${stagedPdfPath}.tmp`;
      try {
        await unlink(temporaryPdfPath);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await makePdf(
        manifest.recipe,
        join(directory, "sources", manifest.photos[0].workingName),
        temporaryPdfPath,
        manifest.photos.slice(1).map((photo) => join(directory, "sources", photo.workingName)),
      );
      await rename(temporaryPdfPath, stagedPdfPath);
    }
    try {
      await copyFile(stagedPdfPath, manifest.pdfPath, fsConstants.COPYFILE_EXCL);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (await hashFile(stagedPdfPath) !== await hashFile(manifest.pdfPath)) {
        throw new Error(`PDF output already exists and does not match this batch: ${manifest.pdfPath}`);
      }
    }
    manifest.status = "pdf-ready";
    await save();
    logProgress("PDF saved in OneDrive sync folder", 1, 1);
  }

  if (manifest.status === "pdf-ready") {
    manifest.pdfUrl = await oneDrive.pdfUrl(manifest.pdfPath);
    manifest.status = "url-ready";
    await save();
    console.log("Private OneDrive file URL provided.");
  }

  if (manifest.status === "uploaded" || manifest.status === "url-ready") {
    await checkClean(repoPath, indexPath);
    await writeIndexEntry(indexPath, context.backupsRoot, manifest, manifestPath);
    console.log("Recipe title and tags added to data/recipes.json.");
  }

  if (manifest.status === "index-written") {
    const actualIndexHash = await hashFile(indexPath);
    if (actualIndexHash === manifest.indexBeforeSha256 && actualIndexHash !== manifest.indexAfterSha256) {
      if (await hashFile(indexPath) !== manifest.indexBeforeSha256) {
        throw new Error("data/recipes.json changed while the saved recipe entry was being restored.");
      }
      const temporary = `${indexPath}.${process.pid}.tmp`;
      await writeFile(temporary, manifest.indexContent, "utf8");
      await rename(temporary, indexPath);
    } else if (actualIndexHash !== manifest.indexAfterSha256) {
      throw new Error("data/recipes.json changed after the recipe entry was prepared. Restore the saved batch state before retrying.");
    }
    let committed;
    const head = await getMainHeadIndex(repoPath, indexPath);
    if (head.subject === `Add recipe ${manifest.recipe.code}` &&
        hash(Buffer.from(head.content)) === manifest.indexAfterSha256) {
      committed = head.hash;
    }
    if (committed) {
      manifest.commitHash = committed;
    } else {
      manifest.commitHash = await commitIndex(repoPath, indexPath, manifest.recipe.code);
    }
    manifest.status = "commit-created";
    await save();
  }

  if (manifest.status === "commit-created") {
    if (!publishEnabled) throw new Error("Set REZEPTE_GITHUB_PUBLISH=1 to enable direct publication to main.");
    await push(repoPath, manifest.commitHash);
    manifest.status = "pushed";
    await save();
    console.log("Recipe index pushed to GitHub main.");
  }

  if (manifest.status === "pushed" || manifest.status === "deleting") {
    manifest.status = "deleting";
    await save();
    let deleted = 0;
    const sources = await matchingInputPaths(manifest.photos, context.inbox);
    for (const { path: sourcePath, photo } of sources) {
      try {
        if (await hashFile(sourcePath) !== photo.sha256) {
          throw new Error(`'${photo.name}' changed after publication; it was not deleted.`);
        }
        await unlink(sourcePath);
        deleted += 1;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    await removeStagedPdf(directory, manifest);
    manifest.status = "done";
    manifest.completedAt = new Date().toISOString();
    await save();
    console.log(`Done: ${manifest.recipe.code} · ${manifest.recipe.title}. Deleted ${deleted} input photo${deleted === 1 ? "" : "s"}.`);
    console.log("The static site will refresh after the GitHub Pages deployment completes.");
    return { code: manifest.recipe.code, title: manifest.recipe.title, pdfPath: manifest.pdfPath, deleted };
  }
  return { code: manifest.recipe?.code, title: manifest.recipe?.title, status: manifest.status };
}

export async function processIncomingBatch(options = {}) {
  const repoPath = resolve(options.repoRoot || repoRoot);
  const intakeRoot = resolve(options.intakeRoot || process.env.REZEPTE_INTAKE_DIR || join(repoPath, "data", "intake"));
  const inbox = resolve(options.inbox || process.env.REZEPTE_INBOX || join(intakeRoot, "incoming"));
  const batchesRoot = join(intakeRoot, "batches");
  const backupsRoot = join(intakeRoot, "backups");
  const pdfOutput = resolve(options.pdfOutput || process.env.REZEPTE_PDF_OUTPUT || join(intakeRoot, "output"));
  const indexPath = resolve(options.indexPath || process.env.REZEPTE_INDEX || join(repoPath, "data", "recipes.json"));
  const tesseract = options.tesseract || process.env.TESSERACT_CMD || "tesseract";
  const ocrLanguage = options.ocrLanguage || process.env.REZEPTE_OCR_LANG || "deu+eng";
  const publishEnabled = options.publishEnabled ?? process.env.REZEPTE_GITHUB_PUBLISH === "1";
  const oneDrive = options.oneDrive || new OneDriveLinkPrompt({
    oneDriveRoot: process.env.REZEPTE_ONEDRIVE_ROOT || process.env.OneDrive || process.env.OneDriveConsumer || process.env.OneDriveCommercial || "",
    outputFolder: pdfOutput,
  });

  await Promise.all([mkdir(inbox, { recursive: true }), mkdir(batchesRoot, { recursive: true }), mkdir(backupsRoot, { recursive: true }), mkdir(pdfOutput, { recursive: true })]);
  const releaseLock = await acquireLock(join(intakeRoot, "batch.lock"));
  try {
    if (await resumePendingDeletion(batchesRoot, inbox)) {
      return { status: "cleanup-resumed" };
    }
    const photos = await snapshotPhotos(inbox);
    if (!oneDrive.configured) {
      throw new Error("Set REZEPTE_PDF_OUTPUT to a folder inside the OneDrive sync root.");
    }
    if (!publishEnabled) {
      throw new Error("Direct GitHub publication is disabled. Set REZEPTE_GITHUB_PUBLISH=1 after setup.");
    }
    console.log(`Found ${photos.length} photo${photos.length === 1 ? "" : "s"}; treating them as one recipe.`);
    const batch = await findPendingBatch(batchesRoot, photos) || await createBatch(batchesRoot, inbox, photos);
    const context = { repoPath, inbox, indexPath, pdfOutput, backupsRoot, oneDrive, tesseract, ocrLanguage, publishEnabled };
    if (!["index-written", "commit-created"].includes(batch.value.status)) {
      await (options.dependencies?.assertMainWorkingTreeClean || assertMainWorkingTreeClean)(repoPath, indexPath);
    }
    if (batch.value.status === "done") throw new Error("This input batch was already completed; remove the photos before retrying.");
    return await processStages(context, batch, options.dependencies || {});
  } finally {
    await releaseLock();
  }
}

async function runCli() {
  console.log("Recipe photo batch started.");
  try {
    const oneDrive = new OneDriveLinkPrompt({
      oneDriveRoot: process.env.REZEPTE_ONEDRIVE_ROOT || process.env.OneDrive || process.env.OneDriveConsumer || process.env.OneDriveCommercial || "",
      outputFolder: process.env.REZEPTE_PDF_OUTPUT || join(repoRoot, "data", "intake", "output"),
    });
    await processIncomingBatch({ oneDrive });
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli();
}
