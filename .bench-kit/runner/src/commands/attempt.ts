import { proveTask } from "../lib/proof.ts";
import { checkSubscriptions, subscriptionArgs } from "../lib/subscription.ts";
import { billingFields, paid } from "../lib/billing.ts";
/**
 * bench attempt — LOKALNE wykonanie prób macierzy model × zadanie × próba,
 * produkujące ZACHOWANE PRÓBY (kontrakt: .bench-kit/ATTEMPT_FORMAT.md).
 * Wykonanie nie wie nic o rubrykach — ocena to osobny proces
 * (`bench evaluate`), uruchamialny wielokrotnie.
 *
 * Przebieg:
 * 1. Plan: docelowa liczba prób per komórka (model × zadanie); istniejące
 *    zachowane próby (attempt.json) się liczą — domyślnie DOGANIAMY braki
 *    (top-up), niczego nie nadpisując. Limit wydatków obowiązuje podczas biegu.
 * 2. Przygotowanie (jedyny etap z siecią): obraz bazowy + obraz zadania
 *    (repo@pin + overlay + commit startowy, lib/prepare.ts).
 * 3. Próby: każda w jednorazowym kontenerze z pustym stanem harnessu
 *    (OpenCode / Claude Code / Codex / Antigravity — prefiks id modelu, lib/harness.ts);
 *    /bench/trial.sh → agent.log, patch.diff, metrics.json (koszt/tokeny
 *    ze stanu harnessu tej próby), execution.json, workspace/ (stan po
 *    pracy agenta — ZAWSZE zachowywany, poza gitem). Koszt harnessów bez
 *    wiarygodnego własnego kosztu runner wycenia z tokenów
 *    (lib/pricing.ts) — cena ustalona PRZED startem, inaczej odmowa.
 * 4. Runner dokłada attempt.json (format 1) — metadane próby.
 *
 * Próba raz opłacona nigdy nie jest wyrzucana: `--force` (re-run mimo
 * istniejących prób) przenosi stary katalog do
 * trial-<n>.superseded-<stempel>/ zamiast go kasować.
 *
 * Wiele procesów `bench attempt` naraz (per model, w tle, na dwóch
 * maszynach ze wspólnym drzewem): numer próby jest zajmowany markerem
 * running.json PRZED startem kontenera (zapis atomowy), więc niezależne
 * wywołania doganiają braki bez koordynacji; stan macierzy pokazuje
 * `bench status`.
 *
 * Retry 1× przy przejściowej awarii providera (5xx/429), awarii harnessu
 * (model nieznany harnessowi, odrzucona prośba o uprawnienie, kod ≠ 0 bez
 * żadnego tokenu) i killu sygnałowym (OOM) — artefakty pierwszego
 * podejścia zostają obok. Awaria harnessu także po retry = infra_failure:
 * próba wyłączona z oceny, nie wynik modelu. Potwierdzony wyczerpany limit
 * subskrypcji (Antigravity, lib/antigravity-quota.ts) nie ma retry: próba
 * dostaje `quota` i wraca do kolejki konta po resecie (lib/quota.ts).
 *
 * Sekrety modeli przechodzą do kontenera wyłącznie przez env
 * (*_API_KEY oraz OPENCODE_*), nigdy nie są zapiekane w obraz.
 * Próby OpenCode dostają OPENCODE_CONFIG_CONTENT z deklaracją modeli
 * biegu i ich cen (lib/opencode-config.ts); wartość operatora wygrywa.
 *
 * Użycie:
 *   bench attempt [<zadanie> <model>]
 *                 [--tasks x,y] [--models a,b] [--trials n]
 *                 [--trial-index n] [--force] [--parallel n] [--smoke]
 *                 [--max-cost <usd>] [--out <dir>] [--prepared]
 *                 [--engine docker|podman] [--root <dir>]
 *
 * `--smoke` = sprawdzenie rur: 1 próba, tylko pierwszy model z listy.
 * `--trial-index n` = dokładnie próba nr n (chirurgiczny re-run z --force).
 * `--prepared` = użyj istniejących obrazów (bazowego i zadania), zamiast
 *   je budować — supervisor `bench run` przygotowuje je raz na bieg.
 *
 * Próba w toku jest widoczna z hosta: kontener ma nazwę (running.json →
 * container), puls z kontenera (heartbeat.json) runner co kilkanaście
 * sekund przepisuje do progress.json z kosztem wycenionym jak po próbie.
 * stop.json w katalogu próby (`bench run cancel`, budżet supervisora) =
 * prośba o zatrzymanie: runner przerywa agenta SIGINT-em, a próba jest
 * zachowana z `stopped` i wyłączona z oceny.
 * Domyślny cel: attempts/ w korzeniu instancji (kanoniczne drzewo prób).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { findInstanceRoot, loadConfig, loadTask } from "../lib/instance.ts";
import {
  attemptImageTag, baseImageTag, cliImageTag, detectEngine, engineMemoryBytes,
  ensureAttemptImage, ensureBaseImage, ensureCliImage, imageId, resourceLimitArgs, sh, shAsync,
  containerOomKilled, killDiagnosis, removeTrialContainer, signalFromExit, trialCidFile, trialContainerId,
} from "../lib/containers.ts";
import { hashTaskDir } from "../lib/era.ts";
import { toolchainFingerprint } from "../lib/environment.ts";
import { writeRunMarker } from "../lib/matrix.ts";
import { planMatrix, readRunningMarker } from "../lib/plan.ts";
import { imageExists, prepareTaskImage, sanitize, type PreparedTask } from "../lib/prepare.ts";
import {
  PROGRESS_INTERVAL_MS,
  STOP_GRACE_S,
  STALL_S,
  newStallWatch,
  stallSeconds,
  HEARTBEAT_FILE,
  clearTransient,
  containerName,
  readJsonFile,
  readStopRequest,
  refreshProgress,
  stopAgentArgs,
  writeJsonAtomic,
  type StopRequest,
} from "../lib/progress.ts";
import { harnessVersion, resolveModel, checkIdentity, subscriptionBlock, trialEnvNames, type ResolvedModel, type HarnessModel, type HarnessName } from "../lib/harness.ts";
import { opencodeConfigContent, trialOperatorConfig } from "../lib/opencode-config.ts";
import {
  catalogLimits,
  catalogSlugFor,
  costPolicy,
  fetchOpenRouterCatalog,
  finalizeCost,
  resolvePrice,
  type Catalog,
  type ResolvedPrice,
} from "../lib/pricing.ts";
import { ATTEMPT_FORMAT_VERSION, type SignalKill } from "../schemas/attempt.ts";
import { antigravityQuota } from "../lib/antigravity-quota.ts";
import { archiveInterruption, type Interruption } from "../lib/quota.ts";
import { loadFinalEvent, reclassifyStalledAttempt } from "../lib/reclassify.ts";
import type { Task } from "../schemas/task.ts";

/** Docker may own the adapter file. Replace it in the runner-owned directory. */
export function saveTrialMetrics(path: string, metrics: Record<string, unknown>, spec: ResolvedModel, price: ResolvedPrice | null) {
  const note = finalizeCost(metrics, spec, price);
  Object.assign(metrics, billingFields(metrics, spec.identity.auth));
  writeJsonAtomic(path, metrics);
  return note;
}

interface Options {
  root: string;
  models: string[] | null;
  tasks: string[] | null;
  trials: number | null;
  trialIndex: number | null;
  force: boolean;
  parallel: number | null;
  smoke: boolean;
  maxCost: number | null;
  out: string | null;
  prepared: boolean;
  engine: string | null;
  /** `--reclassify <katalog próby>` — re-klasyfikacja zachowanej próby (lib/reclassify.ts). */
  reclassify: string | null;
}

