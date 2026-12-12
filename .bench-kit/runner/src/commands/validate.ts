/**
 * bench validate — bramka spójności instancji przed pierwszym/każdym runem.
 *
 * Sprawdza (0.2.0):
 * - bench.config.yaml i wszystkie tasks/<x>/task.yaml parsują się
 *   schematami z schemas/,
 * - każde zadanie wskazuje repo z base_repos, a referencje evaluation[]
 *   istnieją w evaluation-pool/ (rubryki judge/* zawierają parsowalny
 *   format odpowiedzi),
 * - wagi są spójne z doborem asercji (waga > 0 wymaga asercji tego typu),
 * - model sędziego jest inny niż modele oceniane,
 * - repo bazowe daje się sklonować, pinowany commit istnieje
 *   (pomijane przy --offline),
 * - zadania po dacie ważności → warning (starzenie zadań),
 * - spójność deklaracji `reference` w task.yaml (klucze ⊆ evaluation[],
 *   tylko asercje nie-LLM-owe; ważona asercja bez deklaracji → warning),
 * - `--assert`: weryfikacja referencyjna — asercje z deklaracją `reference`
 *   biegną na stanie startowym zadania (repo@pin + overlay, pusty diff)
 *   w kontenerze oceny; rozjazd z deklaracją = error. Wymaga sieci
 *   i silnika kontenerów (nie łączy się z --offline).
 *
 * Poza zakresem (kontrakt na później):
 * - migracje schematu po `bench-kit update`.
 *
 * Wyjście: lista `ok:` / `warn:` / `error:`; kod 0 gdy brak errorów
 * (warningi dopuszczalne), 1 gdy jakikolwiek error, 2 przy złym użyciu.
 */
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { BenchConfigSchema, type BenchConfig } from "../schemas/config.ts";
import { TaskSchema, type Task } from "../schemas/task.ts";
import { findInstanceRoot, listTaskNames, readYamlFile } from "../lib/instance.ts";
import { CheckFileSchema } from "../schemas/check.ts";
import { parseRubric } from "../lib/judge.ts";
import { detectEngine, ensureBaseImage, removeTree } from "../lib/containers.ts";
import { HARNESSES, resolveModel, subscriptionBlock, parseModelId, underlyingModel, unknownHarnessPrefix } from "../lib/harness.ts";
import { applyPrepare, buildStartWorkspace, runAssertions } from "../lib/reference.ts";
import { localPinClone } from "../lib/pin-source.ts";
import { gitAuthArgs } from "../lib/git-auth.ts";
import { fetchOpenRouterModelIds, openRouterCatalogId } from "../lib/pricing.ts";
import { nearest } from "../lib/attempt-path.ts";

const PLACEHOLDER_COMMIT = "0".repeat(40);

export interface Issue {
  level: "error" | "warn";
  where: string;
  message: string;
}

interface Options {
  root: string;
  offline: boolean;
  assert: boolean;
  engine: string | null;
  /** --tasks: zawęża --assert do zadań partii (schemat i sieć sprawdzane dla całej instancji). */
  tasks: string[] | null;
}

function parseArgs(args: string[]): Options | null {
  const opts: Options = { root: process.cwd(), offline: false, assert: false, engine: null, tasks: null };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--offline") opts.offline = true;
    else if (arg === "--assert") opts.assert = true;
    else if (arg === "--tasks") {
      const value = args[++i];
      if (!value) return null;
      opts.tasks = value.split(",").filter(Boolean);
    }
    else if (arg === "--engine") {
      const value = args[++i];
      if (!value) return null;
      opts.engine = value;
    } else if (arg === "--root") {
      const value = args[++i];
      if (!value) return null;
      opts.root = resolve(value);
    } else return null;
  }
  if (opts.assert && opts.offline) return null;
  if (opts.tasks && !opts.assert) return null;
  return opts;
}

/** Asercja judge/* to plik .md z co najmniej jednym parsowalnym blokiem ```json
 *  z formatem odpowiedzi. Rubryka z wagami we frontmatterze: wagi muszą
 *  sumować się do 1, a kryteria bloku formatu muszą pokrywać się z kluczami
 *  wag (total liczy runner). Bez frontmattera: stary kontrakt
 *  ({ criteria, total } — total od modelu). */
