import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OneDriveLinkPrompt, opaqueOneDriveUrl } from "./onedrive-link.mjs";

test("folder paths in OneDrive browser URLs are replaced with the file id", () => {
  const pasted = "https://onedrive.live.com/my?viewid=b36b287d-d403-48d5-b49b-059cbe5256fc&id=%2Fpersonal%2F0123456789ABCDEF%2FDocuments%2FRezepte%2Ffile.pdf&parent=%2Fpersonal%2F0123456789ABCDEF%2FDocuments%2FRezepte";
  assert.equal(
    opaqueOneDriveUrl(pasted),
    "https://onedrive.live.com/?cid=0123456789ABCDEF&id=123456789ABCDEF!sb36b287dd40348d5b49b059cbe5256fc&ithint=file%2Cpdf"
  );
  assert.equal(
    opaqueOneDriveUrl("https://onedrive.live.com/?id=private-item"),
    "https://onedrive.live.com/?id=private-item"
  );
  assert.throws(
    () => opaqueOneDriveUrl("https://onedrive.live.com/my?id=%2Fpersonal%2F0123456789ABCDEF%2FDocuments%2Ffile.pdf"),
    /personal folder path/
  );
});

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
