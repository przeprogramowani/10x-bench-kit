import { verifyToolchain } from "./environment.ts";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseBacklog } from "../commands/backlog.ts";
import type { BenchConfig } from "../schemas/config.ts";
import type { Task } from "../schemas/task.ts";
import { must, removeTree, treeMetadataHash } from "./containers.ts";
import { hashTaskDir } from "./era.ts";
import { sha256 } from "./guard-stamp.ts";
import { localPinClone } from "./pin-source.ts";
import { applyPrepare, buildStartWorkspace, runAssertions, type AssertionOutcome } from "./reference.ts";

export function mergedCommit(root: string, name: string, task: Task): string | null {
  const backlog = join(root, "tasks/backlog.md");
  const source = existsSync(backlog) ? parseBacklog(readFileSync(backlog, "utf8")).find(o => o.name === name)?.fields.get("source") : null;
  const report = join(root, "reports", name + "-build.md");
  const sha = source?.match(/\bpr\s+[`]?([0-9a-f]{40})\b/i)?.[1] ??
    (existsSync(report) ? readFileSync(report, "utf8").match(/reference[ :`]+([0-9a-f]{40})\b/i)?.[1] : null);
  const pr = "tests/" + name + "-pr";
  if (task.evaluation.includes(pr) || /^pr\s/i.test(source ?? "")) {
    if (!sha || sha === task.commit) throw new Error(name + ": brak odrębnego SHA referencji w Source (tasks/backlog.md)");
    if (!task.evaluation.includes(pr) || task.reference?.[pr] !== "fail" || task.weights.tests <= 0)
      throw new Error(name + ": wymagany ważony guard " + pr + " z reference: fail");
  }
  return sha ?? null;
}

export function evidence(ref: string, outcome: AssertionOutcome | undefined, expected: "pass" | "fail") {
  if (!outcome?.checks?.length || !Number.isFinite(outcome.score) || outcome.total !== outcome.checks.length) throw new Error(ref + ": brak kompletu wyników");
  const failed = outcome.checks.filter(c => c.exit !== 0);
  const diagnostic = failed.map(c => c.name + " exit " + c.exit + "\n" + c.log_tail.slice(-1200)).join("\n");
  if ((expected === "pass") !== (outcome.score === 1) || (expected === "pass") !== (failed.length === 0))
    throw new Error(ref + ": oczekiwano " + expected + ", wynik " + outcome.score + "\n" + diagnostic);
  if (expected === "fail" && ref.endsWith("-pr") && !failed.every(c =>
    /\b(AssertionError|assertion failed|expected|panic|cannot find (?:module|package|symbol)|undefined|not defined|unresolved import|cannot import|does not exist|not found in|cannot resolve|no module named|FAIL[ :\t]+\S+|FAILED [^ ]+|\d+ (?:tests? )?failed|test failed|TEST_FAILED)\b/i.test(c.log_tail)))
    throw new Error(ref + ": brak diagnostyki porażki testu na pinie\n" + diagnostic);
  return { expected, checks: outcome.checks.map(c => ({ name: c.name, exit: c.exit, log_sha256: sha256(c.log_tail) })) };
}

// A local proof also depends on permissions, directories and symlink targets.
// Keep the scoring hash unchanged.
const proofTreeHash = (dir: string) => sha256(hashTaskDir(dir) + treeMetadataHash(dir));

export function proveTask(engine: string, root: string, image: string, config: BenchConfig, name: string, task: Task, url: string,
  mode: "pr-only" | "checkpoint" | "refresh" = "pr-only") {
  const merged = mergedCommit(root, name, task);
  if (!merged && mode === "pr-only") return;
  const refs = (merged ? task.evaluation : Object.keys(task.reference ?? {})).filter(r => !r.startsWith("judge/"));
  const opts = { depsCache: config.evaluation.deps_cache, memoryMb: task.memory_mb ?? config.resources.memory_mb ?? null, pidsLimit: config.resources.pids_limit ?? null };
  const imageId = must(engine, ["image", "inspect", "--format", "{{.Id}}", image], "odczyt obrazu").trim();
  if (!imageId) throw new Error("brak identyfikatora obrazu");
  const inputs = { version: 2, imageId, pin: task.commit, merged, task: proofTreeHash(join(root, "tasks", name)),
    guards: refs.map(ref => [ref, proofTreeHash(join(root, "evaluation-pool", ref))]), opts, context: config.defaults.context_files };
  const key = sha256(JSON.stringify(inputs));
  const path = join(root, ".bench-tmp", "proofs", name + ".json");
  if (merged && mode !== "refresh" && existsSync(path)) {
    try {
      const prior = JSON.parse(readFileSync(path, "utf8"));
      if (prior.key === key && prior.reference && prior.pin) return;
    } catch { /* niepełny zapis wymaga nowego dowodu */ }
  }
  rmSync(path, { force: true });
  function verify(commit: string, reference: boolean) {
    const label = name + (reference ? " reference " : " pin ") + commit.slice(0, 12);
    const workspace = buildStartWorkspace(url, commit, join(root, "tasks", name, "overlay"), config.defaults.context_files, localPinClone(root, task.repo, commit));
    try {
      if (task.prepare) applyPrepare(engine, imageId, workspace, task.prepare, opts);
      const environment = merged ? verifyToolchain(engine, imageId, workspace) : null;
      const outcomes = runAssertions(engine, root, imageId, workspace, refs, null, opts);
      const guards = Object.fromEntries(refs.map(ref => {
        const expected = reference ? "pass" : task.reference?.[ref] ?? "pass";
        const result = evidence(ref, outcomes[ref], expected);
        console.log(`ok:    tasks/${label}: ${ref} (${expected})`);
        return [ref, result];
      }));
      return { environment, guards };
    } catch (e) {
      throw new Error(label + ": " + (e instanceof Error ? e.message : e));
    } finally { removeTree(workspace, { engine, image: imageId }); }
  }
  const pin = verify(task.commit, false);
  if (!merged) return;
  const reference = verify(merged, true);
  mkdirSync(join(root, ".bench-tmp", "proofs"), { recursive: true });
  const ignore = join(root, ".bench-tmp", "proofs", ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
  const tmp = path + "." + process.pid;
  writeFileSync(tmp, JSON.stringify({ key, inputs, pin, reference, verified_at: new Date().toISOString() }, null, 2) + "\n");
  renameSync(tmp, path);
}