function validateRubric(path: string): string | null {
  const text = readFileSync(path, "utf8");
  const rubric = parseRubric(text);
  if (rubric.problem) return rubric.problem;
  const blocks = [...rubric.body.matchAll(/```json\s*\n([\s\S]*?)```/g)].map((m) => m[1] ?? "");
  if (blocks.length === 0) return "brak bloku ```json z formatem odpowiedzi sędziego";
  if (rubric.weights) {
    const sum = Object.values(rubric.weights).reduce((a, b) => a + b, 0);
    if (Math.abs(sum - 1) > 0.001) return `wagi frontmattera sumują się do ${sum.toFixed(4)}, oczekiwano 1`;
    const wanted = Object.keys(rubric.weights).sort();
    for (const block of blocks) {
      try {
        const parsed = JSON.parse(block) as Record<string, unknown>;
        const criteria = parsed && typeof parsed === "object" ? parsed["criteria"] : null;
        if (criteria && typeof criteria === "object" && !Array.isArray(criteria)) {
          const got = Object.keys(criteria).sort();
          if (got.length === wanted.length && got.every((k, i) => k === wanted[i])) return null;
        }
      } catch {
        // spróbuj kolejnego bloku
      }
    }
    return `żaden blok \`\`\`json nie ma criteria zgodnych z wagami frontmattera (${wanted.join(", ")})`;
  }
  for (const block of blocks) {
    try {
      const parsed = JSON.parse(block);
      if (parsed && typeof parsed === "object" && "criteria" in parsed && "total" in parsed) {
        return null;
      }
    } catch {
      // spróbuj kolejnego bloku
    }
  }
  return "żaden blok ```json nie parsuje się do formatu { criteria, total }";
}

