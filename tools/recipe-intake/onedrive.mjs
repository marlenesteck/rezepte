import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { opaqueOneDriveUrl } from "./onedrive-link.mjs";

const authRoot = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
const graphRoot = "https://graph.microsoft.com/v1.0";
const defaultTokenPath = () => {
  if (process.env.REZEPTE_GRAPH_TOKEN_PATH) return process.env.REZEPTE_GRAPH_TOKEN_PATH;
  if (process.platform === "win32" && process.env.APPDATA) {
    return resolve(process.env.APPDATA, "Rezepte", "graph-token.json");
  }
  return resolve(homedir(), ".rezepte", "graph-token.json");
};

export function encodeDrivePath(path) {
  const segments = String(path || "").replaceAll("\\", "/").split("/").filter(Boolean);
  if (segments.some((segment) => segment === "." || segment === "..")) {
    throw new Error("OneDrive folder path cannot contain '.' or '..' segments.");
  }
  return segments.map(encodeURIComponent).join("/");
}

export function isWithinRoot(root, path) {
  const resolvedRoot = resolve(root);
  const resolvedPath = resolve(path);
  const pathFromRoot = relative(resolvedRoot, resolvedPath);
  return pathFromRoot === "" ||
    (pathFromRoot !== ".." &&
      !pathFromRoot.startsWith(`..${sep}`) &&
      !isAbsolute(pathFromRoot));
}

export function relativeDrivePath(oneDriveRoot, absolutePath) {
  if (!isWithinRoot(oneDriveRoot, absolutePath)) {
    throw new Error("The path must be inside the OneDrive sync root.");
  }
  return relative(resolve(oneDriveRoot), resolve(absolutePath)).replaceAll("\\", "/");
}

