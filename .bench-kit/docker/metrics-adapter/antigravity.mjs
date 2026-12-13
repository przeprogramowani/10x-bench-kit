import { readFileSync, writeFileSync } from "node:fs";

const [log, target, wall] = process.argv.slice(2);
let result;
const steps = new Map();
for (const line of readFileSync(log, "utf8").split("\n")) {
  let event;
  try { event = JSON.parse(line); } catch { continue; }
  if (event?.event === "result") result = event.result;
  const step = event?.step_update;
  if (step?.usage) steps.set(step.step_index, step.usage);
}
const rows = result?.usage ? [result.usage] : [...steps.values()];
const sum = key => rows.reduce((total, row) => total + Number(row[key] ?? 0), 0);
const cache = sum("cache_read_tokens");
const usage = rows.length && rows.every(row => Number.isFinite(row.input_tokens) && Number.isFinite(row.output_tokens));
writeFileSync(target, JSON.stringify({
  duration_s: Number(wall), cost_usd: null, cost_source: null,
  tokens: usage ? { input: Math.max(0, sum("input_tokens") - cache), output: sum("output_tokens"),
    cache_read: cache, reasoning: sum("thinking_tokens") } : { input: null, output: null },
  ...(!result?.usage || !usage ? { incomplete: true, incomplete_reason: "Antigravity: missing final usage" } : {}),
  ...(result?.status !== "SUCCESS" ? { turn_failed: result?.status ?? "missing result" } : {}),
}) + "\n");
