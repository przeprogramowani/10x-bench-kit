import type { BenchConfig } from "../schemas/config.ts";
/**
 * Harness próby — CLI agenta, który wykonuje zadanie w kontenerze.
 *
 * Identyfikator modelu w configu i w `--models` niesie harness jako
 * prefiks: `<harness>:<model>`. Brak prefiksu = OpenCode (zachowanie
 * sprzed wprowadzenia harnessów — istniejące wyniki i katalogi prób nie
 * zmieniają nazw). Harness jest częścią tożsamości zawodnika: ten sam
 * model w innym CLI to inny wiersz wyników, bo mierzymy parę
 * (model × narzędzie), nie sam model.
 *
 *   openrouter/anthropic/claude-sonnet-5          → OpenCode (jak dotąd)
 *   claude-code:claude-sonnet-5                   → Claude Code, ANTHROPIC_API_KEY
 *   claude-code:openrouter/anthropic/claude-sonnet-5 → Claude Code przez OpenRouter
 *   codex:gpt-5.1-codex                           → Codex CLI, OPENAI_API_KEY
 *   codex:openrouter/openai/gpt-5.1-codex         → Codex CLI przez OpenRouter
 *
 * Segment `openrouter/` po prefiksie harnessu znaczy routing przez
 * OpenRouter (jeden klucz OPENROUTER_API_KEY dla całej macierzy — ta sama
 * konwencja, której OpenCode używa natywnie); bez niego harness rozmawia
 * z własnym dostawcą.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const HARNESSES = ["opencode", "claude-code", "codex", "antigravity"] as const;
export type HarnessName = (typeof HARNESSES)[number];

export interface HarnessModel {
  /** Identyfikator jak w configu / attempt.json (z prefiksem harnessu). */
  id: string;
  identity?: { model: string; auth: "api_key" | "subscription"; underlying: string | null };
  harness: HarnessName;
  /** native = własny dostawca harnessu; openrouter = przez OpenRouter. */
  route: "native" | "openrouter";
  /** Nazwa modelu przekazywana do CLI (dla OpenCode: pełny provider/model). */
  cliModel: string;
}

const PREFIX = new RegExp("^(" + HARNESSES.join("|") + "):(.+)$");

