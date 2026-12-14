/**
 * LLM-as-judge — wywołanie modelu sędziego (host-side, poza kontenerem).
 *
 * Sędzia dostaje prompt.md + patch.diff + rubrykę i ma zwrócić JSON
 * w formacie zdefiniowanym w rubryce. Odpowiedź bez poprawnego JSON-a = 0
 * dla składowej judge (twarda zasada — sędzia ma zwracać strukturę,
 * nie prozę).
 *
 * Rubryka może deklarować wagi kryteriów we frontmatterze YAML
 * (`weights: { <kryterium>: <waga> }`) — wtedy total liczy runner
 * z `criteria[*].score`, a arytmetyka modelu jest poza pętlą oceny.
 * Rubryka bez frontmattera = stary kontrakt: model zwraca `total` sam.
 *
 * Providery: `anthropic/<model>` (ANTHROPIC_API_KEY),
 * `openrouter/<model>` (OPENROUTER_API_KEY). Format id jak w OpenCode.
 */
import { callSubscriptionJudge } from "./subscription.ts";
import { parse as parseYaml } from "yaml";

export interface JudgeCallMeta {
  /** Powód zakończenia generacji wg providera (np. "length" = ucięło na limicie). */
  finish_reason: string | null;
  /** Tokeny wywołania sędziego; cost_usd tylko, gdy provider go raportuje. */
  usage: { input_tokens: number; output_tokens: number; cost_usd: number | null } | null;
}

export interface JudgeVerdict extends JudgeCallMeta {
  /** Wynik składowej judge w [0, 1]; 0 również przy niepoprawnym JSON-ie. */
  score: number;
  /** Skąd total: policzony przez runner z wag czy podany przez model. */
  total_source: "runner" | "model";
  /** Surowa odpowiedź modelu (audyt — ląduje w judge.json obok result.json). */
  raw: string;
  /** Sparsowany werdykt, jeśli JSON był poprawny. */
  parsed: unknown | null;
  invalid_reason?: string;
  /**
   * Lista kontrolna (tylko gdy rubryka deklaruje `checklist`): per punkt
   * hit / partial / miss, null = niezaraportowany. Addytywne pole judge.json.
   */
  checklist?: ChecklistVerdict;
  /** Co w liście kontrolnej werdyktu było niekompletne (score bez zmian). */
  checklist_problem?: string;
  /**
   * Pierwsze podejście, gdy werdykt pochodzi z retry po niepoprawnym
   * JSON-ie — audyt nie cierpi, obie odpowiedzi zostają w judge.json.
   */
  first_attempt?: { raw: string; invalid_reason?: string } & JudgeCallMeta;
}

export interface JudgeOptions {
  /**
   * Budżet tokenów odpowiedzi sędziego. U modeli z rozumowaniem reasoning
   * liczy się do tego budżetu, więc default jest wyraźnie wyżej niż treść
   * werdyktu — ucięty JSON to 0 z winy narzędzia, nie modelu.
   */
  maxTokens?: number;
  subscription?: { root: string; engine?: string | null } | undefined;
}

export const JUDGE_MAX_TOKENS_DEFAULT = 8192;

export interface ParsedRubric {
  /** Wagi kryteriów z frontmattera; null = rubryka bez frontmattera. */
  weights: Record<string, number> | null;
  /**
   * Wersja rubryki z frontmattera (`version`); null = brak deklaracji
   * (kontrakt legacy — wersję dostarcza judge.rubric_version z configu).
   * Stempel ery jest per rubryka, więc kalibracja jednej rubryki nie
   * unieważnia wyników zadań, które jej nie używają.
   */
  version: string | null;
  /** Treść rubryki bez frontmattera — to widzi sędzia. */
  body: string;
  /**
   * Zadeklarowane fasety jakości (`facets`: lista nazw kryteriów z `weights`)
   * — które kryteria bench-analysis porównuje ponad zadaniami jako jakość.
   * null = brak deklaracji (analiza bierze domyślny zestaw kodowy). Nie
   * wpływa na ocenę: sędzia frontmattera nie widzi.
   */
  facets: string[] | null;
  /**
   * Zadeklarowana lista kontrolna (`checklist`: [{ id, label }]) — punkty,
   * które sędzia raportuje osobno jako hit / partial / miss. null = brak.
   * Lista nie wchodzi do total; zmienia prompt sędziego (sekcja listy),
   * więc jej dodanie to nowa wersja rubryki i re-ocena zachowanych prób.
   */
  checklist: ChecklistItem[] | null;
  /** Ustawione, gdy frontmatter istnieje, ale nie daje poprawnych wag. */
  problem?: string;
}

