import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { copyFile, mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { dirname, extname, join, resolve } from "node:path";
import { platform } from "node:os";
import { spawn } from "node:child_process";
import { stdin as input, stdout as output } from "node:process";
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
import { runOcrWithEngine } from "./ocr.mjs";
import {
  assertMainWorkingTreeClean,
  commitIndexToMain,
  getMainHeadIndex,
  pushMain,
  syncMainWithRemote,
  explainGitError,
} from "./publisher.mjs";
import { OneDriveLinkPrompt } from "./onedrive-link.mjs";
import { OneDriveSyncUrlResolver } from "./onedrive.mjs";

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

const stepLabels = ["Lesen", "PDF", "OneDrive", "Liste", "Seite"];

export function createProgress(stream = output) {
  let holding = false;
  const color = Boolean(stream.isTTY);
  const paint = (code, text) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const rail = (step, done) => Array.from({ length: stepLabels.length }, (_, index) => {
    if (index < step - 1 || (index === step - 1 && done)) return paint("32", "●");
    if (index === step - 1) return paint("36", "●");
    return paint("2", "·");
  }).join("");

  return {
    show(step, detail, { done = false, hold = false } = {}) {
      const text = `  ${rail(step, done)}  ${paint("2", stepLabels[step - 1].padEnd(8))}  ${detail}`;
      if (!stream.isTTY) {
        stream.write(`${text}\n`);
        holding = false;
        return;
      }
      stream.write(`${holding ? "\r\x1b[2K" : ""}${text}`);
      if (hold) {
        holding = true;
        return;
      }
      stream.write("\n");
      holding = false;
    },
    release() {
      if (holding && stream.isTTY) stream.write("\n");
      holding = false;
    },
  };
}

const progress = createProgress();

function readerLabel(engine) {
  return /^gemini \((.+)\)$/.exec(String(engine || ""))?.[1] || String(engine || "");
}

export async function promptEnter(message) {
  const terminal = createInterface({ input, output });
  try {
    return await new Promise((resolveAnswer, rejectAnswer) => {
      let answered = false;
      terminal.once("line", () => { answered = true; });
      terminal.once("close", () => {
        // Without a keyboard (stdin is a closed pipe) question() never settles;
        // reject here so the CLI shows a German message instead of hanging.
        if (!answered) {
          rejectAnswer(new Error("Die Enter-Taste konnte nicht gelesen werden: Das Rezeptfenster hat keine Tastatureingabe. Bitte über die Schaltfläche «Neues Rezept aus Fotos erstellen» öffnen."));
        }
      });
      terminal.question(message).then(resolveAnswer, rejectAnswer);
    });
  } finally {
    terminal.close();
  }
}

export async function openInboxFolder(inbox, { platformName = platform(), launch = spawn } = {}) {
  const command = platformName === "win32" ? "explorer.exe" : platformName === "darwin" ? "open" : null;
  if (!command) {
    throw Object.assign(new Error("Das automatische Öffnen wird auf diesem System nicht unterstützt."), {
      code: "ERR_INBOX_OPEN_UNSUPPORTED",
    });
  }
  const args = platformName === "win32" ? ["/n,", inbox] : [inbox];
  const child = launch(command, args, { detached: true, stdio: "ignore" });
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", resolve);
  });
  child.unref();
}

async function waitForPhotos(inbox, {
  openFolder = openInboxFolder,
  waitForEnter = promptEnter,
  snapshot = snapshotPhotos,
} = {}) {
  console.log("Es sind noch keine Fotos im Eingangsordner.");
  console.log(`Der Ordner wird geöffnet:\n  ${inbox}`);
  try {
    await openFolder(inbox);
  } catch (error) {
    if (error?.code !== "ERR_INBOX_OPEN_UNSUPPORTED" && !error?.syscall?.startsWith("spawn ")) throw error;
    console.error(`Der Ordner konnte nicht automatisch geöffnet werden: ${error.message}`);
  }
  console.log(platform() === "win32"
    ? "Falls kein Fenster erscheint: Windows-Taste + E drücken und den obigen Pfad öffnen."
    : "Falls kein Fenster erscheint: Den obigen Pfad im Dateimanager öffnen.");
  console.log("Bitte legen Sie die Fotos hinein. Alle Fotos ergeben zusammen ein Rezept.");
  await waitForEnter("Danach bitte die Enter-Taste drücken: ");
  return snapshot(inbox);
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
      if (!stale) throw new Error("Die Rezeptverarbeitung läuft bereits. Bitte das andere Terminalfenster abwarten.");
      await unlink(lockPath);
    }
  }
  throw new Error("Die Rezeptverarbeitung konnte nicht gestartet werden (Sperre).");
}

