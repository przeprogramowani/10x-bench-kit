import { createHash } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { proveTask } from "../lib/proof.ts";
import { exclusion } from "../lib/eligibility.ts";
import { archiveInterruption, priorInterruptions, quotaWait, Interruption } from "../lib/quota.ts";
import { antigravityQuotaReports, formatQuotaReport, type QuotaReport } from "../lib/antigravity-quota.ts";
import { paid, comparable } from "../lib/billing.ts";
import { checkSubscriptions, subscriptionLoginBlockers } from "../lib/subscription.ts";
import { requiredKeysFor, subscriptionJudge, resolveModel, checkIdentity, subscriptionBlock } from "../lib/harness.ts";
/**
 * bench run — bieg macierzy pod nadzorem: kolejka na dysku, supervisor
 * w tle, jeden proces-dziecko na próbę, ocena każdej próby zaraz po niej.
 *
 *   bench run [--tasks x,y] [--models a,b] [--trials n] [--parallel n]
 *             [--eval-parallel n] [--max-cost <usd>] [--no-evaluate] [--no-breaker]
 *             [--no-funds-check]
 *             [--foreground] [--confirm <code>] [--json] [--engine docker|podman] [--root <dir>]
 *   bench run status [<id>] [--json] [--watch [--interval <s>]]
 *   bench run list
 *   bench run pause|resume|cancel [<id>]
 *
 * Start: brakujące próby (lib/plan.ts), dostęp do modeli, środki OpenRouter
 * i dowody zadań. Jedno przejście zbiera WSZYSTKIE blokady (klucze, loginy,
 * silnik, środki, dowody), żeby naprawić je w jednej rundzie. Przed startem
 * wymagane jest potwierdzenie gotowej macierzy: w terminalu pytanie [y/N],
 * bez terminala (albo z --json) kod do ponowienia z `--confirm <kod>`.
 *
 * `--json` = jeden obiekt JSON na stdout (reszta na stderr):
 *   { status: "ready" | "not_ready" | "started" | "nothing_to_do",
 *     attempts, tasks, models: [{ id, model, auth }], judge: { model, mode } | null,
 *     budget_usd, subscription, funds, warnings: [..],
 *     blockers: [{ kind: plan|key|login|engine|funds|proof|confirm, message }],
 *     code (ready/started), run_id (started) }
 *
 * Kody wyjścia startu:
 *   0  bieg wystartował (w tle) albo nic do zrobienia,
 *   1  NOT READY (blokady) albo błąd,
 *   2  złe argumenty,
 *   3  NOT READY, a wśród blokad są środki OpenRouter,
 *   10 READY — czeka na potwierdzenie: ponów z `--confirm <kod>`.
 *
 * Supervisor (lib/queue.ts — stan w attempts/.runs/<id>/):
 * - obrazy (bazowy + zadań) budowane RAZ na bieg; próby biorą gotowe
 *   (`bench attempt --prepared`),
 * - każda próba to osobny proces `bench attempt --trial-index n`: crash,
 *   OOM czy zawieszenie jednego procesu kończy tę próbę, nie bieg,
 * - po zachowanej próbie od razu `bench evaluate --attempt <próba>`
 *   (osobna pula, --eval-parallel),
 * - dopuszczenie wg wolnej pamięci maszyny silnika: próba, która się nie
 *   mieści, czeka w kolejce z powodem widocznym w `bench run status`,
 * - budżet liczony na żywo (koszt zakończonych + puls prób w toku):
 *   przekroczenie zatrzymuje zlecanie I próby w toku (stop.json),
 * - bezpiecznik środowiska: pierwsza awaria, która nie jest wynikiem
 *   modelu (infra_failure, kill sygnałem/OOM, provider_error po retry —
 *   limit klucza, brak kredytów —, proces próby bez zachowanej próby,
 *   błąd oceny), wstrzymuje zlecanie prób i ocen: kolejne na tej samej
 *   maszynie i kluczu zawiodłyby tak samo, a każda kosztuje. Próby w toku
 *   kończą się normalnie; po usunięciu przyczyny `bench run resume <id>`
 *   (`--no-breaker` wyłącza),
 * - polecenia pause / resume / cancel przez control.json; SIGINT/SIGTERM
 *   supervisora = cancel.
 *
 * Supervisor, który zginął, nie zabiera prób: dzieci kończą swoje, a
 * `bench run resume <id>` uruchamia nowego, który odtwarza stan z dysku
 * (zachowane próby → ocena, żywe markery → obserwacja, reszta → kolejka).
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, openSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findInstanceRoot, loadConfig, loadTask } from "../lib/instance.ts";
import { cliImageTag, detectEngine, engineMemoryBytes, ensureAttemptImage, ensureBaseImage, ensureCliImage, removeTrialContainer, trialCidFile, sh } from "../lib/containers.ts";
import { prepareTaskImage, sanitize } from "../lib/prepare.ts";
import { currentEvalEra, readJson, refreshRunMarker, runningMarkerState, writeRunMarker } from "../lib/matrix.ts";
import { QUIET_HEARTBEAT_S, heartbeatAgeS, readProgress, requestStop } from "../lib/progress.ts";
import {
  ACTIVE_PHASES,
  TERMINAL_PHASES,
  admit,
  appendEvent,
  budgetState,
  dispatchOrder,
  ensureRunDir,
  jobId,
  jobLog,
  listRuns,
  newRunId,
  parseMemUsage,
  phaseCounts,
  readRun,
  readText,
  runDir,
  runSummaryLine, calibrationPending, runHealth, killRetryCell, trialKillCounts,
  supervisorLiveness,
  takeControl,
  writeControl,
  writeRun,
  type Job,
  type JobPhase,
  type RunState,
  type RunStatus,
} from "../lib/queue.ts";
import { planRun } from "../lib/plan.ts";
import { fundsVerdict, openRouterFunds, usesOpenRouter, type FundsVerdict } from "../lib/funds.ts";

const TICK_MS = 2_000;
/** Pamięć maszyny silnika próbkujemy rzadziej niż tick — `stats` trwa sekundy. */
const MEMORY_SAMPLE_MS = 10_000;
/** Zapas ponad timeout próby, po którym proces-dziecko uznajemy za zawieszony. */
const ATTEMPT_SLACK_S = 900;
const DEFAULT_EVAL_PARALLEL = 2;
/** Marker biegu (lib/matrix.ts) ma TTL 6 h — supervisor odświeża go co godzinę. */
const MARKER_REFRESH_MS = 3600_000;

interface StartOptions {
  root: string;
  tasks: string[] | null;
  models: string[] | null;
  trials: number | null;
  parallel: number | null;
  evalParallel: number | null;
  maxCost: number | null;
  evaluate: boolean;
  breaker: boolean;
  fundsCheck: boolean;
  foreground: boolean;
  confirm: string | null;
  json: boolean;
  engine: string | null;
  supervise: string | null;
}