function parseArgs(args: string[]): Options | null {
  const opts: Options = {
    root: process.cwd(),
    models: null,
    tasks: null,
    trials: null,
    trialIndex: null,
    force: false,
    parallel: null,
    smoke: false,
    maxCost: null,
    out: null,
    prepared: false,
    engine: null,
    reclassify: null,
  };
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) return null;
    const value = () => args[++i];
    if (arg === "--models") opts.models = value()?.split(",").filter(Boolean) ?? null;
    else if (arg === "--tasks") opts.tasks = value()?.split(",").filter(Boolean) ?? null;
    else if (arg === "--trials") opts.trials = Number(value());
    else if (arg === "--trial-index") opts.trialIndex = Number(value());
    else if (arg === "--force") opts.force = true;
    else if (arg === "--parallel") opts.parallel = Number(value());
    else if (arg === "--smoke") opts.smoke = true;
    else if (arg === "--max-cost") opts.maxCost = Number(value());
    else if (arg === "--out") opts.out = resolve(value() ?? "");
    else if (arg === "--prepared") opts.prepared = true;
    else if (arg === "--engine") opts.engine = value() ?? null;
    else if (arg === "--root") opts.root = resolve(value() ?? "");
    else if (arg === "--reclassify") {
      const dir = value();
      if (!dir) return null;
      opts.reclassify = resolve(dir);
    }
    else if (arg.startsWith("--")) return null;
    else positional.push(arg);
  }
  // Cukier "jedna komenda od zera do próby": bench attempt <zadanie> <model>.
  if (positional.length === 2) {
    if (opts.tasks || opts.models) return null;
    opts.tasks = [positional[0] as string];
    opts.models = [positional[1] as string];
  } else if (positional.length !== 0) return null;
  if (opts.trials !== null && (!Number.isInteger(opts.trials) || opts.trials < 1)) return null;
  if (opts.trialIndex !== null && (!Number.isInteger(opts.trialIndex) || opts.trialIndex < 1)) return null;
  if (opts.parallel !== null && (!Number.isInteger(opts.parallel) || opts.parallel < 1)) return null;
  if (opts.maxCost !== null && (!Number.isFinite(opts.maxCost) || opts.maxCost <= 0)) return null;
  if (opts.trialIndex !== null && (opts.trials !== null || opts.smoke)) return null;
  if (opts.smoke && opts.trials !== null && opts.trials !== 1) return null;
  // --reclassify niczego nie uruchamia — nie łączy się z opcjami biegu.
  if (opts.reclassify && (positional.length || opts.tasks || opts.models || opts.trials !== null || opts.trialIndex !== null ||
    opts.force || opts.parallel !== null || opts.smoke || opts.maxCost !== null || opts.out || opts.prepared || opts.engine)) return null;
  return opts;
}

/**
 * Przejściowa awaria providera (HTTP 5xx / rate limit) daje `agent exit 1`
 * po ~sekundzie i pustą próbę — sygnał jest w agent.log, więc podnosimy go
 * do attempt.json zamiast kazać triage'owi czytać logi.
 *
 * Także brak środków (HTTP 402, wyczerpany limit klucza OpenRouter —
 * "This request requires more credits"): próba urywa się w połowie, a bez
 * tego wzorca szła do oceny jako FAIL modelu z niedokończonym diffem.
 */
const PROVIDER_ERROR_PATTERN =
  /rate.?limit|overloaded|internal server error|bad gateway|service unavailable|requires more credits|insufficient (?:credits|funds|balance|quota)|payment required|exceeded your current quota|(?:status(?: code)?|HTTP)[ :]*(?:402|429|5\d\d)\b/i;

export function detectProviderError(
  trialDir: string,
  execution: { agent_exit: number; timed_out: boolean } | null,
  spec: HarnessModel,
): boolean {
  if (!execution || execution.timed_out || execution.agent_exit === 0 || signalFromExit(execution.agent_exit)) return false;
  const logPath = join(trialDir, "agent.log");
  if (!existsSync(logPath)) return false;
  const log = readFileSync(logPath, "utf8");
  if (spec.harness === "opencode") {
    // Only the terminal CLI diagnostic. Tool output can contain application errors.
    const terminal = log.slice(-8000);
    const plain = terminal.replace(ANSI_PATTERN, "").trimEnd();
    const diagnostic = plain.match(/(?:^|\n)Error: (\{[\s\S]*\})$/)?.[1];
    if (!diagnostic) {
      const line = terminal.trimEnd().split("\n").at(-1) ?? "";
      return line.startsWith("\x1b[91m\x1b[1mError: ") && PROVIDER_ERROR_PATTERN.test(line);
    }
    try {
      const { name, data } = JSON.parse(diagnostic);
      if (name !== "APIError" && name !== "UnknownError") return false;
      return PROVIDER_ERROR_PATTERN.test(`status: ${data?.statusCode ?? ""} ${data?.message ?? ""}`);
    } catch { return false; }
  }
  return PROVIDER_ERROR_PATTERN.test(cliErrorText(trialDir, log));
}

/**
 * Harnessy JSONL: tylko pola błędów (wynik is_error, turn.failed, error,
 * wynik Antigravity ze statusem ERROR) i ogon stderr, nie cała treść —
 * agent czytający kod o rate limitach albo logowaniu to nie awaria.
 */
function cliErrorText(trialDir: string, log: string): string {
  const errors: string[] = [];
  for (const line of log.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      if (event.type === "result" && event.is_error === true) errors.push(`${String(event.api_error_status ?? "")} ${String(event.result ?? "")}`);
      if (event.type === "turn.failed") errors.push(String((event.error as { message?: unknown } | undefined)?.message ?? ""));
      if (event.type === "error") errors.push(String(event.message ?? ""));
      const agy = event.event === "result" ? (event.result as { status?: unknown; error?: unknown } | undefined) : undefined;
      if (agy && agy.status !== "SUCCESS") errors.push(String(agy.error ?? ""));
    } catch {
      // linia nie-JSON — pomijamy
    }
  }
  const stderrPath = join(trialDir, "agent.stderr.log");
  if (existsSync(stderrPath)) errors.push(readFileSync(stderrPath, "utf8").slice(-4000));
  return errors.join("\n").slice(-8000);
}

/**
 * Wzorce odrzuconego logowania, zapisane z prawdziwych CLI w pinowanych
 * wersjach, uruchomionych bez loginu (2026-12-13):
 * - Claude Code 2.1.302: wynik is_error "Not logged in · Please run /login",
 * - Codex 0.163.0: turn.failed "unexpected status 401 Unauthorized: Missing
 *   bearer or basic authentication in header",
 * - Antigravity 1.5.30: wynik ERROR "authentication failed or timed out"
 *   (agy czeka na kod autoryzacji aż do timeoutu próby).
 * Wygasły token w trakcie biegu nie był obserwowany — wzorzec obejmuje też
 * typowe komunikaty 401 / authentication_error / wygasłego tokenu.
 */
const AUTH_ERROR_PATTERN =
  /not logged in|please run \/login|authentication (?:failed|interrupted|required)|authentication_error|unauthenticated|\b401\b|unauthorized|invalid (?:api[ _-]?key|x-api-key|bearer|credentials)|(?:oauth |access |refresh )?token (?:has |is )?(?:expired|revoked|invalid)/i;

/**
 * Odrzucone logowanie (subskrypcja) albo klucz API — awaria środowiska,
 * nie wynik modelu. Zwraca powód z gotowym następnym krokiem albo null.
 * Czyta wyłącznie pola błędów CLI, także po timeoucie (agy bez loginu
 * wisi do końca limitu czasu).
 */
export function detectAuthFailure(trialDir: string, spec: HarnessModel): string | null {
  if (spec.harness === "opencode") return null;
  const logPath = join(trialDir, "agent.log");
  const log = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
  const hit = cliErrorText(trialDir, log).match(AUTH_ERROR_PATTERN)?.[0];
  if (!hit) return null;
  return spec.identity?.auth === "subscription"
    ? `login rejected by ${spec.harness} ("${hit}"). Run bench login ${spec.harness}, then bench run resume <id>`
    : `API key rejected by ${spec.harness} ("${hit}"). Check the key in the environment, then bench run resume <id>`;
}