export interface ChecklistItem {
  id: string;
  label: string;
}

/** Status punktu listy kontrolnej w werdykcie sędziego. */
export type ChecklistStatus = "hit" | "partial" | "miss";
export const CHECKLIST_STATUSES: readonly ChecklistStatus[] = ["hit", "partial", "miss"];

/**
 * Lista kontrolna z werdyktu, znormalizowana do zadeklarowanych punktów:
 * `status` null = sędzia nie zaraportował punktu (albo podał nieznany status).
 */
export type ChecklistVerdict = Record<string, { status: ChecklistStatus | null; note: string | null }>;

const CHECKLIST_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;

/** `facets` i `checklist` z frontmattera; problem = opis błędu deklaracji. */
function parseDeclarations(
  front: Record<string, unknown> | null,
  weights: Record<string, number>,
): { facets: string[] | null; checklist: ChecklistItem[] | null; problem?: string } {
  let facets: string[] | null = null;
  const rawFacets = front?.["facets"];
  if (rawFacets !== undefined) {
    if (!Array.isArray(rawFacets) || rawFacets.length === 0 || !rawFacets.every((f) => typeof f === "string" && f.length > 0)) {
      return { facets: null, checklist: null, problem: "`facets` musi być niepustą listą nazw kryteriów" };
    }
    const unknown = rawFacets.filter((f) => !(f in weights));
    if (unknown.length) return { facets: null, checklist: null, problem: `\`facets\` wskazuje kryteria spoza \`weights\`: ${unknown.join(", ")}` };
    if (new Set(rawFacets).size !== rawFacets.length) return { facets: null, checklist: null, problem: "`facets` powtarza kryterium" };
    facets = rawFacets as string[];
  }
  let checklist: ChecklistItem[] | null = null;
  const rawList = front?.["checklist"];
  if (rawList !== undefined) {
    if (!Array.isArray(rawList) || rawList.length === 0 || rawList.length > 60) {
      return { facets, checklist: null, problem: "`checklist` musi być listą 1–60 punktów { id, label }" };
    }
    const seen = new Set<string>();
    checklist = [];
    for (const item of rawList) {
      const id = typeof item?.id === "string" || typeof item?.id === "number" ? String(item.id) : "";
      const label = typeof item?.label === "string" ? item.label.trim() : "";
      if (!CHECKLIST_ID.test(id)) return { facets, checklist: null, problem: `punkt \`checklist\` z niepoprawnym id ${JSON.stringify(item?.id)} (litery, cyfry, _ . -; do 40 znaków)` };
      if (!label) return { facets, checklist: null, problem: `punkt \`checklist\` ${id} bez \`label\`` };
      if (seen.has(id)) return { facets, checklist: null, problem: `\`checklist\` powtarza id ${id}` };
      seen.add(id);
      checklist.push({ id, label });
    }
  }
  return { facets, checklist };
}

/** Frontmatter YAML (---) na początku pliku rubryki: `weights` jako mapa
 *  kryterium → dodatnia liczba, opcjonalne `version` (string/liczba). */