const USAGE = [
  "usage: bench run [--tasks x,y] [--models a,b] [--trials n] [--parallel n] [--eval-parallel n]",
  "                 [--max-cost <usd>] [--no-evaluate] [--no-breaker] [--no-funds-check] [--foreground] [--confirm <code>]",
  "                 [--json] [--engine docker|podman] [--root <dir>]",
  "         exit: 0 started or nothing to do, 1 not ready, 3 not ready: funds among the blockers, 10 ready: awaiting --confirm <code>",
  "       bench run status [<id>] [--json] [--watch [--interval <s>]] [--root <dir>]",
  "       bench run list [--root <dir>]",
  "       bench run pause|resume|cancel [<id>] [--root <dir>]",
].join("\n");

/** Ten sam CLI w procesie-dziecku (src/index.ts przez strip-types albo dist/index.js). */
function selfArgs(args: string[]): string[] {
  return [...process.execArgv, process.argv[1] as string, ...args];
}

function parseStart(args: string[]): StartOptions | null {
  const opts: StartOptions = {
    root: process.cwd(),
    tasks: null,
    models: null,
    trials: null,
    parallel: null,
    evalParallel: null,
    maxCost: null,
    evaluate: true,
    breaker: true,
    fundsCheck: true,
    foreground: false,
    confirm: null,
    json: false,
    engine: null,
    supervise: null,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const value = () => args[++i];
    if (arg === "--tasks") opts.tasks = value()?.split(",").filter(Boolean) ?? null;
    else if (arg === "--models") opts.models = value()?.split(",").filter(Boolean) ?? null;
    else if (arg === "--trials") opts.trials = Number(value());
    else if (arg === "--parallel") opts.parallel = Number(value());
    else if (arg === "--eval-parallel") opts.evalParallel = Number(value());
    else if (arg === "--max-cost") opts.maxCost = Number(value());
    else if (arg === "--no-evaluate") opts.evaluate = false;
    else if (arg === "--no-breaker") opts.breaker = false;
    else if (arg === "--no-funds-check") opts.fundsCheck = false;
    else if (arg === "--foreground") opts.foreground = true;
    else if (arg === "--confirm") opts.confirm = value() ?? "";
    else if (arg === "--json") opts.json = true;
    else if (arg === "--engine") opts.engine = value() ?? null;
    else if (arg === "--root") opts.root = resolve(value() ?? "");
    else if (arg === "--supervise") opts.supervise = value() ?? null;
    else return null;
  }
  const positiveInt = (n: number | null) => n === null || (Number.isInteger(n) && n > 0);
  if (!positiveInt(opts.trials) || !positiveInt(opts.parallel) || !positiveInt(opts.evalParallel)) return null;
  if (opts.maxCost !== null && !(Number.isFinite(opts.maxCost) && opts.maxCost > 0)) return null;
  return opts;
}