export async function loadGraphToken(tokenPath = defaultTokenPath()) {
  try {
    const data = JSON.parse(await readFile(tokenPath, "utf8"));
    if (!data?.refresh_token || !data?.client_id) return null;
    return data;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export async function saveGraphToken(token, tokenPath = defaultTokenPath()) {
  await mkdir(dirname(tokenPath), { recursive: true });
  const payload = {
    client_id: token.client_id,
    refresh_token: token.refresh_token,
    access_token: token.access_token || "",
    expires_at: token.expires_at || 0,
    saved_at: new Date().toISOString(),
  };
  await writeFile(tokenPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return tokenPath;
}

export class OneDriveClient {
  constructor({
    clientId,
    folder = "",
    linkScope = "",
    fetchImpl = fetch,
    refreshToken = "",
    tokenPath = "",
    onTokenUpdate = null,
  }) {
    this.clientId = clientId;
    this.folder = folder;
    this.linkScope = linkScope;
    this.fetch = fetchImpl;
    this.accessToken = "";
    this.expiresAt = 0;
    this.refreshToken = refreshToken || "";
    this.tokenPath = tokenPath || defaultTokenPath();
    this.onTokenUpdate = onTokenUpdate;
    this.device = null;
    this.loginPromise = null;
    this.loginError = "";
  }

  get configured() {
    return Boolean(
      this.clientId &&
      ["anonymous", "organization", "private"].includes(this.linkScope) &&
      encodeDrivePath(this.folder) !== undefined
    );
  }

  applyTokenResponse(data) {
    if (!data?.access_token) {
      throw new Error("Microsoft sign-in did not return an access token.");
    }
    this.accessToken = data.access_token;
    this.expiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
    if (data.refresh_token) this.refreshToken = data.refresh_token;
  }

  async persistTokens() {
    if (!this.refreshToken || !this.clientId) return;
    const payload = {
      client_id: this.clientId,
      refresh_token: this.refreshToken,
      access_token: this.accessToken,
      expires_at: this.expiresAt,
    };
    await saveGraphToken(payload, this.tokenPath);
    if (this.onTokenUpdate) await this.onTokenUpdate(payload);
  }

  async startLogin() {
    if (!this.configured) {
      throw new Error("Configure a Microsoft Graph client ID and explicit OneDrive link scope first.");
    }
    if (this.loginPromise) return this.deviceInfo();
    const response = await this.fetch(`${authRoot}/devicecode`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: this.clientId,
        scope: "Files.ReadWrite User.Read offline_access",
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(`Microsoft sign-in could not start: ${data.error_description || data.error}`);
    this.device = data;
    this.loginError = "";
    this.loginPromise = this.pollForToken(data).catch((error) => {
      this.loginError = error.message;
      this.loginPromise = null;
      throw error;
    });
    this.loginPromise.catch(() => {});
    return this.deviceInfo();
  }

  /** Interactive device-code login that waits until complete and stores the refresh token. */
  async loginAndStore({ openBrowser = null, log = console.log } = {}) {
    const device = await this.startLogin();
    log(`Microsoft-Anmeldung: Code ${device.userCode}`);
    log(`Seite öffnen: ${device.verificationUri}`);
    if (typeof openBrowser === "function") {
      try {
        await openBrowser(device.verificationUri);
      } catch {
        // Browser open is best-effort during setup.
      }
    }
    await this.loginPromise;
    await this.persistTokens();
    return { status: "authorized", tokenPath: this.tokenPath };
  }

  deviceInfo() {
    return {
      userCode: this.device?.user_code || "",
      verificationUri: this.device?.verification_uri || this.device?.verification_url || "",
      expiresIn: this.device?.expires_in || 0,
    };
  }

  loginStatus() {
    if (this.accessToken && Date.now() < this.expiresAt - 30_000) return { status: "authorized" };
    if (this.loginError) return { status: "error", error: this.loginError };
    if (this.loginPromise) return { status: "pending", ...this.deviceInfo() };
    if (this.refreshToken) return { status: "refreshable" };
    return { status: "signed-out" };
  }

  async pollForToken(device) {
    let interval = Number(device.interval) || 5;
    const deadline = Date.now() + Number(device.expires_in) * 1000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, interval * 1000));
      const response = await this.fetch(`${authRoot}/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          client_id: this.clientId,
          device_code: device.device_code,
        }),
      });
      const data = await response.json();
      if (response.ok && data.access_token) {
        this.applyTokenResponse(data);
        this.loginPromise = null;
        this.device = null;
        return;
      }
      if (data.error === "authorization_pending") continue;
      if (data.error === "slow_down") {
        interval += 5;
        continue;
      }
      throw new Error(`Microsoft sign-in failed: ${data.error_description || data.error}`);
    }
    throw new Error("Microsoft sign-in code expired. Start sign-in again.");
  }

  async refreshAccessToken() {
    if (!this.refreshToken) {
      throw new Error("Kein gespeichertes Microsoft-Konto. Bitte Configure-RecipeIntake.ps1 erneut ausführen und anmelden.");
    }
    const response = await this.fetch(`${authRoot}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: this.clientId,
        refresh_token: this.refreshToken,
        scope: "Files.ReadWrite User.Read offline_access",
      }),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(
        `Microsoft-Anmeldung abgelaufen (${data.error_description || data.error}). Bitte Configure-RecipeIntake.ps1 erneut ausführen.`,
      );
    }
    this.applyTokenResponse(data);
    await this.persistTokens();
  }

  async token() {
    if (this.accessToken && Date.now() < this.expiresAt - 30_000) return this.accessToken;
    if (this.loginPromise) await this.loginPromise;
    if (this.accessToken && Date.now() < this.expiresAt - 30_000) return this.accessToken;
    if (this.refreshToken) {
      await this.refreshAccessToken();
      return this.accessToken;
    }
    throw new Error("Sign in to OneDrive before uploading the PDF.");
  }

  async graphRequest(path, options = {}) {
    const response = await this.fetch(`${graphRoot}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${await this.token()}`,
        ...(options.body instanceof Uint8Array ? { "Content-Type": "application/pdf" } : {}),
        ...options.headers,
      },
    });
    const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(`OneDrive request failed (${response.status}): ${data.error?.message || response.statusText}`);
    }
    return data;
  }

  async uploadPdf(pdfPath, fileName) {
    const encoded = this.encodedFilePath(fileName);
    const existing = await this.getItemByPath(fileName);
    if (existing) throw new Error(`OneDrive already contains '${fileName}'; refusing to overwrite it.`);
    const contents = await readFile(pdfPath);
    return this.graphRequest(`/me/drive/root:/${encoded}:/content`, {
      method: "PUT",
      body: contents,
    });
  }

  encodedFilePath(fileName) {
    const relativePath = [this.folder, fileName].filter(Boolean).join("/");
    const encoded = encodeDrivePath(relativePath);
    if (!encoded) throw new Error("OneDrive upload path is empty.");
    return encoded;
  }

  async getItemByAbsoluteDrivePath(driveRelativePath) {
    const encoded = encodeDrivePath(driveRelativePath);
    const response = await this.fetch(`${graphRoot}/me/drive/root:/${encoded}`, {
      headers: { Authorization: `Bearer ${await this.token()}` },
    });
    if (response.status === 404) return null;
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(`Could not check the OneDrive destination: ${error.error?.message || response.statusText}`);
    }
    return response.json();
  }

  async getItemByPath(fileName) {
    return this.getItemByAbsoluteDrivePath([this.folder, fileName].filter(Boolean).join("/"));
  }

  async matchesLocalFile(filePath, item) {
    const localStat = await stat(filePath);
    if (Number(item.size) !== localStat.size || !item.id) return false;
    const response = await this.fetch(`${graphRoot}/me/drive/items/${encodeURIComponent(item.id)}/content`, {
      headers: { Authorization: `Bearer ${await this.token()}` },
    });
    if (!response.ok) {
      throw new Error(`Could not verify the existing OneDrive PDF (${response.status}): ${response.statusText}`);
    }
    const remoteContents = Buffer.from(await response.arrayBuffer());
    const localContents = await readFile(filePath);
    const digest = (contents) => createHash("sha256").update(contents).digest("hex");
    return digest(remoteContents) === digest(localContents);
  }

  async createShareLink(itemId) {
    if (this.linkScope === "private") {
      const item = await this.graphRequest(`/me/drive/items/${encodeURIComponent(itemId)}?$select=webUrl`);
      return this.requirePrivateWebUrl(item.webUrl);
    }
    const scope = this.linkScope;
    const result = await this.graphRequest(`/me/drive/items/${encodeURIComponent(itemId)}/createLink`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "view", scope }),
    });
    const url = result.link?.webUrl;
    if (typeof url !== "string" || !url.startsWith("https://")) {
      throw new Error("Microsoft Graph did not return an HTTPS sharing URL.");
    }
    return url;
  }

  async pdfUrl(item) {
    if (this.linkScope !== "private") return this.createShareLink(item.id);
    if (item.webUrl) return this.requirePrivateWebUrl(item.webUrl);
    return this.createShareLink(item.id);
  }

  requirePrivateWebUrl(value) {
    let url;
    try {
      url = new URL(String(value || ""));
    } catch {
      throw new Error("Microsoft Graph did not return a valid private OneDrive URL.");
    }
    if (url.protocol !== "https:") {
      throw new Error("The private OneDrive URL must use HTTPS.");
    }
    return opaqueOneDriveUrl(url.href);
  }
}

