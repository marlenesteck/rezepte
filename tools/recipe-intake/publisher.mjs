import { execFile } from "node:child_process";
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
  if (resolve(topLevel) !== root) throw new Error("The importer root is not the Git repository root.");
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