export async function runCommand(args: string[]): Promise<number> {
  const sub = args[0];
  if (sub === "status" || sub === "list" || sub === "pause" || sub === "resume" || sub === "cancel") {
    return manageCommand(sub, args.slice(1));
  }
  const opts = parseStart(args);
  if (!opts) {
    console.error(USAGE);
    return 2;
  }
  const root = findInstanceRoot(opts.root);
  if (!root) {
    console.error(`error: nie znaleziono bench.config.yaml od ${opts.root} w górę — to nie jest instancja benchmarku`);
    return 1;
  }
  try {
    if (opts.supervise) return await supervise(root, opts.supervise);
    return await start(root, opts);
  } catch (err) {
    console.error(`NOT READY — ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

/**
 * What a preserved attempt means for the supervisor. A confirmed quota
 * interruption of a subscription account is requeued for that account after
 * its reset — never an exclusion, so it never trips the breaker, although
 * attempt.json also marks it infra_failure for readers that predate quota.
 */
export function finishedAttemptKind(attempt: Record<string, unknown>, job: Pick<Job, "account">): "quota" | "stopped" | "excluded" | "evaluate" {
  if (job.account && attempt.quota) return "quota";
  if (attempt.stopped) return "stopped";
  return exclusion(attempt) ? "excluded" : "evaluate";
}

// --- start: brakujące próby, gotowość, potwierdzenie, supervisor w tle --------------------------

/** Kod wyjścia: macierz gotowa, czeka na potwierdzenie (`--confirm <kod>`). */
export const EXIT_AWAITING_CONFIRMATION = 10;
/** Kod wyjścia: NOT READY, a wśród blokad są środki OpenRouter. */
export const EXIT_NO_FUNDS = 3;

export type BlockerKind = "plan" | "key" | "login" | "engine" | "funds" | "proof" | "confirm";
export interface Blocker { kind: BlockerKind; message: string }

/** Wynik punktu kontrolnego `bench run --json` — jeden obiekt na stdout. */
export interface CheckpointResult {
  status: "ready" | "not_ready" | "started" | "nothing_to_do";
  attempts: number | null;
  tasks: string[] | null;
  models: Array<{ id: string; model: string; auth: string }>;
  judge: { model: string; mode: string } | null;
  budget_usd: number | null;
  subscription: boolean;
  funds: string | null;
  /** Remaining Antigravity subscription quota per profile (`agy usage`); informational, never a blocker. */
  quota: QuotaReport[];
  warnings: string[];
  blockers: Blocker[];
  code: string | null;
  run_id: string | null;
}

export function emptyCheckpoint(): CheckpointResult {
  return { status: "not_ready", attempts: null, tasks: null, models: [], judge: null, budget_usd: null,
    subscription: false, funds: null, quota: [], warnings: [], blockers: [], code: null, run_id: null };
}

/**
 * NOT READY: kod 3, gdy wśród blokad są środki — także obok innych blokad
 * (wołający polegają na "3 = środki"; pełną listę niesie --json, blockers[].kind).
 * Inaczej 1.
 */
export function notReadyExit(blockers: Blocker[]): number {
  return blockers.some(b => b.kind === "funds") ? EXIT_NO_FUNDS : 1;
}

function printCheckpoint(result: CheckpointResult): void {
  process.stdout.write(JSON.stringify(result) + "\n");
}

function reportNotReady(result: CheckpointResult, json: boolean): number {
  result.status = "not_ready";
  if (json) printCheckpoint(result);
  console.error(`NOT READY — ${result.blockers.map(b => b.message).join("\n")}`);
  console.error("Nothing started.");
  return notReadyExit(result.blockers);
}

async function start(root: string, opts: StartOptions): Promise<number> {
  const result = emptyCheckpoint();
  try {
    return await checkpointAndStart(root, opts, result);
  } catch (err) {
    if (result.status === "started") throw err;
    // Błąd, który zatrzymuje całe sprawdzanie (zły wybór modeli/zadań,
    // zmieniona tożsamość profilu, niezgodny kod potwierdzenia).
    const message = err instanceof Error ? err.message : String(err);
    const kind: BlockerKind = /Confirmation does not match/.test(message) ? "confirm" : "plan";
    result.blockers.push({ kind, message });
    return reportNotReady(result, opts.json);
  }
}

async function checkpointAndStart(root: string, opts: StartOptions, result: CheckpointResult): Promise<number> {
  // Z --json stdout niesie wyłącznie obiekt wyniku — wszystko dla człowieka idzie na stderr.
  const say = opts.json ? (line: string) => console.error(line) : (line: string) => console.log(line);
  const config = loadConfig(root);
  const plan = planRun(root, config, { tasks: opts.tasks, models: opts.models, trials: opts.trials, maxCost: opts.maxCost });
  if (plan.skipped > 0) say(`plan:   ${plan.skipped} zachowanych prób już na dysku — doganiam tylko braki`);
  if (plan.running > 0) say(`plan:   ${plan.running} prób(y) w toku w innym procesie bench attempt — pomijam (stan: bench status)`);
  const tasks = [...new Set(plan.jobs.map(j => j.task))];
  result.attempts = plan.jobs.length;
  result.tasks = tasks;
  result.budget_usd = plan.budget_usd;
  if (plan.jobs.length === 0) {
    result.status = "nothing_to_do";
    if (opts.json) printCheckpoint(result);
    say("bench run: nic do zrobienia — wszystkie próby zachowane lub w toku (stan: bench status)");
    return 0;
  }
  for (const job of plan.jobs) checkIdentity(resolveModel(job.model, config), job);
  const judge = opts.evaluate && tasks.some(t => loadTask(root, t).weights.judge > 0) ? config.judge : null;
  const selected = [...new Set(plan.jobs.map(j => j.model))].map(id => resolveModel(id, config));
  const specs = [...selected];
  if (judge) specs.push(judge.mode === "subscription" ? subscriptionJudge(judge.model) : resolveModel(judge.model, config));
  result.models = selected.map(s => ({ id: s.id, model: s.identity.model, auth: s.identity.auth }));
  result.judge = judge ? { model: judge.model, mode: judge.mode } : null;
  result.subscription = specs.some(s => s.identity.auth === "subscription");

  // Jedno przejście zbiera wszystkie blokady (klucze, loginy, silnik, środki,
  // dowody zadań), żeby użytkownik naprawił je w jednej rundzie. Sprawdzenie,
  // któremu tania blokada odbiera sens, jest pomijane zamiast zgłaszać szum.
  const blockers = result.blockers;
  const block = (kind: BlockerKind, message: string) => {
    if (!blockers.some(b => b.message === message)) blockers.push({ kind, message });
  };
  for (const spec of specs) {
    if (spec.identity.auth === "subscription") {
      const reason = subscriptionBlock(spec);
      if (reason) block("login", reason);
    } else {
      const keys = requiredKeysFor(spec.identity.model);
      if (keys && !keys.some(key => process.env[key]?.trim())) block("key", `Missing ${keys.join(" or ")}`);
    }
  }
  let engine: string | null = null;
  try {
    engine = detectEngine(opts.engine);
    opts.engine = engine;
  } catch (err) {
    block("engine", err instanceof Error ? err.message : String(err));
  }
  // Bez silnika nie da się sprawdzić loginów ani dowodów zadań — zgłaszamy sam silnik.
  if (engine) for (const reason of subscriptionLoginBlockers(engine, specs, root)) block("login", reason);
  let funds: FundsVerdict | null = null;
  // Bez klucza OpenRouter blokadą jest klucz; zapytanie o saldo nie miałoby czym się uwierzytelnić.
  if (opts.fundsCheck && usesOpenRouter(specs.map(s => s.identity.model)) && process.env.OPENROUTER_API_KEY?.trim()) {
    try {
      funds = fundsVerdict(await openRouterFunds(process.env.OPENROUTER_API_KEY));
    } catch (err) {
      funds = { level: "refuse", message: `Nie można potwierdzić środków OpenRouter (${err instanceof Error ? err.message : String(err)})` };
    }
    if (funds.level === "refuse") block("funds", funds.message);
    else {
      result.funds = funds.message;
      say(funds.message);
    }
  }
  if (engine) {
    // Dowody zadań są cache'owane, więc drugie przejście z --confirm jest tanie.
    const validation = spawnSync(process.execPath, selfArgs(["validate", "--root", root, "--assert",
      "--tasks", tasks.join(","), "--engine", engine]), { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    const output = (validation.stdout ?? "") + (validation.stderr ?? "");
    if (validation.status !== 0) {
      if (!opts.json) console.error(validation.stdout, validation.stderr);
      const errors = output.split("\n").filter(line => /^error:/.test(line)).map(line => line.replace(/^error:\s*/, ""));
      if (errors.length) for (const e of errors) block("proof", `bench validate --assert: ${e}`);
      else block("proof", `bench validate --assert failed (exit ${validation.status})`);
    }
    for (const warning of output.split("\n").filter(line => /^warn:/.test(line))) {
      result.warnings.push(warning);
      console.warn(warning);
    }
  }
  if (blockers.length) return reportNotReady(result, opts.json);

  const code = createHash("sha256").update(JSON.stringify({ root, plan: { jobs: plan.jobs, budget_usd: plan.budget_usd }, config, engine,
    // CLI image tags cover the pin (version, and for Antigravity build and checksums) and the base image.
    cli: [...new Set(specs.map(s => s.harness))].sort().map(h => cliImageTag(root, h)),
    eras: tasks.map(t => currentEvalEra(root, config, t)),
    evaluate: opts.evaluate, fundsCheck: opts.fundsCheck, breaker: opts.breaker, parallel: opts.parallel,
    evalParallel: opts.evalParallel })).digest("hex").slice(0, 12);
  if (opts.confirm !== null && opts.confirm !== code) throw new Error("Confirmation does not match this run. Check again.");
  say(`READY — ${plan.jobs.length} attempt${plan.jobs.length === 1 ? "" : "s"} on ${tasks.join(", ")}`);
  for (const s of selected) say(`  ${s.id} → ${s.identity.model} (${s.identity.auth})`);
  say(`  Judge: ${judge ? judge.model + " (" + judge.mode + ")" : "off"}`);
  if (result.subscription) say("  This run will use subscription quota. Provider overage settings apply.");
  // Informational only: a low or unreadable quota never blocks the launch.
  result.quota = antigravityQuotaReports(engine, root, specs);
  for (const report of result.quota) say(`  Antigravity quota — ${formatQuotaReport(report)}`);
  if (selected.some(s => s.identity.auth === "api_key"))
    say(`  API trial spend limit: ${plan.budget_usd === null ? "none" : "$" + plan.budget_usd}. Judge excluded.`);
  if (!opts.confirm) {
    if (opts.json || !process.stdin.isTTY || !process.stdout.isTTY) {
      result.status = "ready";
      result.code = code;
      if (opts.json) printCheckpoint(result);
      say(`Awaiting user confirmation. Repeat the same command with --confirm ${code}`);
      return EXIT_AWAITING_CONFIRMATION;
    }
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      if (!/^(y|yes)$/i.test((await terminal.question("Start this run? [y/N] ")).trim())) return 0;
    } finally { terminal.close(); }
  }
  result.code = code;
  const id = newRunId();
  ensureRunDir(root, id);
  const now = new Date().toISOString();
  const jobs: Job[] = dispatchOrder(plan.jobs).map((j) => ({
    id: jobId(j.task, j.model, j.trial),
    task: j.task,
    model: j.model,
    identity: j.identity,
    billing: j.identity.auth === "subscription" ? "subscription" : "api",
    ...(j.identity.auth === "subscription" ? {
      account: resolveModel(j.model, config).harness as Interruption["account"], account_limit: 1,
    } : {}),
    trial: j.trial,
    dir: relative(root, join(root, "attempts", j.task, sanitize(j.model), `trial-${j.trial}`)),
    timeout_s: j.timeout_s,
    memory_mb: j.memory_mb,
    phase: "queued",
    reason: null,
    queued_at: now,
    started_at: null,
    finished_at: null,
    eval_started_at: null,
    cost_usd: null,
    live: null,
    heartbeat_age_s: null,
    result: null,
  }));
  const run: RunState = {
    id,
    created_at: now,
    updated_at: now,
    host: hostname(),
    pid: null,
    status: "preparing",
    stop_reason: null,
    options: {
      tasks: opts.tasks,
      models: opts.models,
      trials: opts.trials,
      parallel: opts.parallel ?? config.defaults.parallel,
      eval_parallel: opts.evalParallel ?? DEFAULT_EVAL_PARALLEL,
      evaluate: opts.evaluate,
      breaker: opts.breaker,
      budget_usd: plan.budget_usd,
      engine: opts.engine,
    },
    spent_usd: 0,
    live_usd: 0,
    jobs,
  };
  writeRun(root, run);
  appendEvent(root, id, { event: "created", jobs: jobs.length, budget_usd: plan.budget_usd, ...(funds ? { funds: funds.message } : {}) });

  result.status = "started";
  result.run_id = id;
  if (opts.json) printCheckpoint(result);
  if (opts.foreground) {
    if (!opts.json) return supervise(root, id);
    // stdout niesie już wynik JSON — dziennik supervisora idzie na stderr.
    const log = console.log;
    console.log = (...args: unknown[]) => console.error(...args);
    try { return await supervise(root, id); } finally { console.log = log; }
  }
  launchSupervisor(root, id);
  say(
    [
      "",
      `bench run: ${id} wystartował w tle — ${jobs.length} prób(y)` +
        (plan.budget_usd !== null ? ` / budżet $${plan.budget_usd}` : " (bez budżetu)"),
      `  stan:       bench run status ${id}   (--watch na żywo, --json dla skryptów)`,
      `  sterowanie: bench run pause|resume|cancel ${id}`,
      `  log:        ${relative(root, join(runDir(root, id), "supervisor.log"))}`,
    ].join("\n"),
  );
  return 0;
}

function launchSupervisor(root: string, id: string): void {
  const log = openSync(join(runDir(root, id), "supervisor.log"), "a");
  const child = spawn(process.execPath, selfArgs(["run", "--supervise", id, "--root", root]), {
    detached: true,
    stdio: ["ignore", log, log],
    env: process.env,
  });
  child.unref();
  closeSync(log);
}

// --- supervisor ---------------------------------------------------------------

interface Live {
  child: ChildProcess;
  kind: "attempt" | "evaluate";
  exit: number | null | undefined;
}

async function supervise(root: string, id: string): Promise<number> {
  const config = loadConfig(root);
  const loaded = readRun(root, id);
  if (!loaded) throw new Error(`bieg ${id} nie istnieje (attempts/.runs/${id}/run.json)`);
  const run: RunState = loaded;
  for (const job of run.jobs) {
    if (TERMINAL_PHASES.includes(job.phase)) continue;
    const spec = resolveModel(job.model, config);
    checkIdentity(spec, job);
    const block = subscriptionBlock(spec);
    if (block) throw new Error(block);
  }
  // cancel() zmienia status z domknięć (sygnał, control.json) — czytamy go
  // przez getter, bo TS zawęża run.status w pętli i nie widzi tej zmiany.
  const status = (): RunStatus => run.status;
  const say = (line: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`);
  const event = (e: Record<string, unknown>) => appendEvent(root, id, e);
  const abs = (job: Job) => join(root, job.dir);
  const children = new Map<string, Live>();
  const waitingSince = new Map<string, number>();
  let memory: { at: number; freeMb: number | null } = { at: 0, freeMb: null };

  run.pid = process.pid;
  run.host = hostname();
  const runMarker = writeRunMarker(join(root, "attempts"), { run: id });
  let markerRefreshedAt = Date.now();
  let signals = 0;
  const onSignal = () => {
    signals++;
    if (signals > 1) process.exit(130);
    say("sygnał — anuluję bieg (próby w toku dostają stop, drugi sygnał kończy supervisora od razu)");
    cancel("cancel (sygnał supervisora)");
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const setPhase = (job: Job, phase: JobPhase, reason: string | null = null) => {
    if (job.phase === phase && job.reason === reason) return;
    job.phase = phase;
    job.reason = reason;
    if (TERMINAL_PHASES.includes(phase)) job.finished_at = new Date().toISOString();
    event({ job: job.id, phase, ...(reason ? { reason } : {}) });
    say(`${job.task} × ${job.model} × próba ${job.trial}: ${phase}${reason ? ` — ${reason}` : ""}`);
  };

  function cancel(reason: string) {
    if (run.status === "cancelling" || TERMINAL_PHASES.includes(run.status as JobPhase)) return;
    run.status = "cancelling";
    run.stop_reason ??= reason;
    for (const job of run.jobs) {
      if (job.phase === "queued") setPhase(job, "cancelled", reason);
      if (job.phase === "eval-queued") setPhase(job, "cancelled", `${reason} — ocena pominięta; bench evaluate --attempt ${job.dir}`);
      if (job.phase === "starting" || job.phase === "running") requestStop(abs(job), reason, `bench run ${id}`);
    }
  }

  /**
   * Bezpiecznik środowiska: awaria, która nie jest wynikiem modelu, wstrzymuje
   * zlecanie (pauza do `bench run resume`). Pierwsza wygrywa — późniejsze
   * awarie prób, które były już w toku, trafiają tylko do zdarzeń.
   */
  const tripBreaker = (job: Job, kind: "attempt" | "evaluate", reason: string) => {
    if (run.options.breaker === false) return;
    if (run.breaker) {
      event({ job: job.id, event: "breaker-again", kind, reason });
      return;
    }
    if (run.status === "cancelling" || TERMINAL_PHASES.includes(run.status as JobPhase)) return;
    run.breaker = { at: new Date().toISOString(), job: job.id, kind, reason };
    run.status = "paused";
    event({ event: "breaker", job: job.id, kind, reason });
    say(
      `BEZPIECZNIK: ${job.task} × ${job.model} × próba ${job.trial} — ${reason}. ` +
        `Nowe próby i oceny nie startują (próby w toku kończą się normalnie); ` +
        `po usunięciu przyczyny: bench run resume ${id}`,
    );
  };

  /** Zachowana próba (attempt.json) → koszt, potem ocena albo powód porażki. */
  const attemptFinished = (job: Job) => {
    const attempt = readJson(join(abs(job), "attempt.json"));
    if (!attempt) return false;
    if (finishedAttemptKind(attempt, job) === "quota") {
      const receipt = Interruption.parse(attempt.quota);
      if (receipt.account !== job.account) throw new Error("quota: account mismatch");
      archiveInterruption(abs(job), receipt);
      job.interruptions = priorInterruptions(abs(job));
      job.live = null;
      job.heartbeat_age_s = null;
      // No breaker: other accounts keep running; quotaWait holds this account until the reset.
      event({ job: job.id, event: "quota", account: receipt.account, resets: receipt.resets, interruptions: job.interruptions.length });
      setPhase(job, run.stop_reason || run.status === "cancelling" ? "cancelled" : "queued",
        `${receipt.reason} (${receipt.account}, reset ${receipt.resets.map(r => r ?? "nieznany").join(", ")})`);
      return true;
    }
    const metrics = readJson(join(abs(job), "metrics.json"));
    job.cost_usd = comparable(metrics);
    job.paid_usd = paid({ ...metrics, billing: attempt.billing ?? metrics?.billing });
    const execution = attempt.execution as { timed_out?: boolean; wall_duration_s?: number } | null;
    job.failure_kind = typeof attempt.failure_kind === "string" ? attempt.failure_kind : undefined;
    Object.assign(job, trialKillCounts(attempt));
    job.idle_s = typeof attempt.idle_s === "number" ? attempt.idle_s : null;
    job.timed_out = execution?.timed_out === true;
    job.wall_duration_s = execution?.wall_duration_s;
    job.duration_s = typeof metrics?.duration_s === "number" ? metrics.duration_s : null;
    job.live = null;
    job.heartbeat_age_s = null;
    const stopped = attempt.stopped as { reason?: string } | null | undefined;
    if (stopped) {
      // Zatrzymana na żądanie (cancel / budżet) — nie porażka próby; koszt i artefakty zostają.
      setPhase(job, "cancelled", `zatrzymana (${stopped.reason ?? "?"}) — artefakty częściowe zachowane, wyłączona z oceny`);
    } else if (finishedAttemptKind(attempt, job) === "excluded") {
      const log = attempt.resource_kill ? "signal.json" : attempt.provider_error ? "agent.log" : "container.log";
      const killSummary = attempt.resource_kill ? readJson(join(abs(job), "signal.json"))?.summary : null;
      const why = `${exclusion(attempt)}${typeof killSummary === "string" ? ` (${killSummary})` : ""} — ${job.dir}/${log}`;
      setPhase(job, "failed", why);
      tripBreaker(job, "attempt", why);
    } else {
      if (run.options.evaluate && run.status !== "cancelling") setPhase(job, "eval-queued");
      else setPhase(job, "done", run.options.evaluate ? "bez oceny (bieg anulowany) — bench evaluate --attempt " + job.dir : "bez oceny (--no-evaluate)");
    }
    return true;
  };

  const tail = (path: string, pattern: RegExp) => {
    const lines = readText(path).split("\n").filter((l) => pattern.test(l));
    return lines.length ? (lines[lines.length - 1] as string).trim().slice(0, 400) : null;
  };

  // Odtworzenie stanu z dysku — wznowienie po martwym supervisorze albo pierwszy start.
  for (const job of run.jobs) {
    if (TERMINAL_PHASES.includes(job.phase)) continue;
    if (job.account) job.interruptions = priorInterruptions(abs(job));
    if (job.phase === "evaluating") {
      job.phase = "eval-queued";
      continue;
    }
    if (job.phase === "eval-queued") continue;
    if (attemptFinished(job)) continue;
    if (job.phase === "queued" && run.stop_reason) {
      setPhase(job, "cancelled", run.stop_reason);
      continue;
    }
    const marker = readJson(join(abs(job), "running.json"));
    if (marker && runningMarkerState(marker) === "running") setPhase(job, "running", "obserwowana (proces bench attempt sprzed wznowienia)");
    else if (job.phase !== "queued") setPhase(job, "queued", "ponownie w kolejce (wznowienie)");
  }

  // Wznowienie zachowuje pauzę / anulowanie i wyczerpany budżet sprzed śmierci supervisora.
  const resumedStatus = run.status;
  let budgetHit = run.stop_reason === "budżet";

  // Obrazy raz na bieg — próby biorą gotowe (`bench attempt --prepared`).
  const engine = detectEngine(run.options.engine);
  const pending = run.jobs.filter(j => !TERMINAL_PHASES.includes(j.phase)).map(j => resolveModel(j.model, config));
  if (run.options.evaluate && config.judge.mode === "subscription" && run.jobs.some(j => loadTask(root, j.task).weights.judge > 0)) pending.push(subscriptionJudge(config.judge.model));
  checkSubscriptions(engine, pending);
  run.status = "preparing";
  writeRun(root, { ...run, updated_at: new Date().toISOString() });
  const queuedTasks = [...new Set(run.jobs.filter((j) => j.phase === "queued").map((j) => j.task))];
  if (queuedTasks.length > 0) {
    say(`przygotowanie: obraz bazowy + ${queuedTasks.length} obraz(y) zadań (silnik: ${engine})`);
    const baseImage = ensureBaseImage(engine, root);
    const urls = new Map(config.base_repos.map((r) => [r.name, r.url]));
    for (const name of queuedTasks) {
      try {
        const task = loadTask(root, name);
        const url = urls.get(task.repo);
        if (!url) throw new Error(`repo "${task.repo}" nie istnieje w base_repos`);
        proveTask(engine, root, baseImage, config, name, task, url);
        const prepared = prepareTaskImage(engine, root, baseImage, name, task, url);
        // One attempt image per CLI of this task's queued jobs: task image + one CLI directory.
        const harnesses = new Set(run.jobs.filter((j) => j.task === name && j.phase === "queued").map((j) => resolveModel(j.model, config).harness));
        for (const harness of harnesses) ensureAttemptImage(engine, prepared.image, ensureCliImage(engine, root, harness), harness);
        event({ event: "prepared", task: name });
      } catch (err) {
        say(String(err));
        const why = `przygotowanie obrazu: ${(err instanceof Error ? err.message : String(err)).split("\n")[0]}`;
        for (const job of run.jobs) if (job.task === name && job.phase === "queued") setPhase(job, "failed", why);
      }
    }
  }
  if (status() === "preparing") run.status = resumedStatus === "paused" || resumedStatus === "cancelling" ? resumedStatus : "running";
  event({ event: run.status === "running" ? "running" : "resumed-as", status: run.status });

  const machineMb = (() => {
    const bytes = engineMemoryBytes(engine);
    return bytes === null ? null : Math.round(bytes / 1024 / 1024);
  })();
  const freeMemoryMb = (): number | null => {
    if (machineMb === null) return null;
    if (Date.now() - memory.at < MEMORY_SAMPLE_MS) return memory.freeMb;
    const stats = sh(engine, ["stats", "--no-stream", "--format", "{{.MemUsage}}"], { timeout: 30_000 });
    const used = stats.status === 0 ? stats.stdout.split("\n").reduce((acc, line) => acc + (parseMemUsage(line) ?? 0), 0) : null;
    memory = { at: Date.now(), freeMb: used === null ? null : Math.max(0, machineMb - Math.round(used / 1024 / 1024)) };
    return memory.freeMb;
  };

  /** Kontener procesu bench attempt, który zginął — bez sprzątania agent pracowałby (i płacił) dalej. */
  const reapContainer = (job: Job) => {
    const marker = readJson(join(abs(job), "running.json"));
    if (typeof marker?.container === "string" && marker.host === hostname()) {
      removeTrialContainer(engine, trialCidFile(abs(job), marker.container));
    }
  };

  const launch = (job: Job, kind: "attempt" | "evaluate") => {
    const args =
      kind === "attempt"
        ? ["attempt", "--root", root, "--tasks", job.task, "--models", job.model, "--trial-index", String(job.trial), "--prepared"]
        : ["evaluate", "--root", root, "--attempt", job.dir];
    if (run.options.engine) args.push("--engine", run.options.engine);
    const log = openSync(jobLog(root, id, job.id, kind), "a");
    const env = kind === "attempt"
      ? { ...process.env, BENCH_EXPECTED_MODEL: JSON.stringify({ model: job.model, identity: job.identity }) }
      : process.env;
    const child = spawn(process.execPath, selfArgs(args), { stdio: ["ignore", log, log], env });
    closeSync(log);
    const live: Live = { child, kind, exit: undefined };
    child.on("exit", (code) => (live.exit = code));
    child.on("error", () => (live.exit = null));
    children.set(job.id, live);
  };

  for (;;) {
    // Polecenia z CLI.
    const action = takeControl(root, id);
    if (action === "pause" && run.status === "running") {
      run.status = "paused";
      event({ event: "paused" });
      say("pauza — nowe próby nie startują, w toku kończą się normalnie");
    } else if (action === "resume" && run.status === "paused") {
      run.status = "running";
      if (run.breaker) event({ event: "breaker-reset", was: run.breaker });
      run.breaker = null;
      event({ event: "resumed" });
      say("wznowiono zlecanie");
    } else if (action === "cancel") {
      cancel("cancel");
    }

    // Procesy-dzieci, które się zakończyły.
    for (const [key, live] of children) {
      if (live.exit === undefined) continue;
      children.delete(key);
      const job = run.jobs.find((j) => j.id === key) as Job;
      if (live.kind === "attempt") {
        if (!attemptFinished(job)) {
          // Proces zginął bez zachowanej próby: sprzątamy jego kontener, numer zwalnia marker.
          reapContainer(job);
          const why = tail(jobLog(root, id, job.id, "attempt"), /error:|BŁĄD|AWARIA|błąd runnera/) ?? "bez komunikatu";
          setPhase(job, "failed", `bench attempt zakończony (kod ${live.exit ?? "sygnał"}) bez zachowanej próby: ${why}`);
          tripBreaker(job, "attempt", `proces próby bez zachowanej próby: ${why}`);
        }
      } else {
        const resultPath = join(root, "results", job.task, sanitize(job.model), `trial-${job.trial}`, "result.json");
        const fresh = existsSync(resultPath) && statSync(resultPath).mtimeMs >= Date.parse(job.eval_started_at ?? "") - 1000;
        const result = fresh ? readJson(resultPath) : null;
        if (result && typeof result.total === "number") {
          job.result = { passed: result.passed === true, total: result.total, pass_reason: String(result.pass_reason ?? "") };
          setPhase(job, "done", `${job.timed_out ? "TIMEOUT · " : ""}${job.result.passed ? "PASS" : "FAIL"} ${job.result.total.toFixed(2)} — ${job.result.pass_reason}`);
        } else {
          const skip = tail(jobLog(root, id, job.id, "evaluate"), /^skip:/);
          if (skip && live.exit === 0) setPhase(job, "done", skip.replace(/^skip:\s*/, ""));
          else {
            const why = tail(jobLog(root, id, job.id, "evaluate"), /BŁĄD|error:/) ?? `kod ${live.exit}`;
            setPhase(job, "failed", `ocena: ${why} — po naprawie: bench evaluate --attempt ${job.dir}`);
            tripBreaker(job, "evaluate", `błąd oceny: ${why}`);
          }
        }
      }
    }

    // Próby w toku: puls, obserwowane bez procesu, zawieszone procesy.
    for (const job of run.jobs) {
      if (job.phase !== "starting" && job.phase !== "running") continue;
      const dir = abs(job);
      const marker = readJson(join(dir, "running.json"));
      if (job.phase === "starting" && marker) setPhase(job, "running");
      if (marker) Object.assign(job, trialKillCounts(marker));
      job.live = readProgress(dir);
      job.heartbeat_age_s = heartbeatAgeS(dir);
      const own = children.get(job.id);
      if (!own) {
        // Obserwowana po wznowieniu — bez procesu, tylko dysk.
        if (attemptFinished(job)) continue;
        if (!marker || runningMarkerState(marker) === "stale") {
          reapContainer(job);
          setPhase(job, "failed", "proces bench attempt sprzed wznowienia zginął bez zachowanej próby");
          tripBreaker(job, "attempt", "proces próby sprzed wznowienia zginął bez zachowanej próby");
        }
        continue;
      }
      const started = Date.parse(job.started_at ?? "");
      if (Number.isFinite(started) && Date.now() - started > (job.timeout_s + ATTEMPT_SLACK_S) * 1000) {
        own.child.kill("SIGTERM");
        event({ job: job.id, event: "hung", detail: "przekroczony timeout próby + zapas — proces zakończony" });
      }
    }

    // Budżet na żywo: zakończone + w toku.
    const budget = budgetState(run.jobs, run.options.budget_usd);
    run.spent_usd = budget.spent;
    run.live_usd = budget.live;
    if (budget.over && !budgetHit) {
      budgetHit = true;
      run.stop_reason ??= "budżet";
      say(budget.unknown ? "budżet: koszt nieznany — zatrzymuję bieg" : `budżet: $${(budget.spent + budget.live).toFixed(2)} > $${run.options.budget_usd} — koniec zlecania, próby w toku dostają stop`);
      event({ event: "budget", spent_usd: budget.spent, live_usd: budget.live });
      for (const job of run.jobs) {
        if (job.phase === "queued") setPhase(job, "cancelled", "budżet biegu wyczerpany");
        if (job.phase === "starting" || job.phase === "running") requestStop(abs(job), "budżet biegu", `bench run ${id}`);
      }
    }

    // Zlecanie prób.
    if (run.status === "running" && !budgetHit) {
      const active = () => run.jobs.filter((j) => j.phase === "starting" || j.phase === "running").length;
      const ownActive = () => run.jobs.filter((j) => ACTIVE_PHASES.includes(j.phase)).length;
      for (const job of run.jobs) {
        if (job.phase !== "queued") continue;
        if (calibrationPending(job, run.jobs)) {
          setPhase(job, "queued", "kalibracja: czeka na pierwszą rundę zadania");
          continue;
        }
        const wait = quotaWait(job, run.jobs);
        if (wait) {
          setPhase(job, "queued", wait);
          continue;
        }
        if (active() >= run.options.parallel) break;
        const dir = abs(job);
        if (existsSync(join(dir, "attempt.json"))) {
          setPhase(job, "skipped", "próba zachowana w międzyczasie przez inny proces");
          continue;
        }
        const marker = readJson(join(dir, "running.json"));
        if (marker && runningMarkerState(marker) === "running") {
          setPhase(job, "skipped", "próba w toku w innym procesie bench attempt");
          continue;
        }
        const decision = admit({ needMb: job.memory_mb, freeMb: freeMemoryMb(), ownActive: ownActive(), waitingSince: waitingSince.get(job.id) ?? null });
        if (!decision.admit) {
          if (!waitingSince.has(job.id)) waitingSince.set(job.id, Date.now());
          if (job.reason !== decision.reason) {
            job.reason = decision.reason;
            event({ job: job.id, phase: "queued", reason: decision.reason });
          }
          break;
        }
        waitingSince.delete(job.id);
        if (decision.forced) event({ job: job.id, event: "admitted-low-memory", detail: "start mimo braku pamięci (nic z biegu nie pracowało)" });
        job.started_at = new Date().toISOString();
        setPhase(job, "starting", decision.forced ? "start mimo braku wolnej pamięci — ryzyko OOM" : null);
        launch(job, "attempt");
        // Próbka pamięci po starcie jest nieaktualna — następna decyzja na świeżych danych.
        memory.at = 0;
      }
    }

    // Zlecanie ocen (osobna pula — sędzia API i kontenery guardów); bezpiecznik wstrzymuje i je.
    if (run.options.evaluate && !run.breaker) {
      for (const job of run.jobs) {
        if (job.phase !== "eval-queued") continue;
        if (run.jobs.filter((j) => j.phase === "evaluating").length >= run.options.eval_parallel) break;
        job.eval_started_at = new Date().toISOString();
        setPhase(job, "evaluating");
        launch(job, "evaluate");
      }
    }

    // Koniec: nic w kolejce ani w toku (pauza bez pracy czeka na resume/cancel).
    const counts = phaseCounts(run.jobs);
    const pending = counts.queued + counts.starting + counts.running + counts["eval-queued"] + counts.evaluating;
    const finished = pending === 0 || (status() === "cancelling" && children.size === 0 && counts.starting + counts.running + counts.evaluating === 0);
    if (finished) {
      for (const job of run.jobs) if (job.phase === "queued" || job.phase === "eval-queued") setPhase(job, "cancelled", run.stop_reason ?? "cancel");
      run.status = status() === "cancelling" ? "cancelled" : "done";
      run.updated_at = new Date().toISOString();
      writeRun(root, run);
      event({ event: "finished", status: run.status, spent_usd: run.spent_usd });
      say(`koniec biegu (${run.status}): ${runSummaryLine(run)}`);
      return phaseCounts(run.jobs).failed > 0 ? 1 : 0;
    }

    if (Date.now() - markerRefreshedAt > MARKER_REFRESH_MS) {
      refreshRunMarker(runMarker, { run: id });
      markerRefreshedAt = Date.now();
    }
    run.updated_at = new Date().toISOString();
    writeRun(root, run);
    await sleep(TICK_MS);
  }
}

// --- status / list / sterowanie ------------------------------------------------

const ago = (iso: string | null): string => {
  const t = Date.parse(iso ?? "");
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 120 ? `${s} s` : s < 7200 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
};

function jobDetail(job: Job): string {
  if (job.phase === "running" || job.phase === "starting") {
    const parts = [job.live?.activity ?? (job.phase === "starting" ? "start kontenera" : "brak pulsu jeszcze")];
    if (job.heartbeat_age_s !== null && job.heartbeat_age_s > QUIET_HEARTBEAT_S) parts.push(`BRAK PULSU od ${job.heartbeat_age_s} s — utknęła?`);
    if (job.reason) parts.push(job.reason);
    return parts.join(" · ");
  }
  return job.reason ?? "";
}

// Earlier supervisors did not persist execution diagnostics on jobs. Only
// join the matching attempt from the original run window, never a later retry.
export function withLegacyDiagnostics(root: string, run: RunState): RunState {
  const jobs = run.jobs.map(job => {
    if (job.phase !== "done" || job.timed_out !== undefined || !job.started_at || !job.finished_at) return job;
    const meta = readJson(join(root, job.dir, "attempt.json"));
    if (!meta || meta.task !== job.task || meta.model !== job.model || meta.trial !== job.trial ||
        !(Date.parse(String(meta.finished_at)) >= Date.parse(job.started_at) && Date.parse(String(meta.finished_at)) <= Date.parse(job.finished_at))) return job;
    const execution = meta.execution as { timed_out: boolean; wall_duration_s: number } | null;
    const why = exclusion(meta);
    return {
      ...job,
      timed_out: execution?.timed_out,
      wall_duration_s: execution?.wall_duration_s,
      ...(why ? { phase: "failed" as const, reason: why, result: null } : {}),
    };
  });
  return { ...run, jobs };
}

export function renderRun(run: RunState, liveness: "alive" | "dead" | "finished"): string {
  const lines: string[] = [];
  const state = liveness === "dead" ? `${run.status} — SUPERVISOR NIE ODPOWIADA (bench run resume ${run.id})` : run.status;
  lines.push(`bench run ${run.id} — ${state}; start ${ago(run.created_at)} temu na ${run.host}`);
  lines.push(
    `  ${runSummaryLine(run)}` +
      (run.stop_reason ? `; zatrzymany: ${run.stop_reason}` : "") +
      `; równolegle ${run.options.parallel} prób / ${run.options.eval_parallel} ocen`,
  );
  if (run.breaker)
    lines.push(`  BEZPIECZNIK (${ago(run.breaker.at)} temu, ${run.breaker.job}): ${run.breaker.reason} — ` +
        (liveness === "finished" ? "bieg zakończony; po naprawie powtórz zepsute próby (bench attempt … --force) albo nowy bench run" : `po naprawie: bench run resume ${run.id}`));
  const health = runHealth(run.jobs);
  lines.push(`  jakość pomiaru: ${health.status} · timeouty: ${health.timeouts}`, ...health.warnings.map(w => "  UWAGA " + w));
  const rows = run.jobs.map((job) => ({
    job: `${job.task} × ${job.model}${job.identity && job.identity.model !== job.model ? " (" + job.identity.model + ", " + job.identity.auth + ")" : ""} × ${job.trial}`,
    phase: job.phase,
    time:
      job.phase === "running" || job.phase === "starting"
        ? ago(job.started_at)
        : job.phase === "evaluating"
          ? ago(job.eval_started_at)
          : "",
    events: job.live?.events !== undefined && job.live?.events !== null && (job.phase === "running" || job.phase === "starting") ? String(job.live.events) : "",
    cost:
      job.cost_usd !== null
        ? `$${job.cost_usd.toFixed(2)}`
        : job.live?.cost_usd !== null && job.live?.cost_usd !== undefined
          ? `~$${job.live.cost_usd.toFixed(2)}`
          : "",
    paid: (job.paid_usd === undefined ? paid(job.live) : job.paid_usd)?.toFixed(2) ?? "—",
    kills: killRetryCell(job),
    detail: jobDetail(job),
  }));
  const headers = { job: "zadanie × model × próba", phase: "faza", time: "czas", events: "zdarz.", cost: "koszt", paid: "płatne USD", kills: "kill · retry", detail: "czynność / powód" };
  const keys = Object.keys(headers) as (keyof typeof headers)[];
  const width = Object.fromEntries(keys.map((k) => [k, Math.max(headers[k].length, ...rows.map((r) => r[k].length))])) as Record<keyof typeof headers, number>;
  const line = (r: Record<keyof typeof headers, string>) => keys.map((k) => (k === "detail" ? r[k] : r[k].padEnd(width[k]))).join("  ").trimEnd();
  lines.push("", line(headers));
  for (const row of rows) lines.push(line(row));
  return lines.join("\n");
}

function resolveRunId(root: string, given: string | undefined): string {
  if (given) {
    if (!readRun(root, given)) throw new Error(`bieg ${given} nie istnieje — bench run list`);
    return given;
  }
  const latest = listRuns(root)[0];
  if (!latest) throw new Error("brak biegów — bench run uruchamia nowy");
  return latest;
}

async function manageCommand(sub: "status" | "list" | "pause" | "resume" | "cancel", args: string[]): Promise<number> {
  let rootArg = process.cwd();
  let json = false;
  let watch = false;
  let intervalS = 5;
  let id: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === "--root") rootArg = resolve(args[++i] ?? "");
    else if (arg === "--json" && sub === "status") json = true;
    else if (arg === "--watch" && sub === "status") watch = true;
    else if (arg === "--interval" && sub === "status") intervalS = Number(args[++i]);
    else if (!arg.startsWith("--") && id === undefined && sub !== "list") id = arg;
    else {
      console.error(USAGE);
      return 2;
    }
  }
  if (!(Number.isFinite(intervalS) && intervalS > 0)) {
    console.error(USAGE);
    return 2;
  }
  const root = findInstanceRoot(rootArg);
  if (!root) {
    console.error(`error: nie znaleziono bench.config.yaml od ${rootArg} w górę — to nie jest instancja benchmarku`);
    return 1;
  }
  try {
    if (sub === "list") {
      const ids = listRuns(root);
      if (ids.length === 0) console.log("brak biegów — bench run uruchamia nowy");
      for (const runId of ids) {
        const run = readRun(root, runId) as RunState;
        const liveness = supervisorLiveness(run);
        console.log(`${runId}  ${liveness === "dead" ? `${run.status} (supervisor martwy)` : run.status}  ${runSummaryLine(run)}`);
      }
      return 0;
    }
    const runId = resolveRunId(root, id);
    if (sub === "status") {
      for (;;) {
        const run = withLegacyDiagnostics(root, readRun(root, runId) as RunState);
        const liveness = supervisorLiveness(run);
        if (json) console.log(JSON.stringify({ ...run, health: runHealth(run.jobs), supervisor: liveness }, null, 2));
        else {
          if (watch && process.stdout.isTTY) process.stdout.write("\x1b[2J\x1b[H");
          console.log(renderRun(run, liveness));
          if (!watch) console.log(statusHint(run, liveness));
        }
        if (!watch || liveness !== "alive") return 0;
        await sleep(intervalS * 1000);
      }
    }
    const run = readRun(root, runId) as RunState;
    const liveness = supervisorLiveness(run);
    if (liveness === "finished") {
      console.log(`bench run ${runId}: bieg już zakończony (${run.status}) — nowy: bench run`);
      return 0;
    }
    if (sub === "resume") {
      const config = loadConfig(root);
      for (const job of run.jobs) {
        if (!TERMINAL_PHASES.includes(job.phase)) checkIdentity(resolveModel(job.model, config), job);
      }
    }
    if (sub === "resume" && liveness === "dead") {
      // Pauza (także z bezpiecznika) przetrwała śmierć supervisora — resume ją zdejmuje.
      // Zdejmujemy ją w run.json przed startem — awaria odkryta przy odtwarzaniu stanu wyzwoli bezpiecznik od nowa.
      if (run.status === "paused") {
        if (run.breaker) appendEvent(root, runId, { event: "breaker-reset", was: run.breaker });
        run.status = "running";
        run.breaker = null;
        writeRun(root, run);
      }
      launchSupervisor(root, runId);
      console.log(`bench run ${runId}: nowy supervisor odtwarza stan z dysku — bench run status ${runId}`);
      return 0;
    }
    if (liveness === "dead") {
      if (sub === "cancel") {
        // Bez supervisora: zatrzymujemy próby w toku bezpośrednio, stan biegu zamykamy.
        for (const job of run.jobs) {
          if (job.phase === "starting" || job.phase === "running") requestStop(join(root, job.dir), "cancel", `bench run cancel ${runId}`);
          if (!TERMINAL_PHASES.includes(job.phase)) {
            job.phase = "cancelled";
            job.reason = "cancel (supervisor martwy)";
          }
        }
        run.status = "cancelled";
        run.stop_reason ??= "cancel";
        writeRun(root, run);
        appendEvent(root, runId, { event: "cancelled-without-supervisor" });
        console.log(`bench run ${runId}: anulowany (supervisor nie żył; próby w toku dostały stop)`);
        return 0;
      }
      console.error(`bench run ${runId}: supervisor nie odpowiada — najpierw bench run resume ${runId}`);
      return 1;
    }
    writeControl(root, runId, sub);
    console.log(`bench run ${runId}: ${sub} przekazane supervisorowi (stan: bench run status ${runId})`);
    return 0;
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

function statusHint(run: RunState, liveness: "alive" | "dead" | "finished"): string {
  if (liveness === "dead") return `\nnastępny krok: bench run resume ${run.id} (próby w toku kończą się same; nowy supervisor odtworzy stan z dysku)`;
  if (liveness === "alive" && run.breaker)
    return `\nnastępny krok: bieg wstrzymany przez bezpiecznik — usuń przyczynę (${run.breaker.reason}), w razie potrzeby powtórz zepsute próby (bench attempt … --force), potem bench run resume ${run.id}`;
  if (liveness === "alive") return `\nna żywo: bench run status ${run.id} --watch · log: attempts/.runs/${run.id}/supervisor.log`;
  const failed = run.jobs.filter((j) => j.phase === "failed").length;
  return failed > 0
    ? `\nnastępny krok: ${failed} nieudanych — przyczyny w kolumnie powodu i w attempts/.runs/${run.id}/jobs/; potem bench status`
    : "\nnastępny krok: bench status (komórki × modele), potem bench changes";
}

/** Biegi w toku do linii w `bench status` — tylko żywe albo martwe w trakcie. */
export function activeRunLines(root: string): string[] {
  const lines: string[] = [];
  for (const runId of listRuns(root)) {
    const run = readRun(root, runId);
    if (!run) continue;
    const liveness = supervisorLiveness(run);
    if (liveness === "finished") continue;
    lines.push(
      `  ${runId} (${liveness === "dead" ? "SUPERVISOR NIE ODPOWIADA → bench run resume " + runId : run.status}): ${runSummaryLine(run)}`,
    );
  }
  return lines;
}
