import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(new URL("./Get-OneDriveWebUrl.ps1", import.meta.url));

function isWithinRoot(root, path) {
  const resolvedRoot = resolve(root);
  const resolvedPath = resolve(path);
  const pathFromRoot = relative(resolvedRoot, resolvedPath);
  return pathFromRoot === "" ||
    (pathFromRoot !== ".." &&
      !pathFromRoot.startsWith(`..${sep}`) &&
      !isAbsolute(pathFromRoot));
}

function requireHttpsUrl(value) {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    throw new Error("Microsoft Graph did not return a valid OneDrive web URL.");
  }
  if (url.protocol !== "https:") {
    throw new Error("The OneDrive web URL must use HTTPS.");
  }
  return url.href;
}

export class OneDriveSyncClient {
  constructor({
    oneDriveRoot = process.env.REZEPTE_ONEDRIVE_ROOT ||
      process.env.OneDrive ||
      process.env.OneDriveConsumer ||
      process.env.OneDriveCommercial ||
      "",
    outputFolder,
    powershellPath = process.platform === "win32" ? "pwsh.exe" : "pwsh",
    spawnSyncImpl = spawnSync,
  }) {
    this.oneDriveRoot = oneDriveRoot;
    this.outputFolder = outputFolder ? resolve(outputFolder) : "";
    this.powershellPath = powershellPath;
    this.spawnSync = spawnSyncImpl;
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

    const resultDirectory = await mkdtemp(join(tmpdir(), "recipe-oneDrive-"));
    const resultPath = join(resultDirectory, "web-url.txt");
    try {
      const result = this.spawnSync(this.powershellPath, [
        "-NoLogo",
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        scriptPath,
        "-LocalFile",
        resolve(localFile),
        "-OneDriveRoot",
        resolve(this.oneDriveRoot),
        "-ResultPath",
        resultPath,
      ], { stdio: "inherit" });

      if (result.error) {
        throw new Error(`Could not start Microsoft Graph PowerShell: ${result.error.message}`);
      }
      if (result.status !== 0) {
        throw new Error(`Could not confirm OneDrive synchronization (PowerShell exit ${result.status}).`);
      }

      return requireHttpsUrl(await readFile(resultPath, "utf8"));
    } finally {
      await rm(resultDirectory, { recursive: true, force: true });
    }
  }
}
