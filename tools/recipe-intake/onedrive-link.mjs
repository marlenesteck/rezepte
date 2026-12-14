import { stat } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { stdin, stdout } from "node:process";

function isWithinRoot(root, path) {
  const resolvedRoot = resolve(root);
  const resolvedPath = resolve(path);
  const pathFromRoot = relative(resolvedRoot, resolvedPath);
  return pathFromRoot === "" ||
    (pathFromRoot !== ".." &&
      !pathFromRoot.startsWith(`..${sep}`) &&
      !isAbsolute(pathFromRoot));
}

const VIEW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESID = /^([0-9a-f]+)!s([0-9a-f]{32})$/i;

function personalCid(value) {
  const match = String(value).match(/\/personal\/([0-9a-f]+)\//i);
  return match ? match[1].toUpperCase() : "";
}

function padCid(cid) {
  return cid.toUpperCase().replace(/^0+/, "").padStart(16, "0");
}

function hasPersonalPath(url) {
  const blob = [url.pathname, url.searchParams.get("id") || "", url.searchParams.get("parent") || ""].join(" ");
  return /\/personal\/[0-9a-f]+\//i.test(blob);
}

function opaqueFileUrl(cid, itemHex) {
  const normalizedCid = padCid(cid);
  const id = `${normalizedCid.replace(/^0+/, "")}!s${itemHex.toLowerCase()}`;
  return `https://onedrive.live.com/?cid=${normalizedCid}&id=${encodeURIComponent(id)}&ithint=file%2Cpdf`;
}

export function opaqueOneDriveUrl(value) {
  const url = new URL(String(value || "").trim());
  if (url.hostname.toLowerCase() !== "onedrive.live.com" || !hasPersonalPath(url)) return url.href;
  const resid = String(url.searchParams.get("id") || "").match(RESID);
  const viewId = url.searchParams.get("viewid") || "";
  const cid = url.searchParams.get("cid") || (resid ? resid[1] : "") || personalCid(
    `${url.searchParams.get("id") || ""} ${url.searchParams.get("parent") || ""}`
  );
  const itemHex = resid ? resid[2] : (VIEW_ID.test(viewId) ? viewId.replaceAll("-", "") : "");
  if (!/^[0-9A-F]+$/i.test(cid) || !/^[0-9a-f]{32}$/i.test(itemHex)) {
    throw new Error("The OneDrive URL contains a personal folder path and no file id.");
  }
  return opaqueFileUrl(cid, itemHex);
}

function requireOneDriveUrl(value) {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    throw new Error("The OneDrive file URL is invalid.");
  }
  if (url.protocol !== "https:") {
    throw new Error("The OneDrive file URL must use HTTPS.");
  }
  const hostname = url.hostname.toLowerCase();
  if (hostname !== "onedrive.live.com" && !hostname.endsWith(".sharepoint.com")) {
    throw new Error("The URL must be a OneDrive file URL.");
  }
  return opaqueOneDriveUrl(url.href);
}

async function promptForOneDriveUrl(message) {
  const terminal = createInterface({ input: stdin, output: stdout });
  try {
    return await terminal.question(message);
  } finally {
    terminal.close();
  }
}

export class OneDriveLinkPrompt {
  constructor({
    oneDriveRoot = process.env.REZEPTE_ONEDRIVE_ROOT ||
      process.env.OneDrive ||
      process.env.OneDriveConsumer ||
      process.env.OneDriveCommercial ||
      "",
    outputFolder,
    promptImpl = promptForOneDriveUrl,
  }) {
    this.oneDriveRoot = oneDriveRoot;
    this.outputFolder = outputFolder ? resolve(outputFolder) : "";
    this.prompt = promptImpl;
    this.configured = Boolean(
      this.oneDriveRoot &&
      this.outputFolder &&
      isWithinRoot(this.oneDriveRoot, this.outputFolder)
    );
  }

  async pdfUrl(localFile) {
    if (!this.configured) {
      throw new Error("The PDF output folder must be inside the OneDrive sync root.");
    }
    if (!isWithinRoot(this.outputFolder, localFile)) {
      throw new Error("The PDF must be saved inside the configured OneDrive output folder.");
    }
    const file = resolve(localFile);
    let details;
    try {
      details = await stat(file);
    } catch (error) {
      if (error.code === "ENOENT") throw new Error(`The generated PDF does not exist: ${file}`);
      throw error;
    }
    if (!details.isFile()) {
      throw new Error(`The generated PDF is not a file: ${file}`);
    }

    const message = [
      "Wait until OneDrive has finished syncing this PDF. Open it online in OneDrive",
      "and copy the browser URL (do not create a sharing link).",
      `PDF: ${file}`,
      "Private OneDrive URL: ",
    ].join("\n");
    return requireOneDriveUrl(await this.prompt(message));
  }
}
