import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createProgress, openInboxFolder, processIncomingBatch } from "./batch.mjs";

test("progress names the reader and rewrites the line while a photo is still reading", () => {
  const chunks = [];
  const stream = { isTTY: true, write: (chunk) => { chunks.push(chunk); return true; } };
  const progress = createProgress(stream);
  progress.show(1, "Foto 1/1 · gemini-3.5-flash", { hold: true });
  progress.show(1, "Foto 1/1 · gemini-3.8-flash", { hold: true });
  progress.show(1, "Foto 1/1 · paddle+windows");
  progress.show(1, "05-075 · Chateaubriand", { done: true });
  const text = chunks.join("");
  assert.match(text, /Foto 1\/1 · gemini-3\.5-flash/);
  assert.match(text, /Foto 1\/1 · gemini-3\.8-flash/);
  assert.match(text, /Foto 1\/1 · paddle\+windows/);
  assert.match(text, /05-075 · Chateaubriand\n$/);
  assert.match(text, /\r\x1b\[2K/);

  const plain = [];
  createProgress({ isTTY: false, write: (chunk) => plain.push(chunk) })
    .show(2, "im OneDrive-Ordner", { done: true });
  assert.equal(plain.length, 1);
  assert.match(plain[0], /^ {2}●●··· {2}PDF {7}im OneDrive-Ordner\n$/);
});

test("requests a visible Windows Explorer window for the inbox and reports launch errors", async () => {
  const inbox = "C:\\Rezepte, Weine & Restaurants\\Incoming";
  let detached = false;
  const launch = (command, args, options) => {
    assert.equal(command, "explorer.exe");
    assert.deepEqual(args, ["/n,", inbox]);
    assert.equal(options.detached, true);
    assert.notEqual(options.windowsHide, true);
    const child = new EventEmitter();
    child.unref = () => { detached = true; };
    queueMicrotask(() => child.emit("spawn"));
    return child;
  };
  await openInboxFolder(inbox, { platformName: "win32", launch });
  assert.equal(detached, true);

  const failedLaunch = () => {
    const child = new EventEmitter();
    queueMicrotask(() => child.emit("error", new Error("Explorer fehlt")));
    return child;
  };
  await assert.rejects(openInboxFolder(inbox, { platformName: "win32", launch: failedLaunch }), /Explorer fehlt/);
});

test("Windows launcher reads UTF-8 settings and displays German correctly", {
  skip: process.platform !== "win32",
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-launcher-test-"));
  try {
    const settingsDirectory = join(directory, "Rezepte");
    await mkdir(settingsDirectory);
    await writeFile(join(settingsDirectory, "recipe-intake-settings.ps1"), [
      "Write-Host 'Prüfung: äöü'",
      `$env:REZEPTE_GRAPH_TOKEN_PATH = '${join(directory, "missing-token.json").replaceAll("'", "''")}'`,
    ].join("\n"), "utf8");
    const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const runner = fileURLToPath(new URL("./Process-RecipeIntake.ps1", import.meta.url));
    const result = spawnSync(powershell, [
      "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", runner, "rezepte-intake://process",
    ], { encoding: "utf8", input: "\r\n", env: { ...process.env, APPDATA: directory }, timeout: 30000 });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /Prüfung: äöü/);
    assert.match(result.stdout, /Enter-Taste drücken/);
    assert.equal((result.stdout.match(/Enter-Taste drücken/g) || []).length, 1);
    assert.doesNotMatch(result.stdout, /Ã|�/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Windows launcher maximizes its own console or displays a fallback warning", {
  skip: process.platform !== "win32",
}, () => {
  const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const runner = fileURLToPath(new URL("./Process-RecipeIntake.ps1", import.meta.url));
  const script = `
    $ErrorActionPreference = "Stop"
    Microsoft.PowerShell.Utility\\Add-Type -TypeDefinition @'
      namespace RecipeIntake {
        public static class ConsoleWindow {
          public static bool Maximized;
          public static System.IntPtr GetConsoleWindow() { return new System.IntPtr(1); }
          public static bool IsWindowVisible(System.IntPtr window) {
            return System.Environment.GetEnvironmentVariable("TEST_CONSOLE_VISIBLE") == "1";
          }
          public static bool ShowWindow(System.IntPtr window, int command) {
            Maximized = window == new System.IntPtr(1) && command == 3;
            return true;
          }
          public static bool IsZoomed(System.IntPtr window) { return Maximized; }
        }
      }
'@
    function Add-Type { param($Namespace, $Name, $MemberDefinition) }
    $source = [System.IO.File]::ReadAllText($env:TEST_RUNNER, [System.Text.Encoding]::UTF8)
    $tokens = $null; $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw "Invalid launcher script" }
    $fn = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq "Maximize-ConsoleWindow" }, $true)
    if (-not $fn) { throw "Maximize-ConsoleWindow is missing" }
    . ([ScriptBlock]::Create($fn.Extent.Text.Replace('[Console]::IsOutputRedirected', '$false')))
    Maximize-ConsoleWindow
    if ($env:TEST_CONSOLE_VISIBLE -eq "1" -and -not [RecipeIntake.ConsoleWindow]::Maximized) { throw "Window was not maximized" }
  `;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  for (const visible of ["1", "0"]) {
    const result = spawnSync(powershell, ["-NoProfile", "-EncodedCommand", encoded], {
      encoding: "utf8",
      env: { ...process.env, TEST_RUNNER: runner, TEST_CONSOLE_VISIBLE: visible },
      timeout: 30000,
    });
    assert.equal(result.status, 0, result.stderr);
    const output = result.stdout + result.stderr;
    if (visible === "0") assert.match(output, /Fenster konnte nicht automatisch maximiert werden/);
    else assert.doesNotMatch(output, /Fenster konnte nicht automatisch maximiert werden/);
  }
});

test("Windows launcher disables quick edit and mouse input in Windows PowerShell 5.1", {
  skip: process.platform !== "win32",
}, () => {
  const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const runner = fileURLToPath(new URL("./Process-RecipeIntake.ps1", import.meta.url));
  const script = `
    $ErrorActionPreference = "Stop"
    $source = [System.IO.File]::ReadAllText($env:TEST_RUNNER, [System.Text.Encoding]::UTF8)
    $tokens = $null; $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw "Invalid launcher script" }
    foreach ($name in @("Initialize-ConsoleInput", "Get-ListeningConsoleMode")) {
      $fn = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name }, $true)
      if (-not $fn) { throw "$name is missing" }
      . ([ScriptBlock]::Create($fn.Extent.Text))
    }
    if (-not (Initialize-ConsoleInput)) { throw "Console input binding did not compile" }
    $cases = @(
      @(0x01F7, 0x01A7),
      @(0x0007, 0x0087),
      @(0x0000, 0x0080)
    )
    foreach ($case in $cases) {
      $result = Get-ListeningConsoleMode $case[0]
      if ($result -isnot [uint32]) { throw "Expected UInt32, got $($result.GetType().FullName)" }
      if ($result -ne $case[1]) { throw "Mode $($case[0]) became $result instead of $($case[1])" }
    }
  `;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const result = spawnSync(powershell, ["-NoProfile", "-EncodedCommand", encoded], {
    encoding: "utf8",
    env: { ...process.env, TEST_RUNNER: runner },
    timeout: 30000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("empty inbox Enter prompt reads the console and fails clearly without a keyboard", () => {
  const batchUrl = pathToFileURL(fileURLToPath(new URL("./batch.mjs", import.meta.url))).href;
  const run = (input) => spawnSync(process.execPath, [
    "--input-type=module",
    "-e",
    `import { promptEnter } from ${JSON.stringify(batchUrl)}; await promptEnter("Weiter: "); console.log("ANGEGEBEN");`,
  ], { encoding: "utf8", input, timeout: 15000 });

  const answered = run("\n");
  assert.equal(answered.status, 0, answered.stderr);
  assert.match(answered.stdout, /ANGEGEBEN/);

  const closed = run("");
  assert.notEqual(closed.status, 0);
  assert.match(closed.stderr, /Enter-Taste konnte nicht gelesen werden/);
  assert.doesNotMatch(closed.stderr, /unsettled top-level await/);
});

test("Windows launcher moves a Windows Terminal tab into the classic console host and keeps Node on console input", {
  skip: process.platform !== "win32",
}, () => {
  const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const runner = fileURLToPath(new URL("./Process-RecipeIntake.ps1", import.meta.url));
  const source = readFileSync(runner, "utf8");
  assert.doesNotMatch(source, /\$null\s*\|\s*&\s*\$node/);
  assert.match(source, /&\s*\$node\.Source\s+\$batchScript/);
  assert.match(source, /conhost\.exe/);
  const script = `
    $ErrorActionPreference = "Stop"
    $source = [System.IO.File]::ReadAllText($env:TEST_RUNNER, [System.Text.Encoding]::UTF8)
    $tokens = $null; $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw "Invalid launcher script" }
    foreach ($name in @("Test-ShouldRelaunchInConhost", "Initialize-ConsoleHostInfo", "Get-ConsoleWindowClass")) {
      $fn = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name }, $true)
      if (-not $fn) { throw "$name is missing" }
      . ([ScriptBlock]::Create($fn.Extent.Text))
    }
    $cases = @(
      @("PseudoConsoleWindow", "", $true),
      @("PseudoConsoleWindow", "1", $false),
      @("ConsoleWindowClass", "", $false),
      @("", "", $false)
    )
    foreach ($case in $cases) {
      $result = Test-ShouldRelaunchInConhost -WindowClass $case[0] -RelaunchMarker $case[1]
      if ($result -ne $case[2]) { throw "Case $($case[0])/$($case[1]) became $result" }
    }
    if (-not (Initialize-ConsoleHostInfo)) { throw "Console host binding did not compile" }
    $class = Get-ConsoleWindowClass
    if ($null -eq $class) { throw "Get-ConsoleWindowClass returned nothing" }
  `;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const result = spawnSync(powershell, ["-NoProfile", "-EncodedCommand", encoded], {
    encoding: "utf8",
    env: { ...process.env, TEST_RUNNER: runner },
    timeout: 30000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

function git(directory, ...args) {
  return execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
}

async function createRepository(directory) {
  const repository = join(directory, "repository");
  const remote = join(directory, "remote.git");
  await mkdir(join(repository, "data"), { recursive: true });
  execFileSync("git", ["init", "--initial-branch=main", repository], { stdio: "ignore" });
  execFileSync("git", ["init", "--bare", remote], { stdio: "ignore" });
  git(repository, "config", "user.name", "Recipe Test");
  git(repository, "config", "user.email", "recipe-test@example.invalid");
  const initialIndex = [
    "{",
    '  "themes": {},',
    '  "recipes": [',
    '    {"code":"00-001","title":"Existing","theme":0,"keywords":"[legacy]"},',
    '    {"code":"00-002","title":"Second","theme":0}',
    "  ]",
    "}",
    "",
  ].join("\n");
  await writeFile(join(repository, "data", "recipes.json"), initialIndex, "utf8");
  git(repository, "add", "data/recipes.json");
  git(repository, "commit", "-m", "Initial index");
  git(repository, "remote", "add", "origin", remote);
  git(repository, "push", "-u", "origin", "main");
  return { repository, remote, indexPath: join(repository, "data", "recipes.json"), initialIndex };
}

test("batch treats multiple photos as one private recipe and retains inputs until main push succeeds", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-batch-test-"));
  const { repository, remote, indexPath, initialIndex } = await createRepository(directory);
  const intakeRoot = join(directory, "intake");
  const inbox = join(intakeRoot, "incoming");
  const output = join(intakeRoot, "output");
  await mkdir(inbox, { recursive: true });
  const later = join(inbox, "page-2.jpg");
  const earlier = join(inbox, "page-1.jpg");
  await writeFile(later, "later photo");
  await writeFile(earlier, "earlier photo");
  await utimes(earlier, new Date("2025-01-01T00:00:00Z"), new Date("2025-01-01T00:00:00Z"));
  await utimes(later, new Date("2025-01-02T00:00:00Z"), new Date("2025-01-02T00:00:00Z"));
  const state = { ocrCalls: 0, pdfSourceCount: 0, pushCalls: 0, finalPdfPath: "" };
  const oneDrive = {
    configured: true,
    async pdfUrl(path) {
      assert.equal(dirname(path), output);
      state.finalPdfPath = path;
      assert.equal(await readFile(path, "utf8"), "%PDF-test");
      return "https://onedrive.example/private-item";
    },
  };
  const dependencies = {
    async ocr(path) {
      state.ocrCalls += 1;
      const photo = await readFile(path, "utf8");
      return photo === "earlier photo"
        ? "Brioche mit Rührei\nDas brauchts für 2 Personen\n2 Eier\nUnd so wirds gemacht\nEier braten."
        : "Zutaten:\n2 Scheiben Brioche\nZubereitung:\nBrioche rösten.";
    },
    async generatePdf(recipe, heroPath, destination, sourcePaths) {
      assert.equal(recipe.theme, 1);
      assert.match(await readFile(heroPath, "utf8"), /earlier photo/);
      state.pdfSourceCount = sourcePaths.length;
      await writeFile(destination, "%PDF-test");
    },
    async pushMain(root, commit) {
      state.pushCalls += 1;
      if (state.pushCalls === 1) throw new Error("Temporary network failure");
      return import("./publisher.mjs").then(({ pushMain }) => pushMain(root, commit));
    },
  };
  try {
    await assert.rejects(() => processIncomingBatch({
      repoRoot: repository,
      intakeRoot,
      inbox,
      indexPath,
      pdfOutput: output,
      oneDrive,
      publishEnabled: true,
      dependencies,
    }), /Temporary network failure/);
    assert.deepEqual((await readdir(inbox)).sort(), ["page-1.jpg", "page-2.jpg"]);
    assert.equal(state.ocrCalls, 2);
    assert.equal(state.pdfSourceCount, 1);

    const result = await processIncomingBatch({
      repoRoot: repository,
      intakeRoot,
      inbox,
      indexPath,
      pdfOutput: output,
      oneDrive,
      publishEnabled: true,
      dependencies,
    });
    assert.equal(result.code, "01-001");
    assert.equal(result.deleted, 2);
    assert.deepEqual(await readdir(inbox), []);
    assert.equal(await readFile(state.finalPdfPath, "utf8"), "%PDF-test");
    assert.equal(state.ocrCalls, 2);
    const indexText = await readFile(indexPath, "utf8");
    const updatedIndex = JSON.parse(indexText);
    assert.equal(updatedIndex.recipes.length, 3);
    assert.equal(updatedIndex.recipes[2].pdfUrl, "https://onedrive.example/private-item");
    assert.equal(indexText.split("\n").length, initialIndex.split("\n").length + 1);
    assert.match(git(directory, "--git-dir", remote, "show", "main:data/recipes.json"), /01-001/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("batch reports an empty incoming folder without requiring OneDrive setup", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-empty-batch-test-"));
  const { repository, indexPath } = await createRepository(directory);
  const intakeRoot = join(directory, "intake");
  try {
    await assert.rejects(() => processIncomingBatch({
      repoRoot: repository,
      intakeRoot,
      indexPath,
      oneDrive: { configured: false, linkScope: "" },
      publishEnabled: true,
      waitForPhotos: false,
    }), /Keine unterstützten Fotos im Eingangsordner/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("empty inbox can wait for photos and continue after an Explorer launch failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-wait-batch-test-"));
  const { repository, indexPath } = await createRepository(directory);
  const intakeRoot = join(directory, "intake");
  const inbox = join(intakeRoot, "incoming");
  const output = join(intakeRoot, "output");
  await mkdir(inbox, { recursive: true });
  let opened = 0;
  const oneDrive = {
    configured: true,
    async pdfUrl(path) {
      assert.equal(await readFile(path, "utf8"), "%PDF-test");
      return "https://onedrive.example/waited";
    },
  };
  try {
    const result = await processIncomingBatch({
      repoRoot: repository,
      intakeRoot,
      inbox,
      indexPath,
      pdfOutput: output,
      oneDrive,
      publishEnabled: true,
      waitForPhotos: true,
      dependencies: {
        async openInboxFolder() {
          opened += 1;
          throw Object.assign(new Error("Explorer fehlt"), { code: "ENOENT", syscall: "spawn explorer.exe" });
        },
        async waitForEnter() {
          await writeFile(join(inbox, "later.jpg"), "photo");
        },
        async ocr() {
          return {
            text: "Zutaten:\n1 Filet\n2 Scheiben Brot\nZubereitung:\nBraten.",
            title: "Lachsfilet mit Dill",
            engine: "test",
          };
        },
        async generatePdf(recipe, _hero, destination) {
          assert.equal(recipe.theme, 6);
          assert.equal(recipe.title, "Lachsfilet mit Dill");
          await writeFile(destination, "%PDF-test");
        },
      },
    });
    assert.equal(opened, 1);
    assert.equal(result.code, "06-001");
    assert.equal(result.deleted, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("batch takes title, servings, ingredients and steps straight from a structured reading", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-structured-batch-test-"));
  const { repository, indexPath } = await createRepository(directory);
  const intakeRoot = join(directory, "intake");
  const inbox = join(intakeRoot, "incoming");
  await mkdir(inbox, { recursive: true });
  await writeFile(join(inbox, "photo.jpg"), "photo");
  let pdfRecipe;
  try {
    await processIncomingBatch({
      repoRoot: repository,
      intakeRoot,
      inbox,
      indexPath,
      pdfOutput: join(intakeRoot, "output"),
      oneDrive: { configured: true, async pdfUrl() { return "https://onedrive.example/structured"; } },
      publishEnabled: true,
      dependencies: {
        async ocr() {
          return {
            text: "unused",
            engine: "gemini (test)",
            recipe: {
              title: "Lebkuchen-Panna cotta",
              servings: "4",
              ingredients: ["5 dl Vollrahm", "Butter für die Form", "1 Zimtstange"],
              instructions: ["Panna cotta: Rahm aufkochen.", "Anrichten: Cranberries verteilen."],
              unsicher: [],
            },
          };
        },
        async generatePdf(recipe, _hero, destination) {
          pdfRecipe = recipe;
          await writeFile(destination, "%PDF-test");
        },
      },
    });
    assert.equal(pdfRecipe.title, "Lebkuchen-Panna cotta");
    assert.equal(pdfRecipe.servings, "4");
    assert.deepEqual(pdfRecipe.ingredients, ["5 dl Vollrahm", "Butter für die Form", "1 Zimtstange"]);
    assert.equal(pdfRecipe.instructions.length, 2);
    assert.equal(pdfRecipe.theme, 10);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
