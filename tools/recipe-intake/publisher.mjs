import { execFile } from "node:child_process";
import { access, realpath } from "node:fs/promises";
import { promisify } from "node:util";
import { join, relative, resolve, sep } from "node:path";

const execFileAsync = promisify(execFile);

async function run(command, args, cwd) {
  try {
    return await execFileAsync(command, args, {
      cwd,
      windowsHide: true,
      timeout: 60_000,
      maxBuffer: 1024 * 1024,
    });
  } catch (error) {
    const detail = error.stderr?.trim() || error.message;
    throw new Error(`${command} failed: ${detail}`);
  }
}

export async function preparePullRequest(repositoryRoot, indexPath, code, baseBranch = "main") {
  const root = resolve(repositoryRoot);
  const index = resolve(indexPath);
  const relativeIndex = relative(root, index).split(sep).join("/");
  if (relativeIndex !== "data/recipes.json") {
    throw new Error("Automatic GitHub publication is only allowed for this repository's data/recipes.json.");
  }
  const topLevel = (await run("git", ["rev-parse", "--show-toplevel"], root)).stdout.trim();
  if (await realpath(topLevel) !== await realpath(root)) {
    throw new Error("The importer root is not the Git repository root.");
  }
  const branch = (await run("git", ["branch", "--show-current"], root)).stdout.trim();
  if (branch !== baseBranch) {
    throw new Error(`Switch to the clean '${baseBranch}' branch before publishing; current branch is '${branch}'.`);
  }
  const status = (await run("git", ["status", "--porcelain", "--untracked-files=all"], root)).stdout.trim();
  if (status) throw new Error("Automatic publication requires a clean working tree.");
  const newBranch = `recipe-intake/${code}-${Date.now()}`;
  await run("git", ["switch", "-c", newBranch], root);
  return { branch: newBranch, baseBranch, relativeIndex };
}