/**
 * Resolves a private webUrl for a PDF written into the local OneDrive sync folder
 * by polling Microsoft Graph until the synced item appears.
 */
export class OneDriveSyncUrlResolver {
  constructor({
    client,
    oneDriveRoot,
    outputFolder,
    pollIntervalMs = 3000,
    timeoutMs = 5 * 60 * 1000,
    allowUrlPaste = process.env.REZEPTE_ALLOW_URL_PASTE === "1",
    pasteFallback = null,
  }) {
    this.client = client;
    this.oneDriveRoot = oneDriveRoot ? resolve(oneDriveRoot) : "";
    this.outputFolder = outputFolder ? resolve(outputFolder) : "";
    this.pollIntervalMs = pollIntervalMs;
    this.timeoutMs = timeoutMs;
    this.allowUrlPaste = allowUrlPaste;
    this.pasteFallback = pasteFallback;
    this.configured = Boolean(
      this.client?.clientId &&
      this.client.refreshToken &&
      this.oneDriveRoot &&
      this.outputFolder &&
      isWithinRoot(this.oneDriveRoot, this.outputFolder)
    );
  }

  static async fromEnvironment(options = {}) {
    const tokenPath = options.tokenPath || defaultTokenPath();
    const stored = await loadGraphToken(tokenPath);
    const clientId = options.clientId || process.env.REZEPTE_GRAPH_CLIENT_ID || stored?.client_id || "";
    const oneDriveRoot = options.oneDriveRoot ||
      process.env.REZEPTE_ONEDRIVE_ROOT ||
      process.env.OneDrive ||
      process.env.OneDriveConsumer ||
      process.env.OneDriveCommercial ||
      "";
    const outputFolder = options.outputFolder || process.env.REZEPTE_PDF_OUTPUT || "";
    const folder = outputFolder && oneDriveRoot && isWithinRoot(oneDriveRoot, outputFolder)
      ? relativeDrivePath(oneDriveRoot, outputFolder)
      : (process.env.REZEPTE_ONEDRIVE_FOLDER || "");
    const client = new OneDriveClient({
      clientId,
      folder,
      linkScope: "private",
      refreshToken: stored?.refresh_token || "",
      tokenPath,
      fetchImpl: options.fetchImpl || fetch,
    });
    if (stored?.access_token && stored?.expires_at) {
      client.accessToken = stored.access_token;
      client.expiresAt = Number(stored.expires_at) || 0;
    }
    return new OneDriveSyncUrlResolver({
      client,
      oneDriveRoot,
      outputFolder,
      pollIntervalMs: options.pollIntervalMs,
      timeoutMs: options.timeoutMs,
      allowUrlPaste: options.allowUrlPaste,
      pasteFallback: options.pasteFallback,
    });
  }

