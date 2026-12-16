import { Interruption } from "../lib/quota.ts";
import { Identity, Billing } from "../lib/billing.ts";
import { z } from "zod";

/**
 * Schemat attempt.json — metadane ZACHOWANEJ PRÓBY, jedyny punkt styku
 * między wykonaniem (`bench attempt`) a oceną (`bench evaluate` /
 * procedura rate-attempt skilla bench-evaluate). Pełny kontrakt katalogu próby (pliki, gwarancje,
 * wersjonowanie): .bench-kit/ATTEMPT_FORMAT.md.
 *
 * Katalog próby: attempts/<zadanie>/<model-sanitized>/trial-<n>/
 * - attempt.json, patch.diff, agent.log, metrics.json, execution.json
 *   — commitowane (KB),
 * - workspace/ — stan /workspace po pracy agenta, trzymany POZA gitem
 *   (.gitignore) — surowiec dla sędziego-z-narzędziami.
 *
 * Próba raz opłacona nigdy nie jest wyrzucana: re-run przenosi stary
 * katalog do trial-<n>.superseded-<stempel>/, nie kasuje go.
 */

export const ATTEMPT_FORMAT_VERSION = 1;

/**
 * Harness zatrzymany po zdarzeniu końcowym (docker/session-end.mjs): CLI
 * wypisało wynik sesji, ale proces nie zszedł. Wynik próby pochodzi ze
 * zdarzenia (`result_error`), nie z kodu wyjścia po sygnale.
 * `source: "reclassify"` = próba zachowana przed poprawką, przeklasyfikowana
 * przez `bench attempt --reclassify` (result_at / grace_s nieznane).
 */
export const StoppedAfterResultSchema = z.object({
  /** Chwila zdarzenia końcowego (mtime agent.log w chwili wykrycia); null = nieznana. */
  result_at: z.string().nullable(),
  /** Ile sekund ciszy po zdarzeniu strażnik odczekał przed SIGINT; null = nieznane. */
  grace_s: z.number().nonnegative().nullable(),
  /** Zdarzenie końcowe zgłosiło błąd (is_error / turn.failed / status ≠ SUCCESS). */
  result_error: z.boolean(),
  subtype: z.string().nullable().optional(),
  /** Pełny czas życia procesu agenta (z czekaniem po wyniku), s. */
  process_wall_s: z.number().nonnegative(),
  source: z.enum(["watcher", "reclassify"]).optional(),
});

export const ExecutionSchema = z.object({
  agent_exit: z.number().int(),
  timed_out: z.boolean(),
  /** Czas sesji agenta; przy stopped_after_result — do zdarzenia końcowego. */
  wall_duration_s: z.number().min(0),
  /** null / brak = agent zszedł sam (albo timeout / zatrzymanie). */
  stopped_after_result: StoppedAfterResultSchema.nullable().optional(),
});

/**
 * One SIGKILL of the agent within a trial (the first one is retried).
 * oom_killed = the engine's State.OOMKilled for that container; null =
 * unreadable (older engine, container already gone).
 */
export const SignalKillSchema = z.object({
  attempt: z.number().int().positive(),
  agent_exit: z.number().int().nullable(),
  signal_name: z.string(),
  oom_killed: z.boolean().nullable(),
});
export type SignalKill = z.infer<typeof SignalKillSchema>;

