import { createHash } from "node:crypto";
import { lstatSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { must } from "./containers.ts";

/** An instance can supply more than one project runtime. Only a numeric
 * major may select an image-owned directory. No repository shell input. */
export function nodeBin(workspace: string): string | null {
  for (const name of [".nvmrc", ".node-version"]) {
    const file = join(workspace, name);
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    const major = /^v?(\d+)(?:\.\d+){0,2}$/.exec(readFileSync(file, "utf8").trim())?.[1];
    return major ? "/opt/bench/node-" + major + "/bin" : null;
  }
  return null;
}

export function projectCommand(workspace: string, ...args: string[]) {
  const bin = nodeBin(workspace);
  return bin ? ["bash", "-c", `export PATH="${bin}:$PATH"; exec "$@"`, "bench", ...args] : args;
}

/** Probe inside the container. Never execute repository tools on the host. */
export function verifyToolchain(engine: string, image: string, workspace: string) {
  const script = `
    const fs = require("node:fs");
    const {execFileSync} = require("node:child_process");
    const read = path => fs.existsSync(path) ? fs.readFileSync(path, "utf8").trim() : "";
    const pkg = JSON.parse(read("package.json") || "{}");
    const pin = read(".nvmrc") || read(".node-version") || pkg.engines?.node || "";
    const major = /^v?(\\d+)(?:\\.\\d+){0,2}$/.exec(pin)?.[1];
    const manager = /^(pnpm|yarn|npm)@(\\d+\\.\\d+\\.\\d+)(?:\\+.*)?$/.exec(pkg.packageManager ?? "");
    const errors = [];
    if (major && major !== process.versions.node.split(".")[0]) errors.push("Node " + pin + " vs " + process.version);
    if (manager) {
      let actual = "brak";
      try { actual = execFileSync(manager[1], ["--version"], {encoding:"utf8", timeout:15000}).trim(); } catch {}
      if (actual !== manager[2]) errors.push(manager[0] + " vs " + actual);
    }
    console.log(JSON.stringify({node:process.version, pin, packageManager:manager?.[0], errors}));
  `;
  const result = JSON.parse(must(engine, ["run", "--rm", "--network", "none", "-v", workspace + ":/workspace:ro", "-w", "/workspace", image, ...projectCommand(workspace, "node", "-e", script)],
    "kontrola środowiska repo", {timeout: 60000}));
  if (result.errors.length) throw new Error(result.errors.join(", ") + " — przygotuj environment/Dockerfile zgodnie z pinem przed pomiarem");
  return result;
}

/** Review hints only. A byte-level contract can make a literal appropriate. */
export function guardAudit(dir: string): string[] {
  const hints: string[] = [];
  if (!existsSync(dir)) return hints;
  for (const entry of readdirSync(dir, {recursive: true, withFileTypes: true})) {
    if (!entry.isFile() || !/\.(?:[cm]?[jt]sx?|py|go|rs|rb|java)$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const lines = readFileSync(path, "utf8").split("\n");
    for (const [i, line] of lines.entries()) {
      if (/\b(?:toContain|toEqual|toBe|assertEqual|assertIn|includes)\s*\(\s*['"`].{0,80}:\s*["']/.test(line))
        hints.push(relative(dir, path) + ":" + (i + 1));
    }
  }
  return hints;
}

/**
 * Toolchain fingerprint of the image an attempt ran on — what tells a
 * MATERIAL environment change (different runtime / package manager / the
 * instance's environment/ content) from a COSMETIC one (the same toolchain
 * in a rebuilt image, e.g. a kit release that only touched trial scripts).
 * `environment_id` (the image digest) changes in both cases.
 *
 * Inputs are declarations, not probes: `*_VERSION` variables of the image
 * config (official runtime images declare NODE_VERSION, YARN_VERSION,
 * PYTHON_VERSION, GOLANG_VERSION…) and the environment/ hash the base tag
 * carries (`bench-env:<hash>-…`; null = no environment/). Any toolchain an
 * instance adds lives in environment/, so its content stands for it.
 */
export function toolchainFingerprint(configEnv: readonly string[], baseTag: string) {
  const declared: Record<string, string> = {};
  for (const entry of configEnv) {
    const m = /^([A-Z][A-Z0-9_]*_VERSION)=(.*)$/.exec(entry);
    if (m) declared[m[1]!] = m[2]!;
  }
  const sorted = Object.fromEntries(Object.entries(declared).sort(([a], [b]) => a.localeCompare(b)));
  const environment = /^bench-env:([0-9a-f]+)-/.exec(baseTag)?.[1] ?? null;
  const id = createHash("sha256").update(JSON.stringify({ declared: sorted, environment })).digest("hex").slice(0, 16);
  return { id, declared: sorted, environment };
}
