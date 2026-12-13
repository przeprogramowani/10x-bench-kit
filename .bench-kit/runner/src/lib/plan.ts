/**
 * Plan macierzy: które próby (zadanie × model × numer) trzeba jeszcze
 * wykonać. Wspólny dla `bench attempt` (top-up braków) i punktu kontrolnego
 * `bench run` (lista prób dla supervisora). Czysto dyskowy: bez silnika,
 * bez sieci, bez kosztów — zachowane próby (attempt.json) i próby w toku
 * (running.json) się liczą, niczego nie nadpisujemy.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { BenchConfig } from "../schemas/config.ts";
import { checkIdentity, resolveModel, underlyingModel, type ResolvedModel } from "./harness.ts";
import { listTaskNames, loadTask } from "./instance.ts";
import { runningMarkerState } from "./matrix.ts";
import { sanitize } from "./prepare.ts";
import { readJsonFile } from "./progress.ts";

/**
 * Marker próby w toku: running.json w katalogu próby, zapisywany PRZED
 * startem kontenera i usuwany po zapisie attempt.json. Przeterminowany
 * (started_at + timeout_s + zapas) = proces zginął bez sprzątania —
 * katalog jest odkładany do trial-<n>.aborted-<stempel>/ przy następnym
 * zajęciu numeru (artefakty częściowe zostają; opłacona praca nie ginie).
 * Marker z tej maszyny, którego proces (pid) nie żyje, też jest
 * przeterminowany — reguła wspólna z bench status (lib/matrix.ts).
 */
export function readRunningMarker(trialDir: string): "running" | "stale" | null {
  const path = join(trialDir, "running.json");
  if (!existsSync(path)) return null;
  try {
    return runningMarkerState(JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>);
  } catch {
    return "stale";
  }
}

/**
 * Stan prób komórki: `done` = zachowana (attempt.json), `running` =
 * w toku w INNYM procesie `bench attempt` (running.json bez attempt.json,
 * marker nieprzeterminowany). Marker w toku pozwala uruchamiać kilka
 * niezależnych `bench attempt` na tej samej instancji (per model, w tle,
 * na drugiej maszynie ze wspólnym drzewem) bez kolizji o trial-<n>.
 */
export function existingTrials(cellDir: string): Map<number, "done" | "running"> {
  const found = new Map<number, "done" | "running">();
  if (!statSync(cellDir, { throwIfNoEntry: false })?.isDirectory()) return found;
  for (const name of readdirSync(cellDir)) {
    const match = name.match(/^trial-(\d+)$/);
    if (!match) continue;
    const dir = join(cellDir, name);
    if (existsSync(join(dir, "attempt.json"))) found.set(Number(match[1]), "done");
    else if (readRunningMarker(dir) === "running") found.set(Number(match[1]), "running");
  }
  return found;
}

export interface PlannedCell {
  task: string;
  model: string;
  numbers: number[];
  skipped: number;
  running: number;
}

export interface MatrixPlan {
  taskNames: string[];
  models: string[];
  selected: ResolvedModel[];
  cells: PlannedCell[];
  planned: number;
  skipped: number;
  running: number;
}

export interface MatrixOptions {
  /** null = wszystkie zadania instancji. */
  tasks: string[] | null;
  /** Lista już rozstrzygnięta (defaults.models / --models / smoke). */
  models: string[];
  trials: number;
  trialIndex?: number | null;
  force?: boolean;
  /** Katalog prób; domyślnie attempts/ w korzeniu instancji. */
  outDir?: string;
}

/**
 * Top-up braków macierzy. Rzuca, gdy wybór jest niepoprawny (nieznane
 * zadanie/profil, kolizja katalogów, model sędziego = oceniany, zmieniona
 * tożsamość profilu wobec zachowanych prób, zajęta próba przy --trial-index).
 */