export const AttemptSchema = z.object({
  /** Wersja formatu zachowanej próby (ATTEMPT_FORMAT.md). */
  format: z.number().int().positive(),
  task: z.string().min(1),
  /** Identyfikator modelu z prefiksem harnessu (lib/harness.ts); bez prefiksu = OpenCode. */
  model: z.string().min(1),
  identity: Identity.optional(),
  quota: Interruption.optional(),
  billing: Billing.optional(),
  paid_usd: z.number().nonnegative().nullable().optional(),
  paid_source: z.enum(["estimate", "covered", "metered"]).nullable().optional(),
  /**
   * Harness próby: CLI, jego pinowana wersja i routing dostawcy. Brak
   * pola = próba sprzed wprowadzenia harnessów (OpenCode).
   */
  harness: z
    .object({
      name: z.enum(["opencode", "claude-code", "codex", "antigravity"]),
      version: z.string().min(1),
      route: z.enum(["native", "openrouter"]),
      /** Id of the CLI image the attempt ran with. Absent = attempt from before per-CLI images. */
      image_id: z.string().min(1).optional(),
    })
    .optional(),
  /**
   * Pliki instrukcji projektu zastane przez agenta (AGENTS.md, CLAUDE.md…)
   * i polityka wyrównania (defaults.context_files). null = trial.sh nie
   * zapisał listy; brak pola = próba sprzed wprowadzenia.
   */
  context_files: z
    .object({ present: z.array(z.string()), policy: z.enum(["unified", "native"]) })
    .nullable()
    .optional(),
  /** Numer próby, licząc od 1. */
  trial: z.number().int().positive(),
  /** Obraz zadania użyty w próbie (odtwarzalny z task.yaml). */
  image: z.string().min(1),
  /** null / brak = bez awarii (null zapisuje m.in. ręczna re-klasyfikacja). */
  failure_kind: z.enum(["quota", "stopped", "signal", "provider", "harness", "container", "timeout"]).nullable().optional(),
  idle_s: z.number().nonnegative().nullable().optional(),
  environment_id: z.string().min(1).optional(),
  /**
   * Toolchain fingerprint of the base image (lib/environment.ts →
   * toolchainFingerprint): `*_VERSION` declarations of the image config and
   * the environment/ hash. Equal `id` with a different `environment_id` =
   * the same toolchain in a rebuilt image. Absent = attempt from before 0.47.0.
   */
  toolchain: z.object({
    id: z.string().min(1),
    declared: z.record(z.string(), z.string()),
    environment: z.string().nullable(),
  }).optional(),
  /** Commit startowy workspace'u (punkt odniesienia patch.diff). */
  start_sha: z.string().regex(/^[0-9a-f]{40}$/),
  /** Pinowany commit repo bazowego z task.yaml w chwili próby. */
  pinned_commit: z.string().regex(/^[0-9a-f]{40}$/),
  /**
   * SHA-256 katalogu zadania W CHWILI WYKONANIA — ocena porównuje go
   * z bieżącym: rozjazd znaczy, że zadanie zmieniło się po próbie
   * (wynik wyląduje w erze innej niż intencja próby).
   */
  task_hash: z.string().regex(/^[0-9a-f]{64}$/),
  /** Wersja kitu, którym wykonano próbę (informacyjnie). */
  kit_version: z.string().min(1),
  started_at: z.string().min(1),
  finished_at: z.string().min(1),
  timeout_s: z.number().int().positive(),
  /** Limit pamięci kontenera próby (MiB); null = bez jawnego limitu. */
  memory_limit_mb: z.number().int().positive().nullable(),
  /** Awaria infrastruktury / kill zasobowy — próba nieoceniana. */
  infra_failure: z.boolean(),
  provider_error: z.boolean(),
  resource_kill: z.boolean(),
  /**
   * Próba zatrzymana na żądanie (stop.json: budżet supervisora `bench run`,
   * `bench run cancel`) — artefakty częściowe zachowane, infra_failure
   * true (bez oceny). null / brak pola = nie zatrzymywana.
   */
  stopped: z.object({ reason: z.string(), requested_at: z.string(), by: z.string() }).nullable().optional(),
  /** Liczba podejść (retry przy awarii providera / kill'u sygnałem). */
  attempts: z.number().int().positive(),
  /**
   * Every SIGKILL of the agent in this trial, retried ones included. A trial
   * that succeeded on retry still carries its first kill here. Absent =
   * attempt from before this field.
   */
  signal_kills: z.array(SignalKillSchema).optional(),
  execution: ExecutionSchema.nullable(),
  /**
   * false = kopia workspace/ po próbie nie powiodła się (pełny dysk) —
   * patch.diff i metryki są całe, sędzia-z-narzędziami nie ma czego badać.
   * Brak pola = starsze próby (zachowany).
   */
  workspace_preserved: z.boolean().optional(),
  /**
   * Ślad re-klasyfikacji (`bench attempt --reclassify`): pierwotna
   * klasyfikacja (`from`: infra_failure, failure_kind, idle_s, execution),
   * powód, wersja kitu i chwila. Obiekt luźny — przyjmuje też ślad
   * ręcznej re-klasyfikacji operatora (np. pole `by`). Brak pola =
   * klasyfikacja z chwili wykonania.
   */
  reclassified: z
    .looseObject({
      from: z.record(z.string(), z.unknown()),
      reason: z.string().min(1),
      kit_version: z.string().min(1).optional(),
      at: z.string().min(1),
    })
    .optional(),
});

export type Attempt = z.infer<typeof AttemptSchema>;
