import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { must } from "./containers.ts";

// Pinned from Google's linux_arm64 / linux_amd64 CLI installer manifests.
const version = "1.5.30";
const releases = {
  arm64: ["arm", "arm64", "9d8cd240217558b6bfd78d1128f61972266e2da8461f1c0a099e211042847863c50bc9873232f3927b123901585faa8513375b614cd4318817452b41562f0e83"],
  x64: ["x64", "x64", "de52a594377781005cf96e28736e15f9e198abec6c473a366ada3c96072798d37a6327c8af4e6297e9bada5f3a1419c686588d85d09ac59a38335525d99dc868"],
} as const;
export async function installAntigravity(engine: string, image: string, volume: string, pin: string) {
  const archName = must(engine, ["image", "inspect", "--format", "{{.Architecture}}", image], "CLI architecture").trim();
  if ((archName !== "arm64" && archName !== "amd64") || version !== pin)
    throw new Error("Unsupported Antigravity architecture or version");
  const [platform, arch, digest] = releases[archName === "amd64" ? "x64" : "arm64"];
  const url = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${version}-6546581994995712/linux-${platform}/cli_linux_${arch}.tar.gz`;
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`Antigravity download failed: ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  if (createHash("sha512").update(archive).digest("hex") !== digest) throw new Error("Antigravity checksum mismatch");
  const result = spawnSync(engine, ["run", "--rm", "-i", "-v", volume + ":/root", image,
    "sh", "-ec", 'mkdir -p /root/bin && tar -xzf - -C /root/bin antigravity && mv /root/bin/antigravity /root/bin/agy-' + pin],
    { input: archive, timeout: 60000 });
  if (result.status !== 0) throw new Error("Could not install pinned Antigravity CLI in login volume");
}
