// Run with BENCH_TEST_IMAGE=<local bench-base tag> node --test .github/tests/proof.docker.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { proveTask } from "../../.bench-kit/runner/src/lib/proof.ts";
import { prepareTaskImage } from "../../.bench-kit/runner/src/lib/prepare.ts";
import { baseImageTag } from "../../.bench-kit/runner/src/lib/containers.ts";

test("run reuses current PR proofs, explicit validation refreshes and pin-only checks still run", {skip: !process.env.BENCH_TEST_IMAGE}, t => {
  mkdirSync(".bench-tmp", { recursive: true });
  const root = mkdtempSync(join(process.cwd(), ".bench-tmp/checkpoint-"));
  const repo = join(root, ".repos/demo");
  const taskDir = join(root, "tasks/example");
  const pool = join(root, "evaluation-pool/tests/example-pr");
  const proof = join(root, ".bench-tmp/proofs/example.json");
  for (const dir of [repo, taskDir, pool]) mkdirSync(dir, {recursive:true});
  cpSync(".bench-kit/docker", join(root, ".bench-kit/docker"), {recursive:true});
  writeFileSync(join(root, ".bench-kit/docker/Dockerfile"), `FROM ${process.env.BENCH_TEST_IMAGE}\n# ${root}\n`);
  const image = baseImageTag(root);
  t.after(() => {
    spawnSync("docker", ["rmi", image]);
    rmSync(root, {recursive:true, force:true});
  });
  writeFileSync(join(root, ".bench-kit/SCORING_VERSION"), "3");
  writeFileSync(join(root, "bench.config.yaml"), JSON.stringify({
    base_repos:[{name:"demo", url:repo}], defaults:{models:["local/fixture"]},
    judge:{model:"anthropic/fixture"}, evaluation:{deps_cache:false},
  }));
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], {encoding:"utf8"}).trim();
  git("init", "-q");
  function commit(value) {
    writeFileSync(join(repo,"answer"), value);
    git("add", "answer");
    git("-c","user.name=test","-c","user.email=test@example.com","commit","-qm",value);
    return git("rev-parse","HEAD");
  }
  const pin = commit("before");
  writeFileSync(join(root,"tasks/backlog.md"), "## example\n- **Source**: pr " + commit("after"));
  writeFileSync(join(taskDir,"prompt.md"), "Change answer.");
  const task = {repo:"demo", commit:pin, timeout_s:30, weights:{tests:1}};
  const define = (ref, expected) => writeFileSync(join(taskDir,"task.yaml"), JSON.stringify({
    ...task, evaluation:[ref], reference:{[ref]:expected},
  }));
  define("tests/example-pr", "fail");
  writeFileSync(join(pool,"check.yaml"), JSON.stringify({checks:[{name:"test",run:'grep -q after answer || { echo "AssertionError: expected after"; exit 1; }'}]}));
  const cli = (...args) => spawnSync(process.execPath, [".bench-kit/runner/src/index.ts", ...args, "--root", root, "--engine", "docker"],
    {encoding:"utf8", env:{...process.env, TMPDIR:root, TMP:root, TEMP:root, BASE_REPO_TOKEN:""}});
  const ready = () => {
    const r = cli("run", "--json");
    assert.equal(r.status, 10, r.stderr);
    return readFileSync(proof, "utf8");
  };
  const first = ready();
  assert.equal(ready(), first, "repeated checkpoints must leave valid evidence untouched");
  const refresh = cli("validate", "--assert");
  assert.equal(refresh.status, 0, refresh.stderr);
  const fresh = readFileSync(proof, "utf8");
  assert.notEqual(fresh, first, "manual validation must repeat both checks");
  if (process.platform !== "win32") {
    chmodSync(join(pool,"check.yaml"), 0o600);
    assert.notEqual(ready(), fresh, "changed guard permissions invalidate the proof");
  }
  rmSync(join(root,"tasks/backlog.md"));
  cpSync(pool, join(root,"evaluation-pool/tests/pin"), {recursive:true});
  define("tests/pin", "pass");
  const blocked = cli("run", "--json");
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /oczekiwano pass/);
});