export function antigravityError(model: string, auth: string): string | null {
  if (!model.startsWith("antigravity:")) return null;
  if (auth !== "subscription" || !/^antigravity:gemini-[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(model))
    return "Antigravity CLI requires a native antigravity:gemini-… profile with auth: subscription";
  return null;
}

export function parseModelId(id: string): HarnessModel {
  const match = id.match(PREFIX);
  const harness = (match?.[1] ?? "opencode") as HarnessName;
  const rest = match ? (match[2] as string) : id;
  if (harness === "opencode") {
    return { id, harness, route: rest.startsWith("openrouter/") ? "openrouter" : "native", cliModel: rest };
  }
  if (rest.startsWith("openrouter/")) {
    const cliModel = rest.slice("openrouter/".length);
    if (!cliModel) throw new Error(`model "${id}": po "openrouter/" brakuje nazwy modelu`);
    return { id, harness, route: "openrouter", cliModel };
  }
  return { id, harness, route: "native", cliModel: rest };
}

/**
 * Klucze API, z których KTÓRYKOLWIEK wystarcza do próby tego modelu
 * (null = nieznany dostawca OpenCode — nie da się orzec). Codex czyta
 * CODEX_API_KEY; trial.sh mapuje na niego OPENAI_API_KEY.
 */
export function requiredKeysFor(id: string): string[] | null {
  const { harness, route, cliModel } = parseModelId(id);
  if (route === "openrouter") return ["OPENROUTER_API_KEY"];
  if (harness === "claude-code") return ["ANTHROPIC_API_KEY"];
  if (harness === "codex") return ["OPENAI_API_KEY", "CODEX_API_KEY"];
  const provider = cliModel.split("/")[0];
  if (provider === "anthropic") return ["ANTHROPIC_API_KEY"];
  if (provider === "openai") return ["OPENAI_API_KEY"];
  return null;
}

/**
 * Prefiks przypominający harness, którego nie znamy (`claude:…`,
 * `cc:…`) — bez tej kontroli id poszłoby do OpenCode jako nazwa modelu
 * i wróciło jako niezrozumiały błąd próby. Dwukropek PO ukośniku
 * (`openrouter/qwen/qwen3-coder:free`) to część nazwy modelu, nie prefiks.
 */
export function unknownHarnessPrefix(id: string): string | null {
  const match = id.match(/^([^/:]+):/);
  if (!match) return null;
  return (HARNESSES as readonly string[]).includes(match[1] as string) ? null : (match[1] as string);
}

/**
 * Tożsamość modelu niezależna od harnessu i routingu — `<vendor>/<model>`
 * (`claude-code:claude-opus-5`, `openrouter/anthropic/claude-opus-5`
 * i `anthropic/claude-opus-5` to ten sam model). Do porównań sędzia ↔
 * oceniane modele: sędzia oceniający samego siebie przez inny prefiks to
 * nadal ten sam sędzia. null = nie da się ustalić dostawcy.
 */
export function underlyingModel(id: string): string | null {
  const { harness, route, cliModel } = parseModelId(id);
  const slug = (s: string) => s.toLowerCase().replace(/-\d{8}$/, "").replace(/(\d)-(\d)/g, "$1.$2");
  if (route === "openrouter") {
    const rest = harness === "opencode" ? cliModel.slice("openrouter/".length) : cliModel;
    return rest.includes("/") ? slug(rest) : null;
  }
  // agy accepts reasoning effort as a suffix on the same Gemini model.
  if (harness === "antigravity") return `google/${slug(cliModel.replace(/-(low|medium|high|xhigh|max)$/, ""))}`;
  if (harness === "claude-code") return `anthropic/${slug(cliModel)}`;
  if (harness === "codex") return `openai/${slug(cliModel)}`;
  return cliModel.includes("/") ? slug(cliModel) : null;
}

/** Pin wersji CLI harnessu (`.bench-kit/docker/<harness>.version`; Antigravity: `antigravity.pin.json`). */
export function harnessVersion(root: string, harness: HarnessName): string {
  if (harness === "antigravity") return antigravityPin(root).version;
  return readFileSync(join(root, ".bench-kit", "docker", `${harness}.version`), "utf8").trim();
}

export type AntigravityPin = { version: string; build: string; sha512: { arm64: string; x64: string } };

/** Jedyne źródło pinu Antigravity CLI: wersja, numer buildu i sumy sha512 instalatora. */
export function antigravityPin(root: string): AntigravityPin {
  const file = join(root, ".bench-kit", "docker", "antigravity.pin.json");
  const pin = JSON.parse(readFileSync(file, "utf8"));
  const text = (value: unknown) => typeof value === "string" && value.length > 0;
  if (!text(pin?.version) || !text(pin?.build) || !text(pin?.sha512?.arm64) || !text(pin?.sha512?.x64))
    throw new Error(file + " needs version, build and sha512.arm64/x64");
  return pin;
}

type Profiles = Pick<BenchConfig, "model_profiles">;

export function resolveModel(id: string, config: Profiles) {
  const profile = Object.hasOwn(config.model_profiles ?? {}, id) ? config.model_profiles?.[id] : undefined;
  const model = profile?.model ?? id;
  const auth = profile?.auth ?? "api_key";
  const error = antigravityError(model, auth);
  if (error) throw new Error(`${id}: ${error}`);
  const spec = parseModelId(model);
  const identity = { model, auth, underlying: underlyingModel(model) };
  return { ...spec, id, identity };
}
export type ResolvedModel = ReturnType<typeof resolveModel>;

export function checkIdentity(spec: ResolvedModel, saved: { model?: unknown; identity?: unknown }) {
  const prior = saved.identity as Partial<ResolvedModel["identity"]> | undefined;
  if (saved.model !== spec.id || (prior?.model ?? saved.model) !== spec.identity.model ||
      (prior?.auth ?? "api_key") !== spec.identity.auth) {
    throw new Error(`${spec.id}: zmieniono model lub auth istniejącej próby lub planu. Wybierz nową nazwę profilu.`);
  }
}

export function subscriptionJudge(model: string) {
  return resolveModel("judge", { model_profiles: { judge: { model, auth: "subscription" } } });
}

export function subscriptionBlock(spec: ResolvedModel) {
  if (spec.identity.auth !== "subscription") return null;
  if (spec.route !== "native" || spec.harness === "opencode")
    return "subscription requires a native CLI";
  return null;
}

/** Only names cross the Docker command line. Never forward a second credential. */
export function trialEnvNames(spec: ResolvedModel, env = process.env) {
  const blocked = subscriptionBlock(spec);
  if (blocked) throw new Error(blocked);
  if (spec.identity.auth === "subscription") return [];
  const keys = requiredKeysFor(spec.identity.model);
  const key = keys?.reverse().find(k => env[k]?.trim());
  const names = key ? [key] : [];
  if (spec.route === "openrouter" && spec.harness !== "opencode" && env.BENCH_OPENROUTER_BASE_URL)
    names.push("BENCH_OPENROUTER_BASE_URL");
  if (spec.harness === "opencode" && !keys) {
    const provider = spec.cliModel.split("/")[0]!.toUpperCase().replace(/-/g, "_");
    if (/^[A-Z][A-Z0-9_]*$/.test(provider) && env[provider + "_API_KEY"]) names.push(provider + "_API_KEY");
  }
  return names;
}