/** `git ls-remote` — czy repo bazowe w ogóle daje się osiągnąć/sklonować. */
function checkCloneable(url: string): string | null {
  const result = spawnSync("git", [...gitAuthArgs(), "ls-remote", "--heads", url], {
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (result.status === 0) return null;
  return (result.stderr || `git ls-remote zakończone kodem ${result.status}`).trim().split("\n")[0] ?? "";
}

/** Płytki fetch konkretnego SHA do tymczasowego repo — dowód, że pin istnieje. */
function checkCommitExists(url: string, commit: string): string | null {
  const tmp = mkdtempSync(join(tmpdir(), "bench-validate-"));
  try {
    const init = spawnSync("git", ["init", "-q", tmp], { encoding: "utf8" });
    if (init.status !== 0) return "git init w katalogu tymczasowym nie powiodło się";
    const fetch = spawnSync("git", [...gitAuthArgs(), "-C", tmp, "fetch", "--depth", "1", url, commit], {
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    if (fetch.status === 0) return null;
    return (fetch.stderr || `git fetch zakończone kodem ${fetch.status}`).trim().split("\n").pop() ?? "";
  } finally {
    removeTree(tmp);
  }
}

/**
 * Id modeli routowanych przez OpenRouter (defaults.models + judge.model)
 * kontra katalog OpenRouter. Literówka w id inaczej wychodzi dopiero jako
 * opłacona próba z błędem dostawcy. Modele spoza OpenRouter — pomijane.
 */
export function checkOpenRouterIds(config: Pick<BenchConfig, "defaults" | "judge" | "model_profiles">, catalog: Set<string>): Issue[] {
  const issues: Issue[] = [];
  const entries = [
    ...config.defaults.models.map((id) => ({ field: "defaults.models", id: resolveModel(id, config).identity.model })),
    { field: "judge.model", id: config.judge.model },
  ];
  for (const { field, id } of entries) {
    const slug = openRouterCatalogId(id);
    if (slug === null || catalog.has(slug)) continue;
    const close = nearest(slug, catalog, 3);
    issues.push({
      level: "error",
      where: "bench.config.yaml",
      message: `${field}: "${id}" — modelu "${slug}" nie ma w katalogu OpenRouter${close.length ? ` (czy chodziło o: ${close.join(", ")}?)` : ""}`,
    });
  }
  return issues;
}

/** Ile id z configu sprawdza checkOpenRouterIds (0 = faza katalogu pominięta). */
function openRouterIdsIn(config: Pick<BenchConfig, "defaults" | "judge" | "model_profiles">): number {
  return [...config.defaults.models.map(id => resolveModel(id, config).identity.model), config.judge.model].filter((id) => openRouterCatalogId(id) !== null).length;
}

export async function validateCommand(args: string[]): Promise<number> {
  const opts = parseArgs(args);
  if (!opts) {
    console.error("usage: bench validate [--offline] [--assert [--tasks a,b]] [--engine docker|podman] [--root <dir>]  (--assert nie łączy się z --offline; --tasks zawęża --assert do zadań partii)");
    return 2;
  }

  const root = findInstanceRoot(opts.root);
  if (!root) {
    console.error(`error: nie znaleziono bench.config.yaml od ${opts.root} w górę — to nie jest instancja benchmarku`);
    return 1;
  }

  const issues: Issue[] = [];
  const ok = (msg: string) => console.log(`ok:    ${msg}`);
  const report = (issue: Issue) => issues.push(issue);

  // Plan faz z góry — użytkownik ma wiedzieć, co go czeka i która część
  // potrafi wisieć (sieć), zanim cokolwiek zawiśnie.
  const phases = ["schematy i spójność (lokalnie, szybkie)"];
  if (opts.offline) phases.push("sieć — POMINIĘTA (--offline)");
  else phases.push("sieć: osiągalność repo + istnienie pinów (ls-remote/fetch — najdłuższa część) + id modeli w katalogu OpenRouter");
  if (opts.assert) phases.push("referencje (--assert): asercje na stanie startowym w kontenerze");
  console.log(`bench validate — fazy:${phases.map((p, i) => `\n  ${i + 1}. ${p}`).join("")}`);
  const phase = (n: number) => console.log(`\n— faza ${n}/${phases.length}: ${phases[n - 1]} —`);
  phase(1);

  // --- bench.config.yaml ---
  let config: BenchConfig | null = null;
  try {
    const parsed = BenchConfigSchema.safeParse(readYamlFile(join(root, "bench.config.yaml")));
    if (parsed.success) {
      config = parsed.data;
      ok("bench.config.yaml parsuje się schematem");
    } else {
      report({ level: "error", where: "bench.config.yaml", message: z.prettifyError(parsed.error) });
    }
  } catch (err) {
    report({ level: "error", where: "bench.config.yaml", message: `niepoprawny YAML: ${String(err)}` });
  }

  // Porównanie po tożsamości modelu, nie po stringu: prefiks harnessu
  // (`claude-code:…`) czy routing (`openrouter/…`) nie czyni sędziego
  // innym modelem. Ten sam dostawca to ostrzeżenie — sędzia z tej samej
  // rodziny co oceniany model ma udokumentowaną skłonność do faworyzowania
  // "swoich" odpowiedzi.
  const judgeIdentity = config ? underlyingModel(config.judge.model) : null;
  for (const model of config?.defaults.models ?? []) {
    const spec = resolveModel(model, config!);
    const block = subscriptionBlock(spec);
    if (block) report({ level: "warn", where: "bench.config.yaml", message: block });
    const identity = spec.identity.underlying;
    if (model === config?.judge.model || (identity && identity === judgeIdentity)) {
      report({
        level: "error",
        where: "bench.config.yaml",
        message: `model sędziego (${config?.judge.model}) to ten sam model co oceniany "${model}" — sędzia musi być innym modelem`,
      });
    } else if (identity && judgeIdentity && identity.split("/")[0] === judgeIdentity.split("/")[0]) {
      report({
        level: "warn",
        where: "bench.config.yaml",
        message: `sędzia (${config?.judge.model}) i oceniany "${model}" są od tego samego dostawcy — ryzyko faworyzowania własnej rodziny; rozważ sędziego innego dostawcy albo diagnostykę sędziego (bench-evaluate)`,
      });
    }
  }

  for (const model of config?.defaults.models ?? []) {
    const prefix = unknownHarnessPrefix(model);
    if (prefix) {
      report({
        level: "error",
        where: "bench.config.yaml",
        message: `defaults.models: "${model}" — nieznany harness "${prefix}:" (znane: ${HARNESSES.join(", ")}; bez prefiksu = opencode)`,
      });
    }
  }
  if (config && parseModelId(config.judge.model).harness !== "opencode") {
    report({
      level: "error",
      where: "bench.config.yaml",
      message: `judge.model "${config.judge.model}" — sędzia woła API bezpośrednio (anthropic/… albo openrouter/…), bez harnessu`,
    });
  }

  const repoUrls = new Map<string, string>(config?.base_repos.map((r) => [r.name, r.url]) ?? []);

  // --- tasks/<x>/ ---
  const tasksDir = join(root, "tasks");
  const taskNames = listTaskNames(root);
  if (taskNames.length === 0) {
    // Stan świeżej instancji, nie usterka: następny krok to bench-create-task.
    console.log("info:  tasks/: brak zadań jeszcze — zdefiniuj je skillem bench-create-task (kopanie zmergowanych PR-ów)");
  }

  const tasks = new Map<string, Task>();
  for (const name of taskNames) {
    const where = `tasks/${name}`;
    if (!existsSync(join(tasksDir, name, "prompt.md"))) {
      report({ level: "error", where, message: "brak prompt.md (jedynego wejścia agenta)" });
    }
    // Wszystko w katalogu zadania wchodzi do task_hash — notatka budowy
    // (todo.md) zmienia hash i rozjeżdża erę z zachowanymi próbami.
    const stray = readdirSync(join(tasksDir, name)).filter((entry) => !["task.yaml", "prompt.md", "overlay"].includes(entry));
    if (stray.length > 0) {
      report({
        level: "warn",
        where,
        message: `poza task.yaml / prompt.md / overlay/: ${stray.join(", ")} — wchodzi do task_hash (każda zmiana = nowa era zadania); notatki trzymaj w reports/`,
      });
    }
    const taskYamlPath = join(tasksDir, name, "task.yaml");
    if (!existsSync(taskYamlPath)) {
      report({ level: "error", where, message: "brak task.yaml" });
      continue;
    }
    try {
      const parsed = TaskSchema.safeParse(readYamlFile(taskYamlPath));
      if (parsed.success) {
        tasks.set(name, parsed.data);
        ok(`${where}/task.yaml parsuje się schematem`);
      } else {
        report({ level: "error", where: `${where}/task.yaml`, message: z.prettifyError(parsed.error) });
      }
    } catch (err) {
      report({ level: "error", where: `${where}/task.yaml`, message: `niepoprawny YAML: ${String(err)}` });
    }
  }

  // --- spójność zadań: repo, asercje, wagi, starzenie ---
  const checkedRubricVersions = new Set<string>();
  const today = new Date().toISOString().slice(0, 10);
  for (const [name, task] of tasks) {
    const where = `tasks/${name}`;

    if (config && !repoUrls.has(task.repo)) {
      report({
        level: "error",
        where,
        message: `repo "${task.repo}" nie istnieje w base_repos bench.config.yaml`,
      });
    }

    const refTypes = new Set<string>();
    for (const ref of task.evaluation) {
      const [type, assertionName] = ref.split("/") as [string, string];
      refTypes.add(type);
      const assertionPath =
        type === "judge"
          ? join(root, "evaluation-pool", "judge", `${assertionName}.md`)
          : join(root, "evaluation-pool", type, assertionName);
      if (!existsSync(assertionPath)) {
        report({
          level: "error",
          where,
          message: `asercja "${ref}" nie istnieje w evaluation-pool/ (oczekiwano: ${assertionPath.slice(root.length + 1)})`,
        });
        continue;
      }
      if (type === "judge") {
        const rubricWhere = `evaluation-pool/judge/${assertionName}.md`;
        const problem = validateRubric(assertionPath);
        if (problem) {
          report({ level: "error", where: rubricWhere, message: problem });
        }
        if (!checkedRubricVersions.has(assertionName)) {
          checkedRubricVersions.add(assertionName);
          const version = parseRubric(readFileSync(assertionPath, "utf8")).version;
          if (!version && !config?.judge.rubric_version) {
            report({
              level: "error",
              where: rubricWhere,
              message: "rubryka bez `version` we frontmatterze, a config nie ma judge.rubric_version — wynik nie dostanie stempla wersji rubryki",
            });
          } else if (!version) {
            report({
              level: "warn",
              where: rubricWhere,
              message: `rubryka bez \`version\` we frontmatterze — stemplem będzie globalne judge.rubric_version ("${config?.judge.rubric_version}"); zadeklaruj wersję w rubryce, żeby jej kalibracja nie unieważniała innych zadań`,
            });
          }
        }
      } else {
        const checkPath = join(assertionPath, "check.yaml");
        if (!existsSync(checkPath)) {
          report({ level: "error", where: `evaluation-pool/${ref}`, message: "brak check.yaml (kontrakt asercji nie-LLM-owych)" });
        } else {
          try {
            const parsed = CheckFileSchema.safeParse(readYamlFile(checkPath));
            if (!parsed.success) {
              report({ level: "error", where: `evaluation-pool/${ref}/check.yaml`, message: z.prettifyError(parsed.error) });
            }
          } catch (err) {
            report({ level: "error", where: `evaluation-pool/${ref}/check.yaml`, message: `niepoprawny YAML: ${String(err)}` });
          }
        }
      }
    }

    for (const type of ["static", "tests", "e2e", "judge"] as const) {
      if (task.weights[type] > 0 && !refTypes.has(type)) {
        report({
          level: "error",
          where,
          message: `waga ${type} = ${task.weights[type]}, ale evaluation[] nie zawiera żadnej asercji ${type}/*`,
        });
      }
      if (task.weights[type] === 0 && refTypes.has(type)) {
        report({
          level: "warn",
          where,
          message: `evaluation[] zawiera asercje ${type}/*, ale ich waga = 0 — wynik będzie ignorowany`,
        });
      }
    }

    // --- deklaracje reference: klucze ⊆ evaluation[], tylko nie-LLM-owe ---
    for (const ref of Object.keys(task.reference ?? {})) {
      if (ref.startsWith("judge/")) {
        report({ level: "error", where, message: `reference deklaruje "${ref}" — dotyczy tylko asercji nie-LLM-owych (sędzia nie biegnie na referencji)` });
      } else if (!task.evaluation.includes(ref)) {
        report({ level: "error", where, message: `reference deklaruje "${ref}", którego nie ma w evaluation[]` });
      }
    }
    for (const ref of task.evaluation) {
      const type = ref.split("/")[0] as keyof Task["weights"];
      if (type !== "judge" && task.weights[type] > 0 && !task.reference?.[ref]) {
        report({
          level: "warn",
          where,
          message: `asercja "${ref}" bez deklaracji reference (pass|fail na stanie startowym) — weryfikacja referencyjna (--assert) ją pominie`,
        });
      }
    }

    if (task.expires && task.expires < today) {
      report({
        level: "warn",
        where,
        message: `zadanie przeterminowane (expires: ${task.expires}) — odśwież pin i asercje (nowa era zadania)`,
      });
    }
  }

  // --- sieć: klonowalność repo bazowych i istnienie pinów ---
  if (opts.offline) {
    phase(2);
    console.log("info:  --offline — pomijam klonowalność repo bazowych i istnienie pinów");
  } else if (config) {
    phase(2);
    // Wszystkie zarejestrowane repo, nie tylko używane przez zadania: świeża
    // instancja (zero zadań) też ma się dowiedzieć, że URL nie odpowiada.
    const usedRepos = [...repoUrls.keys()];
    const totalNet = usedRepos.length + [...tasks.values()].filter((t) => repoUrls.has(t.repo)).length;
    // Zapowiedź PRZED operacją (bez newline) + czas po niej — użytkownik
    // widzi, na czym dokładnie wisi i którym sprawdzeniem z ilu jest.
    let netDone = 0;
    const started = (label: string) => {
      netDone++;
      process.stdout.write(`net:   [${netDone}/${totalNet}] ${label} … `);
      return Date.now();
    };
    const finished = (t0: number, verdict: string) => console.log(`${verdict} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    console.log(`info:  ${usedRepos.length} repo (ls-remote) + ${totalNet - usedRepos.length} pin(ów) (płytki fetch) do sprawdzenia`);

    for (const repoName of usedRepos) {
      const url = repoUrls.get(repoName) as string;
      const repoTasks = [...tasks].filter(([, t]) => t.repo === repoName);
      let t0 = started(`base_repos/${repoName} — osiągalność (${url})`);
      const problem = checkCloneable(url);
      if (problem) {
        finished(t0, "BŁĄD");
        // Błąd musi uczyć rozwiązania: najczęstsza przyczyna na CI to prywatne
        // repo bez skonfigurowanego tokena — nazwij sekret wprost.
        const hint = process.env.BASE_REPO_TOKEN
          ? " (BASE_REPO_TOKEN jest w env — sprawdź, czy token obejmuje to repo i ma contents:read, oraz czy URL jest poprawny)"
          : " (repo prywatne? ustaw sekret BASE_REPO_TOKEN — fine-grained PAT z contents:read do repo bazowych — w repo instancji / env)";
        report({ level: "error", where: `base_repos/${repoName}`, message: `repo nieosiągalne (${url}): ${problem}${hint}` });
        netDone += repoTasks.length;
        if (repoTasks.length > 0) console.log(`info:  pomijam ${repoTasks.length} pin(ów) z ${repoName} — repo nieosiągalne`);
        continue;
      }
      finished(t0, "ok — osiągalne");

      for (const [taskName, task] of repoTasks) {
        if (task.commit === PLACEHOLDER_COMMIT) {
          t0 = started(`tasks/${taskName} — pin`);
          finished(t0, "BŁĄD (placeholder)");
          report({
            level: "error",
            where: `tasks/${taskName}`,
            message: "commit to placeholder (same zera) — przypnij realny SHA repo bazowego",
          });
          continue;
        }
        t0 = started(`tasks/${taskName} — pin ${task.commit.slice(0, 12)}…`);
        // Klon `.repos/<repo>/` z pinem = dowód bez fetchu (klon pochodzi z tego remote).
        const inLocalClone = localPinClone(root, task.repo, task.commit) !== null;
        const commitProblem = inLocalClone ? null : checkCommitExists(url, task.commit);
        if (inLocalClone) {
          finished(t0, `ok — istnieje (.repos/${task.repo})`);
        } else if (commitProblem) {
          finished(t0, "BŁĄD");
          report({
            level: "error",
            where: `tasks/${taskName}`,
            message:
              `pinowany commit ${task.commit.slice(0, 12)}… nie daje się pobrać z ${repoName}: ${commitProblem}` +
              // Fetch idzie do TMPDIR; pełny tmpfs (albo limit per użytkownik) git zgłasza jako uszkodzony pakiet.
              (/index-pack|No space left|Disk quota|write error|unable to write/i.test(commitProblem)
                ? ` — to raczej pełny dysk TMPDIR (${tmpdir()}), nie brakujący pin: sprawdź \`bench doctor\` (dysk TMPDIR) albo \`export TMPDIR=<katalog na większym dysku>\``
                : ""),
          });
        } else {
          finished(t0, "ok — istnieje");
        }
      }
    }
  }

  // --- sieć: id modeli OpenRouter w publicznym katalogu ---
  if (!opts.offline && config && openRouterIdsIn(config) > 0) {
    const t0 = Date.now();
    process.stdout.write(`net:   katalog OpenRouter — ${openRouterIdsIn(config)} id modeli … `);
    try {
      const found = checkOpenRouterIds(config, await fetchOpenRouterModelIds());
      console.log(`${found.length ? "BŁĄD" : "ok — istnieją"} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      for (const issue of found) report(issue);
    } catch (err) {
      // Katalog nieosiągalny to nie dowód złego id — ostrzeżenie, nie błąd.
      console.log(`niedostępny (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      report({
        level: "warn",
        where: "bench.config.yaml",
        message: `nie sprawdzono id modeli w katalogu OpenRouter: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  // --- weryfikacja referencyjna: asercje na stanie startowym vs deklaracje ---
  if (opts.assert && config) {
    phase(phases.length);
    const unknown = (opts.tasks ?? []).filter((name) => !tasks.has(name));
    if (unknown.length > 0) {
      report({ level: "error", where: "--tasks", message: `nie ma takich zadań: ${unknown.join(", ")} (są: ${[...tasks.keys()].join(", ")})` });
    }
    const declared = [...tasks].filter(([name, t]) => Object.keys(t.reference ?? {}).length > 0 && (!opts.tasks || opts.tasks.includes(name)));
    if (declared.length === 0) {
      console.log(
        opts.tasks
          ? `info:  --assert — wśród --tasks (${opts.tasks.join(", ")}) żadne zadanie nie deklaruje reference, nic do weryfikacji`
          : "info:  --assert — żadne zadanie nie deklaruje reference, nic do weryfikacji",
      );
    } else {
      try {
        console.log(`info:  ${declared.length} zadań(nie) z deklaracjami reference; każde = fetch pina + kontener oceny (minuty przy zimnym cache'u)`);
        process.stdout.write("info:  obraz bazowy (build/cache) … ");
        const engine = detectEngine(opts.engine);
        const imageT0 = Date.now();
        const image = ensureBaseImage(engine, root);
        console.log(`ok (${((Date.now() - imageT0) / 1000).toFixed(1)}s)`);
        let assertDone = 0;
        for (const [name, task] of declared) {
          assertDone++;
          const url = repoUrls.get(task.repo);
          if (!url || task.commit === PLACEHOLDER_COMMIT) continue; // zaraportowane wyżej
          const refs = Object.keys(task.reference ?? {}).filter((ref) => !ref.startsWith("judge/"));
          if (refs.length === 0) continue;
          console.log(`info:  [${assertDone}/${declared.length}] tasks/${name}: stan startowy ${task.repo}@${task.commit.slice(0, 12)}… (${refs.length} asercji)`);
          const overlay = join(root, "tasks", name, "overlay");
          const workspace = buildStartWorkspace(url, task.commit, existsSync(overlay) ? overlay : null, config.defaults.context_files, localPinClone(root, task.repo, task.commit));
          try {
            if (task.prepare) {
              applyPrepare(engine, image, workspace, task.prepare, {
                depsCache: config.evaluation.deps_cache,
                memoryMb: task.memory_mb ?? config.resources.memory_mb ?? null,
                pidsLimit: config.resources.pids_limit ?? null,
              });
            }
            const outcomes = runAssertions(engine, root, image, workspace, refs, null, {
              depsCache: config.evaluation.deps_cache,
              memoryMb: task.memory_mb ?? config.resources.memory_mb ?? null,
              pidsLimit: config.resources.pids_limit ?? null,
            });
            for (const ref of refs) {
              const expectation = (task.reference ?? {})[ref];
              const outcome = outcomes[ref];
              const passes = (outcome?.score ?? 0) >= 1;
              if ((expectation === "pass") === passes) {
                ok(`tasks/${name}: ${ref} na stanie startowym zgodnie z deklaracją (${expectation})`);
              } else {
                const failed = outcome?.checks.filter((c) => c.exit !== 0).map((c) => `${c.name}: exit ${c.exit}`).join("; ");
                report({
                  level: "error",
                  where: `tasks/${name}`,
                  message: `asercja "${ref}" na stanie startowym ${passes ? "przechodzi" : "nie przechodzi"}, a deklaracja mówi "${expectation}"${failed ? ` (${failed})` : ""} — popraw asercję, overlay albo deklarację`,
                });
              }
            }
          } finally {
            // Artefakty task.prepare tworzy kontener — mogą nie należeć do użytkownika hosta.
            removeTree(workspace, { engine, image });
          }
        }
      } catch (err) {
        report({ level: "error", where: "--assert", message: `weryfikacja referencyjna nie doszła do skutku: ${err instanceof Error ? err.message : String(err)}` });
      }
    }
  }

  // --- podsumowanie ---
  for (const issue of issues.filter((i) => i.level === "warn")) {
    console.log(`warn:  [${issue.where}] ${issue.message}`);
  }
  for (const issue of issues.filter((i) => i.level === "error")) {
    console.error(`error: [${issue.where}] ${issue.message}`);
  }
  const errors = issues.filter((i) => i.level === "error").length;
  const warns = issues.length - errors;
  console.log(`\nbench validate: ${errors} error(ów), ${warns} warning(ów)`);
  return errors > 0 ? 1 : 0;
}
