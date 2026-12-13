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

export const ExecutionSchema = z.object({
  agent_exit: z.number().int(),
  timed_out: z.boolean(),
  wall_duration_s: z.number().min(0),
});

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
  failure_kind: z.enum(["stopped", "signal", "provider", "harness", "container", "timeout"]).optional(),
  idle_s: z.number().nonnegative().nullable().optional(),
  environment_id: z.string().min(1).optional(),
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
  execution: ExecutionSchema.nullable(),
  /**
   * false = kopia workspace/ po próbie nie powiodła się (pełny dysk) —
   * patch.diff i metryki są całe, sędzia-z-narzędziami nie ma czego badać.
   * Brak pola = starsze próby (zachowany).
   */
  workspace_preserved: z.boolean().optional(),
});

export type Attempt = z.infer<typeof AttemptSchema>;