  async pdfUrl(localFile) {
    if (!this.configured) {
      throw new Error(
        "OneDrive Graph ist nicht eingerichtet. Bitte tools\\recipe-intake\\Configure-RecipeIntake.ps1 ausführen und Microsoft anmelden.",
      );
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
    if (!details.isFile()) throw new Error(`The generated PDF is not a file: ${file}`);

    const drivePath = relativeDrivePath(this.oneDriveRoot, file);
    const deadline = Date.now() + this.timeoutMs;
    let lastError = "";
    while (Date.now() < deadline) {
      try {
        const item = await this.client.getItemByAbsoluteDrivePath(drivePath);
        if (item?.webUrl && Number(item.size) === details.size) {
          return this.client.requirePrivateWebUrl(item.webUrl);
        }
        if (item?.webUrl) {
          // Size may still be catching up; accept matching path after first sighting if size is close.
          const localStat = await stat(file);
          if (Number(item.size) === localStat.size) {
            return this.client.requirePrivateWebUrl(item.webUrl);
          }
        }
        lastError = item ? "Datei gefunden, Sync noch nicht abgeschlossen." : "Datei in OneDrive noch nicht sichtbar.";
      } catch (error) {
        lastError = error.message;
      }
      await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
    }

    if (this.allowUrlPaste && this.pasteFallback) {
      console.log(`Graph-Lookup fehlgeschlagen (${lastError}). Notfall: URL manuell einfügen.`);
      return this.pasteFallback.pdfUrl(localFile);
    }
    throw new Error(
      `OneDrive-URL konnte nicht automatisch ermittelt werden (${lastError}). ` +
      "Anmeldung mit Configure-RecipeIntake.ps1 prüfen oder REZEPTE_ALLOW_URL_PASTE=1 setzen.",
    );
  }
}
