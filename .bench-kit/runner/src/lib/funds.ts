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
 * Sieć zawodzi albo klucz nie ma uprawnień → `available: null` i ostrzeżenie,
 * nigdy blokada: bramka ma zatrzymać bieg skazany na porażkę, nie bieg,
 * którego nie umiemy wycenić (bezpiecznik `bench run` łapie resztę).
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

/** null means no OpenRouter calls. Judge fees are outside the trial projection. */
export function openRouterProjection(
  jobs: ReadonlyArray<{ identity: { model: string }; projected_usd: number | null }>,
  judge: string | null,
): number | null {
  const routed = jobs.filter(j => usesOpenRouter([j.identity.model]));
  if (!routed.length && !(judge && usesOpenRouter([judge]))) return null;
  return routed.reduce((sum, j) => sum + (j.projected_usd ?? 0), 0);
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
    keyRemaining = keyLimit === null ? null : (num(keyInfo.limit_remaining) ?? Math.max(0, keyLimit - (num(keyInfo.usage) ?? 0)));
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

/** Zapas na sędziego i rozrzut kosztu prób ponad projekcję. */
export const FUNDS_MARGIN = 1.25;

export type FundsVerdict = { level: "ok" | "warn" | "refuse"; message: string };

const usd = (v: number) => `$${v.toFixed(2)}`;

export function describeFunds(f: Funds): string {
  const parts: string[] = [];
  if (f.key_limit !== null) parts.push(`klucz ${usd(f.key_remaining ?? 0)} z limitu ${usd(f.key_limit)}`);
  else if (!f.notes.some((n) => n.startsWith("/key"))) parts.push("klucz bez limitu");
  if (f.account_remaining !== null) parts.push(`konto ${usd(f.account_remaining)}`);
  return parts.join(", ") || "nieznane";
}

/**
 * Bramka przed startem: dostępne < projekcja → odmowa (bieg skończyłby się
 * w połowie na HTTP 402, a próby urwane w trakcie są stracone); dostępne
 * < projekcja × zapas → ostrzeżenie (sędzia i rozrzut kosztu).
 */
export function fundsVerdict(f: Funds, projectedUsd: number): FundsVerdict {
  const where = describeFunds(f);
  if (f.available === null) {
    return { level: "warn", message: `środki OpenRouter nieznane (${f.notes.join("; ") || "brak danych"}) — bieg bez tej kontroli` };
  }
  const short =
    f.key_remaining !== null && f.key_remaining === f.available
      ? "podnieś limit klucza (openrouter.ai → Settings → Keys)"
      : "doładuj konto OpenRouter (openrouter.ai → Credits)";
  if (f.available === 0 && projectedUsd === 0) {
    return { level: "refuse", message: `brak środków OpenRouter (${where}) — ${short}` };
  }
  if (f.available < projectedUsd) {
    return {
      level: "refuse",
      message:
        `środki OpenRouter ${usd(f.available)} (${where}) < projekcja ${usd(projectedUsd)} — bieg urwałby się w połowie ` +
        `na "requires more credits"; ${short} albo zawęź macierz (--tasks / --models / --trials)`,
    };
  }
  if (f.available < projectedUsd * FUNDS_MARGIN) {
    return {
      level: "warn",
      message: `środki OpenRouter ${usd(f.available)} (${where}) — ledwo ponad projekcję ${usd(projectedUsd)}, bez zapasu na sędziego i rozrzut kosztu; ${short}`,
    };
  }
  return { level: "ok", message: `środki OpenRouter ${usd(f.available)} (${where})` };
}