export function parseRubric(text: string): ParsedRubric {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { weights: null, version: null, body: text, facets: null, checklist: null };
  const body = text.slice(match[0].length);
  let front: unknown;
  try {
    front = parseYaml(match[1] ?? "");
  } catch (err) {
    return { weights: null, version: null, body, facets: null, checklist: null, problem: `frontmatter nie parsuje się jako YAML: ${err}` };
  }
  const frontObj = front as Record<string, unknown> | null;
  const rawVersion = frontObj?.["version"];
  const version =
    typeof rawVersion === "string" && rawVersion.length > 0
      ? rawVersion
      : typeof rawVersion === "number"
        ? String(rawVersion)
        : null;
  const weights = frontObj?.["weights"];
  if (!weights || typeof weights !== "object" || Array.isArray(weights)) {
    return { weights: null, version, body, facets: null, checklist: null, problem: "frontmatter bez mapy `weights` (kryterium → waga)" };
  }
  const entries = Object.entries(weights as Record<string, unknown>);
  if (entries.length === 0) return { weights: null, version, body, facets: null, checklist: null, problem: "`weights` we frontmatterze jest puste" };
  for (const [name, value] of entries) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      return { weights: null, version, body, facets: null, checklist: null, problem: `waga "${name}" musi być dodatnią liczbą (jest: ${JSON.stringify(value)})` };
    }
  }
  const declared = parseDeclarations(frontObj, weights as Record<string, number>);
  return {
    weights: weights as Record<string, number>,
    version,
    body,
    facets: declared.facets,
    checklist: declared.checklist,
    ...(declared.problem ? { problem: declared.problem } : {}),
  };
}

/**
 * Sekcja listy kontrolnej dopisywana przez runner za rubryką — tylko gdy
 * rubryka deklaruje `checklist`. Rubryka bez listy dostaje prompt bajt
 * w bajt jak dotąd (ta sama era, ten sam werdykt).
 */
export function checklistPromptSection(checklist: ChecklistItem[]): string {
  return [
    "## Lista kontrolna (raportuj każdy punkt)",
    "Poza kryteriami dodaj do JSON-a obiekt `checklist`: dla KAŻDEGO punktu",
    "poniżej `\"<id>\": { \"status\": \"hit\" | \"partial\" | \"miss\", \"note\": \"…\" }`.",
    "hit = punkt spełniony w całości, partial = częściowo, miss = brak albo błędnie.",
    "`note` to jedno zdanie ≤ 120 znaków, bez cudzysłowów i nowych linii.",
    "Lista nie zmienia skali kryteriów — oceniaj je wyłącznie wg rubryki.",
    "",
    ...checklist.map((item) => `- ${item.id}: ${item.label}`),
  ].join("\n");
}

export function buildJudgePrompt(taskPrompt: string, patchDiff: string, rubric: string, checklist: ChecklistItem[] | null = null): string {
  return [
    "Jesteś sędzią benchmarku agentów AI. Oceń poniższy diff wykonany przez",
    "agenta względem treści zadania, ściśle według rubryki. Odpowiedz",
    "WYŁĄCZNIE JSON-em w formacie wymaganym przez rubrykę — bez markdownu,",
    "bez komentarza, bez niczego poza JSON-em.",
    "",
    "## Rubryka",
    rubric,
    "",
    ...(checklist?.length ? [checklistPromptSection(checklist), ""] : []),
    "## Zadanie (prompt.md — jedyne wejście, które widział agent)",
    taskPrompt,
    "",
    "## Diff (patch.diff — workspace vs punkt startowy)",
    "```diff",
    patchDiff || "(pusty diff — agent nie zmienił niczego)",
    "```",
  ].join("\n");
}

interface RawCall extends JudgeCallMeta {
  text: string;
}

async function callAnthropic(model: string, prompt: string, maxTokens: number): Promise<RawCall> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("sędzia anthropic/* wymaga ANTHROPIC_API_KEY w env");
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    // temperature: 0 — sędzia to przyrząd pomiarowy, nie uczestnik pomiaru.
    // Domyślna temperatura providera znaczyła, że ten sam patch przy tej
    // samej rubryce dostawał różne werdykty (w CI: correctness 0.0 i 1.0
    // w dwóch biegach z identycznym wejściem). Losowanie nic tu nie wnosi:
    // odpowiedź to JSON z ocenami wg zakotwiczonych kryteriów.
    // Uwaga: `thinking` nie jest tu włączane, więc temperatura jest legalna
    // (Anthropic wymaga temperature = 1 tylko przy włączonym rozumowaniu).
    body: JSON.stringify({ model, max_tokens: maxTokens, temperature: 0, messages: [{ role: "user", content: prompt }] }),
  });
  if (!response.ok) throw new Error(`Anthropic API ${response.status}: ${(await response.text()).slice(0, 500)}`);
  const data = (await response.json()) as {
    content: Array<{ type: string; text?: string }>;
    stop_reason?: string;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  return {
    text: data.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join(""),
    finish_reason: data.stop_reason ?? null,
    usage: data.usage
      ? { input_tokens: data.usage.input_tokens ?? 0, output_tokens: data.usage.output_tokens ?? 0, cost_usd: null }
      : null,
  };
}

