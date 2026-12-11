import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OneDriveLinkPrompt } from "./onedrive-link.mjs";

test("OneDrive link prompt accepts private file URLs from the configured sync folder", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-oneDrive-link-test-"));
  const root = join(directory, "OneDrive");
  const output = join(root, "Documents", "Recipes");
  const pdfPath = join(output, "01-001 Recipe.pdf");
  const expectedUrl = "https://onedrive.live.com/?id=private-item";
  let promptText = "";
  const client = new OneDriveLinkPrompt({
    oneDriveRoot: root,
    outputFolder: output,
    promptImpl: async (message) => {
      promptText = message;
      return expectedUrl;
    },
  });
  try {
    await mkdir(output, { recursive: true });
    await writeFile(pdfPath, "%PDF-test", "utf8");
    assert.equal(client.configured, true);
    assert.equal(await client.pdfUrl(pdfPath), expectedUrl);
    assert.match(promptText, /Wait until OneDrive has finished syncing/);
    assert.match(promptText, /do not create a sharing link/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("OneDrive link prompt rejects unsafe URLs and paths outside the synced output folder", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-oneDrive-link-invalid-"));
  const root = join(directory, "OneDrive");
  const output = join(root, "Recipes");
  const pdfPath = join(output, "recipe.pdf");
  const client = new OneDriveLinkPrompt({
    oneDriveRoot: root,
    outputFolder: output,
    promptImpl: async () => "http://onedrive.live.com/recipe",
  });
  const outsideClient = new OneDriveLinkPrompt({
    oneDriveRoot: root,
    outputFolder: join(directory, "outside"),
    promptImpl: async () => "https://onedrive.live.com/recipe",
  });
  try {
    await mkdir(output, { recursive: true });
    await writeFile(pdfPath, "%PDF-test", "utf8");
    await assert.rejects(() => client.pdfUrl(pdfPath), /must use HTTPS/);
    await assert.rejects(() => client.pdfUrl(join(directory, "outside.pdf")), /inside the configured OneDrive output folder/);
    await assert.rejects(() => outsideClient.pdfUrl(pdfPath), /inside the OneDrive sync root/);
    const invalidHost = new OneDriveLinkPrompt({
      oneDriveRoot: root,
      outputFolder: output,
      promptImpl: async () => "https://example.test/recipe",
    });
    await assert.rejects(() => invalidHost.pdfUrl(pdfPath), /must be a OneDrive file URL/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
