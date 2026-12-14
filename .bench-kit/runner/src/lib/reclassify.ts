/**
 * Re-klasyfikacja zachowanej próby: "zawieszenie harnessu" po zdarzeniu
 * końcowym → zwykłe zakończenie (`bench attempt --reclassify <katalog>`).
 *
 * Przed poprawką strażnika końca sesji (docker/session-end.mjs) próba,
 * w której CLI wypisało wynik sesji, a proces nie zszedł, czekała na
 * watchdog runnera (15 min) i była zapisywana jako awaria harnessu
 * (`failure_kind: "harness"`, `infra_failure: true`) — bez oceny, choć
 * praca była skończona. Ta funkcja odtwarza wynik z zachowanego strumienia
 * TĄ SAMĄ logiką co strażnik na żywo (`finalEvent`): zdarzenie końcowe
 * bez błędu jako ostatnie zdarzenie agent.log, bez zadań w tle w toku,
 * a potem cisza = sesja zakończona.
 *
 * Zmienia wyłącznie attempt.json: `infra_failure: false`, bez
 * `failure_kind`, `execution` z czasem ze zdarzenia końcowego
 * i `stopped_after_result.source: "reclassify"`, a pierwotną klasyfikację
 * zapisuje w `reclassified` (from + powód + wersja kitu + chwila) — nic nie
 * znika po cichu. patch.diff, agent.log, metrics.json, execution.json
 * (surowy zapis trial.sh) i container.log zostają nietknięte.
 *
 * Odmawia (wyjątek z powodem), gdy próba nie jest takim przypadkiem: brak
 * zdarzenia końcowego bez błędu, inna awaria niż zawieszenie, metryki nie
 * ze zdarzenia końcowego, próba w toku albo już przeklasyfikowana.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { AttemptSchema } from "../schemas/attempt.ts";
import { writeJsonAtomic } from "./progress.ts";

export interface FinalEvent {
  harness: string;
  subtype: string | null;
  is_error: boolean;
  duration_s: number | null;
}
export type FinalEventFn = (harness: string, log: string) => FinalEvent | null;

/** `finalEvent` strażnika z kontenera — jedna logika dla biegu na żywo i dla dysku. */
export async function loadFinalEvent(root: string): Promise<FinalEventFn> {
  const mod = await import(pathToFileURL(join(root, ".bench-kit", "docker", "session-end.mjs")).href);
  return mod.finalEvent as FinalEventFn;
}

/** Pierwsza linia container.log przy zawieszeniu wykrytym przez watchdog runnera (commands/attempt.ts). */
const STALL_PATTERN = /^awaria harnessu \([^)]*\): zawieszenie\b/;

export const RECLASSIFY_REASON =
  "harness zawieszony po zdarzeniu końcowym (wynik sesji bez błędu jako ostatnie zdarzenie agent.log, potem cisza do watchdoga) — sesja zakończona, nie awaria harnessu";

const readJson = (path: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
};

/**
 * Przeklasyfikowuje próbę w `trialDir`; zwraca nowy attempt.json (już zapisany).
 * Rzuca Error z powodem odmowy, gdy przypadek się nie zgadza.
 */
export function reclassifyStalledAttempt(
  trialDir: string,
  kitVersion: string,
  finalEvent: FinalEventFn,
  now: Date = new Date(),
): Record<string, unknown> {
  const attemptPath = join(trialDir, "attempt.json");
  const attempt = readJson(attemptPath);
  if (!attempt) throw new Error(`brak albo nieczytelny attempt.json w ${trialDir}`);
  if (existsSync(join(trialDir, "running.json"))) throw new Error("próba w toku (running.json) — re-klasyfikacja tylko zachowanej próby");
  if (attempt.reclassified) throw new Error("próba już przeklasyfikowana (attempt.json → reclassified)");
  const parsed = AttemptSchema.safeParse(attempt);
  if (!parsed.success) throw new Error(`attempt.json niezgodny ze schematem: ${parsed.error.issues[0]?.message ?? "?"}`);
  const meta = parsed.data;

  const containerLog = existsSync(join(trialDir, "container.log")) ? readFileSync(join(trialDir, "container.log"), "utf8") : "";
  if (meta.failure_kind !== "harness" || meta.infra_failure !== true || !STALL_PATTERN.test(containerLog.split("\n")[0] ?? "")) {
    throw new Error(
      `to nie jest zawieszenie harnessu (failure_kind: ${meta.failure_kind ?? "brak"}, infra_failure: ${meta.infra_failure}; ` +
        "pierwsza linia container.log nie mówi o zawieszeniu) — nic do przeklasyfikowania",
    );
  }
  if (meta.stopped || meta.provider_error || meta.resource_kill) throw new Error("próba zatrzymana / z błędem providera / zabita sygnałem — nie zawieszenie");

  const harness = meta.harness?.name ?? "opencode";
  const logPath = join(trialDir, "agent.log");
  if (!existsSync(logPath)) throw new Error("brak agent.log — nie ma z czego odtworzyć wyniku sesji");
  const final = finalEvent(harness, readFileSync(logPath, "utf8"));
  if (!final) {
    throw new Error(
      `agent.log nie kończy się zdarzeniem końcowym ${harness} (albo zadania w tle były w toku) — to prawdziwe zawieszenie, klasyfikacja zostaje`,
    );
  }
  if (final.is_error) throw new Error(`zdarzenie końcowe zgłasza błąd (${final.subtype ?? "?"}) — brak wyniku sesji bez błędu, klasyfikacja zostaje`);

  // Koszt i tokeny muszą pochodzić ze zdarzenia końcowego (adapter metryk czytał je przed zabiciem).
  const metrics = readJson(join(trialDir, "metrics.json"));
  if (!metrics || metrics.incomplete === true) throw new Error("metrics.json brak albo niekompletny — koszt nie pochodzi ze zdarzenia końcowego");
  if (harness === "claude-code" && metrics.result_subtype == null) {
    throw new Error("metrics.json nie pochodzi z linii result (brak result_subtype) — koszt nie ze zdarzenia końcowego");
  }

  const original = meta.execution ?? null;
  const processWall = original?.wall_duration_s ?? 0;
  const sessionS = final.duration_s ?? (typeof metrics.duration_s === "number" ? metrics.duration_s : null) ?? processWall;
  const execution = {
    agent_exit: original?.agent_exit ?? 0,
    timed_out: false,
    wall_duration_s: Math.min(sessionS, processWall || sessionS),
    stopped_after_result: {
      result_at: null,
      grace_s: null,
      result_error: false,
      subtype: final.subtype,
      process_wall_s: processWall,
      source: "reclassify" as const,
    },
  };

  const { failure_kind: failureKind, ...rest } = attempt;
  const next: Record<string, unknown> = {
    ...rest,
    infra_failure: false,
    execution,
    reclassified: {
      from: {
        infra_failure: meta.infra_failure,
        failure_kind: (failureKind as string | undefined) ?? null,
        idle_s: meta.idle_s ?? null,
        execution: original,
      },
      reason: RECLASSIFY_REASON,
      kit_version: kitVersion,
      at: now.toISOString(),
    },
  };
  const check = AttemptSchema.safeParse(next);
  if (!check.success) throw new Error(`re-klasyfikacja dałaby niepoprawny attempt.json: ${check.error.issues[0]?.message ?? "?"}`);
  writeJsonAtomic(attemptPath, next);
  return next;
}