async function callOpenRouter(model: string, prompt: string, maxTokens: number): Promise<RawCall> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("sędzia openrouter/* wymaga OPENROUTER_API_KEY w env");
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      // temperature: 0 — patrz komentarz w callAnthropic. Zweryfikowane,
      // że oba domyślne modele sędziego (anthropic/claude-opus-5,
      // google/gemini-2.5-flash) przyjmują to przez OpenRouter razem
      // z `reasoning.exclude` i kończą z finish_reason "stop".
      temperature: 0,
      messages: [{ role: "user", content: prompt }],
      // Reasoning nie wraca w treści (i tak parsujemy tylko JSON),
      // a usage.cost daje koszt sędziego do raportu.
      reasoning: { exclude: true },
      usage: { include: true },
    }),
  });
  if (!response.ok) throw new Error(`OpenRouter API ${response.status}: ${(await response.text()).slice(0, 500)}`);
  const data = (await response.json()) as {
    choices: Array<{ message: { content: string }; finish_reason?: string }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  };
  return {
    text: data.choices[0]?.message.content ?? "",
    finish_reason: data.choices[0]?.finish_reason ?? null,
    usage: data.usage
      ? {
          input_tokens: data.usage.prompt_tokens ?? 0,
          output_tokens: data.usage.completion_tokens ?? 0,
          cost_usd: typeof data.usage.cost === "number" ? data.usage.cost : null,
        }
      : null,
  };
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** Total z wag frontmattera i `criteria[*].score` — bez arytmetyki modelu. */
function computeWeightedTotal(parsed: unknown, weights: Record<string, number>, raw: string): ParsedVerdict {
  const criteria = (parsed as Record<string, unknown>)?.["criteria"];
  if (!criteria || typeof criteria !== "object") {
    return { score: 0, total_source: "runner", raw, parsed, invalid_reason: "JSON bez obiektu criteria" };
  }
  let weighted = 0;
  let weightSum = 0;
  const missing: string[] = [];
  for (const [name, weight] of Object.entries(weights)) {
    const score = ((criteria as Record<string, unknown>)[name] as Record<string, unknown> | undefined)?.["score"];
    if (typeof score !== "number" || Number.isNaN(score)) {
      missing.push(name);
      continue;
    }
    weighted += weight * clamp01(score);
    weightSum += weight;
  }
  if (missing.length > 0) {
    return { score: 0, total_source: "runner", raw, parsed, invalid_reason: `criteria bez liczbowego score: ${missing.join(", ")}` };
  }
  return { score: clamp01(weighted / weightSum), total_source: "runner", raw, parsed };
}

type ParsedVerdict = Omit<JudgeVerdict, keyof JudgeCallMeta>;

/**
 * Lista kontrolna z werdyktu, przycięta do zadeklarowanych punktów.
 * Brakujący punkt / nieznany status = `status: null` i problem w
 * `checklist_problem` — NIGDY nie unieważnia werdyktu ani nie zmienia
 * score: lista jest obserwacją, nie składową oceny.
 */
export function normalizeChecklist(parsed: unknown, checklist: ChecklistItem[]): { checklist: ChecklistVerdict; problem?: string } {
  const raw = (parsed as Record<string, unknown> | null)?.["checklist"];
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: ChecklistVerdict = {};
  const missing: string[] = [];
  for (const item of checklist) {
    const entry = source[item.id];
    const value = typeof entry === "string" ? entry : (entry as Record<string, unknown> | undefined)?.["status"];
    const status = typeof value === "string" && (CHECKLIST_STATUSES as readonly string[]).includes(value.toLowerCase())
      ? (value.toLowerCase() as ChecklistStatus) : null;
    const note = (entry as Record<string, unknown> | undefined)?.["note"];
    out[item.id] = { status, note: typeof note === "string" ? note : null };
    if (status === null) missing.push(item.id);
  }
  if (!raw) return { checklist: out, problem: "werdykt bez obiektu checklist" };
  return missing.length ? { checklist: out, problem: `checklist bez statusu: ${missing.join(", ")}` } : { checklist: out };
}