export function planMatrix(root: string, config: BenchConfig, opts: MatrixOptions): MatrixPlan {
  const { models, trials } = opts;
  const force = opts.force ?? false;
  const trialIndex = opts.trialIndex ?? null;
  const outDir = opts.outDir ?? join(root, "attempts");
  const allTasks = listTaskNames(root);
  const taskNames = opts.tasks ?? allTasks;
  for (const name of taskNames) {
    if (!allTasks.includes(name)) throw new Error(`nieznane zadanie: ${name}`);
  }
  if (taskNames.length === 0) throw new Error("brak zadań do uruchomienia");

  const resultsDir = join(root, "results");
  const selected = models.map(id => resolveModel(id, config));
  if (new Set(models.map(id => sanitize(id).toLowerCase())).size !== models.length)
    throw new Error("Kolizja katalogów modeli — wybierz różne nazwy profili");
  for (const spec of selected) {
    if ([".", ".."].includes(sanitize(spec.id)) || (config.model_profiles && !/[:/]/.test(spec.identity.model)))
      throw new Error(`${spec.id}: nieznany profil modelu`);
    if (spec.identity.underlying && spec.identity.underlying === underlyingModel(config.judge.model))
      throw new Error(`${spec.id}: model sędziego jest taki sam jak oceniany`);
    for (const base of [outDir, resultsDir]) {
      if (!existsSync(base)) continue;
      for (const task of readdirSync(base)) {
        const dir = join(base, task, sanitize(spec.id));
        if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
        for (const trial of readdirSync(dir).filter(t => /^trial-\d+/.test(t))) {
          for (const file of ["attempt.json", "running.json", "result.json"]) {
            const saved = readJsonFile<{ model?: string }>(join(dir, trial, file));
            if (saved?.model) checkIdentity(spec, saved);
          }
        }
      }
    }
  }

  const cells: PlannedCell[] = [];
  for (const task of taskNames) {
    for (const model of models) {
      const existing = existingTrials(join(outDir, task, sanitize(model)));
      let numbers: number[];
      if (trialIndex !== null) {
        const state = existing.get(trialIndex);
        if (state === "running") {
          throw new Error(`${task} × ${model}: próba trial-${trialIndex} jest W TOKU w innym procesie bench attempt (running.json) — poczekaj albo sprawdź \`bench status\``);
        }
        if (state === "done" && !force) {
          throw new Error(
            `${task} × ${model}: próba trial-${trialIndex} już istnieje — ` +
              "zachowane próby nie są nadpisywane; --force odkłada starą do trial-N.superseded-* i wykonuje nową",
          );
        }
        numbers = [trialIndex];
      } else {
        // Próby w toku nigdy nie są dublowane — także przy --force.
        numbers = Array.from({ length: trials }, (_, i) => i + 1).filter((n) => existing.get(n) !== "running" && (force || !existing.has(n)));
      }
      const inRange = [...existing.entries()].filter(([n]) => n <= trials);
      cells.push({
        task,
        model,
        numbers,
        skipped: force ? 0 : inRange.filter(([, s]) => s === "done").length,
        running: inRange.filter(([, s]) => s === "running").length,
      });
    }
  }
  return {
    taskNames,
    models,
    selected,
    cells,
    planned: cells.reduce((acc, c) => acc + c.numbers.length, 0),
    skipped: cells.reduce((acc, c) => acc + c.skipped, 0),
    running: cells.reduce((acc, c) => acc + c.running, 0),
  };
}

/** Jedna brakująca próba dla supervisora `bench run`. */
export interface RunPlanJob {
  task: string;
  model: string;
  identity: ResolvedModel["identity"];
  trial: number;
  timeout_s: number;
  memory_mb: number | null;
}

/** Plan biegu `bench run`: lista brakujących prób i limit wydatków. Bez prognozy kosztu. */
export interface RunPlan {
  jobs: RunPlanJob[];
  budget_usd: number | null;
  skipped: number;
  running: number;
}

export function planRun(
  root: string,
  config: BenchConfig,
  opts: { tasks: string[] | null; models: string[] | null; trials: number | null; maxCost: number | null },
): RunPlan {
  const matrix = planMatrix(root, config, {
    tasks: opts.tasks,
    models: opts.models ?? config.defaults.models,
    trials: opts.trials ?? config.defaults.trials,
  });
  const specs = new Map(matrix.models.map((model, i) => [model, matrix.selected[i]!]));
  const jobs = matrix.cells.flatMap((cell) => {
    if (cell.numbers.length === 0) return [];
    const task = loadTask(root, cell.task);
    return cell.numbers.map((trial) => ({
      task: cell.task,
      model: cell.model,
      identity: specs.get(cell.model)!.identity,
      trial,
      timeout_s: task.timeout_s,
      memory_mb: task.memory_mb ?? config.resources.memory_mb ?? null,
    }));
  });
  return { jobs, budget_usd: opts.maxCost ?? config.defaults.max_cost_usd ?? null, skipped: matrix.skipped, running: matrix.running };
}
