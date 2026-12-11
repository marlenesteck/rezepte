import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";
import { relative, resolve, sep } from "node:path";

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
  const status = (await run("git", ["status", "--porcelain", "--untracked-files=all"], root)).stdout.trim();
  if (status) throw new Error("Automatic publication requires a clean working tree on main.");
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
  const statusOutput = (await run("git", ["status", "--porcelain", "--untracked-files=all"], root)).stdout.trimEnd();
  const status = statusOutput ? statusOutput.split(/\r?\n/) : [];
  const unexpected = status.filter((line) => line.slice(3) !== relativeIndex);
  if (unexpected.length) {
    throw new Error(`Automatic publication refuses unrelated working-tree changes: ${unexpected.join(", ")}`);
  }
  const alreadyStaged = (await run("git", ["diff", "--cached", "--name-only"], root)).stdout
    .trim().split(/\r?\n/).filter(Boolean);
  if (alreadyStaged.some((path) => path !== relativeIndex)) {
    throw new Error("Automatic publication refuses unrelated staged changes.");
  }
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
  const status = (await run("git", ["status", "--porcelain", "--untracked-files=all"], root)).stdout.trim();
  if (status) throw new Error("Cannot push the recipe index because the working tree is not clean.");
  const head = (await run("git", ["rev-parse", "HEAD"], root)).stdout.trim();
  if (head !== expectedCommit) throw new Error("The local main branch changed before publication could be pushed.");
  await run("git", ["push", "origin", "main"], root);
}