/** Wyciąga JSON z odpowiedzi (goły lub w płocie ```json) i liczy score. */
export function parseVerdict(raw: string, weights: Record<string, number> | null, checklist: ChecklistItem[] | null = null): ParsedVerdict {
  const verdict = parseVerdictScore(raw, weights);
  if (!checklist?.length || verdict.parsed === null) return verdict;
  const list = normalizeChecklist(verdict.parsed, checklist);
  return { ...verdict, checklist: list.checklist, ...(list.problem ? { checklist_problem: list.problem } : {}) };
}

function parseVerdictScore(raw: string, weights: Record<string, number> | null): ParsedVerdict {
  const fenced = raw.match(/```(?:json)?\s*\n([\s\S]*?)```/);
  const candidate = (fenced?.[1] ?? raw).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  const totalSource = weights ? "runner" : "model";
  if (start === -1 || end <= start) {
    return { score: 0, total_source: totalSource, raw, parsed: null, invalid_reason: "brak JSON-a w odpowiedzi" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate.slice(start, end + 1));
  } catch (err) {
    return { score: 0, total_source: totalSource, raw, parsed: null, invalid_reason: `JSON nie parsuje się: ${err}` };
  }
  if (weights) return computeWeightedTotal(parsed, weights, raw);
  const total = (parsed as Record<string, unknown>)?.["total"];
  if (typeof total !== "number" || Number.isNaN(total)) {
    return { score: 0, total_source: "model", raw, parsed, invalid_reason: "JSON bez liczbowego pola total" };
  }
  return { score: clamp01(total), total_source: "model", raw, parsed };
}

export async function judgeTrial(
  judgeModel: string,
  taskPrompt: string,
  patchDiff: string,
  rubric: string,
  options: JudgeOptions = {},
): Promise<JudgeVerdict> {
  const slash = judgeModel.indexOf("/");
  if (!options.subscription && slash === -1) throw new Error(`model sędziego "${judgeModel}" musi mieć format <provider>/<model>`);
  const provider = judgeModel.slice(0, slash);
  const model = judgeModel.slice(slash + 1);
  const maxTokens = options.maxTokens ?? JUDGE_MAX_TOKENS_DEFAULT;
  const { weights, body, problem, checklist } = parseRubric(rubric);
  if (problem) throw new Error(`rubryka: ${problem}`);
  const prompt = buildJudgePrompt(taskPrompt, patchDiff, body, checklist);

  const call = async (): Promise<RawCall> => {
    if (options.subscription) return callSubscriptionJudge(options.subscription.root, options.subscription.engine ?? null, judgeModel, prompt);
    if (provider === "anthropic") return callAnthropic(model, prompt, maxTokens);
    if (provider === "openrouter") return callOpenRouter(model, prompt, maxTokens);
    throw new Error(`nieobsługiwany provider sędziego: ${provider} (obsługiwane: anthropic, openrouter)`);
  };

  const first = await call();
  const firstVerdict = parseVerdict(first.text, weights, checklist);
  if (!firstVerdict.invalid_reason) {
    return { ...firstVerdict, finish_reason: first.finish_reason, usage: first.usage };
  }

  // Retry 1× przy niepoprawnym JSON-ie: zerowanie werdyktu za jednorazowy
  // poślizg formatu (albo ucięcie na limicie) karałoby model za narzędzie.
  const second = await call();
  const secondVerdict = parseVerdict(second.text, weights, checklist);
  return {
    ...secondVerdict,
    finish_reason: second.finish_reason,
    usage: second.usage,
    first_attempt: {
      raw: first.text,
      ...(firstVerdict.invalid_reason ? { invalid_reason: firstVerdict.invalid_reason } : {}),
      finish_reason: first.finish_reason,
      usage: first.usage,
    },
  };
}
