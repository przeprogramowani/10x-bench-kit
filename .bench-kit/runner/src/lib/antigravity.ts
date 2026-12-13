import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { AntigravityPin } from "./harness.ts";

/**
 * Downloads the pinned Antigravity CLI archive on the host and verifies its
 * checksum. The CLI image copies the archive in, so no container downloads
 * anything and the login volume holds credentials only.
 *
 * Pin (version, build, sha512) lives in .bench-kit/docker/antigravity.pin.json,
 * taken from Google's linux_arm64 / linux_amd64 CLI installer manifests.
 */
export function downloadAntigravity(pin: AntigravityPin, engineArch: string, target: string): void {
  if (engineArch !== "arm64" && engineArch !== "amd64") throw new Error("Unsupported Antigravity architecture: " + engineArch);
  const [platform, arch, digest] = engineArch === "amd64" ? ["x64", "x64", pin.sha512.x64] : ["arm", "arm64", pin.sha512.arm64];
  const url = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${pin.version}-${pin.build}/linux-${platform}/cli_linux_${arch}.tar.gz`;
  // Synchronous on purpose: image resolution is synchronous everywhere.
  const script =
    "const [url, target] = process.argv.slice(1);" +
    "const response = await fetch(url, { signal: AbortSignal.timeout(120000) });" +
    "if (!response.ok) { console.error('HTTP ' + response.status); process.exit(1); }" +
    "(await import('node:fs')).writeFileSync(target, Buffer.from(await response.arrayBuffer()));";
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, url, target], { encoding: "utf8", timeout: 150_000 });
  if (result.status !== 0)
    throw new Error(`Antigravity download failed (${(result.stderr || "").trim().split("\n").pop() || "no response"}): ${url}`);
  if (createHash("sha512").update(readFileSync(target)).digest("hex") !== digest) throw new Error("Antigravity checksum mismatch");
}
