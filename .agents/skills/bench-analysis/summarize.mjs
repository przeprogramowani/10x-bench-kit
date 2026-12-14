#!/usr/bin/env node
/**
 * bench-analysis: deterministyczna ekonomia i statystyka decyzji.
 *
 * Czyta WYŁĄCZNIE drzewa śledzone przez gita — `results/**\/result.json`
 * (wynik, koszt, czas, stemple) oraz `attempts/**\/patch.diff` (koszt
 * przeglądu). Dzięki temu działa po `git clone`, bez `workspace/`.
 *
 * Nic tu nie ocenia i nic nie pisze do results/ — liczby mają być
 * powtarzalne, a nie wyprowadzane w czacie na nowo przy każdym pytaniu.
 *
 * Per zadanie × model: zaliczenia wg bramki z result.json (`passed`),
 * TYLKO z bieżącej ery zadania (inne ery liczone osobno, nigdy mieszane),
 * pass^k, wykluczone próby (awarie infrastruktury — widoczne, nie
 * przemilczane), koszt nieznany jako nieznany. Ponad zadaniami
 * (analytics.mjs): widok klasa × model z jednostką = zadanie, porównania
 * parowe modeli na wspólnych zadaniach, rozdzielczość (ile zadań na jaką
 * różnicę), a po niej JAKOŚĆ zaliczonej pracy i CENA — gdy skuteczność
 * modeli się nie różni (sufit), decyzja idzie po nich.
 *
 *   node summarize.mjs --root <instancja> [--judge-noise 0.1] …
 *
 *   node summarize.mjs --root <instancja> [--task <slug>] [--out <plik.json>] [--html <plik.html>]
 *   node summarize.mjs --root <instancja> --exec <plik.html> [--editorial <plik.json>] [--lang en|pl]
 *
 * --exec to widok dla zarządu (executive.mjs, EDITORIAL.md), --html to widok
 * szczegółowy (wspólny szablon leaderboardu). Oba z tego samego JSON-a.
 *
 * Nagłówek strony jest treścią redakcyjną, nie wynikiem — ustawia się go
 * flagami --title / --lede / --eyebrow. Bez nich strona bierze neutralne
 * domyślne teksty z szablonu; mechanikę oceniania opisuje sekcja
 * "jak to czytać", więc nagłówek nie musi jej powtarzać.
 */
import { readFileSync, readdirSync, existsSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  bootstrapMean, checklistSummary, classifyEnvironment, classView, closestFlip, DEFAULT_FACETS, excludedKind, failureCategory,
  guardReason, pairedComparisons, pairedScores, parseBacklogMeta, passHatK, plural, QUALITY_CRITERIA, resolvableGap, rubricDeclarations,
  tasksNeeded, verdictNarrative,
} from "./analytics.mjs";
import { editorialProblems, firstSentence, renderExecutive, STRINGS } from "./executive.mjs";

const argv = process.argv.slice(2);
const arg = (name, fallback = null) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const root = arg("--root", process.cwd());
const onlyTask = arg("--task");
const outPath = arg("--out");
const htmlPath = arg("--html");
// Widok dla zarządu (domyślny produkt skilla): treść redakcyjna z pliku
// (EDITORIAL.md), liczby wyłącznie z tego JSON-a; język stałych tekstów.
const execPath = arg("--exec");
const editorialPath = arg("--editorial");
const execLang = arg("--lang", "en");
if (execPath && !STRINGS[execLang]) {
  console.error(`error: --lang ${execLang} — znane języki: ${Object.keys(STRINGS).join(", ")}`);
  process.exit(2);
}
let editorial = {};
if (editorialPath) {
  try {
    editorial = JSON.parse(readFileSync(editorialPath, "utf8"));
  } catch (e) {
    console.error(`error: --editorial ${editorialPath}: ${e.message}`);
    process.exit(2);
  }
  const problems = editorialProblems(editorial);
  if (problems.some((p) => p.startsWith("the editorial file must"))) {
    console.error(`error: --editorial ${editorialPath}: ${problems.join("; ")}`);
    process.exit(2);
  }
  for (const p of problems) console.error(`warning: --editorial ${editorialPath}: ${p}`);
}
const headTitle = arg("--title");
const headLede = arg("--lede");
const headEyebrow = arg("--eyebrow");
// Szum sędziego: różnica ocen jednej próby między dwiema ocenami tym samym
// sędzią. 0.1 to rozrzut zmierzony na re-ocenach; instancja, która zmierzy
// własny (bench evaluate tej samej próby dwa razy), podaje go tu.
const judgeNoiseArg = arg("--judge-noise");
// Pytanie, które rozstrzyga ta analiza — nadpisuje pole Decision z backlogu.
const questionArg = arg("--question");
// Operator potwierdził, że różne obrazy prób sprzed 0.47.0 (bez zapisu
// toolchainu) to ten sam toolchain — np. sama przebudowa kitu.
const environmentVerified = argv.includes("--environment-verified");
const JUDGE_NOISE = judgeNoiseArg === null ? 0.1 : Number(judgeNoiseArg);

const dirs = (p) =>
  existsSync(p) ? readdirSync(p).filter((d) => statSync(join(p, d)).isDirectory()) : [];

/** pass_threshold bez zależności yaml — jedno pole, prosty odczyt. */
function passThreshold() {
  const cfg = join(root, "bench.config.yaml");
  if (!existsSync(cfg)) return 0.7;
  const m = readFileSync(cfg, "utf8").match(/^\s*pass_threshold:\s*([0-9.]+)/m);
  return m ? Number(m[1]) : 0.7;
}

/** Przedział Wilsona 95% — po to, by „nierozróżnialne" było twierdzeniem, nie wrażeniem. */
function wilson(k, n) {
  if (n === 0) return { lo: 0, hi: 1 };
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z / d) * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Koszt przeglądu: ile diffu ląduje na biurku człowieka. Nigdy nie wchodzi do scoringu. */
function reviewBurden(attemptDir) {
  const p = join(attemptDir, "patch.diff");
  if (!existsSync(p)) return null;
  const lines = readFileSync(p, "utf8").split("\n");
  let files = 0, added = 0, removed = 0;
  for (const l of lines) {
    if (l.startsWith("+++ ")) files++;
    else if (l.startsWith("+") && !l.startsWith("+++")) added++;
    else if (l.startsWith("-") && !l.startsWith("---")) removed++;
  }
  return { files, added, removed };
}

/**
 * Rozmiar zmiany w liniach, osobno kod i testy. Testy i snapshoty nie
 * są "objętością" rozwiązania — liczą się osobno, bo dopisanie testów to
 * zaleta, nie koszt. Pliki generowane (lockfile, go.sum) pomijamy.
 */
const isTestFile = (f) =>
  /(^|\/)(__tests__|__snapshots__|tests?|spec|specs|testdata|e2e|e2e-tests|fixtures)\//.test(f) ||
  /([._-](test|spec)\.[^/]+|_test\.go|\.snap)$/.test(f);
const isGeneratedFile = (f) => /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|go\.sum|Cargo\.lock|poetry\.lock|uv\.lock)$/.test(f);
function diffStats(perFile) {
  const out = { prod_lines: 0, test_lines: 0, prod_files: [], test_files: 0 };
  for (const [f, lines] of perFile) {
    if (isGeneratedFile(f)) continue;
    if (isTestFile(f)) {
      out.test_lines += lines;
      out.test_files++;
    } else {
      out.prod_lines += lines;
      out.prod_files.push(f);
    }
  }
  return out;
}
function patchFiles(text) {
  const perFile = new Map();
  let cur = null;
  for (const l of text.split("\n")) {
    const head = l.match(/^diff --git a\/.* b\/(.*)$/);
    if (head) {
      cur = head[1];
      perFile.set(cur, 0);
    } else if (cur && !l.startsWith("+++") && !l.startsWith("---") && (l.startsWith("+") || l.startsWith("-"))) {
      perFile.set(cur, perFile.get(cur) + 1);
    }
  }
  return perFile;
}

const threshold = passThreshold();
const backlogPath = join(root, "tasks", "backlog.md");
const backlogMeta = existsSync(backlogPath) ? parseBacklogMeta(readFileSync(backlogPath, "utf8")) : new Map();

/**
 * Zmiana referencyjna (zmergowany commit z backlogu albo raportu budowy)
 * z lokalnego klonu `.repos/<repo>` — skala, do której przykładamy rozmiar
 * diffu modelu. Bez klonu lub SHA: null z powodem, nigdy zgadywanie.
 */