export async function snapshotPhotos(inbox) {
  const photos = [];
  let totalBytes = 0;
  for (const entry of await readdir(inbox, { withFileTypes: true })) {
    if (!entry.isFile() || !supportedImageType(entry.name)) continue;
    const path = join(inbox, entry.name);
    const before = await stat(path);
    if (before.size <= 0) throw new Error(`Das Foto «${entry.name}» ist leer.`);
    if (before.size > maxImageBytes) throw new Error(`Das Foto «${entry.name}» ist grösser als 15 MB.`);
    totalBytes += before.size;
    if (totalBytes > maxBatchBytes) throw new Error("Die Fotos zusammen überschreiten 100 MB.");
    const digest = await hashFile(path);
    const after = await stat(path);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
      throw new Error(`Das Foto «${entry.name}» hat sich während der Vorbereitung geändert.`);
    }
    photos.push({
      name: entry.name,
      size: before.size,
      mtimeMs: before.mtimeMs,
      sha256: digest,
    });
  }
  if (photos.length > maxBatchPhotos) {
    throw new Error(`${photos.length} Fotos gefunden; höchstens ${maxBatchPhotos} erlaubt.`);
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
      if (error.code !== "ENOENT") throw new Error(`Batch-Status «${path}» konnte nicht gelesen werden: ${error.message}`);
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
        throw new Error(`«${photo.name}» hat sich nach dem Schnappschuss geändert und wurde nicht gelöscht.`);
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
    console.log(`Aufräumen für bereits veröffentlichtes Rezept ${manifest.code} wird abgeschlossen.`);
    manifest.status = "deleting";
    await saveManifest(path, manifest);
    const sources = await matchingInputPaths(manifest.photos, inbox);
    for (const { path: sourcePath, photo } of sources) {
      try {
        if (await hashFile(sourcePath) !== photo.sha256) {
          throw new Error(`«${photo.name}» hat sich nach der Veröffentlichung geändert und wurde nicht gelöscht.`);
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
    console.log(`Aufräumen für ${manifest.code} abgeschlossen.`);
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
        throw new Error(`Gespeicherter Batch «${entry.value.id}» stimmt nicht mit den Fotos überein.`);
      }
      return entry;
    }
    const overlapping = manifestPhotos.find((expected) => byName.has(expected.name));
    if (overlapping) {
      throw new Error(`Ein unterbrochener Batch enthält «${overlapping.name}», aber die Fotos passen nicht mehr. Originalfotos wiederherstellen und erneut versuchen.`);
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
    if (!IMAGE_TYPES.has(extension)) throw new Error(`Nicht unterstütztes Fotoformat: ${photo.name}`);
    const workingName = `source-${String(index + 1).padStart(2, "0")}${extension}`;
    const workingPath = join(directory, "sources", workingName);
    await copyFile(join(inbox, photo.name), workingPath);
    if (await hashFile(workingPath) !== photo.sha256) {
      throw new Error(`Das Foto «${photo.name}» hat sich beim Kopieren geändert.`);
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

async function defaultOcr(path, options) {
  return runOcrWithEngine(path, options);
}

async function buildRecipe(manifest, directory, indexPath, tesseract, ocrLanguage, ocr) {
  const texts = [];
  const titles = [];
  const candidates = [];
  const total = manifest.photos.length;
  for (const [index, photo] of manifest.photos.entries()) {
    let detail = `Foto ${index + 1}/${total}`;
    let committed = "";
    const onReader = (event) => {
      if (event.phase === "settle" || event.phase === "done") {
        progress.show(1, detail);
        committed = detail;
        return;
      }
      const reason = event.reason ? ` · ${event.reason}` : "";
      detail = `Foto ${index + 1}/${total} · ${event.model || "lokal"}${reason}`;
      const hold = event.phase === "try";
      progress.show(1, detail, { hold });
      if (!hold) committed = detail;
    };
    let result;
    try {
      result = await ocr(join(directory, "sources", photo.workingName), {
        command: tesseract,
        language: ocrLanguage,
        onReader,
      });
    } catch (error) {
      progress.show(1, detail);
      throw error;
    }
    const engine = readerLabel(typeof result === "string" ? "" : result.engine);
    const finalDetail = engine ? `Foto ${index + 1}/${total} · ${engine}` : detail;
    if (finalDetail !== committed) progress.show(1, finalDetail);
    if (typeof result === "string") {
      texts.push(result);
      candidates.push(extractRecipeCandidates(result));
    } else {
      texts.push(result.text);
      candidates.push(result.recipe ? { ...result.recipe, structured: true } : extractRecipeCandidates(result.text));
      if (result.title) titles.push(result.title);
    }
  }
  const ingredients = uniqueLines(candidates.flatMap((candidate) => candidate.ingredients));
  const instructions = uniqueLines(candidates.flatMap((candidate) => candidate.instructions));
  const title = candidates.find((candidate) => candidate.structured && candidate.title)?.title ||
    inferRecipeTitle(titles) ||
    inferRecipeTitle(texts, candidates.find((candidate) => candidate.title)?.title || "");
  const theme = inferTheme({ title, body: texts.join("\n") });
  const realIngredients = ingredients.filter((line) => !line.startsWith("## "));
  if (title.replace(/[^\p{L}]/gu, "").length < 3 || realIngredients.length < 2 || !instructions.length) {
    throw new Error("OCR hat kein vollständiges Rezept erkannt (Titel, mindestens 2 Zutaten und Zubereitung nötig). Es wurde nichts veröffentlicht. Bitte schärfere Fotos verwenden und erneut versuchen.");
  }
  const resolvedTitle = title;
  const index = JSON.parse(await readFile(indexPath, "utf8"));
  const code = nextRecipeCode(index.recipes, theme);
  return {
    code,
    title: resolvedTitle.slice(0, 160),
    theme,
    servings: candidates.find((candidate) => candidate.servings)?.servings || "",
    ingredients,
    instructions,
    keywords: normalizeKeywords([resolvedTitle, ...ingredients.filter((line) => !line.startsWith("## "))]),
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
  throw new Error("Das Ende des recipes-Arrays in data/recipes.json wurde nicht gefunden.");
}

function appendRecipeRecord(currentText, recipeCount, recipeRecord) {
  const recipesKey = currentText.indexOf("\"recipes\"");
  const arrayStart = currentText.indexOf("[", recipesKey);
  if (recipesKey < 0 || arrayStart < 0) {
    throw new Error("Das recipes-Array in data/recipes.json wurde nicht gefunden.");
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
    if (!sameEntry) throw new Error(`Rezeptnummer ${manifest.recipe.code} existiert bereits mit anderen Daten.`);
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
      throw new Error("data/recipes.json hat sich während der Vorbereitung geändert.");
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
  const ocr = dependencies.ocr || defaultOcr;
  const makePdf = dependencies.generatePdf || generateRecipePdf;
  const checkClean = dependencies.assertMainWorkingTreeClean || assertMainWorkingTreeClean;
  const commitIndex = dependencies.commitIndexToMain || commitIndexToMain;
  const push = dependencies.pushMain || pushMain;
  const syncMain = dependencies.syncMainWithRemote || syncMainWithRemote;

  if (!manifest.recipe) {
    manifest.recipe = await buildRecipe(manifest, directory, indexPath, tesseract, ocrLanguage, ocr);
    manifest.pdfFileName = sanitizePdfFilename(manifest.recipe.code, manifest.recipe.title);
    manifest.pdfPath = join(pdfOutput, manifest.pdfFileName);
    manifest.status = "extracted";
    await save();
    progress.show(1, `${manifest.recipe.code} · ${manifest.recipe.title}`, { done: true });
  }
  if (manifest.status === "extracted") {
    progress.show(2, "wird erstellt", { hold: true });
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
        throw new Error(`PDF existiert bereits und gehört nicht zu diesem Batch: ${manifest.pdfPath}`);
      }
    }
    manifest.status = "pdf-ready";
    await save();
    progress.show(2, "im OneDrive-Ordner", { done: true });
  }

  if (manifest.status === "pdf-ready") {
    progress.show(3, "wird gesucht", { hold: true });
    manifest.pdfUrl = await oneDrive.pdfUrl(manifest.pdfPath);
    manifest.status = "url-ready";
    await save();
    progress.show(3, "Link gefunden", { done: true });
  }

  if (manifest.status === "uploaded" || manifest.status === "url-ready") {
    progress.show(4, "wird ergänzt", { hold: true });
    await checkClean(repoPath, indexPath);
    await syncMain(repoPath, indexPath);
    await writeIndexEntry(indexPath, context.backupsRoot, manifest, manifestPath);
    progress.show(4, "vorbereitet", { done: true });
  }

  if (manifest.status === "index-written") {
    const actualIndexHash = await hashFile(indexPath);
    if (actualIndexHash === manifest.indexBeforeSha256 && actualIndexHash !== manifest.indexAfterSha256) {
      if (await hashFile(indexPath) !== manifest.indexBeforeSha256) {
        throw new Error("data/recipes.json hat sich geändert, während der Eintrag wiederhergestellt wurde.");
      }
      const temporary = `${indexPath}.${process.pid}.tmp`;
      await writeFile(temporary, manifest.indexContent, "utf8");
      await rename(temporary, indexPath);
    } else if (actualIndexHash !== manifest.indexAfterSha256) {
      throw new Error("data/recipes.json hat sich nach der Vorbereitung geändert. Gespeicherten Batch wiederherstellen und erneut versuchen.");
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
    progress.show(5, "wird veröffentlicht", { hold: true });
    if (!publishEnabled) throw new Error("REZEPTE_GITHUB_PUBLISH=1 setzen, um direkt nach main zu veröffentlichen.");
    manifest.commitHash = (await push(repoPath, manifest.commitHash)) || manifest.commitHash;
    manifest.status = "pushed";
    await save();
    progress.show(5, "veröffentlicht", { done: true });
  }

  if (manifest.status === "pushed" || manifest.status === "deleting") {
    manifest.status = "deleting";
    await save();
    let deleted = 0;
    const sources = await matchingInputPaths(manifest.photos, context.inbox);
    for (const { path: sourcePath, photo } of sources) {
      try {
        if (await hashFile(sourcePath) !== photo.sha256) {
          throw new Error(`«${photo.name}» hat sich nach der Veröffentlichung geändert und wurde nicht gelöscht.`);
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
    console.log("");
    console.log(`  ${manifest.recipe.code} · ${manifest.recipe.title}`);
    console.log(`  ${deleted} Eingangsfoto${deleted === 1 ? "" : "s"} gelöscht. Die Seite zeigt es in 1–2 Minuten.`);
    console.log("  Bitte das PDF vor dem Kochen prüfen.");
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
  const waitForPhotosEnabled = options.waitForPhotos ?? false;
  const oneDrive = options.oneDrive || await OneDriveSyncUrlResolver.fromEnvironment({
    outputFolder: pdfOutput,
    pasteFallback: process.env.REZEPTE_ALLOW_URL_PASTE === "1"
      ? new OneDriveLinkPrompt({
          oneDriveRoot: process.env.REZEPTE_ONEDRIVE_ROOT || process.env.OneDrive || process.env.OneDriveConsumer || process.env.OneDriveCommercial || "",
          outputFolder: pdfOutput,
        })
      : null,
  });

  await Promise.all([mkdir(inbox, { recursive: true }), mkdir(batchesRoot, { recursive: true }), mkdir(backupsRoot, { recursive: true }), mkdir(pdfOutput, { recursive: true })]);
  const releaseLock = await acquireLock(join(intakeRoot, "batch.lock"));
  try {
    if (await resumePendingDeletion(batchesRoot, inbox)) {
      return { status: "cleanup-resumed" };
    }
    let photos = await snapshotPhotos(inbox);
    if (!photos.length) {
      if (!waitForPhotosEnabled) {
        throw new Error(`Keine unterstützten Fotos im Eingangsordner: ${inbox}`);
      }
      photos = await waitForPhotos(inbox, {
        openFolder: options.dependencies?.openInboxFolder || openInboxFolder,
        waitForEnter: options.dependencies?.waitForEnter || promptEnter,
        snapshot: snapshotPhotos,
      });
      if (!photos.length) {
        throw new Error(`Immer noch keine Fotos in: ${inbox}`);
      }
    }
    if (!oneDrive.configured) {
      throw new Error("OneDrive/Graph ist nicht eingerichtet. Configure-RecipeIntake.ps1 ausführen und Microsoft anmelden.");
    }
    if (!publishEnabled) {
      throw new Error("GitHub-Veröffentlichung ist aus. REZEPTE_GITHUB_PUBLISH=1 nach dem Setup setzen.");
    }
    console.log(`\n  ${photos.length} Foto${photos.length === 1 ? "" : "s"} · ein Rezept\n`);
    const batch = await findPendingBatch(batchesRoot, photos) || await createBatch(batchesRoot, inbox, photos);
    const context = { repoPath, inbox, indexPath, pdfOutput, backupsRoot, oneDrive, tesseract, ocrLanguage, publishEnabled };
    if (!["index-written", "commit-created"].includes(batch.value.status)) {
      await (options.dependencies?.assertMainWorkingTreeClean || assertMainWorkingTreeClean)(repoPath, indexPath);
    }
    if (batch.value.status === "done") throw new Error("Dieser Batch ist schon fertig; Fotos entfernen, bevor Sie erneut starten.");
    return await processStages(context, batch, options.dependencies || {});
  } finally {
    progress.release();
    await releaseLock();
  }
}

async function runCli() {
  try {
    await processIncomingBatch({ waitForPhotos: true });
  } catch (error) {
    console.error(`FEHLER: ${explainGitError(error)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli();
}
