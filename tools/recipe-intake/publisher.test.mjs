import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertMainWorkingTreeClean,
  commitIndexToMain,
  pushMain,
} from "./publisher.mjs";

function git(directory, ...args) {
  return execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
}

test("direct main publication commits only the recipe index and pushes it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-publisher-test-"));
  const repository = join(directory, "repository");
  const remote = join(directory, "remote.git");
  const indexPath = join(repository, "data", "recipes.json");
  try {
    await mkdir(join(repository, "data"), { recursive: true });
    execFileSync("git", ["init", "--initial-branch=main", repository], { stdio: "ignore" });
    execFileSync("git", ["init", "--bare", remote], { stdio: "ignore" });
    git(repository, "config", "user.name", "Recipe Test");
    git(repository, "config", "user.email", "recipe-test@example.invalid");
    await writeFile(indexPath, '{"recipes":[]}\n', "utf8");
    git(repository, "add", "data/recipes.json");
    git(repository, "commit", "-m", "Initial index");
    git(repository, "remote", "add", "origin", remote);
    git(repository, "push", "-u", "origin", "main");

    await assertMainWorkingTreeClean(repository, indexPath);
    await writeFile(indexPath, '{"recipes":[{"code":"01-001"}]}\n', "utf8");
    const commit = await commitIndexToMain(repository, indexPath, "01-001");
    const message = git(repository, "show", "-s", "--format=%B", commit);
    assert.match(message, /Co-authored-by: Copilot <223556219\+Copilot@users\.noreply\.github\.com>/);
    await pushMain(repository, commit);

    assert.equal(
      git(directory, "--git-dir", remote, "show", "main:data/recipes.json"),
      '{"recipes":[{"code":"01-001"}]}',
    );
    assert.equal((await readFile(indexPath, "utf8")).includes("01-001"), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("direct main publication refuses unrelated staged changes but tolerates unstaged ones", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-publisher-guard-test-"));
  try {
    execFileSync("git", ["init", "--initial-branch=main", directory], { stdio: "ignore" });
    git(directory, "config", "user.name", "Recipe Test");
    git(directory, "config", "user.email", "recipe-test@example.invalid");
    await mkdir(join(directory, "data"), { recursive: true });
    const indexPath = join(directory, "data", "recipes.json");
    await writeFile(indexPath, '{"recipes":[]}\n', "utf8");
    git(directory, "add", "data/recipes.json");
    git(directory, "commit", "-m", "Initial index");
    await writeFile(join(directory, "notes.txt"), "unrelated");
    await assertMainWorkingTreeClean(directory, indexPath);
    git(directory, "add", "notes.txt");
    await assert.rejects(() => commitIndexToMain(directory, indexPath, "01-001"), /staged/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("push rebases onto new remote commits and keeps unrelated local edits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "recipe-publisher-behind-test-"));
  const repository = join(directory, "repository");
  const other = join(directory, "other");
  const remote = join(directory, "remote.git");
  try {
    execFileSync("git", ["init", "--bare", "--initial-branch=main", remote], { stdio: "ignore" });
    execFileSync("git", ["init", "--initial-branch=main", repository], { stdio: "ignore" });
    for (const dir of [repository]) {
      git(dir, "config", "user.name", "Recipe Test");
      git(dir, "config", "user.email", "recipe-test@example.invalid");
    }
    await mkdir(join(repository, "data"), { recursive: true });
    const indexPath = join(repository, "data", "recipes.json");
    await writeFile(indexPath, '{"recipes":[]}\n', "utf8");
    await writeFile(join(repository, "tool.txt"), "v1\n", "utf8");
    git(repository, "add", ".");
    git(repository, "commit", "-m", "Initial");
    git(repository, "remote", "add", "origin", remote);
    git(repository, "push", "-u", "origin", "main");
    execFileSync("git", ["clone", remote, other], { stdio: "ignore" });
    git(other, "config", "user.name", "Other");
    git(other, "config", "user.email", "other@example.invalid");
    await writeFile(join(other, "other.txt"), "x\n", "utf8");
    git(other, "add", ".");
    git(other, "commit", "-m", "Other change");
    git(other, "push", "origin", "main");

    await writeFile(join(repository, "tool.txt"), "v2 dirty\n", "utf8");
    await writeFile(indexPath, '{"recipes":[{"code":"01-001"}]}\n', "utf8");
    const commit = await commitIndexToMain(repository, indexPath, "01-001");
    const published = await pushMain(repository, commit);
    assert.notEqual(published, commit);
    assert.equal(git(directory, "--git-dir", remote, "rev-parse", "main"), published);
    assert.match(await readFile(join(repository, "tool.txt"), "utf8"), /^v2 dirty\r?\n$/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