/** Sekwencje ANSI — OpenCode koloruje log także bez terminala. */
const ANSI_PATTERN = /\x1b\[[0-9;]*[A-Za-z]/g;
/** OpenCode nie zna modelu (id spoza jego katalogu) — na wyjściu widać tylko ogólny "Unexpected server error". */
const HARNESS_MODEL_ERROR_PATTERN = /ProviderModelNotFoundError|Model not found|Unexpected server error/i;
/** `opencode run` sam odrzucił prośbę o uprawnienie i zakończył sesję (kod 0, zwykle pusty diff). */
const PERMISSION_REJECT_PATTERN = /^\W*permission requested: .*auto-rejecting/im;

/** Próba bez śladu pracy modelu: brak metryk albo zero tokenów wejścia, wyjścia i cache. */
function noTokens(metrics: Record<string, unknown> | null): boolean {
  const tokens = (metrics?.tokens ?? null) as Record<string, unknown> | null;
  if (!tokens) return true;
  return ["input", "output", "cache_read", "cache_write"].every((k) => !(typeof tokens[k] === "number" && (tokens[k] as number) > 0));
}

/**
 * Awaria harnessu — próba, w której zawiodło CLI agenta, nie model:
 * - OpenCode odrzucił prośbę o uprawnienie i zamknął sesję (kod 0!),
 * - OpenCode nie uruchomił modelu (nieznane id / "Unexpected server error"),
 * - agent zakończył się kodem ≠ 0 bez żadnego tokenu (model nie odpowiedział
 *   ani razu, więc nie ma czego oceniać).
 * Zwraca powód do logu i container.log albo null. Timeout i kody sygnałowe
 * (128+N) mają własne ścieżki.
 */
export function detectHarnessFailure(
  trialDir: string,
  execution: { agent_exit: number; timed_out: boolean } | null,
  spec: HarnessModel,
): string | null {
  if (!execution) return null;
  // A rejected login is checked before the timeout exit: agy without a login waits until the time limit.
  if (execution.agent_exit !== 0 || execution.timed_out) {
    const auth = detectAuthFailure(trialDir, spec);
    if (auth) return auth;
  }
  if (execution.timed_out || signalFromExit(execution.agent_exit)) return null;
  const logPath = join(trialDir, "agent.log");
  const log = existsSync(logPath) ? readFileSync(logPath, "utf8").replace(ANSI_PATTERN, "") : "";
  if (spec.harness === "opencode") {
    const rejected = log.match(PERMISSION_REJECT_PATTERN)?.[0].trim();
    if (rejected) return `OpenCode odrzucił prośbę o uprawnienie i zakończył sesję ("${rejected.slice(0, 160)}")`;
  }
  if (spec.harness === "antigravity") {
    const metrics = readJsonFile<{ turn_failed?: string }>(join(trialDir, "metrics.json"));
    if (!metrics || metrics.turn_failed) return "Antigravity CLI failed or returned no result";
  }
  if (execution.agent_exit === 0) return null;
  if (spec.harness === "opencode" && HARNESS_MODEL_ERROR_PATTERN.test(log.slice(-8000))) {
    return `OpenCode nie uruchomił modelu "${spec.cliModel}" (exit ${execution.agent_exit}; "Unexpected server error" to zwykle ProviderModelNotFoundError — id spoza katalogu OpenCode)`;
  }
  let metrics: Record<string, unknown> | null = null;
  try {
    metrics = JSON.parse(readFileSync(join(trialDir, "metrics.json"), "utf8")) as Record<string, unknown>;
  } catch {
    // brak albo ucięty metrics.json = brak śladu tokenów
  }
  return noTokens(metrics) ? `agent zakończył się kodem ${execution.agent_exit} bez żadnego tokenu (model nie odpowiedział ani razu)` : null;
}


type Execution = {
  agent_exit: number;
  timed_out: boolean;
  wall_duration_s: number;
  stopped_after_result?: { result_error: boolean; grace_s: number | null; process_wall_s: number } | null;
};

/**
 * Wykonanie widziane przez klasyfikację. Harness zatrzymany po zdarzeniu
 * końcowym (docker/session-end.mjs) kończy się kodem sygnału (130 / 137)
 * albo dowolnym kodem po SIGINT — ten kod nie mówi nic o sesji. Wynik
 * pochodzi wtedy ze zdarzenia: 0, gdy sesja zakończyła się sukcesem, 1, gdy
 * zdarzenie zgłosiło błąd (wtedy działa zwykłe wykrywanie awarii providera
 * i harnessu). execution.json zachowuje prawdziwy kod wyjścia.
 */
export function classifiedExecution<T extends Execution | null>(execution: T): T {
  if (!execution?.stopped_after_result) return execution;
  return { ...execution, agent_exit: execution.stopped_after_result.result_error ? 1 : 0, timed_out: false };
}

/** ENOSPC albo EDQUOT (limit tmpfs per użytkownik; Node zgłasza go jako "Unknown system error -122"). */
export function isDiskFull(err: unknown): boolean {
  const e = err as NodeJS.ErrnoException | null;
  return !!e && (e.code === "ENOSPC" || e.code === "EDQUOT" || e.errno === -122 || /system error -122/.test(e.message ?? ""));
}

const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "");

/**
 * JSON wypisany przez trial.sh; null, gdy go brak, jest pusty albo ucięty.
 * Pusty plik po skończonej próbie to niemal zawsze pełny dysk (zachowanie
 * workspace/ zjadło miejsce, potem heredoc zapisał 0 bajtów) — mówimy to
 * wprost, zamiast "Unexpected end of JSON input", które zabijało cały bieg.
 */
function readTrialJson<T = { agent_exit: number; timed_out: boolean; wall_duration_s: number }>(path: string, label: string): T | null {
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  try {
    return JSON.parse(text) as T;
  } catch {
    const why = text.trim() === "" ? "pusty" : "ucięty";
    console.error(
      `trial:  ${label} — ${basename(path)} ${why} (pełny dysk? sprawdź \`df -h\` dla katalogu attempts/ i koniec agent.log) — próba liczona jako awaria infrastruktury`,
    );
    return null;
  }
}

/** Do ilu prób "następny krok" wypisuje osobne `bench evaluate --attempt`. */
const EXPLICIT_EVALUATE_MAX = 3;

/**
 * Linia "następny krok" po biegu. Smoke (albo garść prób) ocenia się
 * dokładnie tymi próbami — gołe `bench evaluate` bierze WSZYSTKIE zachowane
 * próby instancji; większy bieg → forma zbiorcza.
 * Ścieżki względem korzenia instancji (absolutne, gdy --out poza nim).
 * Instancja z judge.mode agent ocenia wyniki sędzią-agentem (werdykt z pliku,
 * `bench evaluate --verdict`); smoke idzie wtedy przez sędziego API tylko jako dowód
 * ścieżki oceny — bez zapisu do results/.
 */
export function nextStepLine(root: string, produced: string[], smoke: boolean, judgeMode: "agent" | "subscription" | "api" = "api"): string {
  if (produced.length === 0) return "następny krok: bench status (w tym biegu nie zachowano żadnej próby)";
  const shown = produced.map((dir) => {
    const rel = relative(root, dir);
    return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : dir;
  });
  if (judgeMode === "agent") {
    if (smoke) {
      return [
        "następny krok (dowód ścieżki oceny, sędzia API, bez zapisu do results/; wynik da sędzia-agent):",
        ...[...shown].sort().map((d) => `  bench evaluate --attempt ${d} --no-write-results`),
      ].join("\n");
    }
    return `następny krok: ocena ${produced.length} prób sędzią-agentem (\`bench evaluate --verdict … --judge-mode agent\` per próba; \`bench status\` liczy nieocenione)`;
  }
  if (smoke || produced.length <= EXPLICIT_EVALUATE_MAX) {
    return ["następny krok (ocena dokładnie tych prób → results/):", ...[...shown].sort().map((d) => `  bench evaluate --attempt ${d}`)].join("\n");
  }
  return "następny krok: bench evaluate (ocena zachowanych prób → results/)";
}

