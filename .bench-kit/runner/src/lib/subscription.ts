import { installAntigravity } from "./antigravity.ts";
import { spawnSync } from "node:child_process";
import { detectEngine, ensureKitImage, sh } from "./containers.ts";
import { findInstanceRoot } from "./instance.ts";
import { harnessVersion, subscriptionBlock, subscriptionJudge, type HarnessName, type ResolvedModel } from "./harness.ts";

const login = {
  "claude-code": ["claude", "auth", "login", "--claudeai"],
  codex: ["codex", "login", "--device-auth"],
  antigravity: ["agy"],
};

function volume(harness: HarnessName) {
  return `bench-subscription-${harness}`;
}

export async function loginCommand(args: string[]) {
  const harness = args[0] as keyof typeof login;
  const root = findInstanceRoot(process.cwd());
  if (!root || args.length !== 1 || !Object.hasOwn(login, harness)) {
    console.error("usage: bench login claude-code|codex|antigravity (from an instance)");
    return 2;
  }
  try {
    const engine = detectEngine(null);
    const image = ensureKitImage(engine, root);
    const command = [...login[harness]];
    if (harness === "antigravity") {
      const pin = harnessVersion(root, harness);
      await installAntigravity(engine, image, volume(harness), pin);
      command[0] = "/root/bin/agy-" + pin;
    }
    console.log("Use subscription sign-in only. For agy, sign in with Google and exit without starting a task.");
    return spawnSync(engine, ["run", "--rm", "-it", "-v", volume(harness) + ":/root",
      "-e", "XDG_DATA_HOME=/root/.local/share", "-w", "/tmp", image, ...command], { stdio: "inherit" }).status ?? 1;
  } catch (error) {
    console.error(String(error));
    return 1;
  }
}

export function checkSubscriptions(engine: string, specs: ResolvedModel[], root?: string) {
  let image: string | undefined;
  const seen = new Set<string>();
  for (const spec of specs) {
    if (spec.identity.auth !== "subscription" || seen.has(spec.harness)) continue;
    const block = subscriptionBlock(spec);
    if (block) throw new Error(block);
    if (sh(engine, ["volume", "inspect", volume(spec.harness)], { timeout: 15000 }).status !== 0)
      throw new Error(`Missing subscription login. Run bench login ${spec.harness}`);
    // A cancelled login also leaves a volume. Before confirmation check
    // that the selected CLI can stage its state without contacting a provider.
    if (root) {
      image ??= ensureKitImage(engine, root);
      const probe = sh(engine, ["run", "--rm", "--network", "none", ...subscriptionArgs(spec),
        image, "bash", "/bench/subscription.sh", spec.harness], { timeout: 30000 });
      if (probe.status !== 0) throw new Error(`Incomplete subscription login. Run bench login ${spec.harness}`);
    }
    seen.add(spec.harness);
  }
}

export function subscriptionArgs(spec: ResolvedModel) {
  if (spec.identity.auth !== "subscription") return [];
  const block = subscriptionBlock(spec);
  if (block) throw new Error(block);
  return ["--mount", `type=volume,source=${volume(spec.harness)},target=/bench/login,readonly,volume-nocopy`,
    "-e", "BENCH_SUBSCRIPTION=1"];
}

export function callSubscriptionJudge(root: string, forced: string | null, id: string, prompt: string) {
  const spec = subscriptionJudge(id);
  const engine = detectEngine(forced);
  checkSubscriptions(engine, [spec]);
  const image = ensureKitImage(engine, root);
  const result = spawnSync(engine, ["run", "--rm", "-i", ...subscriptionArgs(spec), "-w", "/tmp",
    image, "timeout", "-k", "10", "300", "bash", "/bench/judge.sh", spec.harness, spec.cliModel],
    { input: prompt, encoding: "utf8", timeout: 330000, maxBuffer: 8 * 1024 * 1024 });
  if (result.status !== 0 || !result.stdout.trim())
    throw new Error(`${id}: subscription judge failed (exit ${result.status}). Check bench login ${spec.harness} and quota.`);
  return { text: result.stdout.trim(), finish_reason: null, usage: null };
}