test("local PR: pin, reference, cached proof, invalidation and setup failures", {skip: !process.env.BENCH_TEST_IMAGE}, t => {
  mkdirSync(".bench-tmp", { recursive: true });
  const root = mkdtempSync(join(process.cwd(), ".bench-tmp/proof-test-"));
  const old = process.env.TMPDIR;
  process.env.TMPDIR = root;
  t.after(() => {
    if (old) process.env.TMPDIR = old;
    else delete process.env.TMPDIR;
    rmSync(root, {recursive: true, force: true});
  });
  const repo = join(root, ".repos/demo");
  const pool = join(root, "evaluation-pool/tests/demo-pr");
  const check = join(pool, "check.yaml");
  const proof = join(root, ".bench-tmp/proofs/demo.json");
  for (const dir of [repo, pool, join(root, "tasks/demo")]) mkdirSync(dir, {recursive:true});
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], {encoding:"utf8"}).trim();
  git("init", "-q");
  const commit = value => {
    writeFileSync(join(repo,"answer"), value);
    git("add", "answer");
    git("-c","user.name=test","-c","user.email=test@example.com","commit","-qm",value);
    return git("rev-parse","HEAD");
  };
  writeFileSync(join(repo,".nvmrc"),"26");
  git("add",".nvmrc");
  const pin = commit("before");
  const ref = commit("after");
  writeFileSync(join(root, "tasks/backlog.md"), "## demo\n- **Source**: pr " + ref);
  const task = { repo:"demo", commit:pin, evaluation:["tests/demo-pr"], reference:{"tests/demo-pr":"fail"}, weights:{tests:1} };
  const run = () => proveTask("docker", root, process.env.BENCH_TEST_IMAGE, {resources:{}, defaults:{context_files:"unified"}, evaluation:{deps_cache:false}}, "demo", task, repo);
  const set = command => writeFileSync(check, JSON.stringify({checks:[{name:"test",run:command}]}));
  set('grep -q after answer || { echo "AssertionError: expected after"; exit 1; }');
  run();
  const first = readFileSync(proof,"utf8");
  run();
  assert.equal(readFileSync(proof,"utf8"), first);
  set("echo AssertionError; exit 1");
  assert.throws(run, /reference .*expected|reference .*oczekiwano/s);
  assert.equal(existsSync(proof),false);
  set("missing-pnpm || exit 1");
  assert.throws(run, /command not found/);
  set("true");
  assert.throws(run, /oczekiwano fail/);
  const overlay = join(root, "tasks/demo/overlay");
  mkdirSync(overlay);
  writeFileSync(join(overlay, ".nvmrc"), "22.14.0");
  assert.throws(run, /Node 22.14.0 vs v26/);
  writeFileSync(join(overlay, ".nvmrc"), "26");
  writeFileSync(join(overlay, "package.json"), JSON.stringify({packageManager:"pnpm@11.20.0"}));
  assert.throws(run, /pnpm@11.20.0 vs brak/);
});

test("task image: reused while its inputs are the same, rebuilt when the overlay changes", {skip: !process.env.BENCH_TEST_IMAGE}, t => {
  mkdirSync(".bench-tmp", { recursive: true });
  const root = mkdtempSync(join(process.cwd(), ".bench-tmp/prepare-test-"));
  const name = "prepare-reuse-" + process.pid;
  t.after(() => {
    spawnSync("docker", ["rmi", "-f", `bench-task-${name}:latest`]);
    rmSync(root, {recursive: true, force: true});
  });
  const repo = join(root, ".repos/demo");
  const overlay = join(root, "tasks", name, "overlay");
  for (const dir of [repo, overlay]) mkdirSync(dir, {recursive: true});
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], {encoding:"utf8"}).trim();
  git("init", "-q");
  writeFileSync(join(repo, "answer"), "42");
  git("add", "answer");
  git("-c","user.name=test","-c","user.email=test@example.com","commit","-qm","start");
  writeFileSync(join(root, "bench.config.yaml"), readFileSync("bench.config.yaml"));
  writeFileSync(join(root, "tasks", name, "prompt.md"), "do it");
  writeFileSync(join(overlay, "extra"), "one");
  const task = { repo: "demo", commit: git("rev-parse", "HEAD") };
  const prepare = () => {
    const { image, startSha } = prepareTaskImage("docker", root, process.env.BENCH_TEST_IMAGE, name, task, repo);
    const id = execFileSync("docker", ["image", "inspect", "--format", "{{.Id}}", image], {encoding:"utf8"}).trim();
    return { image, startSha, id };
  };
  const first = prepare();
  assert.deepEqual(prepare(), first, "same inputs: same image and start commit");
  writeFileSync(join(overlay, "extra"), "two");
  const second = prepare();
  assert.notEqual(second.id, first.id);
  assert.equal(execFileSync("docker", ["run", "--rm", second.image, "cat", "/workspace/extra"], {encoding:"utf8"}), "two");
  assert.deepEqual(prepare(), second);
});
