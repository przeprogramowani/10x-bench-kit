import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cliImageTag, sh } from "./containers.ts";
import { imageExists } from "./prepare.ts";
import { subscriptionArgs } from "./subscription.ts";
import type { ResolvedModel } from "./harness.ts";

/**
 * Antigravity (agy) subscription quota: confirmation of an exhausted quota
 * from the CLI's own output, and the remaining quota from `agy usage`.
 *
 * lib/quota.ts accepts only an exhaustion confirmed outside the agent
 * workspace. Two sources qualify here, both written by agy itself into the
 * attempt directory (/bench/out), never into /workspace:
 *
 * 1. The final `result` event with status ERROR and agy's quota notice in
 *    `result.error`, or the `AGY_ERROR:` line on stderr with
 *    `status: RESOURCE_EXHAUSTED` and the same notice (agy 1.5.30):
 *      error: "Individual quota reached. Please upgrade your subscription
 *              to increase your limits. Resets in 5s."
 *      AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): Individual
 *              quota reached. … Resets in 5s.","status":"RESOURCE_EXHAUSTED",…}
 * 2. A result with status SUCCESS whose whole reply is that notice
 *    (`⚠ Individual quota reached. … Resets in 3h6m59s.`), as newer agy
 *    versions report it, and a session with at most QUOTA_REPLY_MAX_TOOL_STEPS
 *    tool steps. A reply that only mentions 429 or quotas never matches: the
 *    notice must be the entire reply, on one line.
 *
 * A bare 429 or RESOURCE_EXHAUSTED without the notice (a short rate limit)
 * stays a provider error.
 */
const NOTICE = /(?:Individual|Third-party) quota reached\.|(?:5-hour|five-hour|weekly) (?:usage )?limit reached/i;
/** Whole reply = the notice: optional warning sign, the notice, nothing after the reset. */
const NOTICE_REPLY =
  /^(?:⚠️?\s*)?(?:(?:Individual|Third-party) quota reached\.|(?:5-hour|five-hour|weekly) (?:usage )?limit reached\.?)[^\n]{0,240}$/i;
/** Tool or subagent steps tolerated before a reply that is only the notice. */
export const QUOTA_REPLY_MAX_TOOL_STEPS = 2;

const UNIT_MS: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };

/** "Resets in 3h6m59s" → milliseconds; null when absent or unreadable. */
export function parseResetIn(text: string): number | null {
  const match = text.match(/\bResets in\s+((?:\d+(?:\.\d+)?\s*[dhms]\s*)+)(?=$|[\s.,;)])/i);
  if (!match) return null;
  let total = 0;
  for (const [, amount, unit] of (match[1] as string).matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi))
    total += Number(amount) * (UNIT_MS[(unit as string).toLowerCase()] as number);
  return Number.isFinite(total) ? Math.round(total) : null;
}

/** Absolute reset time (ISO) from the notice, or null when it cannot be read. */
export function resetAt(text: string, now = Date.now()): string | null {
  const ms = parseResetIn(text);
  return ms === null ? null : new Date(now + ms).toISOString();
}

export interface AntigravityQuota {
  source: "result_error" | "reply_text";
  notice: string;
  resets: (string | null)[];
}

type AgyResult = { status?: unknown; error?: unknown; response?: unknown };

/**
 * Exhausted Antigravity quota from the attempt's agent.log (stdout JSONL)
 * and agent.stderr.log, or null. `now` is when the session ended.
 */
export function detectAntigravityQuota(log: string, stderr: string, now = Date.now()): AntigravityQuota | null {
  let result: AgyResult | undefined;
  const toolSteps = new Set<unknown>();
  for (const line of log.split("\n")) {
    if (!line.startsWith("{")) continue;
    let event: { event?: unknown; result?: AgyResult; step_update?: { step_type?: unknown; step_index?: unknown } };
    try { event = JSON.parse(line); } catch { continue; }
    if (event.event === "result" && event.result && typeof event.result === "object") result = event.result;
    const step = event.event === "step_update" ? event.step_update : undefined;
    if (step && (step.step_type === "tool" || step.step_type === "subagent")) toolSteps.add(step.step_index);
  }
  if (!result) return null;

  if (result.status !== "SUCCESS") {
    const notices: string[] = [];
    for (const line of stderr.split("\n")) {
      const json = line.match(/^AGY_ERROR:\s*(\{.*\})\s*$/)?.[1];
      if (!json) continue;
      try {
        const error = JSON.parse(json) as { status?: unknown; short_error?: unknown };
        if (error.status === "RESOURCE_EXHAUSTED" && typeof error.short_error === "string" && NOTICE.test(error.short_error))
          notices.push(error.short_error);
      } catch { /* not agy's JSON */ }
    }
    if (typeof result.error === "string" && NOTICE.test(result.error)) notices.push(result.error);
    const notice = notices.find(n => parseResetIn(n) !== null) ?? notices[0];
    if (!notice) return null;
    return { source: "result_error", notice: notice.trim().slice(0, 400), resets: [resetAt(notice, now)] };
  }

  if (typeof result.response !== "string" || toolSteps.size > QUOTA_REPLY_MAX_TOOL_STEPS) return null;
  const reply = result.response.trim();
  if (!NOTICE_REPLY.test(reply)) return null;
  return { source: "reply_text", notice: reply.slice(0, 400), resets: [resetAt(reply, now)] };
}

