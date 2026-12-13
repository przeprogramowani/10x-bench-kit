import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { must } from "./containers.ts";
import type { AntigravityPin } from "./harness.ts";

// Pin (version, build, sha512) lives in .bench-kit/docker/antigravity.pin.json,
// taken from Google's linux_arm64 / linux_amd64 CLI installer manifests.
export async function installAntigravity(engine: string, image: string, volume: string, pin: AntigravityPin) {
  const archName = must(engine, ["image", "inspect", "--format", "{{.Architecture}}", image], "CLI architecture").trim();
  if (archName !== "arm64" && archName !== "amd64") throw new Error("Unsupported Antigravity architecture: " + archName);
  const [platform, arch, digest] = archName === "amd64" ? ["x64", "x64", pin.sha512.x64] : ["arm", "arm64", pin.sha512.arm64];
  const url = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${pin.version}-${pin.build}/linux-${platform}/cli_linux_${arch}.tar.gz`;
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`Antigravity download failed: ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  if (createHash("sha512").update(archive).digest("hex") !== digest) throw new Error("Antigravity checksum mismatch");
  const result = spawnSync(engine, ["run", "--rm", "-i", "-v", volume + ":/root", image,
    "sh", "-ec", 'mkdir -p /root/bin && tar -xzf - -C /root/bin antigravity && mv /root/bin/antigravity /root/bin/agy-' + pin.version],
    { input: archive, timeout: 60000 });
  if (result.status !== 0) throw new Error("Could not install pinned Antigravity CLI in login volume");
}
