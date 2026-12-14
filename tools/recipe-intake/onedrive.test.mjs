import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OneDriveClient } from "./onedrive.mjs";

test("OneDrive upload refuses existing files, uploads new PDFs and creates the configured link", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-onedrive-test-"));
  const pdfPath = join(directory, "02-001 Recipe.pdf");
  await writeFile(pdfPath, Buffer.from("%PDF-test"));
  const requests = [];
  let uploaded = false;
  const client = new OneDriveClient({
    clientId: "test-client",
    folder: "Recipes/Ungekocht",
    linkScope: "anonymous",
    fetchImpl: async (url, options = {}) => {
      requests.push({ url: String(url), options });
      if (String(url).endsWith("/root:/Recipes/Ungekocht/02-001%20Recipe.pdf")) {
        return uploaded
          ? { ok: true, status: 200, statusText: "OK", json: async () => ({ id: "item-123" }) }
          : { ok: false, status: 404, statusText: "Not Found", json: async () => ({}) };
      }
      if (String(url).endsWith(":/content")) {
        uploaded = true;
        return { ok: true, status: 201, statusText: "Created", json: async () => ({ id: "item-123" }) };
      }
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({ link: { webUrl: "https://1drv.ms/test" } }),
      };
    },
  });
  client.accessToken = "test-token";
  client.expiresAt = Date.now() + 60_000;
  try {
    const item = await client.uploadPdf(pdfPath, "02-001 Recipe.pdf");
    const shareUrl = await client.createShareLink(item.id);
    assert.equal(item.id, "item-123");
    assert.equal(shareUrl, "https://1drv.ms/test");
    assert.equal(requests[1].options.method, "PUT");
    assert.equal(requests[2].options.method, "POST");
    assert.deepEqual(JSON.parse(requests[2].options.body), { type: "view", scope: "anonymous" });
    await assert.rejects(() => client.uploadPdf(pdfPath, "02-001 Recipe.pdf"), /refusing to overwrite/i);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("OneDrive requires an explicit sharing scope and rejects traversal paths", () => {
  assert.equal(new OneDriveClient({ clientId: "id", folder: "Recipes", linkScope: "" }).configured, false);
  assert.throws(() => new OneDriveClient({
    clientId: "id",
    folder: "../private",
    linkScope: "anonymous",
  }).configured, /cannot contain/);
});

test("private OneDrive mode uses the authenticated item's HTTPS web URL", async () => {
  const requests = [];
  const client = new OneDriveClient({
    clientId: "test-client",
    folder: "Recipes",
    linkScope: "private",
    fetchImpl: async (url) => {
      requests.push(String(url));
      return { ok: true, status: 200, statusText: "OK", json: async () => ({}) };
    },
  });
  assert.equal(client.configured, true);
  assert.equal(await client.pdfUrl({ id: "item-123", webUrl: "https://onedrive.live.com/private-item" }), "https://onedrive.live.com/private-item");
  assert.equal(
    await client.pdfUrl({
      id: "item-123",
      webUrl: "https://onedrive.live.com/my?viewid=b36b287d-d403-48d5-b49b-059cbe5256fc&id=%2Fpersonal%2F0123456789ABCDEF%2FDocuments%2Ffile.pdf",
    }),
    "https://onedrive.live.com/?cid=0123456789ABCDEF&id=123456789ABCDEF!sb36b287dd40348d5b49b059cbe5256fc&ithint=file%2Cpdf"
  );
  await assert.rejects(() => client.pdfUrl({ id: "item-123", webUrl: "http://example.test/private" }), /must use HTTPS/);
  assert.deepEqual(requests, []);
});

test("private OneDrive retry reuses only an exact PDF match", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-onedrive-match-test-"));
  const pdfPath = join(directory, "recipe.pdf");
  const localPdf = Buffer.from("%PDF-test");
  await writeFile(pdfPath, localPdf);
  let remotePdf = localPdf;
  const client = new OneDriveClient({
    clientId: "test-client",
    folder: "Recipes",
    linkScope: "private",
    fetchImpl: async (url) => {
      if (String(url).endsWith("/root:/Recipes/recipe.pdf")) {
        return { ok: true, status: 200, statusText: "OK", json: async () => ({ id: "item-123", size: localPdf.length }) };
      }
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        arrayBuffer: async () => remotePdf,
      };
    },
  });
  client.accessToken = "test-token";
  client.expiresAt = Date.now() + 60_000;
  try {
    const item = await client.getItemByPath("recipe.pdf");
    assert.equal(await client.matchesLocalFile(pdfPath, item), true);
    remotePdf = Buffer.from("NOT-PDF!!");
    assert.equal(remotePdf.length, localPdf.length);
    assert.equal(await client.matchesLocalFile(pdfPath, item), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Microsoft device sign-in keeps the access token in memory", async () => {
  const requests = [];
  const client = new OneDriveClient({
    clientId: "public-client-id",
    folder: "Recipes",
    linkScope: "organization",
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      return requests.length === 1
        ? {
            ok: true,
            json: async () => ({
              device_code: "device-secret",
              user_code: "USER-CODE",
              verification_uri: "https://microsoft.com/devicelogin",
              expires_in: 30,
              interval: 1,
            }),
          }
        : {
            ok: true,
            json: async () => ({
              access_token: "access-secret",
              refresh_token: "refresh-secret",
              expires_in: 3600,
            }),
          };
    },
  });
  const device = await client.startLogin();
  assert.equal(device.userCode, "USER-CODE");
  assert.equal(device.verificationUri, "https://microsoft.com/devicelogin");
  for (let attempt = 0; attempt < 20 && client.loginStatus().status !== "authorized"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.deepEqual(client.loginStatus(), { status: "authorized" });
  assert.equal(requests.length, 2);
  assert.equal(client.refreshToken, "refresh-secret");
  assert.doesNotMatch(JSON.stringify(client.loginStatus()), /access-secret|device-secret|refresh-secret/);
});

test("refresh token renews the access token and persists it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-graph-refresh-"));
  const tokenPath = join(directory, "graph-token.json");
  const requests = [];
  const client = new OneDriveClient({
    clientId: "public-client-id",
    folder: "Recipes",
    linkScope: "private",
    refreshToken: "old-refresh",
    tokenPath,
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), body: String(options.body || "") });
      return {
        ok: true,
        json: async () => ({
          access_token: "new-access",
          refresh_token: "new-refresh",
          expires_in: 3600,
        }),
      };
    },
  });
  try {
    assert.equal(await client.token(), "new-access");
    assert.equal(client.refreshToken, "new-refresh");
    const saved = JSON.parse(await readFile(tokenPath, "utf8"));
    assert.equal(saved.refresh_token, "new-refresh");
    assert.equal(saved.client_id, "public-client-id");
    assert.match(requests[0].body, /grant_type=refresh_token/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("sync URL resolver polls Graph for the private webUrl", async () => {
  const { OneDriveSyncUrlResolver } = await import("./onedrive.mjs");
  const directory = await mkdtemp(join(tmpdir(), "recipe-sync-url-"));
  const root = join(directory, "OneDrive");
  const output = join(root, "Recipes");
  const pdfPath = join(output, "06-001 Lachs.pdf");
  await mkdir(output, { recursive: true });
  await writeFile(pdfPath, Buffer.from("%PDF-sync"));
  let polls = 0;
  const client = new OneDriveClient({
    clientId: "id",
    folder: "Recipes",
    linkScope: "private",
    refreshToken: "refresh",
    tokenPath: join(directory, "graph-token.json"),
    fetchImpl: async (url) => {
      if (String(url).includes("/token")) {
        return {
          ok: true,
          json: async () => ({ access_token: "access", expires_in: 3600, refresh_token: "refresh" }),
        };
      }
      polls += 1;
      if (polls < 2) {
        return { ok: false, status: 404, statusText: "Not Found", json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({
          id: "item-1",
          size: Buffer.from("%PDF-sync").length,
          webUrl: "https://onedrive.live.com/private-lachs",
        }),
      };
    },
  });
  const resolver = new OneDriveSyncUrlResolver({
    client,
    oneDriveRoot: root,
    outputFolder: output,
    pollIntervalMs: 10,
    timeoutMs: 1000,
  });
  try {
    assert.equal(resolver.configured, true);
    assert.equal(await resolver.pdfUrl(pdfPath), "https://onedrive.live.com/private-lachs");
    assert.ok(polls >= 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