/** detectAntigravityQuota over the files of one attempt directory. */
export function antigravityQuota(trialDir: string, now = Date.now()): AntigravityQuota | null {
  const read = (name: string) => {
    const path = join(trialDir, name);
    return existsSync(path) ? readFileSync(path, "utf8") : "";
  };
  return detectAntigravityQuota(read("agent.log"), read("agent.stderr.log"), now);
}

// --- remaining quota before launch (informational) -------------------------------------------

export interface UsageWindow { window: string; remaining_fraction: number | null; reset_time: string | null }
export interface UsageGroup { name: string; windows: UsageWindow[] }

/**
 * `agy usage --json` (agy ≥ 1.5.22, checked on 1.5.30): one `result` object
 * whose `command.data.groups[].buckets[]` carry `window` ("5h" / "weekly"),
 * `remaining_fraction` and `reset_time`. A missing field stays null (agy
 * omits `remaining_fraction` when it has no data). null = unknown shape.
 */
export function parseAgyUsage(stdout: string): UsageGroup[] | null {
  const line = stdout.split("\n").map(l => l.trim()).filter(l => l.startsWith("{")).at(-1);
  if (!line) return null;
  let parsed: { status?: unknown; command?: { data?: { groups?: unknown } } };
  try { parsed = JSON.parse(line); } catch { return null; }
  const groups = parsed?.command?.data?.groups;
  if (parsed?.status !== "SUCCESS" || !Array.isArray(groups)) return null;
  const out: UsageGroup[] = [];
  for (const group of groups as Array<{ name?: unknown; buckets?: unknown }>) {
    if (typeof group?.name !== "string" || !Array.isArray(group.buckets)) continue;
    const windows = (group.buckets as Array<Record<string, unknown>>).flatMap(b =>
      typeof b?.window === "string" ? [{
        window: b.window,
        remaining_fraction: typeof b.remaining_fraction === "number" && Number.isFinite(b.remaining_fraction) ? b.remaining_fraction : null,
        reset_time: typeof b.reset_time === "string" && Number.isFinite(Date.parse(b.reset_time)) ? b.reset_time : null,
      }] : []);
    out.push({ name: group.name, windows });
  }
  return out.length ? out : null;
}

export interface QuotaReport {
  profile: string;
  account: "antigravity";
  group: string | null;
  windows: UsageWindow[];
  /** Why the quota could not be read; null when it was read. */
  unverified: string | null;
}

/** The usage group of a model: Gemini models share the "Gemini Models" limits. */
export function usageGroupFor(groups: UsageGroup[], cliModel: string): UsageGroup | null {
  const family = /^gemini/i.test(cliModel) ? /gemini/i : /claude|gpt/i;
  return groups.find(g => family.test(g.name)) ?? null;
}

/**
 * Remaining quota of each Antigravity subscription profile, read with
 * `agy usage --json` in the CLI image with the dedicated login. It starts
 * no conversation and uses no quota. Never throws: anything unexpected
 * becomes `unverified`. Runs only when the CLI image already exists.
 */
export function antigravityQuotaReports(engine: string | null, root: string, specs: ResolvedModel[]): QuotaReport[] {
  const profiles = specs.filter(s => s.harness === "antigravity" && s.identity.auth === "subscription");
  if (!profiles.length) return [];
  let groups: UsageGroup[] | null = null;
  let unverified: string | null = null;
  try {
    if (!engine) throw new Error("no container engine");
    const image = cliImageTag(root, "antigravity");
    if (!imageExists(engine, image)) throw new Error("CLI image not built yet");
    const probe = sh(engine, ["run", "--rm", ...subscriptionArgs(profiles[0] as ResolvedModel), "-w", "/tmp", image,
      "bash", "-c", "source /bench/subscription.sh antigravity && exec timeout 45 agy usage --json"], { timeout: 60_000 });
    if (probe.status !== 0) throw new Error(`agy usage exit ${probe.status ?? "timeout"}`);
    groups = parseAgyUsage(probe.stdout ?? "");
    if (!groups) throw new Error("unrecognised agy usage output");
  } catch (error) {
    unverified = error instanceof Error ? error.message : String(error);
  }
  return profiles.map(spec => {
    if (!groups) return { profile: spec.id, account: "antigravity" as const, group: null, windows: [], unverified };
    const group = usageGroupFor(groups, spec.cliModel);
    return group
      ? { profile: spec.id, account: "antigravity" as const, group: group.name, windows: group.windows, unverified: null }
      : { profile: spec.id, account: "antigravity" as const, group: null, windows: [], unverified: `no usage group for ${spec.cliModel}` };
  });
}

/** One line per profile: "<profile>: Gemini Models — 5h 11% left (resets …), weekly 53% left (resets …)". */
export function formatQuotaReport(report: QuotaReport): string {
  if (report.unverified !== null) return `${report.profile}: quota unverified (${report.unverified})`;
  const windows = report.windows.map(w =>
    `${w.window} ${w.remaining_fraction === null ? "unknown" : Math.round(w.remaining_fraction * 100) + "%"} left` +
    (w.reset_time ? ` (resets ${w.reset_time})` : ""));
  return `${report.profile}: ${report.group} — ${windows.join(", ") || "no windows reported"}`;
}
