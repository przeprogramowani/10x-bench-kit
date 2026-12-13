/**
 * Środki na koncie dostawcy przed biegiem — dziś OpenRouter (jeden klucz
 * dla całej macierzy i sędziego).
 *
 * Dwa niezależne sufity, oba trzeba sprawdzić:
 * - limit KLUCZA (`GET /api/v1/key` → `limit_remaining`; null = bez limitu),
 * - kredyty KONTA (`GET /api/v1/credits` → total_credits − total_usage).
 * Klucz z wyczerpanym limitem odmawia ("requires more credits", HTTP 402),
 * choć konto ma pieniądze — dostępne jest minimum z obu.
 *
 * Przy braku potwierdzenia salda zgłoś problem przed startem.
 */
import { requiredKeysFor } from "./harness.ts";

const API = "https://openrouter.ai/api/v1";
const TIMEOUT_MS = 10_000;

export interface Funds {
  provider: "openrouter";
  /** Limit klucza: pozostało (null = klucz bez limitu albo nieznane). */
  key_remaining: number | null;
  key_limit: number | null;
  /** Kredyty konta: pozostało (null = nieznane). */
  account_remaining: number | null;
  /** min(klucz, konto) ze znanych; null = nic nie wiadomo. */
  available: number | null;
  /** Co nie wyszło przy odczycie (brak uprawnień, sieć). */
  notes: string[];
}

/** Czy modele / sędzia biegu płacą kluczem OpenRouter. */
export function usesOpenRouter(models: string[]): boolean {
  return models.some((m) => {
    try {
      return (requiredKeysFor(m) ?? []).includes("OPENROUTER_API_KEY");
    } catch {
      return false;
    }
  });
}

async function getJson(path: string, key: string, fetchFn: typeof fetch): Promise<Record<string, unknown> | string> {
  try {
    const response = await fetchFn(`${API}${path}`, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return `${path}: HTTP ${response.status}`;
    const body = (await response.json()) as { data?: Record<string, unknown> };
    return body.data ?? `${path}: brak pola data`;
  } catch (err) {
    return `${path}: ${err instanceof Error ? err.message : String(err)}`;
  }
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export async function openRouterFunds(key: string, fetchFn: typeof fetch = fetch): Promise<Funds> {
  const [keyInfo, credits] = await Promise.all([getJson("/key", key, fetchFn), getJson("/credits", key, fetchFn)]);
  const notes: string[] = [];
  let keyRemaining: number | null = null;
  let keyLimit: number | null = null;
  if (typeof keyInfo === "string") notes.push(keyInfo);
  else {
    keyLimit = num(keyInfo.limit);
    if (keyInfo.limit !== null && keyLimit === null) notes.push("/key: missing limit");
    const usage = num(keyInfo.usage);
    keyRemaining = num(keyInfo.limit_remaining) ?? (keyLimit !== null && usage !== null ? Math.max(0, keyLimit - usage) : null);
  }
  let accountRemaining: number | null = null;
  if (typeof credits === "string") notes.push(credits);
  else {
    const total = num(credits.total_credits);
    const used = num(credits.total_usage);
    if (total !== null && used !== null) accountRemaining = Math.max(0, total - used);
  }
  const known = [keyRemaining, accountRemaining].filter((v): v is number => v !== null);
  return {
    provider: "openrouter",
    key_remaining: keyRemaining,
    key_limit: keyLimit,
    account_remaining: accountRemaining,
    available: known.length ? Math.min(...known) : null,
    notes,
  };
}

export type FundsVerdict = { level: "ok" | "refuse"; message: string };

const usd = (v: number) => `$${v.toFixed(2)}`;

export function describeFunds(f: Funds): string {
  const parts: string[] = [];
  if (f.key_limit !== null) parts.push(`klucz ${usd(f.key_remaining ?? 0)} z limitu ${usd(f.key_limit)}`);
  else if (!f.notes.some((n) => n.startsWith("/key"))) parts.push("klucz bez limitu");
  if (f.account_remaining !== null) parts.push(`konto ${usd(f.account_remaining)}`);
  return parts.join(", ") || "nieznane";
}

export function fundsVerdict(f: Funds): FundsVerdict {
  const where = describeFunds(f);
  if (f.available !== null && f.available <= 0) {
    const fix = f.key_remaining === 0 ? "sprawdź limit klucza" : "doładuj konto";
    return { level: "refuse", message: `brak środków OpenRouter (${where}) — ${fix}` };
  }
  if (f.available === null || f.notes.length || f.account_remaining === null || (f.key_limit !== null && f.key_remaining === null))
    return { level: "refuse", message: `Nie można potwierdzić środków OpenRouter (${f.notes.join("; ") || "brak danych"})` };
  return { level: "ok", message: `OpenRouter: ${where}` };
}
