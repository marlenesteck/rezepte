import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";

const authRoot = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
const graphRoot = "https://graph.microsoft.com/v1.0";

function encodeDrivePath(path) {
  const segments = String(path || "").replaceAll("\\", "/").split("/").filter(Boolean);
  if (segments.some((segment) => segment === "." || segment === "..")) {
    throw new Error("OneDrive folder path cannot contain '.' or '..' segments.");
  }
  return segments.map(encodeURIComponent).join("/");
}

export class OneDriveClient {
  constructor({ clientId, folder = "", linkScope = "", fetchImpl = fetch }) {
    this.clientId = clientId;
    this.folder = folder;
    this.linkScope = linkScope;
    this.fetch = fetchImpl;
    this.accessToken = "";
    this.expiresAt = 0;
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
        this.accessToken = data.access_token;
        this.expiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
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

  async token() {
    if (this.accessToken && Date.now() < this.expiresAt - 30_000) return this.accessToken;
    if (this.loginPromise) await this.loginPromise;
    if (this.accessToken && Date.now() < this.expiresAt - 30_000) return this.accessToken;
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
    const { readFile } = await import("node:fs/promises");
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

  async getItemByPath(fileName) {
    const encoded = this.encodedFilePath(fileName);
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
    return url.href;
  }
}
