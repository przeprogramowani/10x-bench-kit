import { z } from "zod";

export const Auth = z.enum(["api_key", "subscription"]);
export const Identity = z.object({ model: z.string(), auth: Auth, underlying: z.string().nullable() });
export const Billing = z.enum(["api", "subscription"]);
export type BillingType = z.infer<typeof Billing>;

type Usage = { cost_usd?: unknown; cost_source?: unknown; billing?: unknown; paid_usd?: unknown };

export function comparable(usage: Usage | null) {
  return typeof usage?.cost_usd === "number" && usage.cost_source !== null ? usage.cost_usd : null;
}

// Legacy results were API-only. An explicit unknown must never become zero.
export function paid(usage: Usage | null) {
  if (usage?.paid_usd !== undefined) return typeof usage.paid_usd === "number" ? usage.paid_usd : null;
  return usage?.billing === "subscription" ? null : comparable(usage);
}

export function paidTotal(rows: Usage[]) {
  const values = rows.map(paid);
  return values.some(v => v === null) ? null : values.reduce<number>((s, v) => s + (v ?? 0), 0);
}

// The profile chooses authentication. Only a trusted provider confirmation
// can establish that a specific session incurred no incremental charge.
export function billingFields(usage: Usage | null, auth: z.infer<typeof Auth>, coverage?: "confirmed") {
  if (auth === "subscription") {
    return coverage === "confirmed"
      ? { billing: "subscription" as const, paid_usd: 0, paid_source: "covered" as const }
      : { billing: "subscription" as const, paid_usd: null, paid_source: null };
  }
  const estimate = comparable(usage);
  return { billing: "api" as const, paid_usd: estimate, paid_source: estimate === null ? null : "estimate" as const };
}
