import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OneDriveSyncClient } from "./onedrive-sync.mjs";

test("OneDrive sync reader only accepts files in its configured synced output folder", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-oneDrive-sync-test-"));
  const root = join(directory, "OneDrive");
  const output = join(root, "Documents", "Recipes");
  const pdfPath = join(output, "01-001 Recipe.pdf");
  let resultPath;
  let command;
  const client = new OneDriveSyncClient({
    oneDriveRoot: root,
    outputFolder: output,
    spawnSyncImpl(commandName, args) {
      command = commandName;
      resultPath = args[args.indexOf("-ResultPath") + 1];
      writeFileSync(resultPath, "https://onedrive.example/private-item", "utf8");
      return { status: 0 };
    },
  });
  try {
    assert.equal(client.configured, true);
    assert.equal(await client.pdfUrl(pdfPath), "https://onedrive.example/private-item");
    assert.equal(command, process.platform === "win32" ? "pwsh.exe" : "pwsh");
    await assert.rejects(() => client.pdfUrl(join(directory, "outside.pdf")), /inside the configured OneDrive output folder/);
    await assert.rejects(() => readFile(resultPath), { code: "ENOENT" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("OneDrive sync reader rejects non-HTTPS URLs and folders outside the sync root", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-oneDrive-sync-invalid-"));
  const root = join(directory, "OneDrive");
  const output = join(root, "Recipes");
  const pdfPath = join(output, "recipe.pdf");
  const client = new OneDriveSyncClient({
    oneDriveRoot: root,
    outputFolder: output,
    spawnSyncImpl(_command, args) {
      writeFileSync(args[args.indexOf("-ResultPath") + 1], "http://example.test/recipe", "utf8");
      return { status: 0 };
    },
  });
  const outsideClient = new OneDriveSyncClient({
    oneDriveRoot: root,
    outputFolder: join(directory, "outside"),
  });
  try {
    await assert.rejects(() => client.pdfUrl(pdfPath), /must use HTTPS/);
    assert.equal(outsideClient.configured, false);
    await assert.rejects(() => outsideClient.pdfUrl(pdfPath), /inside the OneDrive sync root/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