function referenceDiff(task) {
  // Rodzaj referencji z backlogu (pole "Reference kind"); brak = code.
  // Metryki kodu (rozmiar wobec referencji, linie testów, pliki poza
  // referencją) mają sens tylko przy referencyjnej ZMIANIE KODU.
  const kind = backlogMeta.get(task)?.reference_kind ?? "code";
  if (kind !== "code") {
    return { sha: backlogMeta.get(task)?.reference ?? null, kind, code_metrics: false, reason: `rodzaj referencji "${kind}" — metryki kodu nie dotyczą tego zadania` };
  }
  return { kind, code_metrics: true, ...referenceCodeDiff(task) };
}
function referenceCodeDiff(task) {
  const yaml = readIf(join(root, "tasks", task, "task.yaml")) ?? "";
  const repo = yaml.match(/^repo:\s*["']?([^"'\s#]+)/m)?.[1] ?? null;
  const report = (readIf(join(root, "reports", `${task}-build.md`)) ?? "").replace(/\s+/g, " ");
  const sha = backlogMeta.get(task)?.reference ?? report.match(/reference ([0-9a-f]{40})/)?.[1] ?? null;
  if (!sha) return { sha: null, reason: "brak SHA referencji w backlogu i raporcie budowy" };
  const clone = repo ? join(root, ".repos", repo) : null;
  if (!clone || !existsSync(clone)) return { sha, reason: `brak klonu .repos/${repo ?? "?"}` };
  const run = spawnSync("git", ["-C", clone, "show", "--numstat", "--format=", "--no-renames", sha], { encoding: "utf8", maxBuffer: 256 << 20 });
  if (run.status !== 0) return { sha, reason: `git show ${sha.slice(0, 12)} nie powiódł się (płytki klon? git fetch origin ${sha})` };
  const perFile = new Map();
  for (const line of run.stdout.split("\n")) {
    const m = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
    if (m) perFile.set(m[3], (Number(m[1]) || 0) + (Number(m[2]) || 0));
  }
  const st = diffStats(perFile);
  return { sha, prod_lines: st.prod_lines, test_lines: st.test_lines, prod_files: st.prod_files.length, files: st.prod_files };
}

// --- jak oceniane jest zadanie: bramki z task.yaml, kryteria z rubryki ---
// Odczyt bez zależności yaml, jak reszta tego pliku: interesuje nas lista
// asercji, wagi składowych i wagi kryteriów — nic więcej.
const readIf = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
const yamlBlock = (text, key) =>
  text.match(new RegExp(`^${key}:\\s*\\n((?:[ \\t]+.*\\n?)*)`, "m"))?.[1] ??
  text.match(new RegExp(`^${key}:\\s*([\\[{].*)$`, "m"))?.[1] ??
  "";

function taskSpec(task) {
  const text = readIf(join(root, "tasks", task, "task.yaml"));
  if (!text) return null;
  const evaluation = [...yamlBlock(text, "evaluation").matchAll(/["']?((?:static|tests|e2e|judge)\/[A-Za-z0-9._-]+)/g)].map((m) => m[1]);
  const weights = { static: 0, tests: 0, e2e: 0, judge: 0 };
  for (const m of yamlBlock(text, "weights").matchAll(/(static|tests|e2e|judge)\s*:\s*([0-9.]+)/g)) weights[m[1]] = Number(m[2]);
  return { evaluation, weights };
}

function gateSpec(ref, task, weights) {
  const [type, name] = ref.split("/");
  const checkYaml = readIf(join(root, "evaluation-pool", type, name, "check.yaml")) ?? "";
  const commands = [...checkYaml.matchAll(/^\s*-\s*name:\s*["']?([^"'\n#]+?)["']?\s*$/gm)].map((m) => m[1]);
  // Guard z wagą 0 liczy się do sumy jakości, ale nie blokuje zaliczenia.
  const gate = weights[type] > 0;
  // Guard opisuje się sam: blok komentarza na początku check.yaml (pierwsze
  // zdanie) wygrywa z domyślnym opisem rodzaju — zadanie nie-kodowe nie
  // dostaje opisu "testy z PR-a", jeśli jego guard mówi, co naprawdę sprawdza.
  const header = (checkYaml.match(/^(?:[ \t]*#.*\r?\n)+/)?.[0] ?? "").replace(/^[ \t]*#[ \t]?/gm, "").replace(/\s+/g, " ").trim();
  const declared = header ? (header.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? header) : null;
  if (declared && type === "tests" && name === `${task}-pr`) {
    return { ref, gate, label: "ukryty guard zadania", what: declared, declared: true };
  }
  if (type === "tests" && name === `${task}-pr`) {
    return {
      ref, gate, label: "testy z PR-a",
      what: "Testy, które autor napisał razem z oryginalną zmianą. Agent ich nie widzi. Na starcie są czerwone, poprawne rozwiązanie je zazielenia.",
    };
  }
  const kind = {
    static: "Lint, typy albo build repo",
    tests: "Testy repo, które przechodziły przed zmianą — nic nie może przestać działać",
    e2e: "Scenariusze e2e w przeglądarce",
  }[type];
  const listed = commands.filter((c) => c !== name);
  return { ref, gate, label: name, what: kind + (listed.length ? `: ${listed.join(", ")}` : "") + "." };
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function rubricSpec(ref) {
  const text = readIf(join(root, "evaluation-pool", "judge", `${ref.split("/")[1]}.md`));
  if (!text) return null;
  const front = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
  const body = text.slice(text.indexOf("---", 3) + 3);
  const version = front.match(/^version:\s*["']?([^"'\s]+)/m)?.[1] ?? null;
  const criteria = [...yamlBlock(front, "weights").matchAll(/^\s+([A-Za-z0-9_-]+):\s*([0-9.]+)/gm)].map(([, name, w]) => {
    // Opis kryterium = tekst po "**nazwa** (waga …) —" do kotwic albo
    // następnego kryterium. Pierwsze zdanie idzie na stronę, całość do dymka.
    const raw = body.match(
      new RegExp(`\\*\\*${escRe(name)}\\*\\*[^\\n]*?[—–]\\s*([\\s\\S]*?)(?=\\n\\s*-\\s|\\n\\s*\\d+\\.\\s+\\*\\*|\\n#|$)`),
    )?.[1] ?? "";
    const full = raw.replace(/\s+/g, " ").replace(/\s*(Kotwice|Anchors):?\s*$/i, "").trim();
    const first = full.split(/(?<=\?)\s|;\s|(?<=\.)\s(?=[A-ZĄĆĘŁŃÓŚŹŻ])/)[0] ?? full;
    const question = first.charAt(0).toUpperCase() + first.slice(1);
    return { name, weight: Number(w), question, full };
  });
  // Deklaracje rubryki: fasety jakości i lista kontrolna. Bez `facets`
  // fasetami jest domyślny zestaw kodowy — o ile rubryka ma te kryteria.
  const declared = rubricDeclarations(front);
  const names = new Set(criteria.map((c) => c.name));
  const facets = declared.facets ? declared.facets.filter((f) => names.has(f)) : DEFAULT_FACETS.filter((f) => names.has(f));
  return {
    ref, version, criteria,
    facets,
    facets_source: declared.facets ? "rubric" : "default",
    checklist: declared.checklist,
  };
}

function evaluationSpec(task) {
  const spec = taskSpec(task);
  if (!spec) return null;
  const judgeRef = spec.weights.judge > 0 ? spec.evaluation.find((r) => r.startsWith("judge/")) : null;
  return {
    gates: spec.evaluation.filter((r) => !r.startsWith("judge/")).map((r) => gateSpec(r, task, spec.weights)),
    judge: judgeRef ? { threshold, ...rubricSpec(judgeRef) } : null,
  };
}

/**
 * Rozbicie oceny modelu na zadaniu: ile prób przeszło każdą bramkę, mediana
 * każdego kryterium sędziego. Bez checks.json bramka bierze wynik składowej
 * z result.json — ale tylko gdy składowa ma jedną asercję, inaczej nie wiemy,
 * która z nich zawiodła.
 */
function breakdownOf(trials, evaluation) {
  if (!evaluation) return null;
  const gates = {};
  for (const g of evaluation.gates) {
    const type = g.ref.split("/")[0];
    const alone = evaluation.gates.filter((x) => x.ref.startsWith(type + "/")).length === 1;
    const known = trials
      .map((t) => t.breakdown.gates[g.ref] ?? (alone ? t.breakdown.scores[type] : null))
      .filter((v) => typeof v === "number");
    gates[g.ref] = known.length ? { passed: known.filter((v) => v >= 1).length, of: known.length } : null;
  }
  const criteria = {};
  for (const c of evaluation.judge?.criteria ?? []) {
    criteria[c.name] = median(trials.map((t) => t.breakdown.criteria[c.name]).filter((v) => typeof v === "number"));
  }
  return { gates, criteria };
}

/** Fasety zadania: zadeklarowane w rubryce albo domyślny zestaw (pełny — wartości null, gdy rubryka kryterium nie ma). */
const facetsOf = (evaluation) => (evaluation?.judge?.facets_source === "rubric" ? evaluation.judge.facets : DEFAULT_FACETS);

const bootstrapOrNull = (xs) => (xs.length ? bootstrapMean(xs, { seed: 17 }) : null);

/**
 * Jakość zaliczonych prób modelu na zadaniu: mediany oceny sędziego, faset
 * jakości zadania (zadeklarowanych w rubryce albo domyślnych) i rozmiaru.
 */
function qualityOf(passed, facets) {
  if (!passed.length) return null;
  const med = (f) => median(passed.map(f).filter((v) => typeof v === "number"));
  const criteria = {};
  for (const c of facets) criteria[c] = med((t) => t.breakdown.criteria[c]);
  return {
    trials: passed.length,
    judge: med((t) => t.scores.judge),
    criteria,
    prod_lines: med((t) => t.diff?.prod_lines),
    test_lines: med((t) => t.diff?.test_lines),
    size_vs_reference: med((t) => t.diff?.size_vs_reference),
    outside_reference_files: med((t) => t.diff?.outside_reference_files),
  };
}

/** Lista kontrolna werdyktu: znormalizowana przez runner albo surowa z parsed. */
function verdictChecklist(v) {
  const src = v?.checklist ?? v?.parsed?.checklist;
  if (!src || typeof src !== "object") return null;
  const out = {};
  for (const [id, e] of Object.entries(src)) {
    const st = typeof e === "string" ? e : e?.status;
    out[id] = { status: ["hit", "partial", "miss"].includes(String(st).toLowerCase()) ? String(st).toLowerCase() : null };
  }
  return out;
}

/** Wynik każdej asercji w próbie: guardy z checks.json, kryteria sędziego z judge.json. */
function trialBreakdown(resultDir, attemptDir, result) {
  const gates = {};
  const gateReasons = {};
  let checklist = null;
  const checks = readIf(join(attemptDir, "checks.json"));
  if (checks) {
    try {
      for (const [ref, c] of Object.entries(JSON.parse(checks))) {
        gates[ref] = c?.score ?? 0;
        if ((c?.score ?? 0) < 1) gateReasons[ref] = guardReason(c);
      }
    } catch {
      // nieczytelny checks.json — kolumna bramki zostaje pusta, nie zerowa
    }
  }
  const criteria = {};
  const why = {};
  const judge = readIf(join(resultDir, "judge.json"));
  if (judge) {
    try {
      for (const v of JSON.parse(judge)) {
        const list = verdictChecklist(v);
        if (list) checklist = { ...(checklist ?? {}), ...list };
        for (const [name, c] of Object.entries(v?.parsed?.criteria ?? {})) {
          if (typeof c?.score === "number") criteria[name] = c.score;
          if (typeof c?.justification === "string") why[name] = c.justification;
        }
      }
    } catch {
      // jw.
    }
  }
  return { gates, criteria, why, scores: result.scores ?? {}, gate_reasons: gateReasons, checklist };
}

/** Klucz ery jak w runnerze (lib/era.ts → eraKey) — ta sama krotka, ta sama kolejność. */
const eraKeyOf = (s = {}) =>
  JSON.stringify([
    s.scoring_version ?? s.template_version,
    s.task_hash,
    s.judge_model,
    s.rubric_version,
    s.judge_mode ?? null,
    s.pass_threshold ?? null,
  ]);

/** judge.mode z configu (ścieżka oceny instancji) bez zależności yaml; domyślnie agent. */
function configuredJudgeMode() {
  const cfg = join(root, "bench.config.yaml");
  if (!existsSync(cfg)) return "agent";
  const block = readFileSync(cfg, "utf8").match(/^judge:\s*\n((?:[ \t]+.*\n?|\s*\n)*)/m)?.[1] ?? "";
  return block.match(/^\s+mode:\s*["']?(agent|api|subscription)\b/m)?.[1] ?? "agent";
}
const judgeMode = configuredJudgeMode();
/** judge.model z configu (zapas heurystyki ery). */
function configuredJudgeModel() {
  const cfg = join(root, "bench.config.yaml");
  if (!existsSync(cfg)) return null;
  const block = readFileSync(cfg, "utf8").match(/^judge:\s*\n((?:[ \t]+.*\n?|\s*\n)*)/m)?.[1] ?? "";
  return block.match(/^\s+model:\s*["']?([^"'\s#]+)/m)?.[1] ?? null;
}
const judgeModel = configuredJudgeModel();

/**
 * Bieżąca era zadania: najwyższa wersja scoringu; potem era ścieżki oceny
 * z configu (judge.mode; zadania bez sędziego mają "none"); potem
 * najliczniejsza. Reszta to other_era_trials — widoczna, nie mieszana.
 */
function currentEra(results) {
  const byKey = new Map();
  for (const r of results) {
    const key = eraKeyOf(r.stamps);
    const mode = r.stamps?.judge_mode;
    // Zgodność z bieżącym configiem: ścieżka oceny, próg, sędzia.
    const preferred =
      (mode === judgeMode || mode === "none" ? 1 : 0) +
      (r.stamps?.pass_threshold === undefined || r.stamps.pass_threshold === threshold ? 1 : 0) +
      (judgeModel === null || r.stamps?.judge_model === judgeModel ? 1 : 0);
    const entry = byKey.get(key) ?? { key, scoring: Number(r.stamps?.scoring_version ?? 0), preferred, count: 0 };
    entry.count++;
    byKey.set(key, entry);
  }
  return [...byKey.values()].sort((a, b) => b.scoring - a.scoring || b.preferred - a.preferred || b.count - a.count)[0]?.key ?? null;
}
/** Próby wyłączone z oceny (awaria infrastruktury / kill zasobowy) — z attempts/. */
function attemptMeta(dir) {
  try { return JSON.parse(readIf(join(dir, "attempt.json"))); }
  catch { return { infra_failure: true }; }
}
const excludedTrial = a => Boolean(a?.infra_failure || a?.provider_error || a?.resource_kill || a?.stopped || a?.quota);

const excludedCosts = [];
const excludedList = [];
function excludedAttempts(cellDir, task = null, modelDir = null) {
  let excluded = 0;
  for (const trialDir of dirs(cellDir)) {
    if (!/^trial-\d+$/.test(trialDir)) continue;
    const dir = join(cellDir, trialDir);
    const meta = attemptMeta(dir);
    if (!excludedTrial(meta)) continue;
    excluded++;
    if (task) excludedList.push({ task, model_dir: modelDir, model: meta?.model ?? modelDir, trial: Number(trialDir.slice(6)), ...excludedKind(meta) });
    let metrics;
    try {
      metrics = JSON.parse(readIf(join(dir, "metrics.json")) ?? readIf(join(dir, "result.json")));
    } catch { metrics = null; }
    const cost = metrics?.cost_source === null ? null : metrics?.cost_usd ?? null;
    const paid = meta.paid_usd !== undefined ? meta.paid_usd : metrics?.paid_usd !== undefined ? metrics.paid_usd :
      meta.billing === "subscription" ? null : cost;
    excludedCosts.push({paid_usd: paid, cost_usd: cost});
  }
  return excluded;
}
/**
 * Świeżość z RUNNERA (`bench status --json`) — jedno źródło prawdy o tym,
 * co jest bieżącą erą: SCORING_VERSION, hash katalogu zadania, sędzia,
 * wersje rubryk, judge.mode i próg z bieżącej instancji (lib/matrix.ts).
 * Heurystyka po stemplach (currentEra) zostaje tylko jako zapas, gdy
 * runner nie jest zainstalowany — i wtedy mówi o tym caveat.
 */
const sanitize = (s) => s.replace(/[^A-Za-z0-9._-]+/g, "-");
function runnerFreshness() {
  const entry = join(root, ".bench-kit", "runner", "src", "index.ts");
  if (!existsSync(entry)) return null;
  const run = spawnSync(process.execPath, ["--experimental-strip-types", entry, "status", "--json", "--root", root], {
    encoding: "utf8",
    maxBuffer: 64 << 20,
  });
  if (run.status !== 0) return null;
  try {
    const status = JSON.parse(run.stdout);
    const fresh = new Set();
    const stale = new Map();
    for (const cell of status.cells ?? []) {
      for (const t of cell.trials ?? []) {
        const key = `${cell.task}\0${sanitize(cell.model)}\0trial-${t.trial}`;
        if (t.evaluated === "fresh") fresh.add(key);
        else if (t.evaluated === "old") stale.set(key, t.stale_reasons ?? []);
      }
    }
    return { fresh, stale };
  } catch {
    return null;
  }
}
const freshness = runnerFreshness();
const taskRates = new Map();
const resultsRoot = join(root, "results");
const attemptsRoot = join(root, "attempts");
const paidTotal = (rows) => rows.every(r => typeof r.paid_usd === "number")
  ? rows.reduce((sum, r) => sum + r.paid_usd, 0) : null;
const tasks = [];
const eras = new Set();

const warnings = [];
// Pozycje zdrowia z wagą: gating (material/unverified/review) blokuje werdykt,
// info to notka. `warnings` (stringi) zostaje listą pozycji blokujących.
const healthItems = [];
const warn = (kind, text, severity = "review", task = null) => healthItems.push({ severity, kind, task, text });
// Waga pozycji: zmiana toolchainu > niepotwierdzone środowisko > reszta > notka.
const IMPACT = { material: 0, unverified: 1, review: 2, info: 3 };
const failureList = [];
const timeouts = new Map();
for (const task of new Set([...dirs(resultsRoot), ...dirs(attemptsRoot).filter(t => !t.startsWith("."))])) {
  if (onlyTask && task !== onlyTask) continue;
  const models = [];
  const evaluation = evaluationSpec(task);
  const reference = referenceDiff(task);
  const refFiles = new Set(reference.files ?? []);

  // Najpierw wszystkie wyniki zadania — bieżąca era wybierana nad całością,
  // żeby żaden model nie liczył się w innej erze niż reszta.
  const all = [];
  for (const modelDir of dirs(join(resultsRoot, task))) {
    for (const trialDir of dirs(join(resultsRoot, task, modelDir))) {
      const f = join(resultsRoot, task, modelDir, trialDir, "result.json");
      const meta = attemptMeta(join(attemptsRoot, task, modelDir, trialDir));
      if (existsSync(f) && !excludedTrial(meta)) all.push({ modelDir, trialDir, meta, r: JSON.parse(readFileSync(f, "utf8")) });
    }
  }
  const isCurrent = freshness
    ? (x) => freshness.fresh.has(`${task}\0${x.modelDir}\0${x.trialDir}`)
    : ((era) => (x) => eraKeyOf(x.r.stamps) === era)(currentEra(all.map((x) => x.r)));
  const rawStamps = all.find(isCurrent)?.r.stamps ?? null;
  if (rawStamps) eras.add([rawStamps.task_hash?.slice(0, 12), rawStamps.judge_model, rawStamps.rubric_version, rawStamps.judge_mode ?? "?"].join(" / "));

  for (const modelDir of [...new Set(all.map((x) => x.modelDir))]) {
    const trials = [];
    let modelId = modelDir;
    let otherEra = 0;
    const staleReasons = new Set();
    for (const x of all.filter((x) => x.modelDir === modelDir)) {
      const { trialDir, r } = x;
      if (r.model) modelId = r.model;
      if (!isCurrent(x)) {
        otherEra++;
        for (const reason of freshness?.stale.get(`${task}\0${modelDir}\0${trialDir}`) ?? []) staleReasons.add(reason);
        continue;
      }
      trials.push({
        trial: r.trial,
        timed_out: x.meta?.execution?.timed_out ?? null,
        idle_s: x.meta?.idle_s ?? null,
        failure_kind: x.meta?.failure_kind ?? null,
        wall_duration_s: x.meta?.execution?.wall_duration_s ?? null,
        environment_id: x.meta?.environment_id ?? null,
        toolchain: x.meta?.toolchain ?? null,
        kit_version: x.meta?.kit_version ?? null,
        total: r.total,
        // Bramka z runnera (guardy zielone + judge ≥ próg); wyniki sprzed
        // bramki — legacy próg sumy.
        passed: r.passed ?? r.total >= threshold,
        cost_usd: r.cost_source === null ? 0 : r.cost_usd ?? 0,
        cost_source: r.cost_source,
        tokens: r.tokens,
        paid_source: r.paid_source,
        identity: r.identity,
        billing: r.billing ?? "api",
        paid_usd: r.paid_usd !== undefined ? r.paid_usd
          : r.billing === "subscription" || r.cost_source === null ? null : r.cost_usd ?? null,
        cost_known: r.cost_source !== null && typeof r.cost_usd === "number",
        duration_s: r.duration_s ?? null,
        scores: r.scores ?? {},
        breakdown: trialBreakdown(join(resultsRoot, task, modelDir, trialDir), join(attemptsRoot, task, modelDir, trialDir), r),
        review: reviewBurden(join(attemptsRoot, task, modelDir, trialDir)),
        diff: (() => {
          const patch = readIf(join(attemptsRoot, task, modelDir, trialDir, "patch.diff"));
          if (patch === null) return null;
          const st = diffStats(patchFiles(patch));
          // Bez referencyjnej zmiany kodu linie testów i porównanie z referencją
          // nic nie znaczą — null (ukryte), nie zero.
          if (!reference.code_metrics) {
            return { prod_lines: st.prod_lines, test_lines: null, prod_files: st.prod_files.length, outside_reference_files: null, size_vs_reference: null };
          }
          return {
            prod_lines: st.prod_lines,
            test_lines: st.test_lines,
            prod_files: st.prod_files.length,
            // pliki kodu, których referencja nie ruszała — sygnał zakresu
            outside_reference_files: reference.files ? st.prod_files.filter((f) => !refFiles.has(f)).length : null,
            size_vs_reference: reference.prod_lines ? st.prod_lines / reference.prod_lines : null,
          };
        })(),
      });
    }
    const excluded = excludedAttempts(join(attemptsRoot, task, modelDir), task, modelDir);
    if (!trials.length) {
      // Model bez bieżących wyników nie znika: jest NIEZMIERZONY, z powodem.
      models.push({
        model_id: modelId,
        model_dir: modelDir,
        status: "unmeasured",
        trials: 0,
        passes: 0,
        other_era_trials: otherEra,
        stale_reasons: [...staleReasons],
        excluded,
      });
      continue;
    }

    const n = trials.length;
    const passes = trials.filter((t) => t.passed).length;
    const rate = passes / n;
    const costUnknown = trials.filter((t) => !t.cost_known).length;
    const spend = trials.reduce((s, t) => s + t.cost_usd, 0);
    const meanCost = spend / n;
    const reviews = trials.map((t) => t.review).filter(Boolean);
    // Stałe k = 3 w całej kolumnie (porównywalność między modelami);
    // przy n < 3 pass^3 nie istnieje.
    const k = 3;

    if (!taskRates.has(task)) taskRates.set(task, new Map());
    taskRates.get(task).set(modelId, { passes, trials: n, outcomes: trials.map((t) => t.passed) });

    models.push({
      model_id: modelId,
      model_dir: modelDir,
      trials: n,
      passes,
      pass_rate: rate,
      interval: wilson(passes, n),
      // pass^k: szansa, że k prób Z RZĘDU zaliczy — "czy da się to puścić
      // bez nadzoru", ostrzejsze niż pass rate.
      pass_hat_k: { k, value: passHatK(n, passes, k) },
      // Wykluczone (infra/kill) nie wchodzą do n — ale są widoczne: model,
      // który częściej wywraca środowisko, nie może na tym zyskać.
      excluded,
      exclusion_rate: excluded / (n + excluded),
      other_era_trials: otherEra,
      stale_reasons: [...staleReasons],
      identity: trials[0].identity,
      billing: trials[0].billing,
      paid_usd: paidTotal(trials),
      spend_usd: spend,
      cost_unknown_trials: costUnknown,
      mean_cost_usd: meanCost,
      // TA liczba jest decyzją: ile kosztuje JEDEN akceptowalny wynik, z ponowieniami.
      // Nieznany koszt którejkolwiek próby = nieznany wynik, nie zaniżony.
      expected_cost_per_pass: passes > 0 && costUnknown === 0 ? meanCost / rate : null,
      median_total: median(trials.map((t) => t.total)),
      mean_duration_s: median(trials.map((t) => t.duration_s).filter((d) => d != null)),
      review_burden: reviews.length
        ? {
            files: Math.round(reviews.reduce((s, r) => s + r.files, 0) / reviews.length),
            added: Math.round(reviews.reduce((s, r) => s + r.added, 0) / reviews.length),
            removed: Math.round(reviews.reduce((s, r) => s + r.removed, 0) / reviews.length),
          }
        : null,
      breakdown: breakdownOf(trials, evaluation),
      // JAKOŚĆ ZALICZONYCH: jak zbudowana jest praca, która przeszła bramkę.
      // Niezaliczone liczy już pass rate — tu by go tylko dublowały.
      quality: qualityOf(trials.filter((t) => t.passed), facetsOf(evaluation)),
      trials_detail: trials,
    });
  }
  // Modele, które mają tylko próby wykluczone (awarie) — bez żadnego wyniku.
  for (const modelDir of dirs(join(attemptsRoot, task))) {
    if (models.some((m) => m.model_dir === modelDir)) continue;
    const excluded = excludedAttempts(join(attemptsRoot, task, modelDir), task, modelDir);
    if (excluded > 0) {
      models.push({ model_id: modelDir, model_dir: modelDir, status: "unmeasured", trials: 0, passes: 0, other_era_trials: 0, stale_reasons: [], excluded });
    }
  }
  if (!models.length) continue;
  const measured = models.filter((m) => m.trials > 0);

  // REKOMENDACJA — niezawodność najpierw, cena jako rozstrzygnięcie remisu.
  //
  // Historycznie ta funkcja brała po prostu najtańszy expected_cost_per_pass
  // spośród modeli z choć jednym zaliczeniem. To produkowało rekomendacje w
  // rodzaju "model z 1/4 prób, bo 3× tańszy na wynik": arytmetycznie poprawne,
  // praktycznie mylące, bo cost ÷ pass_rate zakłada, że ponowienie kosztuje
  // tylko tokeny. Nie kosztuje — ktoś musi każdą porażkę otworzyć i odrzucić,
  // a gdy guardy są na niej zielone, robi to człowiek.
  //
  // Dlatego ranking idzie po DOLNEJ granicy przedziału Wilsona: mała próba jest
  // niepewnością i liczy się na niekorzyść, więc "domierz" i "jest gorszy"
  // pchają w tę samą stronę. Cena wchodzi dopiero między modelami o praktycznie
  // równej niezawodności.
  const RELIABILITY_TIE = 0.02;
  const candidates = measured.filter((m) => m.passes > 0);
  // Nieznany koszt nie wygrywa remisu ceną (null → nieskończoność, nie 0).
  const price = (m) => m.expected_cost_per_pass ?? Infinity;
  const ranked = [...candidates].sort((a, b) =>
    Math.abs(a.interval.lo - b.interval.lo) > RELIABILITY_TIE ? b.interval.lo - a.interval.lo : price(a) - price(b),
  );
  const pick = ranked[0] ?? null;

  // Remis: przedziały pass-rate nachodzą na siebie → tej różnicy próba NIE
  // rozstrzyga. Nie wolno jej podawać jako ustalonej kolejności ani zamieniać
  // na "więc bierz tańszy" — uczciwą reakcją jest domierzenie.
  // Po wszystkich zmierzonych, także bez zaliczeń: 0/3 z przedziałem
  // 0–0.56 nachodzi na 3/3 (0.44–1) tak samo jak 1/3 — pominięcie go
  // sugerowałoby, że próba już go odróżniła. Najtańszym w remisie nie
  // zostanie (brak kosztu na zaliczenie).
  const tied = pick
    ? measured.filter(
        (m) => m !== pick && m.interval.lo <= pick.interval.hi && m.interval.hi >= pick.interval.lo,
      )
    : [];

  // Ostrzeżenia, które muszą jechać razem z liczbą, bo inaczej nagłówek kłamie.
  const caveats = [];
  const details = measured.flatMap(m => m.trials_detail);
  // Środowisko: różny digest obrazu to nie zawsze różny toolchain. Istotna
  // zmiana (wersje runtime'u / environment/) blokuje werdykt; ta sama
  // deklaracja toolchainu w przebudowanym obrazie to notka.
  const env = classifyEnvironment(details, { verified: environmentVerified });
  if (env?.severity === "material") {
    warn("environment", `${task}: zmiana toolchainu między próbami (${env.changed.join(", ") || `${env.toolchains} toolchainy`}) — porównanie modeli może mierzyć środowisko`, "material", task);
  } else if (env?.severity === "unverified") {
    warn("environment",
      `${task}: ${env.images} obrazy środowiska${env.kits.length > 1 ? ` (kit ${env.kits.join(" → ")})` : ""} bez zapisanego toolchainu (próby sprzed 0.47.0) — ` +
      "nie wiadomo, czy to przebudowa kitu, czy zmiana toolchainu; po sprawdzeniu environment/ i kitu: --environment-verified",
      "unverified", task);
  } else if (env?.severity === "cosmetic") {
    warn("environment",
      `${task}: ${env.images} obrazy, ten sam toolchain${env.kits.length > 1 ? ` (kit ${env.kits.join(" → ")})` : ""}${env.operator_verified ? " — potwierdzone przez operatora (--environment-verified)" : ""} — przebudowa obrazu bez wpływu na porównanie`,
      "info", task);
  }
  const failedGuard = d => d.breakdown.gates["tests/" + task + "-pr"] < 1;
  if (measured.filter(m => m.trials_detail.some(failedGuard)).length >= 2 && details.filter(failedGuard).length > details.length / 2)
    warn("guard", task + ": większość prób oblała guard PR na wielu modelach, sprawdź przypadki testowe", "review", task);

  // Taksonomia porażek: z bramki tej próby, nie z rodzaju zadania.
  for (const m of measured) {
    for (const d of m.trials_detail.filter((x) => !x.passed)) {
      const red = (evaluation?.gates ?? []).filter((g) => {
        if (!g.gate) return false;
        const type = g.ref.split("/")[0];
        const alone = evaluation.gates.filter((x) => x.ref.startsWith(type + "/")).length === 1;
        const v = d.breakdown.gates[g.ref] ?? (alone ? d.breakdown.scores[type] : null);
        return typeof v === "number" && v < 1;
      }).map((g) => g.ref);
      const hasJudge = Boolean(evaluation?.judge);
      const judge = typeof d.scores.judge === "number" ? d.scores.judge : null;
      const category = failureCategory({ redGuards: red, judge, hasJudge, threshold });
      d.failure = category;
      const guard = red.map((ref) => d.breakdown.gate_reasons?.[ref] ? { ref, ...d.breakdown.gate_reasons[ref] } : { ref, check: null, text: `${ref}: czerwony` })[0] ?? null;
      const weakest = Object.entries(d.breakdown.criteria).sort((a, b) => a[1] - b[1])[0];
      failureList.push({
        task, model: m.model_id, trial: d.trial, category, judge, threshold, total: d.total,
        guards_red: red,
        reason: category === "requirement" || category === "both"
          ? guard?.text ?? null
          : weakest ? `${weakest[0]} ${weakest[1].toFixed(2)}${d.breakdown.why[weakest[0]] ? ": " + d.breakdown.why[weakest[0]] : ""}` : null,
        check: guard?.check ?? null,
      });
    }
  }

  // Lista kontrolna zadania (tylko gdy rubryka ją deklaruje).
  const checklist = evaluation?.judge?.checklist?.length
    ? checklistSummary(evaluation.judge.checklist, measured.flatMap((m) => m.trials_detail.map((d) => ({ model: m.model_id, trial: d.trial, passed: d.passed, checklist: d.breakdown.checklist }))))
    : null;
  for (const m of models) {
    if (m.excluded) warn("excluded", task + " × " + m.model_id + ": wykluczone próby: " + m.excluded, "review", task);
    const n = m.trials_detail?.filter(d => d.timed_out).length ?? 0;
    if (n) timeouts.set(m.model_id, (timeouts.get(m.model_id) ?? 0) + n);
  }
  if (pick) {
    if (pick.trials < 3) {
      caveats.push(
        `${pick.model_id}: ${pick.trials} prób(y) — poniżej 3 nie ma podstawy do orzekania o niezawodności`,
      );
    }
    if (pick.pass_rate < 0.5) {
      caveats.push(
        `${pick.model_id} zawodzi w ${pick.trials - pick.passes} z ${pick.trials} prób — koszt na akceptowalny wynik zakłada, że ponowienie jest darmowe poza tokenami`,
      );
    }
    if (pick.cost_unknown_trials > 0) {
      caveats.push(`${pick.model_id}: koszt nieznany w ${pick.cost_unknown_trials} próbach — brak ceny modelu; koszt na wynik nie jest policzalny`);
    }
    const thin = candidates.filter((m) => m.trials < 3 && m !== pick);
    if (thin.length) {
      caveats.push(
        `porównanie asymetryczne: ${thin.map((m) => `${m.model_id} (n=${m.trials})`).join(", ")} zmierzone słabiej niż ${pick.model_id} (n=${pick.trials})`,
      );
    }
  }

  if (!freshness) {
    caveats.push("bieżąca era wybrana heurystycznie po stemplach — runner niedostępny (npm ci --prefix .bench-kit/runner), świeżość niepotwierdzona");
  }
  for (const m of models.filter((x) => x.trials === 0)) {
    const why = [
      m.other_era_trials ? `${m.other_era_trials} wynik(ów) z innej ery${m.stale_reasons.length ? ` (${m.stale_reasons.join("; ")})` : ""}` : "",
      m.excluded ? `${m.excluded} prób wykluczonych (awarie/kill)` : "",
    ]
      .filter(Boolean)
      .join(", ");
    caveats.push(`${m.model_id}: NIEZMIERZONY w bieżącej erze — ${why || "brak wyników"}`);
  }
  for (const m of measured) {
    if (m.exclusion_rate > 0.2 && m.excluded >= 2) {
      caveats.push(`${m.model_id}: ${m.excluded} prób wykluczonych (awarie/kill — ${Math.round(m.exclusion_rate * 100)}%) — pass rate liczony bez nich może być zawyżony`);
    }
    if (m.other_era_trials > 0) {
      caveats.push(
        `${m.model_id}: ${m.other_era_trials} wynik(ów) z innej ery pominięte${m.stale_reasons.length ? ` (${m.stale_reasons.join("; ")})` : ""} — re-ocena zachowanych prób włączy je do bieżącej`,
      );
    }
  }

  // Prezentacja jest jedna: wspólny szablon leaderboardu
  // (.bench-kit/runner/assets/leaderboard/). Tutaj tylko przekładamy wyniki na
  // jego kształt wiersza, żeby obie drogi pokazywały te same liczby i ten sam
  // wniosek — dwa osobne szablony rozjeżdżały się na tych samych danych.
  const siteRows = measured.map((m) => ({
    model: m.model_id,
    identity: m.identity,
    billing: m.billing,
    paid_usd: m.paid_usd,
    unknown_cost_trials: m.cost_unknown_trials,
    task,
    trials: m.trials,
    median_total: m.median_total ?? 0,
    // mediana, żeby kolumna "Koszt próby" znaczyła na obu stronach to samo
    median_cost_usd: median(m.trials_detail.filter(t => t.cost_known).map((t) => t.cost_usd)) ?? 0,
    // dokładny koszt użytecznego wyniku z faktycznych kosztów, nie z mediany
    cost_per_pass: m.expected_cost_per_pass,
    median_judge_cost_usd: null,
    median_duration_s: m.mean_duration_s ?? 0,
    passed: m.passes,
    pass_at_1: m.pass_rate,
    pass_at_k: m.passes > 0 ? 1 : 0,
    pass_hat_k: m.pass_hat_k.value,
    breakdown: m.breakdown,
  }));

  tasks.push({
    task,
    // Dla człowieka: nazwa i pytanie zadania z backlogu (Title, pierwsze zdanie
    // Description) oraz klasa — widok dla zarządu nie pokazuje slugów.
    title: backlogMeta.get(task)?.title ?? null,
    question: firstSentence(backlogMeta.get(task)?.description ?? null),
    class: backlogMeta.get(task)?.class ?? null,
    reference: { sha: reference.sha, prod_lines: reference.prod_lines ?? null, test_lines: reference.test_lines ?? null, prod_files: reference.prod_files ?? null, reason: reference.reason ?? null, kind: reference.kind, code_metrics: reference.code_metrics },
    site_rows: siteRows,
    site_stamps: rawStamps,
    evaluation,
    ...(checklist ? { checklist } : {}),
    pass_threshold: threshold,
    // kolejność prezentacji = kolejność rankingu (niezawodność, potem cena),
    // nie mediana: mediana mówi jak dobra była udana próba, nie jak często
    // Zmierzone w kolejności rankingu, niezmierzone na końcu (z powodem w caveats).
    models: [
      ...[...measured].sort((a, b) =>
        Math.abs(a.interval.lo - b.interval.lo) > RELIABILITY_TIE ? b.interval.lo - a.interval.lo : price(a) - price(b),
      ),
      ...models.filter((m) => m.trials === 0),
    ],
    recommendation: pick
      ? {
          model_id: pick.model_id,
          expected_cost_per_pass: pick.expected_cost_per_pass,
          basis: `${pick.passes}/${pick.trials}`,
          reliability_lo: pick.interval.lo,
          caveats,
          tied_with: tied.map((m) => m.model_id),
          // Remis = nierozstrzygnięte (SKILL.md reguła 3): model_id to tylko
          // lider po dolnej granicy, nie werdykt, a cena nie rozstrzyga
          // różnicy, której próba nie widzi — uczciwy krok to domierzenie.
          resolved: tied.length === 0,
          cheapest_in_tie: tied.length
            ? ([pick, ...tied]
                .filter((m) => m.expected_cost_per_pass !== null)
                .sort((a, b) => a.expected_cost_per_pass - b.expected_cost_per_pass)[0]?.model_id ?? null)
            : null,
          tie_note: tied.length
            ? `Nierozstrzygnięte: przedziały pass-rate ${[pick, ...tied].map((m) => m.model_id).join(", ")} nachodzą się — ` +
              "próba nie odróżnia ich niezawodności. Nie wybieraj po cenie ani po medianie; rozstrzygają więcej zadań tej klasy lub więcej prób."
            : null,
        }
      : null,
    paid_usd: paidTotal(measured),
    spend_usd: measured.reduce((s, m) => s + m.spend_usd, 0),
  });
}

// --- ponad zadaniami: klasy, porównania parowe, rozdzielczość ---
const classOf = new Map([...taskRates.keys()].map((t) => [t, backlogMeta.get(t)?.class ?? null]).filter(([, c]) => c));
const classes = classView(taskRates, classOf);
// Kotwice (zadania z publicznych repo, MINING.md) sprawdzają ustawienie
// względem publikowanych liczb — nie wchodzą do statystyki decyzji.
const anchorTasks = new Set([...taskRates.keys()].filter((t) => classOf.get(t) === "anchor"));
const decisionRates = new Map([...taskRates].filter(([t]) => !anchorTasks.has(t)));
const anchorRates = new Map([...taskRates].filter(([t]) => anchorTasks.has(t)));
const paired = {
  all: pairedComparisons(decisionRates),
  by_class: Object.fromEntries(
    classes
      .filter((c) => c.tasks >= 2)
      .filter((c) => c.class !== "anchor")
      .map((c) => [c.class, pairedComparisons(decisionRates, new Set([...decisionRates.keys()].filter((t) => (classOf.get(t) ?? "(bez klasy)") === c.class)))]),
  ),
};

// --- ponad zadaniami: JAKOŚĆ i CENA ---
// Skuteczność mówi, czy praca przechodzi. Gdy przechodzi u kilku modeli
// (sufit), różnicuje je to, JAK jest zbudowana, i ile kosztuje. Jakość to
// ocena sędziego ZALICZONYCH prób; blok jakości rubryki (stałe nazwy
// kryteriów) daje osie porównywalne między zadaniami.
const decisionTasks = tasks.filter((t) => !anchorTasks.has(t.task));
const measuredRows = (t) => t.models.filter((m) => m.trials > 0);
const judgeOfPasses = new Map(
  decisionTasks.map((t) => [t.task, new Map(measuredRows(t).filter((m) => m.quality?.judge != null).map((m) => [m.model_id, m.quality.judge]))]),
);
// Luka bloku jakości dotyczy tylko rubryk BEZ deklaracji `facets` — rubryka,
// która deklaruje własne fasety, porównuje się na nich.
const rubricGaps = decisionTasks
  .filter((t) => t.evaluation?.judge?.facets_source !== "rubric")
  .map((t) => ({ task: t.task, missing: QUALITY_CRITERIA.filter((c) => !(t.evaluation?.judge?.criteria ?? []).some((x) => x.name === c)) }))
  .filter((g) => g.missing.length);
// Fasety ponad zadaniami: domyślny zestaw (gdy choć jedno zadanie go używa),
// potem zadeklarowane, w kolejności pierwszego wystąpienia.
const facetList = [...new Set([
  ...(decisionTasks.some((t) => t.evaluation?.judge?.facets_source !== "rubric") || !decisionTasks.length ? DEFAULT_FACETS : []),
  ...decisionTasks.flatMap((t) => (t.evaluation?.judge?.facets_source === "rubric" ? t.evaluation.judge.facets : [])),
])];
const codeTasks = new Set(decisionTasks.filter((t) => t.reference.code_metrics).map((t) => t.task));

const qualityModels = [...new Set(decisionTasks.flatMap((t) => measuredRows(t).map((m) => m.model_id)))].sort().map((model) => {
  const rows = decisionTasks.map((t) => measuredRows(t).find((m) => m.model_id === model)).filter(Boolean);
  const q = rows.map((m) => m.quality).filter(Boolean);
  const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const criteria = {};
  for (const c of facetList) {
    const xs = q.map((x) => x.criteria[c]).filter((v) => typeof v === "number");
    criteria[c] = { mean: avg(xs), tasks: xs.length };
  }
  const cpp = rows.map((m) => m.expected_cost_per_pass).filter((v) => v !== null);
  // Metryki kodu tylko z zadań z referencyjną zmianą kodu; bez nich null (ukryte).
  const qCode = decisionTasks
    .filter((t) => codeTasks.has(t.task))
    .map((t) => measuredRows(t).find((m) => m.model_id === model)?.quality)
    .filter(Boolean);
  const anyCode = decisionTasks.some((t) => codeTasks.has(t.task) && measuredRows(t).some((m) => m.model_id === model));
  return {
    model,
    tasks: rows.length,
    tasks_with_pass: q.length,
    pass_rate_mean: avg(rows.map((m) => m.pass_rate)),
    judge_of_passes: q.length ? bootstrapOrNull(q.map((x) => x.judge).filter((v) => typeof v === "number")) : null,
    criteria,
    size_vs_reference_median: median(qCode.map((x) => x.size_vs_reference).filter((v) => typeof v === "number")),
    test_lines_median: median(qCode.map((x) => x.test_lines).filter((v) => typeof v === "number")),
    outside_reference_files: anyCode ? qCode.reduce((a, x) => a + (x.outside_reference_files ?? 0), 0) : null,
    // średnia po zadaniach z choć jednym zaliczeniem; zadania bez zaliczenia
    // nie mają tej liczby (tasks_with_pass < tasks mówi, ile ich jest)
    cost_per_pass_mean: avg(cpp),
    spend_usd: rows.reduce((a, m) => a + m.spend_usd, 0),
  };
});

// Zaliczone, a wyraźnie słabsze od najlepszego zaliczonego rozwiązania tego
// zadania: kandydaci na "błąd, którego testy nie złapały" — z kryteriami,
// na których stracili, i uzasadnieniem sędziego.
const belowBest = [];
for (const t of decisionTasks) {
  const passedTrials = measuredRows(t).flatMap((m) => m.trials_detail.filter((x) => x.passed).map((x) => ({ m, x })));
  const best = Math.max(...passedTrials.map(({ x }) => x.scores.judge ?? -1));
  for (const { m, x } of passedTrials) {
    const j = x.scores.judge;
    if (typeof j !== "number" || best - j <= JUDGE_NOISE + 1e-9) continue;
    const lost = Object.entries(x.breakdown.criteria)
      .filter(([, v]) => v < 1)
      .sort((a, b) => a[1] - b[1])
      .map(([name, v]) => ({ criterion: name, score: v, quality_block: facetsOf(t.evaluation).includes(name), why: x.breakdown.why[name] ?? null }));
    belowBest.push({ task: t.task, model: m.model_id, trial: x.trial, judge: j, best, lost });
  }
}

// Kolejność rozstrzygania: skuteczność → jakość → cena. Model odpada tylko
// na ROZSTRZYGNIĘTEJ różnicy (test znaków); wśród pozostałych decyduje
// cena — jako wybór TYMCZASOWY, z tym, co go może obalić.
const pairedQuality = pairedScores(judgeOfPasses, { tie: JUDGE_NOISE });
const dropped = [];
const alive = new Set(qualityModels.map((m) => m.model));
const loserOf = (c) => (c.a_wins > c.b_wins ? c.b : c.a);
for (const c of paired.all.filter((c) => c.resolved)) {
  const l = c.a_wins > c.b_wins ? c.b : c.a;
  if (alive.delete(l)) dropped.push({ model: l, axis: "skuteczność", vs: l === c.a ? c.b : c.a, p: c.sign_test_p });
}
for (const c of pairedQuality.filter((c) => c.resolved && alive.has(c.a) && alive.has(c.b))) {
  const l = loserOf(c);
  if (alive.delete(l)) dropped.push({ model: l, axis: "jakość", vs: l === c.a ? c.b : c.a, p: c.sign_test_p });
}
const byPrice = qualityModels.filter((m) => alive.has(m.model) && m.cost_per_pass_mean !== null).sort((a, b) => a.cost_per_pass_mean - b.cost_per_pass_mean);
const qualityDecision = {
  order: "skuteczność → jakość → cena",
  pick: byPrice[0]?.model ?? null,
  decided_by: alive.size <= 1 ? (dropped.at(-1)?.axis ?? null) : "cena",
  // tymczasowy = wybór po cenie wśród modeli, których skuteczności i jakości
  // ten zbiór zadań nie rozróżnia; obala go rozstrzygnięta różnica
  provisional: alive.size > 1,
  still_in: [...alive],
  dropped,
  note:
    alive.size > 1
      ? `Skuteczność i jakość ${[...alive].join(", ")} są nierozróżnialne na ${decisionTasks.length} zadaniach ` +
        `(rozdzielczość skuteczności ~${resolvableGap(decisionRates.size) ?? "—"} pp, remis jakości = różnica ≤ ${JUDGE_NOISE}). ` +
        "Wybór po cenie jest tymczasowy: obala go rozstrzygnięta różnica skuteczności albo jakości przy większej liczbie zadań lub prób."
      : null,
};

for (const [model, n] of timeouts) if (n >= 2) warn("timeout", model + ": timeout × " + n);
healthItems.sort((a, b) => IMPACT[a.severity] - IMPACT[b.severity]);
warnings.push(...healthItems.filter((i) => i.severity !== "info").map((i) => i.text));
const health = {
  status: warnings.length ? "review" : taskRates.size ? "no_alerts" : "unmeasured",
  warnings,
  timeouts: Object.fromEntries(timeouts),
  // Notki bez wpływu na werdykt (np. przebudowa obrazu z tym samym toolchainem).
  notes: healthItems.filter((i) => i.severity === "info").map((i) => i.text),
  // Wszystkie pozycje z wagą, od największego wpływu.
  items: healthItems,
};
const qualityNoteBase = qualityDecision.note;
if (warnings.length) {
  qualityDecision.provisional = true;
  qualityDecision.note = warnings.join(" · ") + " " + (qualityDecision.note ?? "");
}
/** Lista kontrolna ponad zadaniami: per model średni odsetek trafień i uporczywe braki. */
function checklistAcross() {
  const withList = decisionTasks.filter((t) => t.checklist);
  if (!withList.length) return null;
  const models = [...new Set(withList.flatMap((t) => t.checklist.models.map((m) => m.model)))].sort();
  return {
    tasks: withList.map((t) => t.task),
    models: models.map((model) => {
      const rows = withList.map((t) => t.checklist.models.find((m) => m.model === model)).filter((m) => m && m.mean !== null);
      const items = withList.flatMap((t) => Object.values(t.checklist.models.find((m) => m.model === model)?.hit_rate ?? {})).filter((v) => v !== null);
      return {
        model,
        tasks: rows.length,
        items_scored: items.length,
        hit_rate_mean: items.length ? items.reduce((a, b) => a + b, 0) / items.length : null,
        consistent_misses: withList.flatMap((t) => t.checklist.consistent_misses.filter((c) => c.model === model).map((c) => ({ task: t.task, ...c }))),
      };
    }),
    universal_misses: withList.flatMap((t) => t.checklist.universal_misses.map((id) => ({ task: t.task, id }))),
  };
}

// --- taksonomia porażek ponad zadaniami ---
const failureModels = [...new Set([...failureList.map((f) => f.model), ...excludedList.map((e) => e.model)])].sort();
const failures = {
  categories: {
    substance: "sędzia sam poniżej progu — praca słaba na własnych warunkach",
    requirement: "czerwony guard przy ocenie sędziego ≥ progu — dobra praca, oblany stwierdzony wymóg",
    both: "czerwony guard i sędzia poniżej progu",
    other: "nie da się przypisać (wynik sprzed bramki albo brak rozbicia)",
  },
  by_model: failureModels.map((model) => {
    const mine = failureList.filter((f) => f.model === model);
    const ex = excludedList.filter((e) => e.model === model);
    const count = (k) => mine.filter((f) => f.category === k).length;
    return {
      model,
      substance: count("substance"), requirement: count("requirement"), both: count("both"), other: count("other"),
      excluded: { infra: ex.filter((e) => e.kind === "infra").length, quota: ex.filter((e) => e.kind === "quota").length, stopped: ex.filter((e) => e.kind === "stopped").length },
    };
  }),
  list: failureList,
  excluded: excludedList,
};

// --- werdykt: pytanie → odpowiedź → pewność → co by ją obaliło ---
// Liczony wyłącznie z pól powyżej; narracja składana z tych pól.
const scopeTasks = decisionTasks.filter((t) => measuredRows(t).length);
const decisionsDeclared = scopeTasks.map((t) => backlogMeta.get(t.task)?.decision).filter(Boolean);
const decisionCounts = [...decisionsDeclared.reduce((m, d) => m.set(d, (m.get(d) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1]);
const question = questionArg
  ? { text: questionArg, source: "flag", tasks: scopeTasks.map((t) => t.task), variants: [] }
  : decisionCounts.length
    ? {
        text: decisionCounts[0][0],
        source: "backlog",
        tasks: scopeTasks.filter((t) => backlogMeta.get(t.task)?.decision === decisionCounts[0][0]).map((t) => t.task),
        // Inne pytania zadań w zakresie — werdykt odpowiada na wszystkie naraz, więc widać je obok.
        variants: decisionCounts.slice(1).map(([text, n]) => ({ text, tasks: n })),
        undeclared_tasks: scopeTasks.length - decisionsDeclared.length,
      }
    : { text: null, source: null, tasks: scopeTasks.map((t) => t.task), variants: [] };

const pickModel = qualityDecision.pick;
const pairOf = (a, b) => {
  const c = paired.all.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
  if (!c) return null;
  const flip = c.a !== a;
  return {
    shared_tasks: c.shared_tasks,
    wins: flip ? c.b_wins : c.a_wins, ties: c.ties, losses: flip ? c.a_wins : c.b_wins,
    mean_diff_pp: Math.round((flip ? -c.mean_diff : c.mean_diff) * 100),
    p: c.sign_test_p, resolved: c.resolved,
  };
};
const qm = new Map(qualityModels.map((m) => [m.model, m]));
const rivals = pickModel
  ? qualityModels.filter((m) => m.model !== pickModel && pairOf(pickModel, m.model))
      .sort((a, b) => Number(alive.has(b.model)) - Number(alive.has(a.model)) || (b.pass_rate_mean ?? 0) - (a.pass_rate_mean ?? 0) || a.model.localeCompare(b.model))
  : [];
const comparisons = rivals.map((r) => {
  const pj = qm.get(pickModel)?.judge_of_passes?.mean ?? null;
  const rj = r.judge_of_passes?.mean ?? null;
  const pc = qm.get(pickModel)?.cost_per_pass_mean ?? null;
  return {
    pick: pickModel, rival: r.model, still_in: alive.has(r.model),
    reliability: pairOf(pickModel, r.model),
    quality: pj !== null && rj !== null ? { pick: pj, rival: rj, diff: pj - rj, within_noise: Math.abs(pj - rj) <= JUDGE_NOISE + 1e-9 } : null,
    price: pc !== null && r.cost_per_pass_mean !== null ? { pick: pc, rival: r.cost_per_pass_mean } : null,
  };
});
const rival = rivals[0]?.model ?? null;
const sharedFor = (a, b) => decisionTasks
  .map((t) => {
    const ra = measuredRows(t).find((m) => m.model_id === a);
    const rb = measuredRows(t).find((m) => m.model_id === b);
    if (!ra || !rb) return null;
    const cell = (row) => row.trials_detail.map((d) => ({ trial: d.trial, passed: d.passed, judge: typeof d.scores.judge === "number" ? d.scores.judge : null, category: d.failure ?? null }));
    return { task: t.task, pick: cell(ra), rival: cell(rb) };
  })
  .filter(Boolean);
const rel = rival ? pairOf(pickModel, rival) : null;
const observed = rel ? Math.abs(rel.mean_diff_pp) / 100 : null;
const neededForObserved = observed !== null && observed >= 0.05 ? tasksNeeded(observed) : null;
const scopeClasses = classes.filter((c) => c.class !== "anchor" && scopeTasks.some((t) => (classOf.get(t.task) ?? "(bez klasy)") === c.class));
const scopeTrials = scopeTasks.reduce((a, t) => a + measuredRows(t).reduce((b, m) => b + m.trials, 0), 0);
const thinCells = scopeTasks.flatMap((t) => measuredRows(t).filter((m) => m.trials < 3).map((m) => `${t.task} × ${m.model_id}`));
const confidenceReasons = [
  ...(warnings.length ? [`${plural(warnings.length, "ostrzeżenie blokuje", "ostrzeżenia blokują", "ostrzeżeń blokuje")} werdykt (health: review)`] : []),
  ...(resolvableGap(decisionRates.size) === null ? [`${plural(decisionRates.size, "zadanie", "zadania", "zadań")} — poniżej 6 żadna różnica skuteczności nie jest rozstrzygalna testem znaków`] : []),
  ...scopeClasses.filter((c) => c.claim === "hypothesis").map((c) => `klasa ${c.class}: ${plural(c.tasks, "zadanie", "zadania", "zadań")} — hipoteza, nie twierdzenie o klasie (potrzeba ≥ 5)`),
  ...(thinCells.length ? [`komórki poniżej 3 prób: ${thinCells.join(", ")}`] : []),
  ...(judgeNoiseArg === null ? [`szum sędziego założony (${JUDGE_NOISE}), niezmierzony`] : []),
];
const verdict = {
  question,
  answer: {
    pick: pickModel,
    provisional: qualityDecision.provisional,
    decided_by: qualityDecision.decided_by,
    order: qualityDecision.order,
    still_in: qualityDecision.still_in,
    dropped: qualityDecision.dropped,
  },
  comparisons,
  confidence: {
    level: pickModel && !qualityDecision.provisional ? "resolved" : pickModel ? "provisional" : "none",
    tasks: scopeTasks.length,
    trials: scopeTrials,
    reasons: confidenceReasons,
  },
  overturn: {
    rival,
    threshold,
    gap: rel
      ? {
          observed_pp: Math.abs(rel.mean_diff_pp),
          tasks_now: rel.shared_tasks,
          // Ile wspólnych zadań rozstrzyga obserwowaną różnicę (α=0.05, moc 0.8); null = różnica < 5 pp.
          tasks_needed: neededForObserved,
          tasks_more: neededForObserved === null ? null : Math.max(0, neededForObserved - rel.shared_tasks),
        }
      : null,
    closest_flip: rival ? closestFlip(sharedFor(pickModel, rival), { threshold, noise: JUDGE_NOISE }) : null,
    // Pozycje blokujące, zgrupowane po rodzaju i wadze (pełne teksty: health.warnings).
    gated_by: [...healthItems.filter((i) => i.severity !== "info").reduce((m, i) => {
      const key = `${i.kind}\0${i.severity}`;
      const g = m.get(key) ?? { kind: i.kind, severity: i.severity, count: 0, tasks: [], first: i.text };
      g.count++;
      if (i.task && !g.tasks.includes(i.task)) g.tasks.push(i.task);
      return m.set(key, g);
    }, new Map()).values()],
  },
};
// Porażki w werdykcie: per model liczba z kategorii i pierwszy powód.
verdict.failures = failures.by_model
  .map((m) => ({
    model: m.model,
    counts: { substance: m.substance, requirement: m.requirement, both: m.both, other: m.other },
    first: failureList.find((f) => f.model === m.model) ?? null,
  }))
  .filter((m) => m.first);
verdict.narrative = verdictNarrative(verdict);

const out = {
  verdict,
  health,
  generated_at: new Date().toISOString(),
  root,
  pass_threshold: threshold,
  eras: [...eras],
  tasks,
  classes,
  paired,
  anchors: {
    tasks: [...anchorTasks],
    paired: pairedComparisons(anchorRates),
    note: "kotwice z publicznych repo — kontrola ustawienia, nie decyzja routingu",
  },
  // Rozdzielczość: jaką różnicę między modelami ten zbiór zadań w ogóle
  // potrafi rozstrzygnąć — i ile zadań trzeba na mniejszą.
  power: {
    tasks_measured: decisionRates.size,
    resolvable_gap_pp: resolvableGap(decisionRates.size),
    tasks_needed: { "20pp": tasksNeeded(0.2), "30pp": tasksNeeded(0.3), "50pp": tasksNeeded(0.5) },
    assumption: "porównanie parowe na wspólnych zadaniach, α=0.05, moc 0.8, rozbieżność modeli ψ=δ+0.1",
  },
  quality: {
    judge_noise: JUDGE_NOISE,
    judge_noise_source: judgeNoiseArg === null ? "założony (0.1), niezmierzony w tej instancji" : "podany flagą --judge-noise",
    criteria: facetList,
    // Skąd fasety: per zadanie "rubric" (zadeklarowane) albo "default" (zestaw kodowy).
    facets_by_task: Object.fromEntries(decisionTasks.map((t) => [t.task, { facets: facetsOf(t.evaluation), source: t.evaluation?.judge?.facets_source ?? "default" }])),
    code_metrics_tasks: codeTasks.size,
    checklist: checklistAcross(),
    rubric_gaps: rubricGaps,
    models: qualityModels,
    paired: pairedQuality,
    below_best: belowBest,
    decision: qualityDecision,
  },
  failures,
  excluded_paid_usd: paidTotal(excludedCosts),
  total_paid_usd: paidTotal([...tasks, ...excludedCosts]),
  total_spend_usd: tasks.reduce((s, t) => s + t.spend_usd, 0),
};

const json = JSON.stringify(out, null, 2);
if (outPath) {
  writeFileSync(outPath, json + "\n");
  console.error(`bench-analysis: ${tasks.length} zadań, ${[...eras].length} er(y) → ${outPath}`);
} else if (!htmlPath && !execPath) {
  process.stdout.write(json + "\n");
}

// Widok dla zarządu — z TEGO SAMEGO obiektu co JSON i strona szczegółowa,
// więc liczby obu widoków nie mogą się rozjechać.
if (execPath) {
  writeFileSync(execPath, renderExecutive(out, editorial, { lang: execLang }));
  console.error(`bench-analysis: widok dla zarządu → ${execPath}`);
}

// Jedna samowystarczalna strona — bez bundlera, bez sieci, jak leaderboard kitu.
if (htmlPath) {
  // JEDEN szablon prezentacji dla całego kitu: ten sam, z którego korzysta
  // `bench leaderboard`. Skill nie trzyma już własnego HTML-a — dwie strony
  // o tych samych danych zawsze w końcu zaczynały mówić dwie różne rzeczy.
  const assets = join(root, ".bench-kit", "runner", "assets", "leaderboard");
  const asset = (n) => readFileSync(join(assets, n), "utf8");
  if (!existsSync(join(assets, "template.html"))) {
    console.error(`error: brak wspólnego szablonu w ${assets} — uruchom z --root wskazującym instancję benchmarku`);
    process.exit(1);
  }
  const title = headTitle ?? (onlyTask ? `bench-analysis — ${onlyTask}` : "bench-analysis — który model do tej pracy");
  const escHtml = (t) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  // Kształt SiteData leaderboardu: jeden run, jedna era per zadanie.
  const site = {
    title,
    // Redakcja nagłówka: puste stringi celowo kasują element (np. --lede ""),
    // a brak flagi zostawia domyślkę szablonu — stąd undefined, nie "".
    heading: {
      title,
      // Ostrzeżenia w pełnym brzmieniu są w bloku werdyktu pod nagłówkiem — tu tylko sygnał.
      ...(warnings.length
        ? { lede: [`Wymaga weryfikacji: ${plural(warnings.length, "ostrzeżenie wstrzymuje", "ostrzeżenia wstrzymują", "ostrzeżeń wstrzymuje")} werdykt (szczegóły niżej)`, headLede].filter(Boolean).join(" · ") }
        : headLede === undefined ? {} : { lede: headLede }),
      ...(headEyebrow === undefined ? {} : { eyebrow: headEyebrow }),
    },
    generated_at: out.generated_at,
    pass_threshold: threshold,
    runs: [{ id: "summary", generated_at: out.generated_at, total_cost_usd: out.total_spend_usd, total_paid_usd: out.total_paid_usd, trials: 0 }],
    // Jakość i cena — pole opcjonalne szablonu, jak evaluation: podaje je
    // tylko ten skill, więc w `bench leaderboard` sekcji nie ma.
    // Ostrzeżenia stoją w bloku werdyktu — notka sekcji jakości bez ich powtórzenia.
    quality: { ...out.quality, decision: { ...out.quality.decision, note: qualityNoteBase } },
    // Werdykt na górze strony, porażki i zdrowie — pola opcjonalne szablonu,
    // podaje je tylko ten skill (bench leaderboard ich nie ma).
    verdict: out.verdict,
    failures: out.failures,
    health: out.health,
    tasks: out.tasks.map((t) => ({
      task: t.task,
      eras: [{
        stamps: t.site_stamps ?? {
          template_version: "?", scoring_version: undefined, task_hash: "",
          judge_model: "?", rubric_version: "none",
        },
        current: true,
        // Jak oceniane jest zadanie — pole opcjonalne szablonu; leaderboard
        // go nie podaje, więc tam karta kryteriów się nie pojawia.
        evaluation: t.evaluation,
        ...(t.checklist ? { checklist: t.checklist } : {}),
        runs: [{ run_id: "summary", generated_at: out.generated_at, rows: t.site_rows }],
      }],
    })),
  };

  writeFileSync(
    htmlPath,
    asset("template.html")
      .split("__TITLE__").join(escHtml(title))
      .split("/*__STYLE__*/").join(asset("style.css").trimEnd())
      .split("__DATA__").join(JSON.stringify(site).replace(/</g, "\\u003c"))
      .split("/*__APP__*/").join(asset("app.js").trimEnd()),
  );
  console.error(`bench-analysis: → ${htmlPath}`);
}