export async function createPullRequest(repositoryRoot, publication, code) {
  const root = resolve(repositoryRoot);
  await run("git", ["add", "--", publication.relativeIndex], root);
  const staged = (await run("git", ["diff", "--cached", "--name-only"], root)).stdout
    .trim().split(/\r?\n/).filter(Boolean);
  if (staged.length !== 1 || staged[0] !== publication.relativeIndex) {
    throw new Error("Refusing to commit unexpected staged files.");
  }
  await run("git", [
    "commit",
    "-m", `Add recipe ${code}`,
    "-m", "Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>",
  ], root);
  await run("git", ["push", "--set-upstream", "origin", publication.branch], root);
  const result = await run("gh", [
    "pr", "create",
    "--base", publication.baseBranch,
    "--head", publication.branch,
    "--title", `Add recipe ${code}`,
    "--body", "Adds a reviewed recipe index entry and its verified OneDrive PDF link.",
  ], root);
  const pullRequestUrl = result.stdout.trim().split(/\r?\n/).find((line) => /^https:\/\//.test(line)) || "";
  try {
    await run("git", ["switch", publication.baseBranch], root);
  } catch (error) {
    throw new Error(`PR ${pullRequestUrl || "was created"}; could not return to '${publication.baseBranch}': ${error.message}`);
  }
  return pullRequestUrl;
}

async function mainRepository(repositoryRoot, indexPath) {
  const root = resolve(repositoryRoot);
  const index = resolve(indexPath);
  const relativeIndex = relative(root, index).split(sep).join("/");
  if (relativeIndex !== "data/recipes.json") {
    throw new Error("Automatic publication is only allowed for this repository's data/recipes.json.");
  }
  const topLevel = (await run("git", ["rev-parse", "--show-toplevel"], root)).stdout.trim();
  if (await realpath(topLevel) !== await realpath(root)) {
    throw new Error("The importer root is not the Git repository root.");
  }
  const branch = (await run("git", ["branch", "--show-current"], root)).stdout.trim();
  if (branch !== "main") throw new Error(`Automatic publication requires branch 'main'; current branch is '${branch}'.`);
  return { root, relativeIndex };
}

export async function assertMainWorkingTreeClean(repositoryRoot, indexPath) {
  const { root } = await mainRepository(repositoryRoot, indexPath);
  const { relativeIndex } = await mainRepository(repositoryRoot, indexPath);
  await assertNoGitOperationInProgress(root);
  const status = (await run("git", ["status", "--porcelain", "--untracked-files=no", "--", relativeIndex], root)).stdout.trim();
  if (status) throw new Error("data/recipes.json hat lokale, nicht gespeicherte Änderungen. Bitte zuerst klären.");
  await assertNothingElseStaged(root, null);
}

async function assertNothingElseStaged(root, allowed) {
  const staged = (await run("git", ["diff", "--cached", "--name-only"], root)).stdout
    .trim().split(/\r?\n/).filter(Boolean);
  if (staged.some((path) => path !== allowed)) {
    throw new Error("Es sind fremde Dateien für einen Commit vorgemerkt (staged); automatische Veröffentlichung abgebrochen.");
  }
}

async function assertNoGitOperationInProgress(root) {
  for (const marker of ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
    const path = (await run("git", ["rev-parse", "--git-path", marker], root)).stdout.trim();
    if (await access(resolve(root, path)).then(() => true, () => false)) {
      throw new Error("Git hat eine unfertige Operation (Rebase/Merge). Bitte Hilfe holen; es wurde nichts verändert.");
    }
  }
}

// Brings local main up to date with origin/main; unrelated local edits are stashed and restored.
export async function syncMainWithRemote(repositoryRoot, indexPath) {
  const { root } = await mainRepository(repositoryRoot, indexPath);
  await assertNoGitOperationInProgress(root);
  await run("git", ["fetch", "origin", "main"], root);
  const behind = Number((await run("git", ["rev-list", "--count", "HEAD..origin/main"], root)).stdout.trim());
  if (behind === 0) return false;
  try {
    await run("git", ["rebase", "--autostash", "origin/main"], root);
  } catch (error) {
    await run("git", ["rebase", "--abort"], root).catch(() => {});
    throw new Error(`Die Webseite wurde zwischenzeitlich geändert und lässt sich nicht automatisch zusammenführen (${error.message.split(/\r?\n/)[0]}). Es wurde nichts verändert.`);
  }
  return true;
}

export async function getMainHeadIndex(repositoryRoot, indexPath) {
  const { root, relativeIndex } = await mainRepository(repositoryRoot, indexPath);
  const [head, subject] = await Promise.all([
    run("git", ["rev-parse", "HEAD"], root),
    run("git", ["log", "-1", "--format=%s"], root),
  ]);
  const content = await run("git", ["show", `HEAD:${relativeIndex}`], root);
  return {
    hash: head.stdout.trim(),
    subject: subject.stdout.trim(),
    content: content.stdout,
  };
}

export async function commitIndexToMain(repositoryRoot, indexPath, code) {
  const { root, relativeIndex } = await mainRepository(repositoryRoot, indexPath);
  await assertNoGitOperationInProgress(root);
  await assertNothingElseStaged(root, relativeIndex);
  await run("git", ["add", "--", relativeIndex], root);
  const staged = (await run("git", ["diff", "--cached", "--name-only"], root)).stdout
    .trim().split(/\r?\n/).filter(Boolean);
  if (staged.length !== 1 || staged[0] !== relativeIndex) {
    throw new Error("Refusing to commit unexpected staged files.");
  }
  await run("git", [
    "commit",
    "-m", `Add recipe ${code}`,
    "-m", "Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>",
  ], root);
  return (await run("git", ["rev-parse", "HEAD"], root)).stdout.trim();
}

export async function pushMain(repositoryRoot, expectedCommit) {
  const root = resolve(repositoryRoot);
  const branch = (await run("git", ["branch", "--show-current"], root)).stdout.trim();
  if (branch !== "main") throw new Error(`Automatic publication requires branch 'main'; current branch is '${branch}'.`);
  await assertNoGitOperationInProgress(root);
  await assertNothingElseStaged(root, null);
  // After an interrupted run the commit may have been rebased, so accept it by hash or subject.
  const subject = (await run("git", ["show", "-s", "--format=%s", expectedCommit], root)).stdout.trim();
  const isAncestor = await run("git", ["merge-base", "--is-ancestor", expectedCommit, "HEAD"], root).then(() => true, () => false);
  const recent = (await run("git", ["log", "-20", "--format=%s", "HEAD"], root)).stdout.split(/\r?\n/);
  if (!isAncestor && !recent.includes(subject)) {
    throw new Error("Der lokale main-Zweig hat sich verändert; das Rezept-Commit wurde nicht gefunden.");
  }

  for (let attempt = 1; ; attempt += 1) {
    await syncMainWithRemote(root, join(root, "data", "recipes.json"));
    const ahead = Number((await run("git", ["rev-list", "--count", "origin/main..HEAD"], root)).stdout.trim());
    if (ahead === 0) break;
    try {
      await run("git", ["push", "origin", "main"], root);
      break;
    } catch (error) {
      // Someone else pushed in between; fetch, rebase and try again.
      if (attempt >= 3 || !/rejected|non-fast-forward|fetch first/i.test(error.message)) throw error;
    }
  }
  return (await run("git", ["rev-parse", "HEAD"], root)).stdout.trim();
}

export function explainGitError(error) {
  const message = String(error?.message || error);
  const rules = [
    [/index\.lock/i, "Ein anderes Git-Programm läuft noch (index.lock). Bitte andere Fenster schließen und erneut starten."],
    [/could not resolve host|unable to access|network|timed out|Connection/i, "Keine Verbindung zu GitHub. Internet prüfen und erneut starten; die Fotos bleiben erhalten."],
    [/authentication|permission denied|403|401|could not read Username/i, "GitHub-Anmeldung fehlt oder ist abgelaufen. Bitte bei GitHub neu anmelden."],
    [/protected branch|GH006|not allowed/i, "GitHub erlaubt das direkte Veröffentlichen auf main nicht."],
    [/not a git repository/i, "Der Rezeptordner ist kein Git-Repository."],
  ];
  const hit = rules.find(([pattern]) => pattern.test(message));
  return hit ? `${hit[1]} (${message.split(/\r?\n/)[0]})` : message;
}