/** Istniejący obraz zadania (--prepared) — start-sha czytany z obrazu; null = trzeba zbudować. */
function existingTaskImage(engine: string, name: string, task: Task): PreparedTask | null {
  const image = `bench-task-${sanitize(name)}:latest`;
  if (!imageExists(engine, image)) return null;
  const read = sh(engine, ["run", "--rm", image, "cat", "/bench/start-sha"], { timeout: 120_000 });
  const startSha = read.stdout?.trim() ?? "";
  if (read.status !== 0 || !/^[0-9a-f]{40}$/.test(startSha)) return null;
  console.log(`prepare: ${name} → ${image} (przygotowany przez supervisora)`);
  return { name, task, image, startSha };
}

export async function attemptCommand(args: string[]): Promise<number> {
  const opts = parseArgs(args);
  if (!opts) {
    console.error(
      [
        "usage: bench attempt [<zadanie> <model>] [--tasks x,y] [--models a,b]",
        "                     [--trials n | --trial-index n] [--force] [--parallel n]",
        "                     [--smoke] [--max-cost <usd>] [--out <dir>] [--prepared]",
        "                     [--engine docker|podman] [--root <dir>]",
        "       bench attempt --reclassify <katalog próby> [--root <dir>]",
      ].join("\n"),
    );
    return 2;
  }

  const root = findInstanceRoot(opts.root);
  if (!root) {
    console.error(`error: nie znaleziono bench.config.yaml od ${opts.root} w górę — to nie jest instancja benchmarku`);
    return 1;
  }

  if (opts.reclassify) {
    // Zachowana próba "zawieszona" po zdarzeniu końcowym → zwykłe zakończenie,
    // z pierwotną klasyfikacją w attempt.json → reclassified (lib/reclassify.ts).
    const kitVersion = readFileSync(join(root, ".bench-kit", "VERSION"), "utf8").trim();
    try {
      const next = reclassifyStalledAttempt(opts.reclassify, kitVersion, await loadFinalEvent(root));
      const execution = next.execution as { wall_duration_s: number; stopped_after_result: { process_wall_s: number } };
      const rel = relative(root, opts.reclassify) || opts.reclassify;
      console.log(
        `reclassify: ${rel} — awaria harnessu (zawieszenie) → zakończona; wynik ze zdarzenia końcowego, ` +
          `czas sesji ${execution.wall_duration_s}s (proces ${execution.stopped_after_result.process_wall_s}s); ` +
          "pierwotna klasyfikacja w attempt.json → reclassified",
      );
      console.log(`następny krok (ocena tej próby → results/):\n  bench evaluate --attempt ${rel}`);
      return 0;
    } catch (err) {
      console.error(`reclassify: odmowa — ${(err as Error).message}`);
      return 1;
    }
  }

  try {
    const config = loadConfig(root);
    const kitVersion = readFileSync(join(root, ".bench-kit", "VERSION"), "utf8").trim();
    let models = opts.models ?? config.defaults.models;
    let trials = opts.trials ?? config.defaults.trials;
    if (opts.smoke) {
      // Smoke = sprawdzenie rur, nie pomiar: 1 próba, jeden model.
      trials = 1;
      models = models.slice(0, 1);
      // Podpowiedź tylko, gdy model wziął się z defaults.models — jawne --models już wskazało.
      console.log(`smoke: 1 próba × ${models[0]}${opts.models ? "" : " (tani model wskaż przez --models)"}`);
    }
    const outDir = opts.out ?? join(root, "attempts");
    mkdirSync(outDir, { recursive: true });
    if (opts.prepared && process.env.BENCH_EXPECTED_MODEL) {
      const expected = JSON.parse(process.env.BENCH_EXPECTED_MODEL);
      for (const id of models) checkIdentity(resolveModel(id, config), expected);
    }

    // --- plan macierzy: top-up braków, nie re-run opłaconych prób (lib/plan.ts) ---
    const matrix = planMatrix(root, config, {
      tasks: opts.tasks, models, trials, trialIndex: opts.trialIndex, force: opts.force, outDir,
    });
    const { taskNames, cells: plan } = matrix;
    const { planned: totalPlanned, skipped: totalSkipped, running: totalRunning } = matrix;
    if (totalSkipped > 0) {
      console.log(`plan:   ${totalSkipped} zachowanych prób już na dysku — doganiam tylko braki (--force wymusza re-run)`);
    }
    if (totalRunning > 0) {
      console.log(`plan:   ${totalRunning} prób(y) w toku w innym procesie bench attempt — pomijam (stan: bench status)`);
    }
    if (totalPlanned === 0) {
      console.log("bench attempt: wszystkie zaplanowane próby już zachowane lub w toku — nic do zrobienia");
      return 0;
    }

    // --- harnessy i ceny: ustalone PRZED wydaniem pieniędzy ---
    // Model, którego kosztu nie da się policzyć, nie startuje: koszt
    // nieznany to budżet, który nie działa, i $0 w ekonomii bench-analysis.
    const harnessSpecs = new Map<string, ResolvedModel>();
    const operatorConfigs = new Map<string, string | undefined>();
    for (const model of new Set(plan.filter((c) => c.numbers.length > 0).map((c) => c.model))) {
      const spec = resolveModel(model, config);
      const block = subscriptionBlock(spec);
      if (block) throw new Error(block);
      operatorConfigs.set(model, trialOperatorConfig(spec, process.env.OPENCODE_CONFIG_CONTENT));
      harnessSpecs.set(model, spec);
    }
    const budget = opts.maxCost ?? config.defaults.max_cost_usd ?? null;
    const engine = detectEngine(opts.engine);
    checkSubscriptions(engine, [...harnessSpecs.values()]);
    // Catalog prices convert observed usage to comparable cost after execution.
    const needsCatalog = [...harnessSpecs.values()].some(s => !config.pricing?.[s.id] && !config.pricing?.[s.identity.model]);
    let catalog: Catalog | null = null;
    let catalogError: string | null = null;
    if (needsCatalog) {
      try {
        catalog = await fetchOpenRouterCatalog();
      } catch (err) {
        catalogError = err instanceof Error ? err.message : String(err);
      }
    }
    const prices = new Map<string, ResolvedPrice | null>();
    const openCodePrices = new Map<string, ResolvedPrice | null>();
    for (const spec of harnessSpecs.values()) {
      const policy = costPolicy(spec);
      if (policy === "harness") {
        const price = resolvePrice(spec, config, catalog);
        if (!price) console.warn(`warn: ${spec.id}: brak ceny OpenCode, sprawdź pricing`);
        openCodePrices.set(spec.id, price);
        continue;
      }
      const price = resolvePrice(spec, config, catalog);
      prices.set(spec.id, price);
      const why = catalogError
        ? `katalog cen OpenRouter niedostępny (${catalogError})`
        : `brak "${catalogSlugFor(spec) ?? spec.cliModel}" w katalogu OpenRouter`;
      if (price) {
        console.log(
          `price:  ${spec.id} → ${price.source} ($${price.input}/$${price.output} za 1M in/out)` +
            (policy === "harness-or-priced" ? " — tylko gdy harness nie poda kosztu (timeout)" : ""),
        );
      } else if (policy === "priced" && spec.identity.auth !== "subscription") {
        throw new Error(
          `${spec.id}: ${spec.harness} nie raportuje wiarygodnego kosztu, a cena modelu jest nieznana — ${why}; ` +
            `dodaj pricing["${spec.id}"] (USD za 1M tokenów: input, output, cache_read) w bench.config.yaml`,
        );
      } else {
        console.error(
          `warn:   ${spec.id}: brak ceny zapasowej (${why}) — próba przerwana timeoutem nie dostanie kosztu; ` +
            `rozważ pricing["${spec.id}"] w bench.config.yaml`,
        );
      }
    }

    console.log(`bench attempt: macierz ${models.length} model(i) × ${taskNames.length} zadań → ${outDir} (engine: ${engine})`);

    writeRunMarker(outDir, { tasks: taskNames, models });

    // --- przygotowanie: obraz bazowy + obrazy zadań (jedyny etap z siecią) ---
    // --prepared (supervisor `bench run`): obrazy zbudował supervisor raz na
    // bieg — próba bierze istniejące, bez sieci i bez równoległych buildów.
    const baseImage = opts.prepared && imageExists(engine, baseImageTag(root)) ? baseImageTag(root) : ensureBaseImage(engine, root);
    console.log(`prepare: obraz bazowy ${baseImage}`);

    const repoUrls = new Map(config.base_repos.map((r) => [r.name, r.url]));
    const prepared = new Map<string, PreparedTask>();
    const environmentId = sh(engine, ["image", "inspect", "--format", "{{.Id}}", baseImage]).stdout.trim() || undefined;
    // Toolchain beside the digest: bench-analysis tells a kit rebuild (same
    // toolchain, new digest) from a real toolchain change by this id.
    const toolchain = (() => {
      try {
        const env = JSON.parse(sh(engine, ["image", "inspect", "--format", "{{json .Config.Env}}", baseImage]).stdout.trim() || "null");
        return Array.isArray(env) ? toolchainFingerprint(env.filter((e): e is string => typeof e === "string"), baseImage) : undefined;
      } catch {
        return undefined;
      }
    })();
    const taskHashes = new Map<string, string>();
    for (const name of new Set(plan.filter((c) => c.numbers.length > 0).map((c) => c.task))) {
      const task = loadTask(root, name);
      const url = repoUrls.get(task.repo);
      if (!url) throw new Error(`tasks/${name}: repo "${task.repo}" nie istnieje w base_repos — uruchom \`bench validate\``);
      proveTask(engine, root, baseImage, config, name, task, url);
      const existing = opts.prepared ? existingTaskImage(engine, name, task) : null;
      prepared.set(name, existing ?? prepareTaskImage(engine, root, baseImage, name, task, url));
      taskHashes.set(name, hashTaskDir(join(root, "tasks", name)));
    }

    // Attempt image = task image + the one CLI this model runs on. Only the
    // CLIs of this matrix are built; guards keep using the CLI-free task image.
    const cliImages = new Map<HarnessName, string>();
    const attemptImages = new Map<string, string>();
    const attemptImage = (taskImage: string, harness: HarnessName): string => {
      const key = `${taskImage}\0${harness}`;
      let image = attemptImages.get(key);
      if (!image) {
        let cli = cliImages.get(harness);
        if (!cli) {
          cli = opts.prepared && imageExists(engine, cliImageTag(root, harness)) ? cliImageTag(root, harness) : ensureCliImage(engine, root, harness);
          cliImages.set(harness, cli);
        }
        const tag = attemptImageTag(taskImage, harness);
        image = opts.prepared && imageExists(engine, tag) ? tag : ensureAttemptImage(engine, taskImage, cli, harness);
        attemptImages.set(key, image);
      }
      return image;
    };

    // --- próby: pool --parallel, bez sieci do repo ---
    const trialConfigs = new Map<string, string>();
    for (const spec of harnessSpecs.values()) {
      if (spec.harness !== "opencode") continue;
      const operator = operatorConfigs.get(spec.id);
      const declaration = opencodeConfigContent([{
        spec, price: openCodePrices.get(spec.id) ?? null, limits: catalogLimits(spec, catalog),
      }], operator);
      if (declaration.warning) console.warn(declaration.warning);
      const content = declaration.content ?? operator;
      if (content) trialConfigs.set(spec.id, content);
    }
    let spentUsd = 0;
    let overBudget = false;
    let failures = 0;
    let resourceKills = 0;
    let stoppedCount = 0;
    /**
     * Konta subskrypcji z potwierdzonym wyczerpanym limitem w tym procesie
     * (bez supervisora): kolejne próby tego konta nie startują, żeby nie
     * uderzać w ten sam limit. Pod `bench run` decyduje supervisor (quotaWait).
     */
    const quotaBlocked = new Map<Interruption["account"], string>();
    let quotaSkipped = 0;
    /** Katalogi prób zachowanych w tym biegu (attempt.json zapisany) — do "następny krok". */
    const produced: string[] = [];

    interface TrialSpec {
      name: string;
      task: Task;
      image: string;
      /** Task image + CLI: what the attempt container runs on. */
      runImage: string;
      startSha: string;
      model: string;
      harness: ResolvedModel;
      trial: number;
      memoryMb: number | null;
      limitArgs: string[];
    }
    const specs: TrialSpec[] = [];
    for (const cell of plan) {
      if (cell.numbers.length === 0) continue;
      const { task, image, startSha } = prepared.get(cell.task) as PreparedTask;
      // Jawny limit zasobów próby: default instancji, nadpisanie per zadanie;
      // wartość idzie do attempt.json i stempli ery.
      const memoryMb = task.memory_mb ?? config.resources.memory_mb ?? null;
      const limitArgs = resourceLimitArgs(memoryMb, config.resources.pids_limit ?? null);
      for (const trial of cell.numbers) {
        const harness = harnessSpecs.get(cell.model)!;
        specs.push({ name: cell.task, task, image, runImage: attemptImage(image, harness.harness), startSha, model: cell.model, harness, trial, memoryMb, limitArgs });
      }
    }

    const parallel = specs.some(s => s.harness.identity.auth === "subscription")
      ? 1 : Math.min(opts.parallel ?? config.defaults.parallel, specs.length);
    if (parallel > 1) {
      console.log(`parallel: pool ${parallel} równoczesnych prób`);
      // Sufit per kontener to nie rezerwacja, ale równoczesne piki pamięci
      // sumują się — przekroczenie pamięci maszyny grozi OOM killerem
      // jądra (nieatrybuowalne SIGKILL-e prób). Ostrzegamy, nie blokujemy.
      const maxMemoryMb = Math.max(...specs.map((s) => s.memoryMb ?? 0));
      const machineBytes = engineMemoryBytes(engine);
      if (maxMemoryMb > 0 && machineBytes !== null && parallel * maxMemoryMb * 1024 * 1024 > machineBytes) {
        console.error(
          `warn:  ${parallel} × limit ${maxMemoryMb} MiB > pamięć maszyny silnika (${Math.round(machineBytes / 1024 / 1024)} MiB) — ` +
            "równoczesne piki grożą OOM; zmniejsz --parallel / defaults.parallel albo limity pamięci",
        );
      }
    }

    const runTrial = async ({ name, task, image, runImage, startSha, model, harness, trial, memoryMb, limitArgs }: TrialSpec) => {
      const trialDir = join(outDir, name, sanitize(model), `trial-${trial}`);
      const envArgs = trialEnvNames(harness).flatMap(name => ["-e", name]);
      const content = trialConfigs.get(model);
      const trialEnv = content ? { ...process.env, OPENCODE_CONFIG_CONTENT: content } : undefined;
      const label = `${name} × ${model} × próba ${trial}`;
      const blockedBy = harness.identity.auth === "subscription" ? quotaBlocked.get(harness.harness as Interruption["account"]) : undefined;
      if (blockedBy) {
        quotaSkipped++;
        console.log(`trial:  ${label} — pomijam: ${blockedBy}`);
        return;
      }
      // Zachowane próby są nienaruszalne: re-run (--force / --trial-index)
      // odkłada starą próbę obok zamiast ją kasować.
      if (existsSync(join(trialDir, "attempt.json"))) {
        if (!opts.force) {
          console.log(`trial:  ${label} — zachowana przez inny proces, pomijam`);
          return;
        }
        const s = stamp();
        renameSync(trialDir, `${trialDir}.superseded-${s}`);
        console.log(`trial:  ${label} — poprzednia próba odłożona do trial-${trial}.superseded-${s}/`);
      } else {
        // Marker w toku: cudzy i żywy = ktoś inny wykonuje tę próbę (plan
        // był chwilę temu — wyścig dwóch procesów); przeterminowany =
        // proces zginął — artefakty częściowe odkładamy, numer zajmujemy.
        const marker = readRunningMarker(trialDir);
        if (marker === "running") {
          console.log(`trial:  ${label} — w toku w innym procesie bench attempt, pomijam`);
          return;
        }
        if (marker === "stale") {
          const s = stamp();
          renameSync(trialDir, `${trialDir}.aborted-${s}`);
          console.error(`trial:  ${label} — przeterminowany marker w toku (proces zginął?); artefakty częściowe odłożone do trial-${trial}.aborted-${s}/`);
        }
      }
      mkdirSync(trialDir, { recursive: true });
      const startedAt = new Date().toISOString();
      // Zajęcie numeru próby atomowo (flag wx): przegrany wyścig = pomiń.
      try {
        writeFileSync(
          join(trialDir, "running.json"),
          JSON.stringify({ task: name, model, identity: harness.identity, trial, started_at: startedAt, timeout_s: task.timeout_s, pid: process.pid, host: hostname() }, null, 2) + "\n",
          { flag: "wx" },
        );
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") {
          console.log(`trial:  ${label} — właśnie zajęta przez inny proces bench attempt, pomijam`);
          return;
        }
        throw err;
      }

      // Retry 1× przy przejściowej awarii providera — pusta próba
      // z HTTP 500 wliczona do median to pomiar pogody, nie modelu.
      // Ta sama mechanika dla kodów sygnałowych 128+N: SIGKILL bez
      // timeoutu to prawie zawsze wyczerpanie zasobów.
      let execution: Execution | null = null;
      let infraFailure = false;
      let providerError = false;
      let harnessFailure: string | null = null;
      let resourceKill = false;
      let idleSeconds: number | null = null;
      let stopped: StopRequest | null = null;
      let quota: Interruption | null = null;
      let attempts = 0;
      // Only SIGKILL contributes to the counters. Other signals still have their own diagnostics.
      const kills: SignalKill[] = [];
      const runningPath = join(trialDir, "running.json");
      for (;;) {
        attempts++;
        // Zatrzymanie zlecone, zanim kontener wystartował — nic nie płacimy.
        stopped = readStopRequest(trialDir);
        if (stopped) {
          console.log(`trial:  ${label} — ZATRZYMANA przed startem (${stopped.reason})`);
          break;
        }
        const container = containerName(name, model, trial, attempts);
        const cidFile = trialCidFile(trialDir, container);
        const marker = readJsonFile<Record<string, unknown>>(runningPath);
        if (marker) writeJsonAtomic(runningPath, { ...marker, container, attempt: attempts, kills: kills.length, signal_kills: kills });
        console.log(`trial:  ${label} …`);
        // Puls próby (heartbeat.json z kontenera) → progress.json z kosztem;
        // stop.json → SIGINT do agenta, po STOP_GRACE_S kill kontenera.
        let stopSentAt: number | null = null;
        let stalledFor: number | null = null;
        const stall = newStallWatch();
        idleSeconds = null;
        const watch = setInterval(() => {
          try {
            refreshProgress(trialDir, harness, prices.get(model) ?? null);
            const idle = stallSeconds(stall, readJsonFile<Record<string, unknown>>(join(trialDir, HEARTBEAT_FILE)));
            idleSeconds = idle === null ? null : Math.floor(idle);
            if (stalledFor === null && idle !== null && idle >= STALL_S) {
              stalledFor = Math.round(idle);
              console.error(`trial:  ${label} — harness bez aktywności od ${Math.round(idle / 60)} min (zawieszenie): zatrzymuję agenta`);
            }
            const stop = readStopRequest(trialDir) ?? (stalledFor !== null ? { reason: "zawieszenie harnessu" } : null);
            if (!stop) return;
            const id = trialContainerId(cidFile);
            if (!id) return;
            if (stopSentAt === null) {
              if (sh(engine, stopAgentArgs(id), { timeout: 30_000 }).status === 0) {
                stopSentAt = Date.now();
                console.log(`trial:  ${label} — zatrzymywanie (${stop.reason}): SIGINT do agenta`);
              }
            } else if (Date.now() - stopSentAt > STOP_GRACE_S * 1000) {
              sh(engine, ["kill", id], { timeout: 30_000 });
            }
          } catch {
            // puls nie może przerwać próby
          }
        }, PROGRESS_INTERVAL_MS);
        let result;
        let oomKilled: boolean | null;
        try {
          result = await shAsync(
            engine,
            [
              "run",
              "--name",
              container,
              "--cidfile",
              cidFile,
              "-v",
              `${trialDir}:/bench/out`,
              ...limitArgs,
              ...envArgs,
              ...subscriptionArgs(harness),
              ...(trialEnv ? ["-e", "OPENCODE_CONFIG_CONTENT"] : []),
              runImage,
              "/bench/trial.sh",
              String(task.timeout_s),
              harness.harness,
              harness.route,
              harness.cliModel,
            ],
            { timeout: (task.timeout_s + 300) * 1000, ...(trialEnv ? { env: trialEnv } : {}) },
          );
          const id = trialContainerId(cidFile);
          oomKilled = id ? containerOomKilled(engine, id) : null;
        } finally {
          clearInterval(watch);
          removeTrialContainer(engine, cidFile);
        }
        stopped = readStopRequest(trialDir);

        const executionPath = join(trialDir, "execution.json");
        execution = readTrialJson<Execution>(executionPath, label);
        // Po zatrzymaniu po wyniku klasyfikuje zdarzenie końcowe, nie kod sygnału.
        const outcome = classifiedExecution(execution);
        infraFailure = !stopped && (result.status !== 0 || !execution);
        providerError = !infraFailure && !stopped && detectProviderError(trialDir, outcome, harness);
        // Awaria harnessu (lub kod ≠ 0 bez tokenów — także po awarii providera):
        // to nie jest wynik modelu, więc nie może trafić do oceny.
        harnessFailure = !infraFailure && !stopped ? detectHarnessFailure(trialDir, outcome, harness) : null;
        // Zawieszenie wykryte przez watchdog: awaria harnessu (retry 1×, potem
        // infra_failure) — nie timeout modelu i nie kill zasobowy.
        // Strażnik w kontenerze zatrzymał agenta po zdarzeniu końcowym — sesja
        // skończona, nawet jeśli watchdog zdążył też zgłosić ciszę.
        if (execution?.stopped_after_result) stalledFor = null;
        if (!stopped && stalledFor !== null) {
          infraFailure = false;
          providerError = false;
          harnessFailure = `zawieszenie — brak aktywności harnessu (log, zdarzenia, tokeny) przez ${Math.round(stalledFor / 60)} min`;
        }
        // A killed wrapper can leave no execution.json. Keep the infrastructure
        // failure policy (no extra paid retry) and record what the engine saw.
        const interrupted = stopped || stalledFor !== null || execution?.timed_out || execution?.stopped_after_result;
        const containerExit = result.status;
        const containerKill = !interrupted && infraFailure && containerExit === 137;
        const signal = containerKill ? signalFromExit(containerExit)
          : !interrupted && !infraFailure && !providerError && outcome ? signalFromExit(outcome.agent_exit) : null;
        const lastKill = signal?.signal === 9 ? killDiagnosis(oomKilled, memoryMb) : null;
        if (signal?.signal === 9) {
          kills.push({
            attempt: attempts, agent_exit: containerKill ? null : outcome?.agent_exit ?? null,
            signal_name: "SIGKILL", oom_killed: oomKilled,
            ...(containerKill ? { container_exit: result.status } : {}),
          });
        }
        if (stopped) {
          stoppedCount++;
          console.error(
            `trial:  ${label} — ZATRZYMANA (${stopped.reason}, zlecił: ${stopped.by}); artefakty częściowe zachowane, próba wyłączona z oceny`,
          );
          break;
        }
        // Potwierdzony wyczerpany limit subskrypcji Antigravity (zdarzenie
        // końcowe CLI i AGY_ERROR na stderr, poza workspace'em agenta):
        // przerwanie `quota`, nie awaria harnessu — bez retry na ten sam
        // limit i bez bezpiecznika; supervisor archiwizuje próbę
        // (trial-N.quota-<uuid>) i wznawia ją po resecie (lib/quota.ts).
        const exhausted = !infraFailure && harness.harness === "antigravity" && harness.identity.auth === "subscription"
          ? antigravityQuota(trialDir) : null;
        if (exhausted) {
          infraFailure = false;
          providerError = false;
          harnessFailure = null;
          stalledFor = null;
          quota = {
            execution: randomUUID(),
            account: "antigravity",
            reason: "quota_exhausted",
            resets: exhausted.resets,
            duration_s: Math.max(0, execution?.wall_duration_s ?? 0),
            paid_usd: null,
          };
          const reset = exhausted.resets[0] ? `reset ${exhausted.resets[0]}` : "reset nieznany — wznowienie ręczne";
          console.error(`trial:  ${label} — LIMIT subskrypcji antigravity (${exhausted.source === "reply_text" ? "komunikat w odpowiedzi" : "błąd CLI"}: "${exhausted.notice}"); ${reset}; bez retry i bez oceny`);
          break;
        }
        // A rejected login will not fix itself: no retry (for agy it would be a second full timeout).
        const authRejected = harnessFailure !== null && detectAuthFailure(trialDir, harness) !== null;
        if (!infraFailure && (providerError || harnessFailure || signal) && attempts === 1 && !authRejected) {
          const kind = providerError ? "provider-error" : harnessFailure ? "harness-error" : "signal-kill";
          const archive = join(trialDir, `${kind}-attempt-${attempts}`);
          mkdirSync(archive);
          clearTransient(trialDir, ["heartbeat.json", "heartbeat.json.tmp", "progress.json", "progress.json.tmp"]);
          for (const entry of readdirSync(trialDir)) {
            if (entry === "running.json" || /^(provider-error|harness-error|signal-kill)-attempt-/.test(entry)) continue;
            renameSync(join(trialDir, entry), join(archive, entry));
          }
          const why = providerError
            ? "awaria providera (5xx/429 w agent.log)"
            : harnessFailure
            ? `awaria harnessu — ${harnessFailure}`
            : `agent zabity sygnałem (exit ${execution?.agent_exit} = ${signal?.name}${lastKill ? `, ${lastKill.summary}` : ""})`;
          console.error(`trial:  ${label} — ${why}, retry próby; pierwsze podejście: ${archive}`);
          continue;
        }
        if (signal) {
          // Preserve both the engine log and the diagnosis when the wrapper itself died.
          if (containerKill) writeFileSync(join(trialDir, "container.log"), result.stdout + result.stderr);
          resourceKill = true;
          resourceKills++;
          const logPath = join(trialDir, "agent.log");
          const logTail = existsSync(logPath) ? readFileSync(logPath, "utf8").slice(-4000) : null;
          writeFileSync(
            join(trialDir, "signal.json"),
            JSON.stringify(
              {
                agent_exit: containerKill ? null : execution?.agent_exit,
                ...(containerKill ? { container_exit: result.status } : {}),
                signal: signal.signal,
                signal_name: signal.name,
                likely_oom: signal.signal === 9 && oomKilled !== false,
                oom_killed: oomKilled,
                cause: lastKill?.cause ?? null,
                memory_limit_mb: memoryMb,
                kills,
                summary: lastKill?.summary ?? null,
                hint: lastKill?.hint ?? "kod sygnałowy bez timeoutu — sprawdź agent.log i stabilność środowiska",
                agent_log_tail: logTail,
              },
              null,
              2,
            ) + "\n",
          );
          console.error(
            `trial:  ${label} — ${containerKill ? "kontener" : "agent"} zakończony sygnałem ${signal.name}${attempts > 1 ? " po retry" : ""} (${lastKill?.summary ?? "przyczyna nieznana"}); ` +
              `próba nieinterpretowalna, wyłączona z oceny; ${lastKill ? `${lastKill.hint}; ` : ""}diagnostyka: ${trialDir}/signal.json`,
          );
        } else if (infraFailure) {
          failures++;
          // An OOM elsewhere in the container does not imply a SIGKILL of the wrapper.
          const note = oomKilled === true ? "OOMKilled=true\n" : "";
          writeFileSync(join(trialDir, "container.log"), note + result.stdout + result.stderr);
          console.error(`trial:  ${label} — AWARIA infrastruktury (kod ${result.status}); szczegóły: ${trialDir}/container.log`);
        } else if (providerError) {
          failures++;
          console.error(`trial:  ${label} — błąd dostawcy po retry, bez oceny: ${trialDir}/agent.log`);
        } else if (harnessFailure) {
          // Także po retry: próba nic nie mówi o modelu — infra_failure wyłącza
          // ją z oceny (ta sama ścieżka co awaria kontenera), powód w container.log.
          infraFailure = true;
          failures++;
          const logPath = join(trialDir, "agent.log");
          const logTail = existsSync(logPath) ? readFileSync(logPath, "utf8").replace(ANSI_PATTERN, "").slice(-4000) : "";
          writeFileSync(
            join(trialDir, "container.log"),
            `awaria harnessu (${harness.harness}): ${harnessFailure}\n` +
              "próba wyłączona z oceny (infra_failure) — to nie jest wynik modelu; po usunięciu przyczyny powtórz ją: " +
              `bench attempt ${name} ${model} --trial-index ${trial} --force\n\n--- koniec agent.log ---\n${logTail}\n` +
              (result.stdout ?? "") +
              (result.stderr ?? ""),
          );
          console.error(
            `trial:  ${label} — AWARIA harnessu także po retry (${harnessFailure}); próba nieinterpretowalna, ` +
              `wyłączona z oceny; szczegóły: ${trialDir}/container.log`,
          );
        } else if (execution && execution.timed_out) {
          console.log(`trial:  ${label} — TIMEOUT po ${task.timeout_s}s (artefakty częściowe zapisane)`);
        } else if (execution?.stopped_after_result) {
          const after = execution.stopped_after_result;
          console.log(
            `trial:  ${label} — zakończona (wynik sesji ${after.result_error ? "z błędem" : "OK"}, ${execution.wall_duration_s}s); ` +
              `harness nie zszedł po zdarzeniu końcowym — zatrzymany po ${after.grace_s ?? "?"}s ciszy (exit ${execution.agent_exit}, proces ${after.process_wall_s}s)`,
          );
        } else if (execution) {
          console.log(`trial:  ${label} — zakończona (agent exit ${execution.agent_exit}, ${execution.wall_duration_s}s)`);
        }
        break;
      }

      // Pliki instrukcji, które agent zastał (trial.sh) → attempt.json.
      const contextList = join(trialDir, "context-files.txt");
      const contextFiles = existsSync(contextList)
        ? readFileSync(contextList, "utf8").split("\n").filter(Boolean)
        : null;
      rmSync(contextList, { force: true });

      // trial.sh usuwa uciętą kopię workspace/ i zostawia znacznik.
      const workspaceMarker = join(trialDir, "workspace-incomplete.txt");
      const workspaceCut = existsSync(workspaceMarker);
      // Bez kontenera (zatrzymana przed startem, awaria silnika) workspace'u po prostu nie ma.
      const workspacePreserved = !workspaceCut && existsSync(join(trialDir, "workspace"));
      if (workspaceCut) {
        rmSync(workspaceMarker, { force: true });
        console.error(
          `trial:  ${label} — workspace/ NIE zachowany (pełny dysk?); patch.diff i metryki są całe — ` +
            "ocena statyczna i testy działają, sędzia-z-narzędziami nie ma czego badać; zwolnij miejsce i powtórz próbę (--trial-index)",
        );
      }

      // Koszt wg polityki harnessu (lib/pricing.ts): wycena z tokenów tam,
      // gdzie harness nie daje wiarygodnego kosztu — ze źródłem w metrics.json.
      const metricsFile = join(trialDir, "metrics.json");
      const metrics = readTrialJson<Record<string, unknown>>(metricsFile, label);
      if (metrics) {
        const note = saveTrialMetrics(metricsFile, metrics, harness, prices.get(model) ?? null);
        if (note) console.log(`cost:   ${label} — ${note}`);
      }

      writeFileSync(
        join(trialDir, "attempt.json"),
        JSON.stringify(
          {
            format: ATTEMPT_FORMAT_VERSION,
            task: name,
            model,
            identity: harness.identity,
            ...billingFields(metrics, harness.identity.auth),
            harness: { name: harness.harness, version: harnessVersion(root, harness.harness), route: harness.route, image_id: imageId(engine, cliImages.get(harness.harness) ?? "") },
            context_files: contextFiles === null ? null : { present: contextFiles, policy: config.defaults.context_files },
            trial,
            image,
            start_sha: startSha,
            pinned_commit: task.commit,
            task_hash: taskHashes.get(name),
            environment_id: environmentId,
            ...(toolchain ? { toolchain } : {}),
            idle_s: idleSeconds,
            ...(quota ? { quota } : {}),
            failure_kind: quota ? "quota" : stopped ? "stopped" : resourceKill ? "signal" : providerError ? "provider" :
              harnessFailure ? "harness" : infraFailure ? "container" : execution?.timed_out ? "timeout" : undefined,
            kit_version: kitVersion,
            started_at: startedAt,
            finished_at: new Date().toISOString(),
            timeout_s: task.timeout_s,
            memory_limit_mb: memoryMb,
            // Przerwanie quota też jest poza oceną — czytelnicy bez wiedzy o quota widzą infra_failure.
            infra_failure: infraFailure || providerError || resourceKill || stopped !== null || quota !== null,
            provider_error: providerError,
            resource_kill: resourceKill,
            stopped,
            attempts,
            signal_kills: kills,
            execution,
            workspace_preserved: workspacePreserved,
          },
          null,
          2,
        ) + "\n",
      );
      // attempt.json zapisany = próba zachowana; marker w toku i pliki pulsu schodzą.
      rmSync(join(trialDir, "running.json"), { force: true });
      clearTransient(trialDir, ["heartbeat.json", "heartbeat.json.tmp", "progress.json", "progress.json.tmp", "stop.json"]);
      if (quota) {
        const wait = `${quota.account}: ${quota.resets[0] ? `limit do ${quota.resets[0]}` : "limit bez znanego resetu — sprawdź limit i sesję"}`;
        // Bez supervisora (BENCH_EXPECTED_MODEL) archiwizuje sam bench attempt:
        // numer próby wraca do planu, top-up po resecie ją dogoni.
        if (!process.env.BENCH_EXPECTED_MODEL) {
          const archive = archiveInterruption(trialDir, quota);
          quotaBlocked.set(quota.account, wait);
          console.error(`trial:  ${label} — przerwanie quota zachowane w ${basename(archive)}/ (poza oceną); po resecie: bench attempt (top-up dogoni tę próbę)`);
        }
      } else produced.push(trialDir);

      // Budżet biegu: nie zlecaj kolejnych prób, gdy suma przekroczy limit
      // (pool sprawdza flagę przed startem każdej próby; próby już
      // biegnące kończą się normalnie).
      if (budget !== null) {
        const charge = paid(metrics);
        if (charge === null && harness.identity.auth !== "subscription") {
          console.error("budget: koszt próby nieznany — wstrzymuję kolejne próby");
          overBudget = true;
        }
        spentUsd += charge ?? 0;
        if (spentUsd > budget && !overBudget) {
          overBudget = true;
          console.error(
            `budget: przekroczony sufit biegu ($${spentUsd.toFixed(4)} > $${budget}) — nie zlecam kolejnych prób; ` +
              "wykonane próby są zachowane do oceny (bench evaluate); podnieś budżet, jeśli to świadoma decyzja",
          );
        }
      }
    };

    // Pool: `parallel` torów zdejmuje próby z listy w kolejności macierzy;
    // przekroczony budżet zatrzymuje zlecanie nowych, nie ubija biegnących.
    // Błąd jednej próby (np. zapis na pełny dysk) nie zabija biegu: próba
    // liczy się jako awaria infrastruktury; pełny dysk zatrzymuje zlecanie
    // nowych prób — wydane pieniądze i zachowane próby zostają.
    let nextSpec = 0;
    let diskFull = false;
    await Promise.all(
      Array.from({ length: parallel }, async () => {
        while (nextSpec < specs.length && !overBudget && !diskFull) {
          const spec = specs[nextSpec++] as TrialSpec;
          try {
            await runTrial(spec);
          } catch (err) {
            failures++;
            const label = `${spec.name} × ${spec.model} × próba ${spec.trial}`;
            if (isDiskFull(err)) {
              diskFull = true;
              console.error(
                `trial:  ${label} — PEŁNY DYSK (${(err as NodeJS.ErrnoException).code ?? "errno -122"}) — nie zlecam kolejnych prób; ` +
                  "zwolnij miejsce (`df -h` dla attempts/ i TMPDIR; tmpfs ma też limit per użytkownik), potem `bench attempt` dokończy brakujące próby",
              );
            } else {
              console.error(`trial:  ${label} — błąd runnera: ${err instanceof Error ? err.message : String(err)} — próba liczona jako awaria infrastruktury`);
            }
          }
        }
      }),
    );

    // Przekroczenie budżetu PO ostatniej próbie niczego nie ucina — pieniądze
    // już wydane, próby zachowane; głośny warning zamiast wywrotki. Kod 1
    // dopiero, gdy budżet realnie pominął zaplanowane próby.
    const skippedByBudget = diskFull ? 0 : specs.length - nextSpec;
    const skippedByDisk = diskFull ? specs.length - nextSpec : 0;
    const budgetNote = specs.every(s => s.harness.identity.auth === "subscription") ? ", użycie subskrypcji" : budget !== null ? `, koszt prób $${spentUsd.toFixed(4)}/$${budget}` : "";
    const killNote =
      (resourceKills
        ? ` (${resourceKills} prób ZABITYCH sygnałem — nieinterpretowalne, wyłączone z oceny; diagnostyka w signal.json, próby do powtórzenia po naprawie zasobów)`
        : "") + (stoppedCount ? ` (${stoppedCount} prób ZATRZYMANYCH na żądanie — wyłączone z oceny; powód w attempt.json → stopped)` : "");
    const quotaNote = quotaSkipped || quotaBlocked.size
      ? ` (limit subskrypcji: ${[...quotaBlocked.values()].join("; ")}${quotaSkipped ? `; ${quotaSkipped} prób(y) pominięte` : ""})`
      : "";
    const status = diskFull
      ? `PRZERWANE (pełny dysk) — ${skippedByDisk} prób(y) niezlecone`
      : overBudget
      ? skippedByBudget > 0
        ? `PRZERWANE (budżet) — ${skippedByBudget} prób(y) niezlecone`
        : "gotowe (budżet przekroczony po ostatniej próbie — nic nie pominięto)"
      : "gotowe";
    console.log(
      `\nbench attempt: ${status} → ${outDir}${failures ? ` (${failures} prób z awarią infrastruktury)` : ""}${killNote}${quotaNote}${budgetNote}` +
        `\n${nextStepLine(root, produced, opts.smoke, config.judge.mode)}`,
    );
    return failures > 0 || resourceKills > 0 || skippedByBudget > 0 || skippedByDisk > 0 || quotaBlocked.size > 0 ? 1 : 0;
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}
