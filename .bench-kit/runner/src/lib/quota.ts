import { existsSync, readdirSync, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { readJsonFile } from "./progress.ts";
import type { Job } from "./queue.ts";

// A future provider adapter must confirm exhaustion and coverage outside the
// agent workspace. Neither a generic 429 nor text in a tool result qualifies.
export const Interruption = z.strictObject({
  execution: z.uuid(),
  account: z.enum(["codex", "claude-code", "antigravity"]),
  reason: z.literal("quota_exhausted"),
  resets: z.array(z.iso.datetime().nullable()).min(1),
  duration_s: z.number().nonnegative(),
  paid_usd: z.number().nonnegative().nullable(),
});
export type Interruption = z.infer<typeof Interruption>;

export function archiveInterruption(dir: string, receipt: Interruption): string {
  const target = dir + ".quota-" + receipt.execution;
  if (existsSync(target)) return target;
  const meta = readJsonFile<{ quota?: unknown }>(join(dir, "attempt.json"));
  if (Interruption.parse(meta?.quota).execution !== receipt.execution)
    throw new Error("quota: execution mismatch");
  renameSync(dir, target);
  return target;
}

// Rebuild from immutable siblings even if the supervisor died just after rename.
export function priorInterruptions(dir: string): Interruption[] {
  const parent = dirname(dir);
  const prefix = basename(dir) + ".quota-";
  if (!existsSync(parent)) return [];
  return readdirSync(parent).filter(n => n.startsWith(prefix)).map(n => {
    const meta = readJsonFile<{ quota?: unknown }>(join(parent, n, "attempt.json"));
    const receipt = Interruption.parse(meta?.quota);
    if (prefix + receipt.execution !== n) throw new Error("quota: invalid archive");
    return receipt;
  });
}

export function quotaWait(job: Job, jobs: Job[], now = Date.now()): string | null {
  const account = job.account;
  if (!account) return null;
  const peers = jobs.filter(j => j.account === account);
  const windows = peers.flatMap(j => j.interruptions ?? []).flatMap(i => i.resets);
  if (windows.includes(null) || (job.interruptions?.length ?? 0) >= 3)
    return `${account}: sprawdź limit i sesję, brak automatycznego wznowienia`;
  const reset = Math.max(...windows.flatMap(t => t ? [Date.parse(t)] : []));
  if (reset > now) return `${account}: limit do ${new Date(reset).toISOString()}`;
  if (peers.filter(j => j.phase === "running" || j.phase === "starting").length >= (job.account_limit ?? 1))
    return `${account}: konto zajęte`;
  return null;
}
