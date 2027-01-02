// Testy jednostkowe czystych funkcji runnera i skilli — bez kontenerów,
// bez sieci, bez kluczy. Moduły runnera są w TypeScripcie, więc:
//   node --experimental-strip-types --test .github/tests/units.test.mjs
// (wymaga `npm ci --prefix .bench-kit/runner` — zod/yaml).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const lib = (name) => import(join(ROOT, ".bench-kit", "runner", "src", "lib", name));
const skill = (path) => import(join(ROOT, ".agents", "skills", path));
const command = (name) => import(join(ROOT, ".bench-kit", "runner", "src", "commands", name));

// Katalogi tymczasowe testów — sprzątane po całym pliku (nie zostają w /tmp).
const tempDirs = [];
const tempDir = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

test("harness: id modelu → harness, routing, model CLI", async () => {
  const { parseModelId } = await lib("harness.ts");
  const cases = [
    ["openrouter/anthropic/claude-sonnet-5", "opencode", "openrouter", "openrouter/anthropic/claude-sonnet-5"],
    ["openrouter/qwen/qwen3-coder:free", "opencode", "openrouter", "openrouter/qwen/qwen3-coder:free"],
    ["claude-code:claude-sonnet-4-5", "claude-code", "native", "claude-sonnet-4-5"],
    ["claude-code:openrouter/anthropic/claude-sonnet-4.5", "claude-code", "openrouter", "anthropic/claude-sonnet-4.5"],
    ["codex:gpt-5.1-codex", "codex", "native", "gpt-5.1-codex"],
    ["codex:openrouter/openai/gpt-5.1-codex", "codex", "openrouter", "openai/gpt-5.1-codex"],
  ];
  for (const [id, harness, route, cliModel] of cases) {
    const p = parseModelId(id);
    assert.deepEqual([p.harness, p.route, p.cliModel], [harness, route, cliModel], id);
  }
});

test("harness: klucze, literówki prefiksu, tożsamość modelu", async () => {
  const { requiredKeysFor, unknownHarnessPrefix, underlyingModel } = await lib("harness.ts");
  assert.deepEqual(requiredKeysFor("codex:gpt-5.1-codex"), ["OPENAI_API_KEY", "CODEX_API_KEY"]);
  assert.deepEqual(requiredKeysFor("claude-code:openrouter/x/y"), ["OPENROUTER_API_KEY"]);
  assert.equal(unknownHarnessPrefix("claude:sonnet"), "claude");
  assert.equal(unknownHarnessPrefix("openrouter/qwen/qwen3-coder:free"), null);
  // Sędzia przez inny prefiks/routing to nadal ten sam model.
  for (const id of ["openrouter/anthropic/claude-opus-5", "claude-code:claude-opus-5", "claude-code:openrouter/anthropic/claude-opus-5"]) {
    assert.equal(underlyingModel(id), "anthropic/claude-opus-5", id);
  }
  assert.equal(underlyingModel("claude-code:claude-sonnet-4-5-20250929"), "anthropic/claude-sonnet-4.5");
});

test("pricing: polityka, slugi katalogu, wycena tokenów, domknięcie kosztu", async () => {
  const { parseModelId } = await lib("harness.ts");
  const { costPolicy, catalogSlugFor, priceTokens, finalizeCost, resolvePrice } = await lib("pricing.ts");
  assert.equal(costPolicy(parseModelId("openrouter/x/y")), "harness");
  assert.equal(costPolicy(parseModelId("claude-code:claude-sonnet-5")), "harness-or-priced");
  assert.equal(costPolicy(parseModelId("claude-code:openrouter/anthropic/claude-sonnet-5")), "priced");
  assert.equal(catalogSlugFor(parseModelId("claude-code:claude-3-5-sonnet-20241022")), "anthropic/claude-3.5-sonnet");
  assert.equal(catalogSlugFor(parseModelId("claude-code:sonnet")), null);
  assert.equal(priceTokens({ input: 1e6, output: 1e5, cache_read: 1e6, cache_write: 0 }, { input: 1.25, output: 10, cache_read: 0.125 }), 2.375);
  const cfg = { pricing: { "codex:gpt-5.1-codex": { input: 1, output: 2 } } };
  const catalog = new Map([["openai/gpt-5.1-codex", { input: 9, output: 9 }]]);
  assert.equal(resolvePrice(parseModelId("codex:gpt-5.1-codex"), cfg, catalog).source, "config");
  // Claude Code przez OpenRouter: koszt harnessu zastąpiony wyceną, zachowany do porównania.
  const m = { cost_usd: 0.5, cost_source: "harness", harness_cost_usd: 0.5, tokens: { input: 1e6, output: 0 } };
  finalizeCost(m, parseModelId("claude-code:openrouter/anthropic/claude-sonnet-5"), { input: 3, output: 15, source: "openrouter:x" });
  assert.equal(m.cost_usd, 3);
  assert.equal(m.harness_cost_usd, 0.5);
  // Brak ceny → koszt nieznany, nigdy zero.
  const u = { cost_usd: null, tokens: { input: 5, output: 5 } };
  finalizeCost(u, parseModelId("codex:gpt-x"), null);
  assert.equal(u.cost_usd, null);
  assert.equal(u.incomplete, true);
});

test("era: świeżość oceny obejmuje ścieżkę oceny i próg; klucz ery je rozróżnia", async () => {
  const { staleReasons } = await lib("matrix.ts");
  const { eraKey } = await lib("era.ts");
  const era = { scoring_version: "3", task_hash: "h", judge_model: "j", rubric_version: "r@1", judge_mode: "agent", pass_threshold: 0.7 };
  const base = { scoring_version: "3", task_hash: "h", judge_model: "j", rubric_version: "r@1" };
  assert.deepEqual(staleReasons({ ...base, judge_mode: "agent", pass_threshold: 0.7 }, era), []);
  assert.match(staleReasons({ ...base, judge_mode: "api", pass_threshold: 0.7 }, era)[0], /ścieżka oceny api→agent/);
  assert.match(staleReasons({ ...base, judge_mode: "agent", pass_threshold: 0.5 }, era)[0], /próg zaliczenia/);
  assert.notEqual(eraKey({ ...base, judge_mode: "agent", pass_threshold: 0.7 }), eraKey({ ...base, judge_mode: "api", pass_threshold: 0.7 }));
});

test("context files: wyrównanie pary i wiszący symlink bez wywrotki", async () => {
  const { unifyContextFiles } = await lib("context-files.ts");
  const a = tempDir("cf-a-");
  writeFileSync(join(a, "AGENTS.md"), "x");
  assert.deepEqual(unifyContextFiles(a, "unified"), ["CLAUDE.md → import @AGENTS.md"]);
  assert.deepEqual(unifyContextFiles(a, "native"), []);
  const b = tempDir("cf-b-");
  writeFileSync(join(b, "CLAUDE.md"), "x");
  symlinkSync("missing.md", join(b, "AGENTS.md"));
  assert.deepEqual(unifyContextFiles(b, "unified"), []);
  assert.equal(readlinkSync(join(b, "AGENTS.md")), "missing.md");
});

test("power: runner i bench-analysis liczą tę samą rozdzielczość; <6 zadań = żadna", async () => {
  const runner = await lib("power.ts");
  const decide = await skill("bench-analysis/analytics.mjs");
  for (const n of [4, 5, 6, 10, 20, 40, 80]) assert.equal(runner.resolvableGap(n), decide.resolvableGap(n), `n=${n}`);
  assert.equal(decide.resolvableGap(5), null);
  assert.equal(decide.tasksNeeded(0.2), 57);
  assert.equal(decide.tasksNeeded(0.5), 17);
});

test("analytics: test znaków dokładny, pass^k, bootstrap deterministyczny", async () => {
  const { signTestP, passHatK, bootstrapMean } = await skill("bench-analysis/analytics.mjs");
  // Brute force: dwustronny dokładny test dwumianowy.
  const brute = (w, n) => {
    const c = (n, k) => { let r = 1; for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1); return r; };
    const k = Math.min(w, n - w);
    let tail = 0;
    for (let i = 0; i <= k; i++) tail += c(n, i);
    return Math.min(1, (2 * tail) / 2 ** n);
  };
  for (let n = 1; n <= 20; n++) for (let w = 0; w <= n; w++) assert.ok(Math.abs(signTestP(w, n) - brute(w, n)) < 1e-12);
  assert.equal(signTestP(5, 5), 0.0625);
  assert.equal(passHatK(5, 4, 3), 0.4);
  assert.equal(passHatK(2, 2, 3), null);
  assert.deepEqual(bootstrapMean([1, 0, 1, 1, 0.5]), bootstrapMean([1, 0, 1, 1, 0.5]));
});

test("analytics: parser backlogu zgodny z runnerem (pierwsze wystąpienie, kontynuacje, nieznane pola)", async () => {
  const { parseBacklogMeta } = await skill("bench-analysis/analytics.mjs");
  const meta = parseBacklogMeta(
    "## a\n- **Class**: feature\n- **Class**: anchor\n- **Human time**: ~45-60 min (estimated)\n\n" +
      "## b\n- **Class**:\n  bugfix — scoped\n\n## c\n- **Time limit**: 30 min\n",
  );
  const none = { decision: null, reference_kind: null, title: null, description: null };
  assert.deepEqual(meta.get("a"), { class: "feature", reference: null, ...none });
  assert.deepEqual(meta.get("b"), { class: "bugfix", reference: null, ...none });
  assert.deepEqual(meta.get("c"), { class: null, reference: null, ...none });
  // Reference: SHA zmergowanej zmiany — bench-analysis porównuje z nią rozmiar diffu prób.
  const withRef = parseBacklogMeta("## d\n- **Class**: bugfix\n- **Reference**: 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b (PR #12)\n");
  assert.equal(withRef.get("d").reference, "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b");
});

test("attempt path: surowe id modelu → katalog komórki; brak → lista istniejących prób", async () => {
  const { resolveAttemptPath, nearest } = await lib("attempt-path.ts");
  const root = tempDir("ap-");
  const cell = join(root, "attempts", "t1", "openrouter-deepseek-deepseek-v4.1-flash");
  mkdirSync(join(cell, "trial-1"), { recursive: true });
  mkdirSync(join(root, "attempts", "t1", "codex-gpt-5.1-codex", "trial-2"), { recursive: true });
  // Istniejąca ścieżka — bez zmian; względna wobec korzenia działa z dowolnego cwd.
  assert.deepEqual(resolveAttemptPath(root, "attempts/t1/openrouter-deepseek-deepseek-v4.1-flash/trial-1", "/"), { ok: true, dir: join(cell, "trial-1"), rewritten: false });
  // Surowe id modelu (z ukośnikami) → slug, także sama komórka i prefiks harnessu.
  const raw = resolveAttemptPath(root, "attempts/t1/openrouter/deepseek/deepseek-v4.1-flash/trial-1", "/");
  assert.deepEqual(raw, { ok: true, dir: join(cell, "trial-1"), rewritten: true });
  assert.equal(resolveAttemptPath(root, join(root, "attempts/t1/openrouter/deepseek/deepseek-v4.1-flash")).dir, cell);
  assert.equal(resolveAttemptPath(root, "attempts/t1/codex:gpt-5.1-codex/trial-2", "/").ok, true);
  // Brak próby → błąd z listą istniejących, najbliższa pierwsza.
  const missing = resolveAttemptPath(root, "attempts/t1/openrouter/deepseek/deepseek-v4.1-flash/trial-3", "/");
  assert.equal(missing.ok, false);
  assert.match(missing.error, /trial-3[\s\S]*attempts\/t1\/openrouter-deepseek-deepseek-v4\.1-flash\/trial-1[\s\S]*codex-gpt-5\.1-codex\/trial-2/);
  assert.match(resolveAttemptPath(root, "attempts/nope/x/trial-1", "/").error, /zadania z próbami.*t1/);
  assert.deepEqual(nearest("deepseek/deepseek-v4.1-flsh", ["openai/gpt-6", "deepseek/deepseek-v4.1-flash"], 1), ["deepseek/deepseek-v4.1-flash"]);
});

test("attempt: następny krok wskazuje dokładnie zachowane próby przy smoke / garści prób", async () => {
  const { nextStepLine } = await command("attempt.ts");
  const root = "/inst";
  assert.match(nextStepLine(root, ["/inst/attempts/demo/m/trial-1"], true), /bench evaluate --attempt attempts\/demo\/m\/trial-1$/);
  const many = Array.from({ length: 6 }, (_, i) => `/inst/attempts/t/m/trial-${i + 1}`);
  assert.doesNotMatch(nextStepLine(root, many, false), /--attempt/);
  assert.match(nextStepLine(root, many.slice(0, 6), true), /trial-6/);
  assert.match(nextStepLine(root, [], false), /bench status/);
  assert.match(nextStepLine(root, ["/inst/attempts/demo/m/trial-1"], true, "agent"), /--attempt attempts\/demo\/m\/trial-1 --no-write-results$/);
  assert.match(nextStepLine(root, many, false, "agent"), /sędzią-agentem/);
});

test("attempt/evaluate: pełny dysk i przerwany kontener mają nazwę, nie 'kodem null:'", async () => {
  const { isDiskFull } = await command("attempt.ts");
  const { containerFailureMessage } = await lib("containers.ts");
  assert.ok(isDiskFull(Object.assign(new Error("ENOSPC: no space left"), { code: "ENOSPC" })));
  assert.ok(isDiskFull(new Error("Unknown system error -122")));
  assert.ok(!isDiskFull(new Error("ENOENT")));
  const killed = containerFailureMessage({ status: null, signal: "SIGKILL", stdout: "", stderr: "" });
  assert.match(killed, /SIGKILL/);
  assert.match(killed, /bench doctor/);
  assert.doesNotMatch(killed, /kodem null/);
  assert.match(containerFailureMessage({ status: 137, stderr: "x" }, 6144), /SIGKILL — prawdopodobnie OOM; limit: 6144 MiB/);
});

test("pin-source: pin z lokalnego klonu .repos/<repo> bez sieci; brak pina → null (remote)", async () => {
  const { localPinClone, fetchPin } = await lib("pin-source.ts");
  const root = tempDir("pin-");
  const clone = join(root, ".repos", "app");
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  git("init", "-q", clone);
  writeFileSync(join(clone, "a.txt"), "1\n");
  git("-C", clone, "add", "-A");
  git("-C", clone, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "one");
  const pin = git("-C", clone, "rev-parse", "HEAD");
  git("-C", clone, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "two");
  assert.equal(localPinClone(root, "app", pin), clone);
  assert.equal(localPinClone(root, "app", "0".repeat(40)), null);
  assert.equal(localPinClone(root, "missing", pin), null);
  const ws = join(root, "ws");
  git("init", "-q", ws);
  // Remote nieosiągalny: sukces dowodzi, że commit przyszedł z klonu.
  fetchPin(ws, "https://invalid.example/none.git", pin, clone, "fetch");
  git("-C", ws, "checkout", "-q", pin);
  assert.equal(readFileSync(join(ws, "a.txt"), "utf8"), "1\n");
});

test("tmpdir: /tmp na tmpfs-ie bez TMPDIR → .bench-tmp instancji; jawny TMPDIR wygrywa", async () => {
  const { chooseTmpdir } = await lib("tmpdir.ts");
  assert.equal(chooseTmpdir(undefined, "/inst", true), "/inst/.bench-tmp");
  assert.equal(chooseTmpdir("", "/inst", true), "/inst/.bench-tmp");
  assert.equal(chooseTmpdir("/big/tmp", "/inst", true), null);
  assert.equal(chooseTmpdir(undefined, "/inst", false), null);
  assert.equal(chooseTmpdir(undefined, null, true), null);
});

test("tmpdir: systemowy TMPDIR macOS (niewidoczny dla colimy) → .bench-tmp instancji; Linux bez zmian", async () => {
  const { chooseTmpdir, isMacSystemTmp } = await lib("tmpdir.ts");
  // /var/folders/… ustawia system, nie operator — a silnik z VM go nie montuje.
  assert.equal(isMacSystemTmp("/var/folders/ab/cd/T/", "darwin"), true);
  assert.equal(isMacSystemTmp("/private/var/folders/ab/cd/T/", "darwin"), true);
  assert.equal(isMacSystemTmp(undefined, "darwin"), true);
  assert.equal(isMacSystemTmp("/Users/me/big-tmp", "darwin"), false, "jawny wybór operatora zostaje");
  assert.equal(isMacSystemTmp("/var/folders/ab/cd/T/", "linux"), false);
  assert.equal(isMacSystemTmp(undefined, "linux"), false);
  assert.equal(chooseTmpdir("/var/folders/ab/cd/T/", "/inst", false, true), "/inst/.bench-tmp");
  assert.equal(chooseTmpdir("/var/folders/ab/cd/T/", null, false, true), null, "poza instancją nie ma dokąd");
  assert.equal(chooseTmpdir("/var/folders/ab/cd/T/", "/inst", false, false), null);
});

test("doctor: katalog z TMPDIR niewidoczny w kontenerze to BRAK, nie zielona checklista", async () => {
  const { tmpMountCheck } = await command("doctor.ts");
  const tmp = tempDir("bench-doctor-tmp-");
  const calls = [];
  const engine = (status) => (cmd, args) => {
    calls.push([cmd, ...args]);
    return { status, stdout: "", stderr: "" };
  };
  const ok = tmpMountCheck("docker", "img", tmp, engine(0));
  assert.equal(ok.status, "OK");
  const mount = calls[0][calls[0].indexOf("-v") + 1];
  assert.match(mount, new RegExp(`^${tmp}/bench-doctor-[^:]+:/bench/probe:ro$`), "montowany jest katalog z TMPDIR");
  assert.deepEqual(calls[0].slice(-3), ["test", "-f", "/bench/probe/probe"]);
  // colima bez montowania /var/folders: kontener startuje, ale katalog jest pusty.
  const missing = tmpMountCheck("docker", "img", tmp, engine(1));
  assert.equal(missing.status, "BRAK");
  assert.match(missing.detail, /silnik nie widzi/);
  assert.match(missing.fix, /export TMPDIR=<instancja>\/\.bench-tmp/);
  assert.deepEqual(readdirSync(tmp), [], "katalog próbny posprzątany");
});

test("status: zero prób to 'jeszcze nic', a samo demo kieruje do bench-create-task", async () => {
  const { statusNextStep } = await command("status.ts");
  const empty = statusNextStep({ allTasks: ["demo-hello-bench"], preserved: 0, running: 0, toEvaluate: 0, missing: 3 });
  assert.doesNotMatch(empty, /ocenione/);
  assert.match(empty, /brak zachowanych prób/);
  assert.match(empty, /bench-create-task/);
  assert.doesNotMatch(empty, /bench attempt/);
  const real = statusNextStep({ allTasks: ["demo-hello-bench", "fix-login"], preserved: 0, running: 0, toEvaluate: 0, missing: 6 });
  assert.match(real, /6 prób\(y\) brakuje do celu → bench run/);
  assert.doesNotMatch(real, /bench-create-task/);
  assert.match(statusNextStep({ allTasks: ["fix-login"], preserved: 3, running: 0, toEvaluate: 0, missing: 0 }), /wszystkie zachowane próby ocenione/);
  assert.match(statusNextStep({ allTasks: [], preserved: 0, running: 0, toEvaluate: 0, missing: 0 }), /brak zadań.*bench-create-task/);
  // Zero zadań, ale zlecenia w backlogu: budowa, nie kopanie od nowa.
  const ordered = statusNextStep({ allTasks: [], preserved: 0, running: 0, toEvaluate: 0, missing: 0, pendingOrders: 3 });
  assert.match(ordered, /tasks\/backlog\.md czekające na budowę: 3 → bench-create-task \(zbuduj backlog\)/);
  assert.doesNotMatch(ordered, /brak zadań|kopanie/);
  // Zadania są, część zleceń niezbudowana: dodatkowa część linii.
  const mixed = statusNextStep({ allTasks: ["fix-login"], preserved: 0, running: 0, toEvaluate: 0, missing: 3, pendingOrders: 2 });
  assert.match(mixed, /3 prób\(y\) brakuje do celu → bench run/);
  assert.match(mixed, /czekające na budowę: 2 → bench-create-task/);
  assert.doesNotMatch(real, /backlog/, "bez niezbudowanych zleceń bez wzmianki o backlogu");
});

test("changes: zmiana pola ery bez wyników otwiera pierwszą erę (bez PR); z wynikami zamyka erę", async () => {
  const { planChanges } = await command("changes.ts");
  const root = tempDir("chg-");
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { stdio: "pipe" });
  git("init", "-q");
  writeFileSync(join(root, "bench.config.yaml"), "judge:\n  model: openrouter/a/judge-1\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  writeFileSync(join(root, "bench.config.yaml"), "judge:\n  model: openrouter/a/judge-2\n");
  const fresh = planChanges(root, "HEAD").groups.find((g) => g.key === "config");
  assert.equal(fresh.impact, "neutral");
  assert.equal(fresh.needs_pr, false);
  assert.match(fresh.messages.join("\n"), /pierwszą erę/);
  assert.doesNotMatch(fresh.messages.join("\n"), /poprzedniej erze/);
  mkdirSync(join(root, "results", "t1", "m", "trial-1"), { recursive: true });
  writeFileSync(join(root, "results", "t1", "m", "trial-1", "result.json"), JSON.stringify({ stamps: { judge_model: "openrouter/a/judge-1" } }));
  const withResults = planChanges(root, "HEAD").groups.find((g) => g.key === "config");
  assert.equal(withResults.impact, "era");
  assert.equal(withResults.needs_pr, true);
  assert.match(withResults.messages.join("\n"), /poprzedniej erze/);
});

test("validate: id modeli OpenRouter kontra katalog, z podpowiedzią; native pomijane", async () => {
  const { checkOpenRouterIds } = await command("validate.ts");
  const catalog = new Set(["deepseek/deepseek-v4.1-flash", "anthropic/claude-opus-5.5", "openai/gpt-6.1-terra"]);
  const issues = checkOpenRouterIds(
    { defaults: { models: ["openrouter/deepseek/deepseek-v4.1-flsh", "claude-code:claude-sonnet-5", "codex:openrouter/openai/gpt-6.1-terra"] }, judge: { model: "openrouter/anthropic/claude-opus-5.5" } },
    catalog,
  );
  assert.equal(issues.length, 1);
  assert.equal(issues[0].level, "error");
  assert.match(issues[0].message, /deepseek-v4\.1-flsh.*deepseek\/deepseek-v4\.1-flash/);
});

test("status --wait: postęp z dysku, koniec dopiero bez prób w toku; marker z martwym PID-em nie jest w toku", async () => {
  const { waitProgress, waitLine, waitDone } = await command("status.ts");
  const { runningMarkerState } = await lib("matrix.ts");
  const trial = (state, evaluated = null) => ({ trial: 1, state, cost_usd: null, started_at: null, evaluated, stale_reasons: [], total: null });
  const cells = [
    { task: "t", model: "a", target: 3, trials: [trial("done", "fresh"), trial("done"), trial("running")], aborted: 0, superseded: 0 },
    { task: "t", model: "b", target: 3, trials: [trial("stale"), trial("infra")], aborted: 0, superseded: 0 },
  ];
  const p = waitProgress(cells);
  assert.deepEqual(p, { running: 1, evaluating: 0, preserved: 2, target: 6, evaluated: 1 });
  assert.equal(waitLine(p, false), "1 w toku, 2/6 zachowanych");
  assert.equal(waitLine(p, true), "1 w toku, 2/6 zachowanych, 1/2 ocenionych");
  assert.equal(waitDone(p, false), false);
  // Przeterminowany marker (stale) nie blokuje czekania.
  const idle = { ...p, running: 0 };
  assert.equal(waitDone(idle, false), true);
  assert.equal(waitDone(idle, true), false, "--until-evaluated czeka na świeże oceny");
  assert.equal(waitDone({ ...idle, evaluated: 2 }, true), true);
  // Ocena w toku: widoczna w linii, a --until-evaluated czeka na jej koniec.
  assert.equal(waitLine({ ...idle, evaluating: 1 }, false), "0 w toku, 2/6 zachowanych, 1 oceniane");
  assert.equal(waitDone({ ...idle, evaluated: 2, evaluating: 1 }, true), false);
  assert.equal(waitDone({ ...idle, evaluating: 1 }, false), true, "bez --until-evaluated ocena nie blokuje");

  const now = Date.parse("2026-01-01T01:00:00Z");
  const marker = { started_at: "2026-01-01T00:30:00Z", timeout_s: 3600, pid: 4242, host: "h1" };
  assert.equal(runningMarkerState(marker, now, "h1", () => true), "running");
  assert.equal(runningMarkerState(marker, now, "h1", () => false), "stale", "martwy PID na tej maszynie");
  assert.equal(runningMarkerState(marker, now, "h2", () => false), "running", "PID innej maszyny niesprawdzalny — tylko reguła czasu");
  assert.equal(runningMarkerState({ ...marker, timeout_s: 60 }, now, "h1", () => true), "stale", "timeout + 15 min minął");
  assert.equal(runningMarkerState({}, now, "h1", () => true), "stale");
});

test("evaluate: fold werdyktu używa guardów tylko przy dowiedzionej świeżości", async () => {
  const { guardStampFreshness } = await lib("guard-stamp.ts");
  const fp = { task_hash: "t", assertions: { "tests/a": "x", "static/b": "y" }, image_id: "sha256:1", patch_sha256: "p", memory_mb: 4096, pids_limit: null };
  const stamp = { ...fp, checks_sha256: "c", created_at: "2026-01-01T00:00:00Z" };
  assert.deepEqual(guardStampFreshness(stamp, fp, "c"), { fresh: true });
  const stale = (s, cur, sha) => guardStampFreshness(s, cur, sha).reason;
  assert.match(stale(null, fp, "c"), /brak checks\.stamp\.json/);
  assert.match(stale(stamp, fp, null), /brak checks\.json/);
  assert.match(stale(stamp, fp, "edited"), /checks\.json zmieniony/);
  assert.match(stale(stamp, { ...fp, task_hash: "t2" }, "c"), /task_hash/);
  assert.match(stale(stamp, { ...fp, patch_sha256: "p2" }, "c"), /patch/);
  assert.match(stale(stamp, { ...fp, image_id: "sha256:2" }, "c"), /obraz/);
  assert.match(stale(stamp, { ...fp, assertions: { ...fp.assertions, "tests/a": "x2" } }, "c"), /asercje puli: tests\/a/);
  assert.match(stale(stamp, { ...fp, assertions: { "tests/a": "x" } }, "c"), /static\/b/, "ubyła asercja = inny zestaw guardów");
  assert.match(stale(stamp, { ...fp, memory_mb: 8192 }, "c"), /limity/);
});

test("run marker: bench status --wait widzi bieg w fazie przygotowania, martwy PID się nie liczy", async () => {
  const { writeRunMarker, liveRuns } = await lib("matrix.ts");
  const attempts = tempDir("runs-");
  assert.equal(liveRuns(attempts), 0);
  const path = writeRunMarker(attempts, { tasks: ["t"], models: ["m"] });
  assert.equal(liveRuns(attempts), 1);
  assert.equal(readFileSync(join(attempts, ".runs", ".gitignore"), "utf8"), "*\n");
  const marker = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...marker, pid: 2 ** 22 + 12345 }));
  assert.equal(liveRuns(attempts), 0);
});

test("run marker: odświeżenie przedłuża życie markera długiego procesu (supervisor bench run)", async () => {
  const { writeRunMarker, refreshRunMarker, liveRuns } = await lib("matrix.ts");
  const attempts = tempDir("runs-refresh-");
  const path = writeRunMarker(attempts, { run: "r-x" });
  const old = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...old, started_at: "2000-01-01T00:00:00Z" }));
  assert.equal(liveRuns(attempts), 0, "TTL minął");
  refreshRunMarker(path, { run: "r-x" });
  assert.equal(liveRuns(attempts), 1);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).run, "r-x");
});

test("bench run: dopuszczenie wg wolnej pamięci — własne próby w toku, okres łaski, pamięć nieznana", async () => {
  const { admit, ADMISSION_GRACE_S, DEFAULT_ADMISSION_MB } = await lib("queue.ts");
  const now = 1_000_000_000;
  assert.deepEqual(admit({ needMb: 4096, freeMb: null, ownActive: 0, waitingSince: null, now }), { admit: true, reason: null, forced: false }, "nieznana pamięć = bez kontroli");
  assert.equal(admit({ needMb: 4096, freeMb: 8000, ownActive: 3, waitingSince: null, now }).admit, true);
  const own = admit({ needMb: 4096, freeMb: 1000, ownActive: 2, waitingSince: now - 3600_000, now });
  assert.equal(own.admit, false, "własne próby w toku — czekamy bez limitu, aż któraś się skończy");
  assert.match(own.reason, /potrzeba 4096 MiB, wolne 1000 MiB — ruszy po zakończeniu/);
  const estimate = admit({ needMb: null, freeMb: DEFAULT_ADMISSION_MB - 1, ownActive: 0, waitingSince: null, now });
  assert.equal(estimate.admit, false);
  assert.match(estimate.reason, /szacunek — brak resources\.memory_mb/);
  assert.match(estimate.reason, new RegExp(`start mimo to za ${ADMISSION_GRACE_S} s`));
  const waiting = admit({ needMb: 4096, freeMb: 0, ownActive: 0, waitingSince: now - 30_000, now });
  assert.equal(waiting.admit, false);
  assert.match(waiting.reason, new RegExp(`za ${ADMISSION_GRACE_S - 30} s`));
  assert.deepEqual(admit({ needMb: 4096, freeMb: 0, ownActive: 0, waitingSince: now - ADMISSION_GRACE_S * 1000, now }), { admit: true, reason: null, forced: true }, "po okresie łaski start z ostrzeżeniem");
});

test("bench run: budżet na żywo, żywotność supervisora, kolejność trial-major, MemUsage", async () => {
  const { budgetState, supervisorLiveness, dispatchOrder, parseMemUsage, SUPERVISOR_STALE_S } = await lib("queue.ts");
  const jobs = [
    { phase: "done", cost_usd: 0.4, live: null },
    { phase: "failed", cost_usd: 0.1, live: null },
    { phase: "running", cost_usd: null, live: { cost_usd: 0.3 } },
    { phase: "starting", cost_usd: null, live: null },
    { phase: "evaluating", cost_usd: 0.2, live: { cost_usd: 9 } },
  ];
  const b = budgetState(jobs, 1);
  assert.ok(Math.abs(b.spent - 0.7) < 1e-9, "zatrzymane/nieudane też kosztują");
  assert.ok(Math.abs(b.live - 0.3) < 1e-9, "puls liczony tylko dla prób w toku");
  assert.equal(b.over, false);
  assert.equal(budgetState(jobs, 0.9).over, true);
  assert.equal(budgetState(jobs, null).over, false);

  const now = Date.parse("2026-01-01T12:00:00Z");
  const run = { status: "running", updated_at: "2026-01-01T11:59:50Z", host: "h1", pid: 42 };
  assert.equal(supervisorLiveness(run, now, "h1", () => true), "alive");
  assert.equal(supervisorLiveness(run, now, "h1", () => false), "dead", "martwy PID na tej maszynie");
  assert.equal(supervisorLiveness(run, now, "h2", () => false), "alive", "inna maszyna — tylko puls");
  assert.equal(supervisorLiveness({ ...run, updated_at: new Date(now - (SUPERVISOR_STALE_S + 1) * 1000).toISOString() }, now, "h2"), "dead", "puls ucichł");
  for (const status of ["done", "cancelled", "failed"]) assert.equal(supervisorLiveness({ ...run, status }, now, "h1", () => false), "finished");

  const order = dispatchOrder([
    { task: "b", model: "m1", trial: 1 },
    { task: "a", model: "m2", trial: 2 },
    { task: "a", model: "m1", trial: 2 },
    { task: "a", model: "m2", trial: 1 },
    { task: "a", model: "m1", trial: 1 },
  ]).map((j) => `${j.task}/${j.model}/${j.trial}`);
  assert.deepEqual(order, ["a/m1/1", "a/m2/1", "b/m1/1", "a/m1/2", "a/m2/2"], "najpierw próba 1 każdej komórki");

  assert.equal(parseMemUsage("1.2GiB / 7.6GiB"), 1.2 * 1024 ** 3);
  assert.equal(parseMemUsage("512MiB / 7.6GiB"), 512 * 1024 ** 2);
  assert.equal(parseMemUsage("1.5GB / 8GB"), 1.5e9);
  assert.equal(parseMemUsage("0B / 0B"), 0);
  assert.equal(parseMemUsage("--"), null);
  assert.equal(parseMemUsage(""), null);
});

test("bench run: stan biegu na dysku — control.json, linia podsumowania, lista biegów", async () => {
  const q = await lib("queue.ts");
  const root = tempDir("run-state-");
  const id = q.newRunId(new Date("2026-03-04T05:06:07Z"));
  assert.match(id, /^r-20260304-050607-[a-z0-9]{1,4}$/);
  q.ensureRunDir(root, id);
  assert.equal(readFileSync(join(root, "attempts", ".runs", ".gitignore"), "utf8"), "*\n");
  const job = (phase, extra = {}) => ({ phase, cost_usd: null, live: null, result: null, ...extra });
  const run = {
    id, created_at: "", updated_at: "", host: "h", pid: 1, status: "running", stop_reason: null,
    options: { tasks: null, models: null, trials: null, parallel: 2, eval_parallel: 1, evaluate: true, budget_usd: 5, engine: null },
    spent_usd: 0.5, live_usd: 0.25,
    jobs: [job("running"), job("queued"), job("done", { result: { passed: true } }), job("done", { result: { passed: false } }), job("failed")],
  };
  q.writeRun(root, run);
  assert.deepEqual(q.listRuns(root), [id]);
  assert.equal(q.readRun(root, id).spent_usd, 0.5);
  assert.equal(q.runSummaryLine(run), "1 w toku · 1 w kolejce · 2 gotowe (1 PASS) · 1 nieudane — znany koszt $0.50 (+$0.25 w toku) / $5");
  assert.equal(q.takeControl(root, id), null);
  q.writeControl(root, id, "pause");
  assert.equal(q.takeControl(root, id), "pause");
  assert.equal(q.takeControl(root, id), null, "polecenie zdejmowane raz");
});

test("progress: puls → progress.json z wyceną runnera, prośba o stop pierwsza wygrywa", async () => {
  const p = await lib("progress.ts");
  const { parseModelId } = await lib("harness.ts");
  const dir = tempDir("progress-");
  assert.equal(p.refreshProgress(dir, parseModelId("openrouter/x/y"), null), null, "brak pulsu w pierwszych sekundach");
  const tokens = { input: 1_000_000, output: 100_000, cache_read: 0, cache_write: 0 };
  writeFileSync(join(dir, p.HEARTBEAT_FILE), JSON.stringify({ at: "2026-01-01T00:00:00Z", elapsed_s: 40, events: 7, activity: "Bash: ls", tokens, cost_usd: null, cost_source: null }));
  const price = { input: 1, output: 10, cache_read: 0.1 };
  const progress = p.refreshProgress(dir, parseModelId("claude-code:openrouter/anthropic/claude-haiku-4.5"), price);
  assert.equal(progress.activity, "Bash: ls");
  assert.equal(progress.events, 7);
  assert.equal(typeof progress.cost_usd, "number");
  assert.ok(progress.cost_usd > 0, "koszt z tokenów × cena, jak po próbie");
  assert.deepEqual(p.readProgress(dir), progress);
  assert.ok(p.heartbeatAgeS(dir) <= 1);
  assert.equal(p.requestStop(dir, "budżet biegu", "bench run r-1"), true);
  assert.equal(p.requestStop(dir, "cancel", "bench run r-1"), false);
  assert.equal(p.readStopRequest(dir).reason, "budżet biegu");
  assert.deepEqual(p.stopAgentArgs("c1"), ["exec", "c1", "sh", "-c", 'kill -INT "$(cat /bench/agent.pid)"']);
  p.clearTransient(dir);
  assert.equal(p.readStopRequest(dir), null);
  assert.equal(p.readProgress(dir), null);
  assert.ok(p.containerName("t".repeat(300), "m", 1, 1, 9).length <= 200);
});

test("heartbeat: ostatnia czynność agenta z jego własnego strumienia zdarzeń", async () => {
  const { lastActivity, countEvents } = await import(join(ROOT, ".bench-kit", "docker", "heartbeat.mjs"));
  const cc = [
    JSON.stringify({ type: "system", subtype: "init" }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Sprawdzę testy" }] } }),
    JSON.stringify({ type: "user", message: { content: [{ type: "tool_result" }] } }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Uruchamiam" }, { type: "tool_use", name: "Bash", input: { command: "npm test" } }] } }),
    '{"type":"assis', // linia ucięta w trakcie zapisu
  ].join("\n");
  assert.equal(lastActivity("claude-code", cc), "Bash: npm test");
  assert.equal(countEvents("claude-code", cc), 2);
  assert.equal(lastActivity("claude-code", cc + "\n" + JSON.stringify({ type: "result", subtype: "success" })), "koniec sesji (success)");
  assert.equal(lastActivity("claude-code", ""), null);

  const codex = [
    JSON.stringify({ type: "thread.started" }),
    JSON.stringify({ type: "item.completed", item: { type: "reasoning", text: "Plan" } }),
    JSON.stringify({ type: "item.started", item: { type: "command_execution", command: "bash -lc 'ls src'" } }),
  ].join("\n");
  assert.equal(lastActivity("codex", codex), "shell: bash -lc 'ls src'");
  assert.equal(countEvents("codex", codex), 1);
  assert.equal(lastActivity("codex", codex + "\n" + JSON.stringify({ type: "item.completed", item: { type: "file_change", changes: [{ path: "a.ts" }, { path: "b.ts" }] } })), "edit: a.ts, b.ts");
  assert.match(lastActivity("codex", JSON.stringify({ type: "turn.failed", error: { message: "rate limit" } })), /turn\.failed: rate limit/);

  // OpenCode: tekstowy log — ostatnia niepusta linia bez sekwencji ANSI.
  assert.equal(lastActivity("opencode", "\x1b[90m|  Read     src/a.ts\x1b[0m\n\x1b[32m|  Edit     src/b.ts\x1b[0m\n\n"), "| Edit src/b.ts");
  assert.equal(countEvents("opencode", "x"), null);
  assert.ok(lastActivity("claude-code", JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "x".repeat(500) }] } })).length <= 160);
});

test("changes: pliki przejściowe prób pomijane i nie zwijają git add do katalogu", async () => {
  const { planChanges } = await command("changes.ts");
  const root = tempDir("chg-transient-");
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { stdio: "pipe" });
  git("init", "-q");
  writeFileSync(join(root, "bench.config.yaml"), "judge:\n  model: openrouter/a/judge-1\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  const trial = join(root, "attempts", "t1", "m", "trial-1");
  mkdirSync(trial, { recursive: true });
  writeFileSync(join(trial, "attempt.json"), "{}");
  writeFileSync(join(trial, "heartbeat.json"), "{}");
  writeFileSync(join(trial, "evaluating.json"), "{}");
  const plan = planChanges(root, "HEAD");
  assert.deepEqual(plan.transient.sort(), ["attempts/t1/m/trial-1/evaluating.json", "attempts/t1/m/trial-1/heartbeat.json"]);
  const results = plan.groups.find((g) => g.key === "results:t1");
  assert.deepEqual(results.changes.map((c) => c.path), ["attempts/t1/m/trial-1/attempt.json"]);
  const out = execFileSync(process.execPath, ["--experimental-strip-types", join(ROOT, ".bench-kit", "runner", "src", "index.ts"), "changes", "--json", "--root", root], { encoding: "utf8" });
  const specs = JSON.parse(out).groups.find((g) => g.key === "results:t1").pathspecs;
  assert.deepEqual(specs, ["attempts/t1/m/trial-1/attempt.json"], "git add katalogu wniósłby puls do commita");
});

test("trial.sh: każdy harness startuje bez pytań o uprawnienia (headless nie ma kogo zapytać)", () => {
  const script = readFileSync(join(ROOT, ".bench-kit", "docker", "trial.sh"), "utf8");
  const branch = (name) => script.match(new RegExp(`\\n  ${name}\\)\\n([\\s\\S]*?)\\n    ;;`))?.[1] ?? "";
  // Bez tego `opencode run` sam odrzuca prośbę o uprawnienie i kończy sesję
  // kodem 0 z pustym diffem — porażka harnessu zapisana jako porażka modelu.
  assert.match(branch("opencode"), /opencode run --auto /);
  assert.match(branch("claude-code"), /--permission-mode bypassPermissions/);
  assert.match(branch("codex"), /--dangerously-bypass-approvals-and-sandbox/);
});

test("opencode: runner deklaruje modele biegu z cenami; konfiguracja operatora wygrywa", async () => {
  const { parseModelId } = await lib("harness.ts");
  const { opencodeConfigContent, opencodeModelsConfig } = await lib("opencode-config.ts");
  const { catalogLimits, resolvePrice } = await lib("pricing.ts");
  const sonnet = parseModelId("openrouter/anthropic/claude-sonnet-5.5");
  const catalog = new Map([["anthropic/claude-sonnet-5.5", { input: 2, output: 10, cache_read: 0.1, cache_write: 2.5, context_length: 400000, max_output_tokens: 64000 }]]);
  const price = resolvePrice(sonnet, {}, catalog);
  assert.deepEqual(price, { input: 2, output: 10, cache_read: 0.1, cache_write: 2.5, source: "openrouter:anthropic/claude-sonnet-5.5" }, "limity nie wyciekają do ceny");
  const decls = [
    { spec: sonnet, price, limits: catalogLimits(sonnet, catalog) },
    { spec: parseModelId("anthropic/claude-haiku-5"), price: { input: 1, output: 5 } },
    { spec: parseModelId("openrouter/x/no-price"), price: null },
    { spec: parseModelId("claude-code:claude-sonnet-5"), price: { input: 3, output: 15 } },
  ];
  // Bez tej deklaracji OpenCode kończy próbę ProviderModelNotFoundError, a bez `cost` raportuje $0.
  assert.deepEqual(opencodeModelsConfig(decls), {
    provider: {
      openrouter: {
        models: {
          "anthropic/claude-sonnet-5.5": {
            name: "anthropic/claude-sonnet-5.5",
            cost: { input: 2, output: 10, cache_read: 0.1, cache_write: 2.5 },
            limit: { context: 400000, output: 64000 },
          },
          "x/no-price": { name: "x/no-price" },
        },
      },
      anthropic: { models: { "claude-haiku-5": { name: "claude-haiku-5", cost: { input: 1, output: 5 } } } },
    },
  });
  assert.deepEqual(JSON.parse(opencodeConfigContent(decls, undefined).content), opencodeModelsConfig(decls));
  assert.equal(opencodeConfigContent([decls[3]], undefined).content, null, "bez modeli OpenCode nie ma czego ustawiać");

  // Operator u władzy: jego klucze nadpisują deklarację runnera, reszta zostaje dopisana.
  const operator = JSON.stringify({
    permission: { bash: "deny" },
    provider: { openrouter: { options: { baseURL: "http://proxy/v1" }, models: { "anthropic/claude-sonnet-5.5": { cost: { input: 9 } } } } },
  });
  const merged = JSON.parse(opencodeConfigContent(decls, operator).content);
  assert.deepEqual(merged.permission, { bash: "deny" });
  assert.equal(merged.provider.openrouter.options.baseURL, "http://proxy/v1");
  assert.deepEqual(merged.provider.openrouter.models["anthropic/claude-sonnet-5.5"].cost, { input: 9, output: 10, cache_read: 0.1, cache_write: 2.5 });
  assert.ok(merged.provider.openrouter.models["x/no-price"], "model, którego operator nie zna, dopisany");

  // Treść operatora spoza JSON-a (np. z komentarzami): nietknięta, z ostrzeżeniem.
  const raw = opencodeConfigContent(decls, '{ // moje\n "permission": "allow" }');
  assert.equal(raw.content, null);
  assert.match(raw.warning, /NIE dopisuję modeli/);
});

test("attempt: awaria harnessu to nie wynik modelu — nieznany model, odrzucone uprawnienie, kod ≠ 0 bez tokenów", async () => {
  const { detectHarnessFailure } = await command("attempt.ts");
  const { parseModelId } = await lib("harness.ts");
  const opencode = parseModelId("openrouter/anthropic/claude-sonnet-5.5");
  const trial = (log, metrics) => {
    const dir = tempDir("bench-harness-");
    writeFileSync(join(dir, "agent.log"), log);
    if (metrics) writeFileSync(join(dir, "metrics.json"), JSON.stringify(metrics));
    return dir;
  };
  const zero = { cost_usd: 0, tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 } };
  const worked = { cost_usd: 0.01, tokens: { input: 1000, output: 50 } };
  const exit = (agent_exit, timed_out = false) => ({ agent_exit, timed_out });

  // Logi 1:1 z opencode 1.18.3 (z sekwencjami ANSI).
  const notFound = '\x1b[91m\x1b[1mError: \x1b[0m{\n  "name": "UnknownError",\n  "data": {\n    "message": "Unexpected server error. Check server logs for details."\n  }\n}\n';
  assert.match(detectHarnessFailure(trial(notFound, zero), exit(1), opencode), /nie uruchomił modelu "openrouter\/anthropic\/claude-sonnet-5.5"/);
  const rejected =
    "\x1b[0m\n> build · anthropic/claude-sonnet-5.5\n\x1b[0m\n\x1b[93m\x1b[1m! \x1b[0mpermission requested: external_directory (/*); auto-rejecting\n" +
    '\x1b[0m✗ \x1b[0mGlob "{AGENTS.md,CLAUDE.md}" failed\x1b[90m in /\x1b[0m\n\x1b[91m\x1b[1mError: \x1b[0mThe user rejected permission to use this specific tool call.\n';
  // Kod 0 i realne tokeny — bez tej reguły pusty diff szedł do oceny jako FAIL modelu.
  assert.match(detectHarnessFailure(trial(rejected, worked), exit(0), opencode), /odrzucił prośbę o uprawnienie.*external_directory/);

  // Kod ≠ 0 bez żadnego tokenu — dowolny harness.
  const claude = parseModelId("claude-code:claude-sonnet-5");
  assert.match(detectHarnessFailure(trial("", zero), exit(1), claude), /kodem 1 bez żadnego tokenu/);
  assert.match(detectHarnessFailure(trial("", null), exit(2), claude), /kodem 2 bez żadnego tokenu/, "brak metrics.json = brak tokenów");
  assert.match(detectHarnessFailure(trial("", { tokens: { input: null, output: null } }), exit(1), opencode), /bez żadnego tokenu/);

  // To NIE są awarie harnessu: model pracował, timeout, kill sygnałem, zwykły sukces.
  assert.equal(detectHarnessFailure(trial("some error", worked), exit(1), opencode), null);
  assert.equal(detectHarnessFailure(trial("", { tokens: { input: 0, output: 0, cache_read: 5000 } }), exit(1), claude), null);
  assert.equal(detectHarnessFailure(trial(notFound, zero), exit(124, true), opencode), null);
  assert.equal(detectHarnessFailure(trial("", zero), exit(137), opencode), null);
  assert.equal(detectHarnessFailure(trial("> build\nDone.\n", worked), exit(0), opencode), null);
  assert.equal(detectHarnessFailure(trial("agent czyta: permission requested: x; auto-rejecting w kodzie repo", worked), exit(0), claude), null, "sygnatura OpenCode tylko dla OpenCode");
  assert.equal(detectHarnessFailure(trial("", zero), null, opencode), null);
});

test("static/lint: npm bez lockfile'a instaluje przez npm install, a bez zależności nie instaluje wcale", async () => {
  const { parse } = await import(join(ROOT, ".bench-kit", "runner", "node_modules", "yaml", "dist", "index.js"));
  const check = parse(readFileSync(join(ROOT, "evaluation-pool", "static", "lint", "check.yaml"), "utf8"));
  const script = check.checks.find((c) => c.name === "lint").run;
  // Atrapa npm zapisuje swoje wywołania — bez sieci i bez prawdziwej instalacji.
  const bin = tempDir("bench-lint-bin-");
  writeFileSync(join(bin, "npm"), '#!/bin/sh\necho "$*" >> "$NPM_CALLS"\n', { mode: 0o755 });
  const run = (pkg, files = []) => {
    const repo = tempDir("bench-lint-repo-");
    writeFileSync(join(repo, "package.json"), JSON.stringify(pkg));
    for (const file of files) writeFileSync(join(repo, file), "{}");
    const calls = join(repo, ".npm-calls");
    execFileSync("bash", ["-c", script], { cwd: repo, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, NPM_CALLS: calls }, stdio: "pipe" });
    return readFileSync(calls, "utf8").trim().split("\n");
  };
  const lint = { scripts: { lint: "node scripts/lint.mjs" } };
  // Repo bez zależności i bez lockfile'a: `npm ci` kończyło się EUSAGE i guard był czerwony na czystym pinie.
  assert.deepEqual(run(lint), ["run lint"]);
  assert.deepEqual(run({ ...lint, devDependencies: { eslint: "^9" } }), ["install --no-audit --no-fund --no-package-lock", "run lint"]);
  assert.deepEqual(run({ ...lint, devDependencies: { eslint: "^9" } }, ["package-lock.json"]), ["ci --no-audit --no-fund", "run lint"]);
  assert.deepEqual(run(lint, ["npm-shrinkwrap.json"]), ["ci --no-audit --no-fund", "run lint"]);
});

test("bench-status: rozgrzanie obrazu w tle bez nohup (w sesji agenta nohup nie startuje)", () => {
  const skillText = readFileSync(join(ROOT, ".agents", "skills", "bench-status", "SKILL.md"), "utf8");
  const warm = skillText.split("\n").find((line) => line.includes("doctor --warm"));
  assert.ok(warm, "komenda rozgrzania jest w skillu");
  assert.doesNotMatch(warm, /\bnohup\b/);
  // Podpowłoka w tle z zamkniętym stdin: wraca od razu i przeżywa koniec komendy.
  assert.match(warm, /^\(node .* doctor --warm --offline > \.bench-warm\.log 2>&1 < \/dev\/null &\)$/);
});

test("raport HTML: baner wniosku i nota o remisie widoczne przy dwóch modelach; link do data.json tylko, gdy plik powstaje", async () => {
  const vm = await import("node:vm");
  const app = readFileSync(join(ROOT, ".bench-kit", "runner", "assets", "leaderboard", "app.js"), "utf8");
  const row = (model, passed, cost) => ({ model, trials: 3, passed, median_total: passed === 3 ? 1 : 0.1, median_cost_usd: cost, median_duration_s: 30 });
  const render = (data) => {
    const el = { innerHTML: "", style: {}, addEventListener() {} };
    const site = {
      title: "T",
      generated_at: "2026-11-27T00:00:00.000Z",
      pass_threshold: 0.7,
      runs: [{ id: "summary", generated_at: "2026-11-27T00:00:00.000Z", total_cost_usd: 1, trials: 0 }],
      tasks: [{
        task: "tiered-volume-discounts",
        eras: [{
          stamps: { template_version: "0.42.0", task_hash: "abcdef0123", judge_model: "openrouter/google/gemini", rubric_version: "1" },
          current: true,
          // 3/3 kontra 2/3: przedziały Wilsona się nachodzą — typowy remis małej próby.
          runs: [{ run_id: "summary", generated_at: "2026-11-27T00:00:00.000Z", rows: [row("openrouter/a/model-a", 3, 0.05), row("openrouter/b/model-b", 2, 0.07)] }],
        }],
      }],
      ...data,
    };
    vm.runInNewContext(`const DATA = ${JSON.stringify(site)};\n${app}`, { document: { getElementById: () => el } });
    return el.innerHTML;
  };
  const html = render({});
  // Baner: verdictHtml istniał, ale eraHtml nie dostawał nazwy zadania.
  assert.match(html, /class="vlabel">Wniosek — tiered-volume-discounts</);
  assert.match(html, /class="vpick">model-a</);
  assert.match(html, /Tej próby nie wystarcza, żeby odróżnić go od: model-b/);
  // Nota o remisie: renderowała się tylko przy więcej niż jednym paśmie.
  assert.match(html, /class="bandhead"><td colspan="7">↕ tych modeli ta próba nie rozróżnia/);
  // bench-analysis --html to jeden plik: bez linku do data.json, którego nie ma.
  assert.doesNotMatch(html, /data\.json/);
  assert.match(render({ data_file: "data.json" }), /Surowe raporty: <a href="data\.json">data\.json<\/a>/);
});

// Instancja-atrapa do testów CLI planu biegu: config template'u + zadanie-demo,
// ceny w configu (bez sieci do katalogu OpenRouter), bez silnika kontenerów.
const planInstance = () => {
  const root = tempDir("bench-plan-inst-");
  const models = ["openrouter/openai/gpt-6.1-sol", "openrouter/anthropic/claude-sonnet-5.5", "openrouter/deepseek/deepseek-v4.1-flash"];
  writeFileSync(
    join(root, "bench.config.yaml"),
    readFileSync(join(ROOT, "bench.config.yaml"), "utf8") +
      "\npricing:\n" + models.map((m) => `  "${m}": { input: 2, output: 10, cache_read: 0.1 }\n`).join(""),
  );
  mkdirSync(join(root, ".bench-kit"));
  writeFileSync(join(root, ".bench-kit", "VERSION"), "0.0.0\n");
  const task = join(root, "tasks", "demo-hello-bench");
  mkdirSync(task, { recursive: true });
  for (const file of ["task.yaml", "prompt.md"]) {
    writeFileSync(join(task, file), readFileSync(join(ROOT, ".github", "fixtures", "tasks", "demo-hello-bench", file)));
  }
  return root;
};
const benchCli = (args, env = {}) => {
  try {
    const stdout = execFileSync(process.execPath, ["--experimental-strip-types", join(ROOT, ".bench-kit", "runner", "src", "index.ts"), ...args], { encoding: "utf8", stdio: "pipe", env: { ...process.env, OPENROUTER_API_KEY: "", ...env } });
    return { status: 0, stdout, stderr: "" };
  } catch (err) {
    return { status: err.status, stdout: String(err.stdout ?? ""), stderr: String(err.stderr ?? "") };
  }
};

const runDirs = (root) => existsSync(join(root, "attempts/.runs")) ? readdirSync(join(root, "attempts/.runs")).filter(n => n.startsWith("r-")) : [];

test("checkpoint rejects missing keys without estimating spend or creating a run", () => {
  const root = planInstance();
  const check = benchCli(["run", "--max-cost", "0.01", "--root", root, "--engine", "/usr/bin/false"]);
  assert.equal(check.status, 1);
  assert.match(check.stderr, /NOT READY.*OPENROUTER_API_KEY/);
  assert.doesNotMatch(check.stdout, /projekcja|TOKEN_PRIOR|wystartował w tle/);
  assert.deepEqual(runDirs(root), []);
});

test("doctor: końce linii — CRLF w trial.sh to BRAK, autocrlf bez .gitattributes to WARN", async () => {
  const { lineEndingsCheck } = await command("doctor.ts");
  const crlf = lineEndingsCheck("/x", { trialSh: "#!/usr/bin/env bash\r\necho\r\n", autocrlf: "true", gitattributesLf: false });
  assert.equal(crlf.status, "BRAK");
  assert.match(crlf.detail, /bash\\r/);
  assert.match(crlf.fix, /eol=lf/);
  const risky = lineEndingsCheck("/x", { trialSh: "#!/usr/bin/env bash\necho\n", autocrlf: "true", gitattributesLf: false });
  assert.equal(risky.status, "WARN");
  assert.equal(lineEndingsCheck("/x", { trialSh: "#!/usr/bin/env bash\n", autocrlf: "true", gitattributesLf: true }).status, "OK");
  assert.equal(lineEndingsCheck("/x", { trialSh: null, autocrlf: "", gitattributesLf: false }).status, "OK");
  // Template sam niesie .gitattributes z LF, a update synchronizuje go do instancji.
  assert.match(readFileSync(join(ROOT, ".gitattributes"), "utf8"), /^\* text=auto eol=lf$/m);
  const { SHARED_ROOT_FILES } = await import(join(ROOT, ".bench-kit", "bootstrap", "zones.mjs"));
  assert.ok(SHARED_ROOT_FILES.includes(".gitattributes"));
});

test("workspace prób: core.autocrlf=false wygrywa z autocrlf hosta (checkout zostawia LF)", async () => {
  const { initWorkspace } = await lib("pin-source.ts");
  const base = tempDir("bench-crlf-");
  const src = join(base, "src");
  execFileSync("git", ["init", "-q", src]);
  writeFileSync(join(src, "run.sh"), "#!/usr/bin/env bash\necho ok\n");
  execFileSync("git", ["-C", src, "add", "."]);
  execFileSync("git", ["-C", src, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"]);
  const sha = execFileSync("git", ["-C", src, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const ws = join(base, "ws");
  initWorkspace(ws, "test");
  assert.equal(execFileSync("git", ["-C", ws, "config", "--local", "core.autocrlf"], { encoding: "utf8" }).trim(), "false");
  // Symulacja Git for Windows: globalne (~/.gitconfig) autocrlf=true nie przebija lokalnego false.
  const home = join(base, "home");
  mkdirSync(home);
  writeFileSync(join(home, ".gitconfig"), "[core]\n\tautocrlf = true\n");
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config") };
  execFileSync("git", ["-C", ws, "fetch", "-q", src, sha], { env });
  execFileSync("git", ["-C", ws, "checkout", "-q", sha], { env });
  assert.equal(readFileSync(join(ws, "run.sh"), "utf8"), "#!/usr/bin/env bash\necho ok\n");
});

test("bootstrap: npm ci na Windowsie przez powłokę (npm.cmd), gdzie indziej bez", async () => {
  const { npmCiCommand } = await import(join(ROOT, ".bench-kit", "bootstrap", "index.mjs"));
  const win = npmCiCommand("win32");
  assert.equal(win.shell, true);
  assert.deepEqual(win.args, []);
  assert.match(win.command, /^npm ci /);
  const posix = npmCiCommand("linux");
  assert.equal(posix.shell, false);
  assert.equal(posix.command, "npm");
  assert.deepEqual(posix.args, ["ci", "--no-audit", "--no-fund"]);
});

test("node 26: doctor, engines runnera i obraz prób mówią tę samą wersję", async () => {
  const { nodeCheck, MIN_NODE_MAJOR } = await command("doctor.ts");
  assert.equal(MIN_NODE_MAJOR, 26);
  assert.equal(nodeCheck("26.0.0").status, "OK");
  const old = nodeCheck("24.22.2");
  assert.equal(old.status, "BRAK");
  assert.match(old.fix, /node >= 26/);
  const pkg = JSON.parse(readFileSync(join(ROOT, ".bench-kit", "runner", "package.json"), "utf8"));
  assert.equal(pkg.engines.node, `>=${MIN_NODE_MAJOR}`);
  const dockerfile = readFileSync(join(ROOT, ".bench-kit", "docker", "Dockerfile"), "utf8");
  assert.match(dockerfile, new RegExp(`^FROM node:${MIN_NODE_MAJOR}-bookworm-slim$`, "m"));
  for (const workflow of [".github/workflows/ci.yaml", ".bench-kit/workflows/readiness.yaml", ".bench-kit/workflows/leaderboard.yaml"]) {
    const versions = [...readFileSync(join(ROOT, workflow), "utf8").matchAll(/node-version: (\d+)/g)].map((m) => Number(m[1]));
    assert.ok(versions.length > 0 && versions.every((v) => v === MIN_NODE_MAJOR), workflow);
  }
});

test("funds: dostępne = min(limit klucza, kredyty konta); tylko potwierdzone dodatnie środki pozwalają na start", async () => {
  const { openRouterFunds, fundsVerdict, usesOpenRouter } = await lib("funds.ts");
  const fake = (key, credits) => async (url) => ({ ok: true, json: async () => ({ data: url.endsWith("/key") ? key : credits }) });
  // Wyczerpany limit klucza przy pieniądzach na koncie (HTTP 402 w połowie biegu) → odmowa.
  const exhausted = await openRouterFunds("k", fake({ limit: 50, usage: 50.08, limit_remaining: 0 }, { total_credits: 470, total_usage: 447.45 }));
  assert.equal(exhausted.available, 0);
  assert.equal(fundsVerdict(exhausted).level, "refuse");
  assert.match(fundsVerdict(exhausted).message, /limit klucza/);
  // Klucz bez limitu: decyduje konto.
  const account = await openRouterFunds("k", fake({ limit: null, usage: 5 }, { total_credits: 100, total_usage: 90 }));
  assert.equal(account.available, 10);
  assert.equal(fundsVerdict(account).level, "ok");
  assert.equal(fundsVerdict({ ...account, available: 0.01, account_remaining: 0.01 }).level, "ok");
  assert.equal(fundsVerdict({ ...account, available: 0, account_remaining: 0 }).level, "refuse");
  const offline = await openRouterFunds("k", async () => {
    throw new Error("offline");
  });
  assert.equal(offline.available, null);
  assert.equal(fundsVerdict(offline).level, "refuse");
  // Tylko modele płacące kluczem OpenRouter uruchamiają kontrolę.
  assert.equal(usesOpenRouter(["openrouter/openai/gpt-6.1-sol"]), true);
  assert.equal(usesOpenRouter(["claude-code:claude-sonnet-5-5"]), false);
});

test("profiles: explicit auth, isolated credentials, stable identity and native subscriptions only", async () => {
  const { BenchConfigSchema } = await import("../../.bench-kit/runner/src/schemas/config.ts");
  const { resolveModel, trialEnvNames, checkIdentity } = await lib("harness.ts");
  const model = "claude-code:claude-sonnet-4-5";
  const config = { base_repos: [{ name: "test", url: "test" }], judge: { model: "openrouter/x/y" },
    defaults: { models: ["key", "max"] }, model_profiles: { key: { model, auth: "api_key" }, max: { model, auth: "subscription" } } };
  const valid = BenchConfigSchema.parse(config);
  for (const bad of [{ model }, { model, auth: "api_key", token: "fake" },
    { model: "codex:openrouter/openai/gpt", auth: "subscription" }, { model: "openai/gpt", auth: "subscription" },
    { model: "max", auth: "api_key" }]) {
    assert.equal(BenchConfigSchema.safeParse({ ...config, model_profiles: { bad } }).success, false);
  }
  const api = resolveModel("key", valid);
  const max = resolveModel("max", valid);
  assert.equal(api.identity.underlying, "anthropic/claude-sonnet-4.5");
  assert.equal(api.identity.underlying, max.identity.underlying);
  assert.throws(() => checkIdentity(api, { model: "key", identity: max.identity }));
  const env = Object.fromEntries(["OPENAI_API_KEY", "CODEX_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY",
    "CLAUDE_CODE_OAUTH_TOKEN", "OPENCODE_CONFIG_CONTENT", "OTHER_API_KEY"].map(name => [name, "fake-secret"]));
  assert.deepEqual(trialEnvNames(api, env), ["ANTHROPIC_API_KEY"]);
  assert.deepEqual(trialEnvNames(resolveModel("codex:gpt", valid), env), ["CODEX_API_KEY"]);
  assert.deepEqual(trialEnvNames(resolveModel("openrouter/a/b", valid), env), ["OPENROUTER_API_KEY"]);
  assert.deepEqual(trialEnvNames(max, env), []);
  assert.doesNotMatch(JSON.stringify(api), /fake-secret/);
});

test("profiles: mixed checkpoint, no paid fallback, no reuse of an old profile", () => {
  const root = planInstance();
  const file = join(root, "bench.config.yaml");
  writeFileSync(file, readFileSync(file, "utf8") + `
  "codex:gpt": { input: 2, output: 10, cache_read: 0.1 }
  "claude-code:sonnet": { input: 2, output: 10, cache_read: 0.1 }
model_profiles:
  plus: { model: "codex:gpt", auth: subscription }
  key: { model: "codex:gpt", auth: api_key }
  max: { model: "claude-code:sonnet", auth: subscription }
`);
  const opts = ["--root", root, "--max-cost", "1", "--trials", "1", "--engine", "/usr/bin/false", "--models"];
  const check = benchCli(["run", ...opts, "key,plus,max"]);
  assert.equal(check.status, 1);
  assert.match(check.stderr, /NOT READY.*OPENROUTER_API_KEY/s);
  assert.doesNotMatch(check.stdout, /projekcja/);
  const cell = join(root, "results", "another-task", "key", "trial-1");
  mkdirSync(cell, { recursive: true });
  writeFileSync(join(cell, "result.json"), JSON.stringify({ model: "key", identity: { model: "codex:other", auth: "api_key" } }));
  assert.match(benchCli(["run", ...opts, "key"]).stderr, /nową nazwę profilu/);
});

test("billing: $1.20 equivalent, $1 cap, unknown legacy cost and live accounting", async () => {
  const { billingFields, paid, paidTotal } = await lib("billing.ts");
  const { budgetState } = await lib("queue.ts");
  const { finalizeCost } = await lib("pricing.ts");
  const { resolveModel } = await lib("harness.ts");
  const spec = resolveModel("max", { model_profiles: { max: { model: "claude-code:sonnet", auth: "subscription" } } });
  const usage = { cost_usd: 0, harness_cost_usd: 0, cost_source: "harness", tokens: { input: 100000, output: 100000 }, duration_s: 90 };
  finalizeCost(usage, spec, { input: 2, output: 10, source: "config" });
  assert.equal(usage.cost_usd, 1.2);
  assert.equal(usage.harness_cost_usd, 0);
  assert.equal(usage.duration_s, 90);
  const api = { ...usage, ...billingFields(usage, "api_key") };
  const sub = { ...usage, ...billingFields(usage, "subscription", "confirmed") };
  assert.equal(paidTotal([api, sub]), 1.2);
  assert.equal(paid({ cost_usd: 0, cost_source: null }), null);
  assert.equal(paid({ cost_usd: 1.2, paid_usd: null }), null);
  assert.equal(paid({ cost_usd: 1.2 }), 1.2);
  for (const item of [api, sub]) {
    const settled = budgetState([{ phase: "done", ...item, live: item }], 1);
    assert.equal(settled.over, item === api);
    assert.equal(settled.spent, item.paid_usd);
    assert.equal(budgetState([{ phase: "running", live: item }], 1).over, item === api);
  }
});

test("report and analysis keep paid spend separate from cost per pass", () => {
  const root = planInstance();
  const results = join(root, "results");
  for (const [model, billing] of [["key", "api"], ["plus", "subscription"]]) {
    const dir = join(results, "demo-hello-bench", model, "trial-1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "result.json"), JSON.stringify({
      model, trial: 1, task: "demo-hello-bench", billing, paid_usd: billing === "api" ? 1.2 : 0,
      identity: { model: "codex:gpt", underlying: "openai/gpt", auth: billing === "api" ? "api_key" : billing },
      scores: { static: 1, tests: 1, e2e: null, judge: 1 }, passed: true, total: 1,
      tokens: { input: 100000, output: 100000 }, cost_usd: 1.2, cost_source: "config", duration_s: 90,
      stamps: { template_version: "1", task_hash: "a".repeat(64), judge_model: "other", rubric_version: "1" },
    }));
  }
  const result = benchCli(["report", "--run", results, "--root", root]);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(readFileSync(join(results, "report.json")));
  assert.equal(report.total_paid_usd, 1.2);
  assert.equal(report.total_cost_usd, 2.4);
  const summary = JSON.parse(execFileSync(process.execPath, [join(ROOT, ".agents/skills/bench-analysis/summarize.mjs"), "--root", root]));
  assert.equal(summary.total_paid_usd, 1.2);
  assert.equal(summary.total_spend_usd, 2.4);
  assert.deepEqual(summary.quality.models.map(m => [m.model, m.cost_per_pass_mean]), [["key", 1.2], ["plus", 1.2]]);
  for (const row of summary.tasks[0].models) {
    assert.equal(row.expected_cost_per_pass, 1.2);
    assert.equal(row.mean_duration_s, 90);
  }
});

test("quota: immutable archive, recovery after rename, two windows and an independent API job", async () => {
  const { archiveInterruption, priorInterruptions, quotaWait, Interruption } = await lib("quota.ts");
  const { budgetState } = await lib("queue.ts");
  const root = tempDir("bench-quota-");
  const dir = join(root, "attempts", "task", "max", "trial-1");
  const now = Date.UTC(2026, 11, 12);
  const iso = hours => new Date(now + hours * 3600000).toISOString();
  const quota = { account: "claude-code", execution: crypto.randomUUID(), reason: "quota_exhausted",
    resets: [iso(1), iso(2)], paid_usd: 0.1, duration_s: 15 };
  assert.equal(Interruption.safeParse({ ...quota, reason: "HTTP 429" }).success, false);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "attempt.json"), JSON.stringify({ model: "max", quota }));
  writeFileSync(join(dir, "metrics.json"), JSON.stringify({ cost_usd: 0.5 }));
  const target = archiveInterruption(dir, quota);
  const job = { phase: "queued", account: "claude-code", interruptions: priorInterruptions(dir) };
  const sibling = { phase: "queued", account: "claude-code" };
  const key = { phase: "queued" };
  const jobs = [job, sibling, key];
  assert.equal(quotaWait(key, jobs, now), null);
  assert.match(quotaWait(sibling, jobs, now + 3600000), /limit/);
  assert.equal(quotaWait(sibling, jobs, now + 7200000), null);
  job.phase = "running";
  assert.match(quotaWait(sibling, jobs, now + 7200000), /zajęte/);
  assert.equal(budgetState(jobs, 1).spent, 0.1);
  assert.equal(job.interruptions[0].duration_s, 15);
  mkdirSync(dir);
  writeFileSync(join(dir, "attempt.json"), JSON.stringify({ model: "max" }));
  writeFileSync(join(dir, "metrics.json"), JSON.stringify({ cost_usd: 1.2, paid_usd: 0 }));
  assert.equal(archiveInterruption(dir, quota), target);
  assert.equal(JSON.parse(readFileSync(join(dir, "metrics.json"))).cost_usd, 1.2);
  job.interruptions[0].resets = [null];
  assert.match(quotaWait(sibling, jobs, now + 7200000), /sprawdź/);
});

test("OpenCode keeps only the selected provider and rejects hidden routing for profiles", async () => {
  const { trialOperatorConfig } = await lib("opencode-config.ts");
  const { resolveModel } = await lib("harness.ts");
  const raw = JSON.stringify({ provider: { custom: { options: { baseURL: "http://proxy" } }, other: { apiKey: "fake-secret" } } });
  const selected = trialOperatorConfig(resolveModel("custom/model", {}), raw);
  assert.match(selected, /proxy/);
  assert.doesNotMatch(selected, /fake-secret/);
  const named = resolveModel("key", { model_profiles: { key: { model: "custom/model", auth: "api_key" } } });
  assert.throws(() => trialOperatorConfig(named, raw), /OPENCODE_CONFIG_CONTENT/);
  assert.equal(trialOperatorConfig(resolveModel("codex:gpt", {}), raw), undefined);
});

test("checkpoint ignores historical prices and checks the concrete model against the judge", () => {
  const root = planInstance();
  const file = join(root, "bench.config.yaml");
  writeFileSync(file, readFileSync(file, "utf8") + `
  "codex:gpt": { input: 2, output: 10 }
model_profiles:
  key: { model: "codex:gpt", auth: api_key }
  plus: { model: "codex:gpt", auth: subscription }
  same: { model: "claude-code:claude-opus-5-5", auth: subscription }
`);
  for (const [model, auth, paid_usd] of [["key", "api_key", 1.2], ["plus", "subscription", 0]]) {
    const cell = join(root, "results/demo-hello-bench", model, "trial-1");
    mkdirSync(cell, { recursive: true });
    writeFileSync(join(cell, "result.json"), JSON.stringify({
      model, identity: { model: "codex:gpt", auth }, cost_usd: 1.2, paid_usd, duration_s: 90,
    }));
  }
  const opts = ["--root", root, "--max-cost", "1", "--trials", "1", "--engine", "/usr/bin/false", "--models"];
  assert.match(benchCli(["run", ...opts, "key"]).stderr, /NOT READY/);
  assert.match(benchCli(["run", ...opts, "plus"]).stderr, /NOT READY/);
  assert.match(benchCli(["run", ...opts, "same"]).stderr, /model sędziego/);
});

test("auth alone cannot confirm coverage or turn unknown live spend into a free trial", async () => {
  const { refreshProgress } = await lib("progress.ts");
  const { resolveModel } = await lib("harness.ts");
  const { budgetState } = await lib("queue.ts");
  const dir = tempDir("bench-coverage-");
  const model = "claude-code:claude-sonnet-4-5";
  const config = { model_profiles: { sub: { model, auth: "subscription" } } };
  writeFileSync(join(dir, "heartbeat.json"), JSON.stringify({
    cost_usd: 1.2, cost_source: "harness", tokens: { input: 100000, output: 100000 }, elapsed_s: 90,
  }));
  const live = refreshProgress(dir, resolveModel("sub", config), null);
  assert.equal(live.cost_usd, 1.2);
  assert.equal(live.paid_usd, null);
  assert.equal(live.paid_source, null);
  assert.equal(budgetState([{ phase: "running", live }], 5).over, false);
  assert.equal(budgetState([{ phase: "done", ...live }], 5).over, false);
  assert.equal(budgetState([{ phase: "running", live }], null).over, false);
  const api = refreshProgress(dir, resolveModel(model, config), null);
  assert.equal(api.paid_usd, 1.2);
  assert.equal(api.paid_source, "estimate");
  assert.equal(budgetState([{ phase: "running", live: api }], 5).over, false);
});

test("pending jobs keep identities and omit cost forecasts", async () => {
  const { planRun } = await lib("plan.ts");
  const { loadConfig } = await lib("instance.ts");
  const root = planInstance();
  const file = join(root, "bench.config.yaml");
  writeFileSync(file, readFileSync(file, "utf8") + `
  "codex:gpt": { input: 2, output: 10 }
model_profiles:
  key: { model: "codex:gpt", auth: api_key }
  sub: { model: "codex:gpt", auth: subscription }
`);
  for (const [model, auth, paid_usd] of [["key", "api_key", 0.8], ["sub", "subscription", 0]]) {
    const cell = join(root, "results/demo-hello-bench", model, "trial-1");
    mkdirSync(cell, { recursive: true });
    writeFileSync(join(cell, "result.json"), JSON.stringify({
      model, identity: { model: "codex:gpt", auth }, cost_usd: 1.2, paid_usd,
    }));
  }
  const plan = planRun(root, loadConfig(root), { tasks: null, models: ["key", "sub"], trials: 1, maxCost: 1 });
  assert.ok(!("projected_usd" in plan));
  assert.equal(plan.budget_usd, 1);
  assert.deepEqual(plan.jobs.map(j => [j.model, j.identity.auth, j.identity.underlying]), [
    ["key", "api_key", "openai/gpt"], ["sub", "subscription", "openai/gpt"],
  ]);
  assert.deepEqual(plan.jobs.map(j => [j.task, j.trial, j.timeout_s]), [["demo-hello-bench", 1, 300], ["demo-hello-bench", 1, 300]]);
  const opts = ["--root", root, "--max-cost", "1", "--trials", "1", "--models", "key,sub", "--engine", "/usr/bin/false"];
  assert.match(benchCli(["run", ...opts]).stderr, /NOT READY/);
  // Planowanie to funkcja biblioteki — dawna flaga podprocesu nie istnieje.
  assert.equal(benchCli(["attempt", "--plan-out", join(root, "plan.json"), ...opts.slice(0, -2)]).status, 2);
});

test("planRun: top-up skips preserved and running trials, keeps errors for the checkpoint", async () => {
  const { planRun } = await lib("plan.ts");
  const { loadConfig } = await lib("instance.ts");
  const root = planInstance();
  const config = loadConfig(root);
  const model = "openrouter/openai/gpt-6.1-sol";
  const cell = join(root, "attempts/demo-hello-bench/openrouter-openai-gpt-6.1-sol");
  mkdirSync(join(cell, "trial-1"), { recursive: true });
  writeFileSync(join(cell, "trial-1/attempt.json"), JSON.stringify({ model }));
  mkdirSync(join(cell, "trial-2"), { recursive: true });
  writeFileSync(join(cell, "trial-2/running.json"), JSON.stringify({ host: "elsewhere", pid: 1, started_at: new Date().toISOString(), timeout_s: 300 }));
  const plan = planRun(root, config, { tasks: ["demo-hello-bench"], models: [model], trials: 3, maxCost: null });
  assert.deepEqual(plan.jobs.map(j => j.trial), [3]);
  assert.equal(plan.skipped, 1);
  assert.equal(plan.running, 1);
  assert.equal(plan.budget_usd, config.defaults.max_cost_usd ?? null);
  assert.deepEqual(planRun(root, config, { tasks: null, models: [model], trials: 1, maxCost: 2 }).jobs, []);
  assert.throws(() => planRun(root, config, { tasks: ["nope"], models: [model], trials: 1, maxCost: null }), /nieznane zadanie: nope/);
  const run = benchCli(["run", "--root", root, "--tasks", "nope", "--models", model, "--json"]);
  assert.equal(run.status, 1);
  assert.deepEqual(JSON.parse(run.stdout).blockers, [{ kind: "plan", message: "nieznane zadanie: nope" }]);
  const done = benchCli(["run", "--root", root, "--models", model, "--trials", "1", "--json"]);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(JSON.parse(done.stdout).status, "nothing_to_do");
});

test("host can finalize read-only Docker metrics without mutating the adapter file", { skip: process.platform === "win32" }, async () => {
  const { linkSync } = await import("node:fs");
  const { saveTrialMetrics } = await command("attempt.ts");
  const { resolveModel } = await lib("harness.ts");
  const dir = tempDir("bench-readonly-");
  const path = join(dir, "metrics.json");
  const original = join(dir, "adapter.json");
  const metrics = { cost_usd: 1.2, cost_source: "harness", duration_s: 90 };
  writeFileSync(path, JSON.stringify(metrics), { mode: 0o444 });
  linkSync(path, original);
  const spec = resolveModel("key", { model_profiles: { key: { model: "openrouter/a/b", auth: "api_key" } } });
  saveTrialMetrics(path, metrics, spec, null);
  const saved = JSON.parse(readFileSync(path));
  assert.equal(saved.paid_usd, 1.2);
  assert.equal(saved.duration_s, 90);
  assert.equal(JSON.parse(readFileSync(original)).paid_usd, undefined);
  assert.equal(readdirSync(dir).length, 2);
});

test("funds: profile IDs resolve before checking the provider share of a mixed plan", async () => {
  const { usesOpenRouter } = await lib("funds.ts");
  const { resolveModel } = await lib("harness.ts");
  const config = { model_profiles: {
    routed: { model: "codex:openrouter/openai/gpt", auth: "api_key" },
    direct: { model: "codex:gpt", auth: "api_key" },
    sub: { model: "codex:gpt", auth: "subscription" },
  } };
  const models = ["direct", "sub"].map(id => resolveModel(id, config).identity.model);
  assert.equal(usesOpenRouter(models), false);
  assert.equal(usesOpenRouter([...models, "openrouter/google/judge"]), true);
  assert.equal(usesOpenRouter([...models, resolveModel("routed", config).identity.model]), true);
});

test("resume checks profile identity before clearing the environment breaker", async () => {
  const root = planInstance();
  const { ensureRunDir, writeRun, readRun } = await lib("queue.ts");
  const id = "r-20261212-120000-test";
  ensureRunDir(root, id);
  const model = "openrouter/openai/gpt-6.1-sol";
  const run = { id, status: "paused", updated_at: "2020-01-01T00:00:00Z", host: "other",
    breaker: { job: "failed", reason: "HTTP 402", kind: "attempt" },
    jobs: [{ phase: "queued", model, identity: { model: "codex:other", auth: "api_key" } }],
  };
  writeRun(root, run);
  const result = benchCli(["run", "resume", id, "--root", root]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /nową nazwę profilu/);
  assert.deepEqual(readRun(root, id), run);
});

test("OpenCode: code in tool output cannot override a signal or manufacture a provider error", async () => {
  const {detectProviderError} = await command("attempt.ts");
  const {exclusion} = await lib("eligibility.ts");
  const dir = tempDir("bench-provider-");
  const detect = (log, agent_exit = 1) => {
    writeFileSync(join(dir,"agent.log"),log);
    return detectProviderError(dir, {agent_exit, timed_out:false}, {harness:"opencode"});
  };
  const code = 'reportHandledFailure({status: 500});\nreturn json(500, {error:"Internal server error"});';
  assert.equal(detect(code),false);
  assert.equal(detect(code,137),false);
  const api = '\x1b[91m\x1b[1mError: \x1b[0m{"name":"APIError","data":{"statusCode":429,"message":"Too many requests"}}';
  assert.equal(detect(api),true);
  assert.equal(detect(api,137),false);
  assert.equal(detect(api,0),false);
  assert.match(exclusion({provider_error:true,infra_failure:false}),/dostawcy/);
  assert.equal(exclusion({infra_failure:false}),null);
});

test("PR proof rejects missing results, unrelated exit codes and broken toolchains", async () => {
  const {evidence,mergedCommit} = await lib("proof.ts");
  const {guardExecutionError} = await lib("containers.ts");
  const ref = "tests/demo-pr";
  const outcome = (log_tail,exit=1) => ({total:1,score:0,checks:[{name:"test",exit,log_tail}]});
  assert.throws(() => evidence(ref,undefined,"fail"),/brak kompletu/);
  assert.throws(() => evidence(ref,outcome("installation failed"),"fail"),/diagnostyki/);
  assert.throws(() => evidence(ref,outcome("AssertionError: expected 2"),"pass"),/expected 2/);
  assert.equal(evidence(ref,outcome("3 tests failed"),"fail").expected,"fail");
  for (const failed of [outcome("",127),outcome("bash: line 1: pnpm: command not found"),outcome("[bench] SETUP_FAILED: npm ci"),outcome("",-1)]) {
    assert.match(guardExecutionError({[ref]:failed}),/wykonać guarda/);
  }
  assert.equal(guardExecutionError({[ref]:outcome("AssertionError: expected 2")}), null);
  const root = tempDir("proof-");
  assert.equal(mergedCommit(root,"demo",{evaluation:["static/lint"]}),null);
  assert.throws(() => mergedCommit(root,"demo",{evaluation:[ref]}),/SHA/);
});

test("calibration waits only for first-round jobs of the same task and surfaces clustered failures", async () => {
  const {runHealth,calibrationPending} = await lib("queue.ts");
  const row = {task:"demo",model:"m",trial:1,phase:"evaluating"};
  const repeat = {...row,trial:2,phase:"queued"};
  assert.equal(calibrationPending(repeat,[row]),true);
  assert.equal(calibrationPending({...repeat,task:"another"},[row]),false);
  const done = {...row,phase:"done",timed_out:true,result:{passed:false,pass_reason:"tests/demo-pr"}};
  assert.equal(calibrationPending(repeat,[done]),false);
  const health = runHealth([done,{...done,trial:2},{...done,model:"n",timed_out:false}]);
  assert.equal(health.status,"review");
  assert.equal(health.timeouts,2);
  assert.equal(health.warnings.length,2);
});

test("legacy flagged failures stay out of historical reports and analysis, including a cell with no eligible trials", () => {
  const root = planInstance();
  const task = "demo-hello-bench";
  for (const model of ["eligible","excluded"]) {
    const dir = join(root,"results",task,model,"trial-1");
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,"result.json"),JSON.stringify({
      model,task,trial:1,passed:true,total:1,scores:{static:1,tests:1,e2e:null,judge:1},
      tokens:{input:1,output:1},cost_usd:1,cost_source:"config",duration_s:90,
      stamps:{template_version:"1",task_hash:"a".repeat(64),judge_model:"other",rubric_version:"1"},
    }));
  }
  const attempt = join(root,"attempts",task,"excluded","trial-1");
  mkdirSync(attempt,{recursive:true});
  writeFileSync(join(attempt,"attempt.json"),JSON.stringify({provider_error:true,infra_failure:false}));
  const report = benchCli(["report","--run",join(root,"results"),"--root",root]);
  assert.equal(report.status,0,report.stderr);
  const data = JSON.parse(readFileSync(join(root,"results/report.json")));
  assert.equal(data.trials,1);
  assert.equal(data.total_paid_usd,2);
  assert.equal(data.excluded_trials,1);
  const summary = JSON.parse(execFileSync(process.execPath,[join(ROOT,".agents/skills/bench-analysis/summarize.mjs"),"--root",root]));
  assert.equal(summary.health.status,"review");
  assert.equal(summary.tasks[0].models.find(m=>m.model_dir==="excluded").trials,0);
});

test("historical status reads matching execution evidence without changing the saved job or adopting a replacement", async () => {
  const {withLegacyDiagnostics} = await command("run.ts");
  const root = tempDir("bench-status-");
  const job = {task:"demo",model:"m",trial:1,phase:"done",dir:"trial-1",
    started_at:"2026-01-01T10:00:00Z", finished_at:"2026-01-01T10:02:00Z", result:{passed:false}};
  const original = {jobs:[job]};
  mkdirSync(join(root,job.dir));
  const save = finished_at => writeFileSync(join(root,job.dir,"attempt.json"),JSON.stringify({
    task:job.task,model:job.model,trial:1,provider_error:true,finished_at,
  }));
  save("2026-01-01T10:01:00Z");
  const corrected = withLegacyDiagnostics(root,original).jobs[0];
  assert.equal(corrected.phase,"failed");
  assert.equal(corrected.result,null);
  assert.equal(job.phase,"done");
  save("2026-01-01T11:01:00Z");
  assert.deepEqual(withLegacyDiagnostics(root,original),original);
});

test("environment selection accepts numeric pins only and flags serialized literal checks for review", async () => {
  const {nodeBin,guardAudit} = await lib("environment.ts");
  const root = tempDir("bench-env-");
  writeFileSync(join(root,".nvmrc"),"22.14.0\n");
  assert.equal(nodeBin(root),"/opt/bench/node-22/bin");
  writeFileSync(join(root,".nvmrc"),"22; echo extra");
  assert.equal(nodeBin(root),null);
  writeFileSync(join(root,"export.test.ts"),`expect(output).toContain('title: "a "b""');\nexpect(count).toBe(5);`);
  assert.deepEqual(guardAudit(root),["export.test.ts:1"]);
});

test("containers: colima wykryta z DOCKER_HOST albo kontekstu dockera", async () => {
  const { colimaProfile, colimaStartCommand } = await lib("containers.ts");
  assert.equal(colimaProfile("unix:///Users/x/.colima/bench/docker.sock", undefined), "bench");
  assert.equal(colimaProfile("unix:///Users/x/.colima/default/docker.sock", undefined), "default");
  assert.equal(colimaProfile(undefined, "colima\n"), "default");
  assert.equal(colimaProfile(undefined, "colima-bench"), "bench");
  assert.equal(colimaProfile("unix:///var/run/docker.sock", undefined), null);
  assert.equal(colimaProfile(undefined, "desktop-linux"), null);
  assert.equal(colimaStartCommand("default"), "colima start");
  assert.equal(colimaStartCommand("bench"), "colima start --profile bench");
});

test("native subscriptions: CLI identities, login gates and isolated judge transport", async () => {
  const { BenchConfigSchema } = await import("../../.bench-kit/runner/src/schemas/config.ts");
  const { resolveModel, trialEnvNames, subscriptionBlock } = await lib("harness.ts");
  const { catalogSlugFor } = await lib("pricing.ts");
  const base = { base_repos: [{ name: "test", url: "test" }], defaults: { models: ["sub"] } };
  for (const model of ["antigravity:gemini-4-neon-high", "codex:gpt-5.1-codex", "claude-code:claude-sonnet-5"]) {
    const config = BenchConfigSchema.parse({ ...base, judge: { mode: "subscription", model },
      model_profiles: { sub: { model, auth: "subscription" } } });
    const spec = resolveModel("sub", config);
    assert.equal(subscriptionBlock(spec), null);
    assert.deepEqual(trialEnvNames(spec, { OPENAI_API_KEY: "unused" }), []);
    if (spec.harness === "antigravity") {
      assert.equal(spec.identity.underlying, "google/gemini-4-neon");
      assert.equal(catalogSlugFor(spec), spec.identity.underlying);
    }
  }
  for (const model of ["antigravity:claude", "antigravity:openrouter/google/gemini-4", "codex:openrouter/openai/gpt", "google/gemini"]) {
    assert.equal(BenchConfigSchema.safeParse({ ...base, judge: { mode: "subscription", model } }).success, false);
  }
  assert.throws(() => resolveModel("antigravity:gemini-4-neon", {}), /subscription/);
});

test("Antigravity usage: final total supersedes partial steps and includes cached input", () => {
  const root = tempDir("bench-agy-");
  const log = join(root, "agent.log");
  const target = join(root, "metrics.json");
  const usage = { input_tokens: 100, cache_read_tokens: 20, output_tokens: 13, thinking_tokens: 6 };
  writeFileSync(log, [JSON.stringify({ event: "step_update", step_update: { step_index: 1, usage } }),
    JSON.stringify({ event: "result", result: { status: "SUCCESS", usage } })].join("\n"));
  execFileSync(process.execPath, [join(ROOT, ".bench-kit/docker/metrics-adapter/antigravity.mjs"), log, target, "11"]);
  assert.deepEqual(JSON.parse(readFileSync(target)).tokens, { input: 80, cache_read: 20, output: 13, reasoning: 6 });
});

test("READY waits for confirmation and rejects a changed task", { skip: process.platform === "win32" }, () => {
  const root = planInstance();
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("-c", "user.name=Bench", "-c", "user.email=bench@example.org", "commit", "--allow-empty", "-qm", "base");
  const task = join(root, "tasks/demo-hello-bench");
  writeFileSync(join(task, "task.yaml"), JSON.stringify({ repo: "local", commit: git("rev-parse", "HEAD"), timeout_s: 30,
    weights: { static: 0, tests: 0, e2e: 0, judge: 1 }, evaluation: ["judge/default-rubric"], expires: "2030-01-01" }));
  mkdirSync(join(root, "evaluation-pool/judge"), { recursive: true });
  writeFileSync(join(root, "evaluation-pool/judge/default-rubric.md"), readFileSync(join(ROOT, "evaluation-pool/judge/default-rubric.md")));
  writeFileSync(join(root, ".bench-kit/SCORING_VERSION"), "3");
  writeFileSync(join(root, "bench.config.yaml"), JSON.stringify({
    base_repos: [{ name: "local", url: root }], judge: { mode: "subscription", model: "antigravity:gemini-4-neon" },
    defaults: { models: ["sub"], trials: 1 }, model_profiles: { sub: { model: "codex:gpt", auth: "subscription" } },
    pricing: { sub: { input: 2, output: 10 } },
  }));
  mkdirSync(join(root, ".bench-kit/docker"));
  for (const cli of ["opencode", "codex", "claude-code"])
    writeFileSync(join(root, ".bench-kit/docker", cli + ".version"), "1");
  writeFileSync(join(root, ".bench-kit/docker/antigravity.pin.json"), JSON.stringify({ version: "1", build: "1", sha512: { arm64: "a", x64: "b" } }));
  for (const file of ["Dockerfile", "cli.Dockerfile", "cli-antigravity.Dockerfile"])
    writeFileSync(join(root, ".bench-kit/docker", file), "FROM scratch\n");
  const args = ["run", "--root", root, "--engine", "/usr/bin/true"];
  const ready = benchCli(args);
  assert.equal(ready.status, 10, ready.stderr + ready.stdout);
  assert.match(ready.stdout, /READY — 1 attempt/);
  assert.match(ready.stdout, /will use subscription quota/);
  assert.doesNotMatch(ready.stdout, /\$|projection/);
  const code = ready.stdout.match(/--confirm (\w+)/)[1];
  // --json: stdout to wyłącznie obiekt wyniku, ten sam kod potwierdzenia, kod wyjścia 10.
  const json = benchCli([...args, "--json"]);
  assert.equal(json.status, 10, json.stderr);
  const result = JSON.parse(json.stdout);
  assert.equal(result.status, "ready");
  assert.equal(result.code, code);
  assert.equal(result.attempts, 1);
  assert.deepEqual(result.tasks, ["demo-hello-bench"]);
  assert.deepEqual(result.models, [{ id: "sub", model: "codex:gpt", auth: "subscription" }]);
  assert.deepEqual(result.judge, { model: "antigravity:gemini-4-neon", mode: "subscription" });
  assert.equal(result.subscription, true);
  assert.deepEqual(result.blockers, []);
  // The Antigravity judge's quota is informational: unreadable here, and READY anyway.
  assert.deepEqual(result.quota.map(q => [q.profile, q.unverified !== null]), [["judge", true]]);
  assert.match(json.stderr, /Antigravity quota — judge: quota unverified/);
  assert.match(json.stderr, /READY — 1 attempt/);
  writeFileSync(join(task, "prompt.md"), "changed");
  assert.match(benchCli([...args, "--confirm", code]).stderr, /Confirmation does not match/);
  const mismatch = benchCli([...args, "--confirm", code, "--json"]);
  assert.equal(mismatch.status, 1);
  assert.deepEqual(JSON.parse(mismatch.stdout).blockers.map(b => b.kind), ["confirm"]);
  assert.deepEqual(runDirs(root), []);
});

test("checkpoint reports keys, logins and task proofs in one pass", { skip: process.platform === "win32" }, () => {
  const root = planInstance();
  writeFileSync(join(root, "bench.config.yaml"), JSON.stringify({
    base_repos: [{ name: "local", url: join(root, "missing-repo") }],
    judge: { mode: "api", model: "openrouter/anthropic/claude-opus-5.5" },
    defaults: { models: ["key", "plus"], trials: 1 },
    model_profiles: { key: { model: "openrouter/openai/gpt-6.1-sol", auth: "api_key" }, plus: { model: "codex:gpt", auth: "subscription" } },
    pricing: { "codex:gpt": { input: 2, output: 10 } },
  }));
  // Silnik-atrapa: odpowiada na `info`, a każdą inną komendę (wolumen loginu, kontenery dowodu) odrzuca.
  const engine = join(root, "fake-engine");
  writeFileSync(engine, '#!/bin/sh\n[ "$1" = info ] && exit 0\nexit 1\n', { mode: 0o755 });
  const check = benchCli(["run", "--root", root, "--engine", engine, "--json"]);
  assert.equal(check.status, 1, check.stderr);
  const result = JSON.parse(check.stdout);
  assert.equal(result.status, "not_ready");
  const kinds = new Set(result.blockers.map(b => b.kind));
  assert.deepEqual([...kinds].sort(), ["key", "login", "proof"]);
  // Jeden brakujący klucz to jedna blokada, choć potrzebuje go i próba, i sędzia; bez klucza nie pytamy o saldo.
  assert.equal(result.blockers.filter(b => b.kind === "key").length, 1);
  assert.ok(result.blockers.some(b => b.message === "Missing subscription login. Run bench login codex"));
  assert.equal(result.funds, null);
  assert.match(check.stderr, /NOT READY — Missing OPENROUTER_API_KEY\nMissing subscription login/);
  assert.deepEqual(runDirs(root), []);
  // Bez silnika loginy i dowody nie mają czym się sprawdzić — zgłaszamy sam silnik obok klucza.
  const noEngine = JSON.parse(benchCli(["run", "--root", root, "--engine", "/usr/bin/false", "--json"]).stdout);
  assert.deepEqual(noEngine.blockers.map(b => b.kind), ["key", "engine"]);
});

test("checkpoint exit codes: funds-only NOT READY keeps 3, ready awaits with 10", async () => {
  const { notReadyExit, EXIT_AWAITING_CONFIRMATION } = await command("run.ts");
  assert.equal(EXIT_AWAITING_CONFIRMATION, 10);
  assert.equal(notReadyExit([{ kind: "funds", message: "brak środków" }]), 3);
  assert.equal(notReadyExit([{ kind: "funds", message: "x" }, { kind: "key", message: "y" }]), 3);
  assert.equal(notReadyExit([]), 1);
  assert.equal(notReadyExit([{ kind: "proof", message: "x" }]), 1);
});

test("image tags: a CLI pin changes only that CLI, never the base, task or guard image", async () => {
  const { baseImageTag, cliImageTag, attemptImageTag } = await lib("containers.ts");
  const root = mkdtempSync(join(tmpdir(), "bench-image-tags-"));
  const docker = join(root, ".bench-kit/docker");
  mkdirSync(docker, { recursive: true });
  for (const file of ["Dockerfile", "cli.Dockerfile", "cli-antigravity.Dockerfile", "trial.sh"])
    writeFileSync(join(docker, file), "# " + file + "\n");
  for (const cli of ["opencode", "codex", "claude-code"]) writeFileSync(join(docker, cli + ".version"), "1.0.0\n");
  const pin = { version: "1.0.0", build: "1", sha512: { arm64: "a", x64: "b" } };
  writeFileSync(join(docker, "antigravity.pin.json"), JSON.stringify(pin));
  const clis = ["opencode", "claude-code", "codex", "antigravity"];
  const tags = () => ({ base: baseImageTag(root), ...Object.fromEntries(clis.map((c) => [c, cliImageTag(root, c)])) });
  const before = tags();
  assert.match(before.base, /^bench-base:[0-9a-f]{12}$/);
  assert.match(before.codex, /^bench-cli-codex:1\.0\.0-[0-9a-f]{12}$/);

  // Bump one npm CLI: only its tag moves.
  writeFileSync(join(docker, "codex.version"), "1.1.0\n");
  const bumped = tags();
  assert.match(bumped.codex, /^bench-cli-codex:1\.1\.0-/);
  assert.deepEqual({ ...bumped, codex: null }, { ...before, codex: null });

  // Antigravity: a new build or checksum under the same version is a new image.
  writeFileSync(join(docker, "antigravity.pin.json"), JSON.stringify({ ...pin, build: "2" }));
  const rebuilt = tags();
  assert.notEqual(rebuilt.antigravity, bumped.antigravity);
  assert.deepEqual({ ...rebuilt, antigravity: null }, { ...bumped, antigravity: null });

  // A base script change moves the base and, with it, every CLI built on it.
  writeFileSync(join(docker, "trial.sh"), "# changed\n");
  const rebased = tags();
  assert.notEqual(rebased.base, rebuilt.base);
  for (const cli of clis) assert.notEqual(rebased[cli], rebuilt[cli]);

  // environment/ derives from the base and still carries no CLI pin.
  mkdirSync(join(root, "environment"));
  writeFileSync(join(root, "environment/Dockerfile"), "ARG BENCH_BASE\nFROM ${BENCH_BASE}\n");
  const env = baseImageTag(root);
  assert.match(env, /^bench-env:[0-9a-f]{12}-[0-9a-f]{12}$/);
  writeFileSync(join(docker, "codex.version"), "1.2.0\n");
  assert.equal(baseImageTag(root), env);

  assert.equal(attemptImageTag("bench-task-fix-login:latest", "claude-code"), "bench-attempt-fix-login-claude-code:latest");
});

test("doctor: DNS is checked from inside a container", async () => {
  const { dnsCheck } = await command("doctor.ts");
  assert.equal(dnsCheck("/usr/bin/true", "image").status, "OK");
  const broken = dnsCheck("/usr/bin/false", "image", "example.org");
  assert.equal(broken.status, "BRAK");
  assert.match(broken.detail, /example\.org/);
  assert.ok(broken.fix);
  // The engine could not run getent at all (exit 127): no verdict about DNS.
  const dir = mkdtempSync(join(tmpdir(), "bench-dns-"));
  const engine = join(dir, "engine");
  writeFileSync(engine, "#!/bin/sh\nexit 127\n", { mode: 0o755 });
  assert.equal(dnsCheck(engine, "image"), null);
});

test("attempt: a rejected login is an environment failure that names the fix", async () => {
  const { detectAuthFailure, detectHarnessFailure } = await command("attempt.ts");
  const { resolveModel } = await lib("harness.ts");
  const sub = (model) => resolveModel("sub", { model_profiles: { sub: { model, auth: "subscription" } } });
  const trial = (log, stderr = "") => {
    const dir = tempDir("bench-auth-");
    writeFileSync(join(dir, "agent.log"), log);
    writeFileSync(join(dir, "agent.stderr.log"), stderr);
    return dir;
  };
  // Output of the real pinned CLIs started without a login (2026-12-13), key fields only.
  const claude = '{"type":"system","subtype":"init"}\n{"type":"assistant","error":"authentication_failed"}\n' +
    '{"type":"result","subtype":"success","is_error":true,"result":"Not logged in · Please run /login","api_error_status":null,"terminal_reason":"api_error"}\n';
  const codex = '{"type":"error","message":"Reconnecting... 5/5 (unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses)"}\n' +
    '{"type":"turn.failed","error":{"message":"unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses"}}\n';
  const agy = 'Or, paste the authorization code here and press Enter:\n' +
    '{"event":"result","result":{"conversation_id":"","status":"ERROR","response":"","error":"authentication failed or timed out","usage":{"input_tokens":0,"output_tokens":0}}}\n';

  assert.match(detectAuthFailure(trial(claude), sub("claude-code:claude-sonnet-5")), /Run bench login claude-code, then bench run resume/);
  assert.match(detectAuthFailure(trial(codex), sub("codex:gpt-5.1-codex")), /Run bench login codex/);
  assert.match(detectAuthFailure(trial(agy), sub("antigravity:gemini-3-pro")), /Run bench login antigravity/);
  // With an API key the fix is the key, not a login.
  const key = resolveModel("codex:gpt-5.1-codex", {});
  assert.match(detectAuthFailure(trial(codex), key), /API key rejected by codex/);

  // It is reported as a harness failure, also when agy hung until the timeout.
  assert.match(detectHarnessFailure(trial(agy), { agent_exit: 124, timed_out: true }, sub("antigravity:gemini-3-pro")), /bench login antigravity/);
  assert.match(detectHarnessFailure(trial(claude), { agent_exit: 1, timed_out: false }, sub("claude-code:claude-sonnet-5")), /bench login claude-code/);

  // Not a login failure: the agent only read text about authentication, or the run succeeded.
  const chatter = '{"type":"assistant","message":{"content":[{"type":"text","text":"The API returns 401 Unauthorized when not logged in"}]}}\n';
  assert.equal(detectAuthFailure(trial(chatter), sub("claude-code:claude-sonnet-5")), null);
  assert.equal(detectHarnessFailure(trial(claude), { agent_exit: 0, timed_out: false }, sub("claude-code:claude-sonnet-5")), null);
});

// --- Harness, który nie schodzi po zdarzeniu końcowym (Claude Code 2.1.302 z subagentami w tle) ---

const ccLine = (event) => JSON.stringify(event);
/** Strumień jak w obserwowanej próbie: subagenci w tle zakończeni, potem kilka `result` z rzędu. */
const ccFinished = (last = { type: "result", subtype: "success", is_error: false, duration_ms: 157692, num_turns: 16, total_cost_usd: 6.65 }) =>
  [
    ccLine({ type: "system", subtype: "init" }),
    ccLine({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "a1" }] }),
    ccLine({ type: "system", subtype: "task_started", task_id: "a1" }),
    ccLine({ type: "assistant", message: { content: [{ type: "text", text: "pracuję" }] } }),
    ccLine({ type: "system", subtype: "task_notification", task_id: "a1", status: "completed" }),
    ccLine({ type: "system", subtype: "background_tasks_changed", tasks: [] }),
    ccLine({ type: "result", subtype: "success", is_error: false, duration_ms: 47944, result_index: 0 }),
    ccLine({ ...last, result_index: 1 }),
  ].join("\n") + "\n";

test("session-end: zdarzenie końcowe jako ostatnie zdarzenie strumienia", async () => {
  const { finalEvent } = await import(join(ROOT, ".bench-kit", "docker", "session-end.mjs"));
  assert.deepEqual(finalEvent("claude-code", ccFinished()), { harness: "claude-code", subtype: "success", is_error: false, duration_s: 157.7 });
  // Wynik z błędem to też koniec sesji — ale z błędem.
  assert.equal(finalEvent("claude-code", ccFinished({ type: "result", subtype: "error_during_execution", is_error: true })).is_error, true);
  // Po wyniku coś jeszcze się dzieje → sesja trwa.
  assert.equal(finalEvent("claude-code", ccFinished() + ccLine({ type: "assistant", message: { content: [] } })), null);
  // Zadanie w tle w toku: lista niepusta albo task_started bez task_notification.
  const pendingList = [ccLine({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "x" }] }), ccLine({ type: "result", subtype: "success" })].join("\n");
  assert.equal(finalEvent("claude-code", pendingList), null);
  const pendingStart = [ccLine({ type: "system", subtype: "task_started", task_id: "b" }), ccLine({ type: "result", subtype: "success" })].join("\n");
  assert.equal(finalEvent("claude-code", pendingStart), null);
  // Brak wyniku (prawdziwe zawieszenie) i log ucięty w trakcie zapisu.
  assert.equal(finalEvent("claude-code", ccLine({ type: "assistant", message: { content: [] } })), null);
  assert.equal(finalEvent("claude-code", ""), null);
  // Codex: turn.completed / turn.failed; Antigravity: event result; OpenCode: bez strumienia.
  assert.deepEqual(finalEvent("codex", ccLine({ type: "item.completed" }) + "\n" + ccLine({ type: "turn.completed", usage: {} })), { harness: "codex", subtype: "turn.completed", is_error: false, duration_s: null });
  assert.equal(finalEvent("codex", ccLine({ type: "turn.failed" })).is_error, true);
  assert.equal(finalEvent("codex", ccLine({ type: "turn.completed" }) + "\n" + ccLine({ type: "item.started" })), null);
  assert.equal(finalEvent("antigravity", ccLine({ event: "result", result: { status: "SUCCESS" } })).is_error, false);
  assert.equal(finalEvent("antigravity", ccLine({ event: "result", result: { status: "ERROR" } })).is_error, true);
  assert.equal(finalEvent("opencode", "Done.\n"), null);
});

test("session-end: strażnik po ciszy zapisuje znacznik i wysyła SIGINT do agenta", async () => {
  const { spawn } = await import("node:child_process");
  const dir = tempDir("bench-session-end-");
  const log = join(dir, "agent.log");
  const marker = join(dir, "session-end.json");
  const pidFile = join(dir, "agent.pid");
  writeFileSync(log, ccFinished());
  // "Agent", który nie schodzi sam — kończy się dopiero na SIGINT.
  const agent = spawn(process.execPath, ["-e", "process.on('SIGINT', () => process.exit(130)); setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const exited = new Promise((done) => agent.on("exit", (code, signal) => done({ code, signal })));
  writeFileSync(pidFile, String(agent.pid));
  const watcher = spawn(process.execPath, [join(ROOT, ".bench-kit", "docker", "session-end.mjs"), "claude-code", log, "1", marker, pidFile], { stdio: "ignore" });
  const watcherExit = new Promise((done) => watcher.on("exit", done));
  const killer = setTimeout(() => { agent.kill("SIGKILL"); watcher.kill("SIGKILL"); }, 20_000);
  try {
    assert.deepEqual(await exited, { code: 130, signal: null }, "agent zatrzymany SIGINT-em przez strażnika");
    await watcherExit;
    const note = JSON.parse(readFileSync(marker, "utf8"));
    assert.equal(note.grace_s, 1);
    assert.equal(note.result_error, false);
    assert.equal(note.subtype, "success");
    assert.ok(Math.abs(note.result_epoch_s - Math.floor(Date.now() / 1000)) < 30);
  } finally {
    clearTimeout(killer);
  }
});

test("session-end: strażnik nie rusza sesji bez zdarzenia końcowego", async () => {
  const { spawn } = await import("node:child_process");
  const dir = tempDir("bench-session-hang-");
  const log = join(dir, "agent.log");
  writeFileSync(log, ccLine({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: {} }] } }) + "\n");
  const agent = spawn(process.execPath, ["-e", "process.on('SIGINT', () => process.exit(130)); setInterval(() => {}, 1000)"], { stdio: "ignore" });
  writeFileSync(join(dir, "agent.pid"), String(agent.pid));
  const watcher = spawn(process.execPath, [join(ROOT, ".bench-kit", "docker", "session-end.mjs"), "claude-code", log, "0", join(dir, "m.json"), join(dir, "agent.pid")], { stdio: "ignore" });
  await new Promise((done) => setTimeout(done, 5000));
  try {
    assert.equal(agent.exitCode, null, "prawdziwe zawieszenie zostaje watchdogowi runnera");
    assert.equal(existsSync(join(dir, "m.json")), false);
  } finally {
    agent.kill("SIGKILL");
    watcher.kill("SIGKILL");
  }
});

test("attempt: zatrzymanie po wyniku klasyfikuje zdarzenie końcowe, nie kod sygnału", async () => {
  const { classifiedExecution, detectHarnessFailure } = await command("attempt.ts");
  const { signalFromExit } = await lib("containers.ts");
  const { parseModelId } = await lib("harness.ts");
  const after = (agent_exit, result_error = false) => ({
    agent_exit, timed_out: false, wall_duration_s: 400,
    stopped_after_result: { result_at: "2026-12-14T10:37:00.000Z", grace_s: 45, result_error, process_wall_s: 447 },
  });
  // 130 po SIGINT strażnika nie jest killem sygnałowym (retry / infra_failure).
  assert.ok(signalFromExit(130));
  assert.equal(classifiedExecution(after(130)).agent_exit, 0);
  assert.equal(signalFromExit(classifiedExecution(after(137)).agent_exit), null);
  assert.equal(classifiedExecution(after(0, true)).agent_exit, 1, "wynik z błędem idzie zwykłą ścieżką awarii providera/harnessu");
  // Bez stopped_after_result — bez zmian.
  const plain = { agent_exit: 130, timed_out: false, wall_duration_s: 1 };
  assert.equal(classifiedExecution(plain), plain);
  assert.equal(classifiedExecution(null), null);
  const dir = tempDir("bench-after-result-");
  writeFileSync(join(dir, "agent.log"), ccFinished());
  writeFileSync(join(dir, "metrics.json"), JSON.stringify({ tokens: { input: 10, output: 5 } }));
  assert.equal(detectHarnessFailure(dir, classifiedExecution(after(130)), parseModelId("claude-code:claude-opus-5-5")), null);
});

test("reclassify: zachowane zawieszenie po wyniku → zakończona, ze śladem; odmowy", async () => {
  const { reclassifyStalledAttempt, loadFinalEvent } = await lib("reclassify.ts");
  const { AttemptSchema } = await import(join(ROOT, ".bench-kit", "runner", "src", "schemas", "attempt.ts"));
  const finalEvent = await loadFinalEvent(ROOT);
  const stalled = {
    format: 1, task: "t", model: "opus-cc-sub", harness: { name: "claude-code", version: "2.1.302", route: "native" },
    trial: 1, image: "bench-task-t:latest", start_sha: "a".repeat(40), pinned_commit: "b".repeat(40), task_hash: "c".repeat(64),
    idle_s: 900, failure_kind: "harness", kit_version: "0.46.0", started_at: "2026-12-14T09:09:47.056Z", finished_at: "2026-12-14T09:52:59.532Z",
    timeout_s: 2400, memory_limit_mb: null, infra_failure: true, provider_error: false, resource_kill: false, stopped: null, attempts: 2,
    execution: { agent_exit: 0, timed_out: false, wall_duration_s: 1335 }, workspace_preserved: true,
  };
  const stallLog = "awaria harnessu (claude-code): zawieszenie — brak aktywności harnessu (log, zdarzenia, tokeny) przez 15 min\n";
  const metrics = { cost_usd: 6.65, cost_source: "harness", tokens: { input: 324, output: 77402 }, duration_s: 157.7, result_subtype: "success" };
  const trial = ({ attempt = stalled, log = ccFinished(), container = stallLog, metricsJson = metrics } = {}) => {
    const dir = tempDir("bench-reclassify-");
    writeFileSync(join(dir, "attempt.json"), JSON.stringify(attempt));
    writeFileSync(join(dir, "agent.log"), log);
    writeFileSync(join(dir, "container.log"), container);
    writeFileSync(join(dir, "metrics.json"), JSON.stringify(metricsJson));
    writeFileSync(join(dir, "patch.diff"), "diff --git a/r.md b/r.md\n");
    return dir;
  };

  const dir = trial();
  const now = new Date("2026-12-14T12:00:00Z");
  const next = reclassifyStalledAttempt(dir, "0.46.1", finalEvent, now);
  const saved = JSON.parse(readFileSync(join(dir, "attempt.json"), "utf8"));
  assert.deepEqual(saved, next);
  assert.ok(AttemptSchema.safeParse(saved).success);
  assert.equal(saved.infra_failure, false);
  assert.equal("failure_kind" in saved, false);
  assert.deepEqual(saved.execution, {
    agent_exit: 0, timed_out: false, wall_duration_s: 157.7,
    stopped_after_result: { result_at: null, grace_s: null, result_error: false, subtype: "success", process_wall_s: 1335, source: "reclassify" },
  });
  assert.deepEqual(saved.reclassified.from, { infra_failure: true, failure_kind: "harness", idle_s: 900, execution: stalled.execution });
  assert.equal(saved.reclassified.kit_version, "0.46.1");
  assert.equal(saved.reclassified.at, now.toISOString());
  assert.match(saved.reclassified.reason, /zdarzeniu końcowym/);
  // patch.diff, metrics.json i container.log nietknięte.
  assert.equal(readFileSync(join(dir, "patch.diff"), "utf8"), "diff --git a/r.md b/r.md\n");
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "metrics.json"), "utf8")), metrics);
  assert.equal(readFileSync(join(dir, "container.log"), "utf8"), stallLog);

  const refuse = (opts, pattern) => {
    const d = trial(opts);
    const before = readFileSync(join(d, "attempt.json"), "utf8");
    assert.throws(() => reclassifyStalledAttempt(d, "0.46.1", finalEvent), pattern);
    assert.equal(readFileSync(join(d, "attempt.json"), "utf8"), before, "odmowa niczego nie zapisuje");
  };
  assert.throws(() => reclassifyStalledAttempt(dir, "0.46.1", finalEvent), /już przeklasyfikowana/);
  refuse({ log: ccLine({ type: "assistant", message: { content: [] } }) + "\n" }, /prawdziwe zawieszenie/);
  refuse({ log: ccFinished({ type: "result", subtype: "error_during_execution", is_error: true }) }, /zgłasza błąd/);
  refuse({ container: "awaria harnessu (claude-code): agent zakończył się kodem 1 bez żadnego tokenu\n" }, /nie jest zawieszenie/);
  refuse({ attempt: { ...stalled, failure_kind: "timeout", infra_failure: false } }, /nie jest zawieszenie/);
  refuse({ metricsJson: { tokens: { input: 1, output: 1 }, incomplete: true } }, /niekompletny/);
  refuse({ metricsJson: { cost_usd: null, tokens: { input: 1, output: 1 } } }, /result_subtype/);
});

// --- Antigravity quota -----------------------------------------------------------------------
// Fixtures: trimmed output of the pinned agy 1.5.30 (.github/tests/fixtures/antigravity/).
// Event shapes and error strings are verbatim; tool lists, parameters and reply text are shortened.
const AGY = join(ROOT, ".github", "tests", "fixtures", "antigravity");
const agyFixture = (name) => readFileSync(join(AGY, name), "utf8");
const agyResult = (result, steps = 0) => [
  JSON.stringify({ event: "init", init: { model: "gemini-4-neon" } }),
  ...Array.from({ length: steps }, (_, i) => JSON.stringify({ event: "step_update", step_update: { step_index: i + 1, state: "DONE", step_type: "tool", tool_name: "read_file" } })),
  JSON.stringify({ event: "result", result }),
].join("\n") + "\n";
const NOTICE = "Individual quota reached. Please upgrade your subscription to increase your limits.";

test("antigravity quota: reset durations, combinations and unreadable values", async () => {
  const { parseResetIn, resetAt } = await lib("antigravity-quota.ts");
  const cases = [
    [`${NOTICE} Resets in 5s.`, 5000],
    [`${NOTICE} Resets in 14s. (response may be truncated)`, 14000],
    ["Resets in 3h12m", (3 * 60 + 12) * 60000],
    ["Resets in 3h6m59s.", ((3 * 60 + 6) * 60 + 59) * 1000],
    ["Resets in 124h22m23s.", ((124 * 60 + 22) * 60 + 23) * 1000],
    ["Resets in 2d3h.", (2 * 24 + 3) * 3600000],
    ["Resets in 45m", 45 * 60000],
    ["Resets in soon.", null],
    ["Resets in 5 seconds.", null],
    [NOTICE, null],
  ];
  for (const [text, ms] of cases) assert.equal(parseResetIn(text), ms, text);
  const now = Date.UTC(2026, 11, 14, 14, 3, 49);
  assert.equal(resetAt("Resets in 5s.", now), "2026-12-14T14:03:54.000Z");
  assert.equal(resetAt("Resets in 3h6m59s.", now), "2026-12-14T17:10:48.000Z");
  assert.equal(resetAt(NOTICE, now), null);
});

test("antigravity quota: the CLI's error result and AGY_ERROR line confirm an exhausted quota", async () => {
  const { detectAntigravityQuota } = await lib("antigravity-quota.ts");
  const { Interruption } = await lib("quota.ts");
  const now = Date.UTC(2026, 11, 14, 14, 3, 49);
  const atStart = detectAntigravityQuota(agyFixture("quota-at-start.agent.jsonl"), agyFixture("quota-at-start.stderr.txt"), now);
  assert.equal(atStart.source, "result_error");
  assert.match(atStart.notice, /Individual quota reached/);
  assert.deepEqual(atStart.resets, ["2026-12-14T14:03:54.000Z"]);
  // The receipt the attempt writes passes the queue's contract.
  assert.equal(Interruption.safeParse({ execution: crypto.randomUUID(), account: "antigravity", reason: "quota_exhausted",
    resets: atStart.resets, duration_s: 3, paid_usd: null }).success, true);
  const mid = detectAntigravityQuota(agyFixture("quota-mid-session.agent.jsonl"), agyFixture("quota-mid-session.stderr.txt"), now);
  assert.deepEqual(mid.resets, ["2026-12-14T14:04:03.000Z"]);
  // Either source alone is enough: the result's error field, or agy's own stderr record.
  assert.ok(detectAntigravityQuota(agyFixture("quota-at-start.agent.jsonl"), "", now));
  const bare = agyResult({ status: "ERROR", response: "", error: "" });
  assert.ok(detectAntigravityQuota(bare, agyFixture("quota-at-start.stderr.txt"), now));
  // Notice without a readable reset: confirmed, but the reset is unknown (manual resume).
  assert.deepEqual(detectAntigravityQuota(agyResult({ status: "ERROR", error: NOTICE }), "", now).resets, [null]);
  // A generic 429 / RESOURCE_EXHAUSTED without agy's quota notice is not a quota (a short rate limit).
  const rateLimit = 'AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): Too many requests.","status":"RESOURCE_EXHAUSTED","error_code":429}';
  assert.equal(detectAntigravityQuota(bare, rateLimit, now), null);
  assert.equal(detectAntigravityQuota(agyResult({ status: "ERROR", error: "HTTP 429 Too Many Requests" }), "", now), null);
  assert.equal(detectAntigravityQuota(agyResult({ status: "ERROR", error: "authentication failed or timed out" }), "", now), null);
  // No final result at all (crash, timeout): nothing to confirm.
  assert.equal(detectAntigravityQuota("", agyFixture("quota-at-start.stderr.txt"), now), null);
});

test("antigravity quota: a reply that is only the notice counts, a reply that mentions quotas does not", async () => {
  const { detectAntigravityQuota, QUOTA_REPLY_MAX_TOOL_STEPS } = await lib("antigravity-quota.ts");
  const now = Date.UTC(2026, 11, 14, 14, 3, 49);
  const notice = `\n⚠ ${NOTICE} Resets in 3h6m59s.\n`;
  const reply = detectAntigravityQuota(agyResult({ status: "SUCCESS", response: notice }), "", now);
  assert.equal(reply.source, "reply_text");
  assert.deepEqual(reply.resets, ["2026-12-14T17:10:48.000Z"]);
  assert.ok(detectAntigravityQuota(agyResult({ status: "SUCCESS", response: `⚠️ Third-party quota reached. Please switch to Gemini models. Resets in 3h22m19s.` }), "", now));
  assert.ok(detectAntigravityQuota(agyResult({ status: "SUCCESS", response: notice }, QUOTA_REPLY_MAX_TOOL_STEPS), "", now));
  // The session did real work: the notice alone does not decide.
  assert.equal(detectAntigravityQuota(agyResult({ status: "SUCCESS", response: notice }, QUOTA_REPLY_MAX_TOOL_STEPS + 1), "", now), null);
  // Notice appended to a real reply, or quoted inside a longer answer: not the whole reply.
  for (const response of [
    `Re-running the failed job now.\n⚠ ${NOTICE} Resets in 3h4m54s.\n`,
    `agy reports quota as text: "${NOTICE} Resets in 3h." We should parse it.`,
    `${NOTICE} Resets in 3h.\nThe retry handler should treat this as a 429.`,
    "Done. Handled HTTP 429 / RESOURCE_EXHAUSTED with exponential backoff.",
  ]) assert.equal(detectAntigravityQuota(agyResult({ status: "SUCCESS", response }), "", now), null, response);
  // Real research session (trimmed) whose reply discusses 429 handling and RESOURCE_EXHAUSTED.
  const research = agyFixture("research-mentions-429.agent.jsonl");
  assert.match(research, /429/);
  assert.equal(detectAntigravityQuota(research, "", now), null);
  assert.equal(detectAntigravityQuota(research, agyFixture("quota-at-start.stderr.txt"), now), null);
});

test("antigravity quota: a confirmed interruption waits for its own account, never trips the breaker", async () => {
  const { quotaWait, priorInterruptions, archiveInterruption } = await lib("quota.ts");
  const { budgetState } = await lib("queue.ts");
  const { exclusion } = await lib("eligibility.ts");
  const { finishedAttemptKind } = await command("run.ts");
  const now = Date.UTC(2026, 11, 14, 14, 3, 49);
  const iso = (ms) => new Date(now + ms).toISOString();
  const receipt = (resets) => ({ execution: crypto.randomUUID(), account: "antigravity", reason: "quota_exhausted", resets, duration_s: 3, paid_usd: null });
  const short = receipt([iso(5000)]);
  // The attempt is also infra_failure for older readers, yet the supervisor requeues it instead of excluding it.
  const attempt = { quota: short, failure_kind: "quota", infra_failure: true, provider_error: false };
  assert.equal(finishedAttemptKind(attempt, { account: "antigravity" }), "quota");
  assert.equal(exclusion(attempt), "limit subskrypcji (quota)");
  assert.equal(finishedAttemptKind({ infra_failure: true, failure_kind: "harness" }, { account: "antigravity" }), "excluded");
  assert.equal(finishedAttemptKind({ infra_failure: false }, { account: "antigravity" }), "evaluate");

  // Archive, then rebuild the job's interruptions from disk (supervisor restart).
  const root = tempDir("bench-agy-quota-");
  const dir = join(root, "attempts", "task", "agy-sub", "trial-1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "attempt.json"), JSON.stringify({ model: "agy-sub", ...attempt }));
  assert.match(archiveInterruption(dir, short), /trial-1\.quota-/);
  const agy = { phase: "queued", account: "antigravity", account_limit: 1, interruptions: priorInterruptions(dir) };
  const agySibling = { phase: "queued", account: "antigravity", account_limit: 1 };
  const claude = { phase: "queued", account: "claude-code", account_limit: 1 };
  const api = { phase: "queued", billing: "api", paid_usd: null };
  const jobs = [agy, agySibling, claude, api];
  // Short reset: a short wait for this account only; the other account and the API job start now.
  assert.match(quotaWait(agy, jobs, now), /antigravity: limit do 2026-12-14T14:03:54/);
  assert.match(quotaWait(agySibling, jobs, now), /antigravity: limit/);
  assert.equal(quotaWait(claude, jobs, now), null);
  assert.equal(quotaWait(api, jobs, now), null);
  assert.equal(quotaWait(agy, jobs, now + 6000), null);
  // Long reset: the account stays blocked with the reset time in the status reason.
  agy.interruptions.push(receipt([iso(3 * 86400000)]));
  assert.match(quotaWait(agySibling, jobs, now + 6000), /limit do 2026-12-17T14:03:49/);
  assert.equal(quotaWait(claude, jobs, now + 6000), null);
  // An unknown subscription charge of the interruption does not exhaust the run budget.
  assert.equal(budgetState(jobs.filter(j => j !== api), 10).over, false);
  // Cap: the third interruption of the same attempt needs a person.
  agy.interruptions.push(receipt([iso(1000)]));
  assert.match(quotaWait(agy, jobs, now + 4 * 86400000), /brak automatycznego wznowienia/);
  // Unreadable reset: manual for the account, still not the breaker.
  agySibling.interruptions = [receipt([null])];
  assert.match(quotaWait(agySibling, jobs, now + 4 * 86400000), /sprawdź limit/);
  assert.equal(quotaWait(claude, jobs, now + 4 * 86400000), null);
});

test("antigravity usage: agy usage --json per profile, degrading to unverified", async () => {
  const { parseAgyUsage, usageGroupFor, antigravityQuotaReports, formatQuotaReport } = await lib("antigravity-quota.ts");
  const { resolveModel } = await lib("harness.ts");
  const groups = parseAgyUsage(agyFixture("agy-usage.json"));
  const gemini = usageGroupFor(groups, "gemini-4-neon");
  assert.equal(gemini.name, "Gemini Models");
  assert.deepEqual(gemini.windows.map(w => [w.window, Math.round(w.remaining_fraction * 100), w.reset_time]),
    [["weekly", 53, "2026-12-21T08:41:47Z"], ["5h", 11, "2026-12-14T19:03:49Z"]]);
  // agy omits remaining_fraction / reset_time when it has no data.
  assert.deepEqual(usageGroupFor(groups, "claude-opus").windows[1], { window: "5h", remaining_fraction: null, reset_time: null });
  for (const bad of ["", "not json", '{"status":"ERROR"}', '{"status":"SUCCESS","command":{"data":{}}}'])
    assert.equal(parseAgyUsage(bad), null, bad);

  const root = planInstance();
  mkdirSync(join(root, ".bench-kit/docker"), { recursive: true });
  writeFileSync(join(root, ".bench-kit/docker/antigravity.pin.json"), JSON.stringify({ version: "1", build: "1", sha512: { arm64: "a", x64: "b" } }));
  for (const file of ["Dockerfile", "cli-antigravity.Dockerfile"]) writeFileSync(join(root, ".bench-kit/docker", file), "FROM scratch\n");
  const config = { model_profiles: { sub: { model: "antigravity:gemini-4-neon", auth: "subscription" }, other: { model: "codex:gpt", auth: "subscription" } } };
  const specs = [resolveModel("sub", config), resolveModel("other", config)];
  // Fake engine: the image exists and `run … agy usage --json` prints the fixture.
  const engine = join(root, "fake-engine");
  writeFileSync(engine, `#!/bin/sh\ncase "$*" in *"agy usage --json"*) cat '${join(AGY, "agy-usage.json")}' ;; esac\nexit 0\n`, { mode: 0o755 });
  const [report] = antigravityQuotaReports(engine, root, specs);
  assert.equal(report.profile, "sub");
  assert.equal(report.unverified, null);
  assert.equal(formatQuotaReport(report), "sub: Gemini Models — weekly 53% left (resets 2026-12-21T08:41:47Z), 5h 11% left (resets 2026-12-14T19:03:49Z)");
  // Anything unexpected is informational: unverified, never an exception.
  assert.match(formatQuotaReport(antigravityQuotaReports("/usr/bin/false", root, specs)[0]), /^sub: quota unverified \(CLI image not built yet\)/);
  assert.match(formatQuotaReport(antigravityQuotaReports("/usr/bin/true", root, specs)[0]), /quota unverified \(unrecognised agy usage output\)/);
  assert.match(formatQuotaReport(antigravityQuotaReports(null, root, specs)[0]), /quota unverified \(no container engine\)/);
  assert.deepEqual(antigravityQuotaReports(engine, root, [specs[1]]), []);
});

test("bench attempt: agy quota is a quota interruption — no same-limit retry, no exclusion, archived without a supervisor", { skip: process.platform === "win32" }, () => {
  const root = planInstance();
  writeFileSync(join(root, "bench.config.yaml"), JSON.stringify({
    base_repos: [{ name: "demo-app", url: root }], judge: { mode: "api", model: "openrouter/anthropic/claude-opus-5.5" },
    defaults: { models: ["agy"], trials: 2 }, model_profiles: { agy: { model: "antigravity:gemini-4-neon", auth: "subscription" } },
    pricing: { agy: { input: 2, output: 10 } },
  }));
  mkdirSync(join(root, ".bench-kit/docker"), { recursive: true });
  writeFileSync(join(root, ".bench-kit/docker/antigravity.pin.json"), JSON.stringify({ version: "1.5.30", build: "1", sha512: { arm64: "a", x64: "b" } }));
  for (const file of ["Dockerfile", "cli-antigravity.Dockerfile"]) writeFileSync(join(root, ".bench-kit/docker", file), "FROM scratch\n");
  // Fake engine: every image exists; the attempt container plays agy 1.5.30 refusing on quota (agent exit 3).
  const engine = join(root, "fake-engine");
  const runs = join(root, "trial-runs.log");
  writeFileSync(engine, `#!/bin/sh
case "$*" in
  *start-sha*) echo ${"a".repeat(40)}; exit 0 ;;
  *"inspect --format"*) echo sha256:fake; exit 0 ;;
  *trial.sh*)
    out=$(printf '%s\\n' "$@" | sed -n 's|:/bench/out$||p')
    echo run >> '${runs}'
    cp '${join(AGY, "quota-at-start.agent.jsonl")}' "$out/agent.log"
    cp '${join(AGY, "quota-at-start.stderr.txt")}' "$out/agent.stderr.log"
    : > "$out/patch.diff"
    echo '{"duration_s":3,"cost_usd":null,"cost_source":null,"tokens":{"input":0,"output":0,"cache_read":0,"reasoning":0},"turn_failed":"ERROR"}' > "$out/metrics.json"
    echo '{"agent_exit":3,"timed_out":false,"wall_duration_s":3}' > "$out/execution.json"
    exit 0 ;;
esac
exit 0
`, { mode: 0o755 });
  const result = benchCli(["attempt", "--root", root, "--engine", engine, "--prepared", "--tasks", "demo-hello-bench", "--models", "agy"]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /LIMIT subskrypcji antigravity/);
  // One container: no retry on the same limit, and the second trial does not start against it.
  assert.equal(readFileSync(runs, "utf8").trim().split("\n").length, 1);
  assert.match(result.stdout, /pomijam: antigravity: limit do/);
  const cell = join(root, "attempts", "demo-hello-bench", "agy");
  const names = readdirSync(cell);
  // Without a supervisor the attempt archives itself: trial-1 is free again for the top-up after the reset.
  assert.ok(!names.includes("trial-1"), names.join(","));
  const archive = names.find(n => n.startsWith("trial-1.quota-"));
  assert.ok(archive, names.join(","));
  const meta = JSON.parse(readFileSync(join(cell, archive, "attempt.json"), "utf8"));
  assert.equal(meta.failure_kind, "quota");
  assert.equal(meta.attempts, 1);
  assert.equal(meta.infra_failure, true);
  assert.deepEqual([meta.quota.account, meta.quota.reason, meta.quota.duration_s, meta.quota.paid_usd], ["antigravity", "quota_exhausted", 3, null]);
  assert.equal(archive, "trial-1.quota-" + meta.quota.execution);
  assert.ok(Date.parse(meta.quota.resets[0]) > Date.parse(meta.started_at));
  assert.ok(!existsSync(join(root, "results")));
  // Under the supervisor (BENCH_EXPECTED_MODEL) the attempt stays in trial-N for run.ts to archive and requeue.
  const supervised = benchCli(["attempt", "--root", root, "--engine", engine, "--prepared", "--tasks", "demo-hello-bench", "--models", "agy", "--trial-index", "1"],
    { BENCH_EXPECTED_MODEL: JSON.stringify({ model: "agy", identity: meta.identity }) });
  assert.equal(supervised.status, 0, supervised.stdout + supervised.stderr);
  assert.equal(JSON.parse(readFileSync(join(cell, "trial-1", "attempt.json"), "utf8")).quota.account, "antigravity");
});

// ---------------------------------------------------------------------------
// 0.47.0 — werdykt od pytania, fasety i lista kontrolna z deklaracji,
// taksonomia porażek, ostrzeżenia środowiska wg wpływu. Fixture'y dwóch
// rodzajów pracy: zadanie kodowe (domyślne fasety, metryki wobec referencji)
// i nie-kodowe (zadeklarowane fasety, lista kontrolna, bez metryk kodu).
// ---------------------------------------------------------------------------

const ANALYSIS = join(ROOT, ".agents", "skills", "bench-analysis", "summarize.mjs");
const BASELINE = join(ROOT, ".github", "tests", "fixtures", "analysis-baseline-0.46.2", "summarize.mjs");
const summarizeJson = (script, root, ...args) =>
  JSON.parse(execFileSync(process.execPath, [script, "--root", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));

const STAMPS = (task, rubric) => ({
  template_version: "0.47.0", scoring_version: "3", task_hash: (task.length.toString(16) + "a".repeat(64)).slice(0, 64),
  judge_model: "openrouter/judge/model", rubric_version: `${rubric}@1`, judge_mode: "api", pass_threshold: 0.7,
});
const QUALITY4 = { "scope-discipline": 0.1, "convention-fit": 0.1, "diff-economy": 0.1, "tests-for-change": 0.1 };

/**
 * Instancja-atrapa do bench-analysis. `tasks`: [{ name, class, decision,
 * referenceKind, weights (rubryki), facets, checklist, guardComment,
 * code: true (klon .repos z referencyjnym commitem), trials: [{ model,
 * trial, passed, judge, criteria, guard (0|1), log, checklist, env,
 * toolchain, patch }] }]. Bez runnera (era z heurystyki stempli), z
 * szablonem strony (dla --html).
 */
function analysisInstance(tasks, { template = true } = {}) {
  const root = tempDir("bench-analysis-");
  writeFileSync(join(root, "bench.config.yaml"), "judge:\n  model: openrouter/judge/model\n  mode: api\ndefaults:\n  pass_threshold: 0.7\n");
  if (template) {
    const dst = join(root, ".bench-kit", "runner", "assets", "leaderboard");
    mkdirSync(dst, { recursive: true });
    for (const f of ["template.html", "style.css", "app.js"]) writeFileSync(join(dst, f), readFileSync(join(ROOT, ".bench-kit", "runner", "assets", "leaderboard", f)));
  }
  let backlog = "# Task order backlog\n\n";
  for (const t of tasks) {
    let refSha = null;
    if (t.code) {
      const repo = join(root, ".repos", "app");
      if (!existsSync(repo)) {
        mkdirSync(repo, { recursive: true });
        execFileSync("git", ["init", "-q", repo]);
        writeFileSync(join(repo, "README.md"), "app\n");
        execFileSync("git", ["-C", repo, "add", "-A"]);
        execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
      }
      mkdirSync(join(repo, "src"), { recursive: true });
      mkdirSync(join(repo, "tests"), { recursive: true });
      writeFileSync(join(repo, "src", `${t.name}.js`), Array.from({ length: 10 }, (_, i) => `export const v${i} = ${i};`).join("\n") + "\n");
      writeFileSync(join(repo, "tests", `${t.name}.test.js`), "test('x', () => {});\n");
      execFileSync("git", ["-C", repo, "add", "-A"]);
      execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", t.name]);
      refSha = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    }
    backlog += `## ${t.name}\n\n- **Status**: pending\n- **Class**: ${t.class}\n` +
      (t.title ? `- **Title**: ${t.title}\n` : "") + (t.description ? `- **Description**: ${t.description}\n` : "") +
      (t.decision ? `- **Decision**: ${t.decision}\n` : "") +
      (refSha ? `- **Reference**: ${refSha}\n` : `- **Reference**: ${"b".repeat(40)}\n`) +
      (t.referenceKind ? `- **Reference kind**: ${t.referenceKind}\n` : "") + "\n";
    const rubric = `${t.name}-rubric`;
    mkdirSync(join(root, "tasks", t.name), { recursive: true });
    writeFileSync(join(root, "tasks", t.name, "task.yaml"),
      `repo: app\ncommit: "${"c".repeat(40)}"\ntimeout_s: 600\nevaluation:\n  - tests/${t.name}-pr\n  - judge/${rubric}\nweights:\n  tests: 0.4\n  judge: 0.6\n`);
    writeFileSync(join(root, "tasks", t.name, "prompt.md"), "Do the work.\n");
    mkdirSync(join(root, "evaluation-pool", "tests", `${t.name}-pr`), { recursive: true });
    writeFileSync(join(root, "evaluation-pool", "tests", `${t.name}-pr`, "check.yaml"),
      (t.guardComment ? t.guardComment.split("\n").map((l) => `# ${l}`).join("\n") + "\n" : "") + "score: binary\nchecks:\n  - name: verify\n    run: node verify.mjs\n");
    mkdirSync(join(root, "evaluation-pool", "judge"), { recursive: true });
    const weights = t.weights;
    const front = ["---", 'version: "1"', "weights:", ...Object.entries(weights).map(([k, w]) => `  ${k}: ${w}`),
      ...(t.facets ? [`facets: [${t.facets.join(", ")}]`] : []),
      ...(t.checklist ? ["checklist:", ...t.checklist.flatMap((c) => [`  - id: ${c.id}`, `    label: "${c.label}"`])] : []), "---"].join("\n");
    writeFileSync(join(root, "evaluation-pool", "judge", `${rubric}.md`),
      `${front}\n\n# Rubric\n\n## Criteria\n\n` + Object.keys(weights).map((k, i) => `${i + 1}. **${k}** (weight ${weights[k]}) — Is ${k} right? Anchors.\n`).join("") +
      "\n```json\n" + JSON.stringify({ criteria: Object.fromEntries(Object.keys(weights).map((k) => [k, { score: 0, justification: "" }])) }) + "\n```\n");
    for (const tr of t.trials) {
      const res = join(root, "results", t.name, tr.model, `trial-${tr.trial}`);
      const att = join(root, "attempts", t.name, tr.model, `trial-${tr.trial}`);
      mkdirSync(res, { recursive: true });
      mkdirSync(att, { recursive: true });
      const guard = tr.guard ?? 1;
      const total = 0.4 * guard + 0.6 * tr.judge;
      writeFileSync(join(res, "result.json"), JSON.stringify({
        task: t.name, model: tr.model, trial: tr.trial, scores: { static: null, tests: guard, e2e: null, judge: tr.judge },
        total, passed: guard === 1 && tr.judge >= 0.7, cost_usd: tr.cost ?? 0.5, cost_source: tr.costSource === undefined ? "config" : tr.costSource, duration_s: 60,
        ...(tr.identity ? { identity: tr.identity, billing: tr.identity.auth === "subscription" ? "subscription" : "api" } : {}),
        tokens: { input: 1, output: 1 }, stamps: STAMPS(t.name, rubric),
      }));
      const criteria = Object.fromEntries(Object.keys(weights).map((k) => [k, { score: tr.criteria?.[k] ?? tr.judge, justification: `${k} note` }]));
      writeFileSync(join(res, "judge.json"), JSON.stringify([{
        ref: `judge/${rubric}`, score: tr.judge, parsed: { criteria },
        ...(tr.checklist ? { checklist: Object.fromEntries(Object.entries(tr.checklist).map(([id, status]) => [id, { status, note: null }])) } : {}),
      }]));
      writeFileSync(join(att, "attempt.json"), JSON.stringify({
        format: 1, task: t.name, model: tr.model, trial: tr.trial, infra_failure: false, provider_error: false, resource_kill: false,
        ...(tr.env ? { environment_id: tr.env } : {}), ...(tr.toolchain ? { toolchain: tr.toolchain } : {}), kit_version: tr.kit ?? "0.47.0",
      }));
      writeFileSync(join(att, "checks.json"), JSON.stringify({
        [`tests/${t.name}-pr`]: { score: guard, passed: guard, total: 1, checks: [{ name: "verify", exit: guard ? 0 : 1, log_tail: tr.log ?? "" }] },
      }));
      writeFileSync(join(att, "patch.diff"), tr.patch ?? `diff --git a/src/${t.name}.js b/src/${t.name}.js\n--- a/src/${t.name}.js\n+++ b/src/${t.name}.js\n@@\n+export const a = 1;\n+export const b = 2;\n+export const c = 3;\n+export const d = 4;\n+export const e = 5;\n`);
    }
  }
  mkdirSync(join(root, "tasks"), { recursive: true });
  writeFileSync(join(root, "tasks", "backlog.md"), backlog);
  return root;
}

const tc = (node, env = null) => ({ id: `tc-${node}-${env}`, declared: { NODE_VERSION: node }, environment: env });
const codeTask = (over = {}) => ({
  name: "fix-rounding", class: "bugfix", code: true,
  decision: "can bugfixes in app go to model-b instead of model-a?",
  weights: { correctness: 0.6, ...QUALITY4 },
  trials: [
    ...[1, 2, 3].map((n) => ({ model: "model-a", trial: n, judge: 0.9, cost: 1 })),
    { model: "model-b", trial: 1, judge: 0.86, cost: 0.2 },
    { model: "model-b", trial: 2, judge: 0.88, cost: 0.2 },
    { model: "model-b", trial: 3, judge: 0.5, cost: 0.2, criteria: { correctness: 0.2 } },
  ],
  ...over,
});
const researchTask = (over = {}) => ({
  name: "research-auth", class: "research", referenceKind: "document",
  decision: "can bugfixes in app go to model-b instead of model-a?",
  guardComment: "Research-only task: structural guard of the research document.\nFails on the pin.",
  weights: { "findings-coverage": 0.5, "findings-correctness": 0.3, evidence: 0.2 },
  facets: ["findings-correctness", "evidence"],
  checklist: [{ id: "K1", label: "Auth middleware decides access" }, { id: "K2", label: "Roles live in code" }, { id: "K3", label: "CLI bypasses the app" }],
  trials: [
    ...[1, 2, 3].map((n) => ({ model: "model-a", trial: n, judge: 0.92, checklist: { K1: "hit", K2: "hit", K3: n === 3 ? "partial" : "hit" } })),
    { model: "model-b", trial: 1, judge: 0.8, checklist: { K1: "hit", K2: "partial", K3: "miss" } },
    { model: "model-b", trial: 2, judge: 0.95, guard: 0, checklist: { K1: "hit", K2: "hit", K3: "miss" },
      log: "[bench] anchors: 3/10 resolve\n[bench] FAIL anchors: only 3/10 anchors resolve (< 75%); e.g. src/auth.ts:9 (no such file)\n" },
    { model: "model-b", trial: 3, judge: 0.85, checklist: { K1: "hit", K2: "hit", K3: "miss" } },
  ],
  ...over,
});

test("judge: rubryka deklaruje fasety i listę kontrolną; prompt bez listy bajt w bajt jak dotąd; lista nie zmienia oceny", async () => {
  const { parseRubric, buildJudgePrompt, parseVerdict } = await lib("judge.ts");
  const base = "---\nversion: \"2\"\nweights:\n  a: 0.6\n  b: 0.4\n";
  const plain = parseRubric(base + "---\nbody");
  assert.equal(plain.facets, null);
  assert.equal(plain.checklist, null);
  const rich = parseRubric(base + "facets: [b]\nchecklist:\n  - id: K1\n    label: First finding\n  - { id: K2, label: Second }\n---\nbody");
  assert.equal(rich.problem, undefined);
  assert.deepEqual(rich.facets, ["b"]);
  assert.deepEqual(rich.checklist, [{ id: "K1", label: "First finding" }, { id: "K2", label: "Second" }]);
  assert.match(parseRubric(base + "facets: [c]\n---\n").problem, /spoza `weights`: c/);
  assert.match(parseRubric(base + "checklist:\n  - id: K1\n    label: x\n  - id: K1\n    label: y\n---\n").problem, /powtarza id K1/);
  assert.match(parseRubric(base + "checklist:\n  - id: K1\n---\n").problem, /bez `label`/);
  // Bez listy: prompt identyczny z wywołaniem sprzed 0.47.0 (3 argumenty).
  assert.equal(buildJudgePrompt("P", "D", "R", null), buildJudgePrompt("P", "D", "R"));
  assert.doesNotMatch(buildJudgePrompt("P", "D", "R"), /Lista kontrolna/);
  const withList = buildJudgePrompt("P", "D", "R", rich.checklist);
  assert.match(withList, /## Lista kontrolna/);
  assert.match(withList, /- K1: First finding\n- K2: Second/);
  // Werdykt: lista znormalizowana do deklaracji, score bez zmian; brak listy = problem, nie zero.
  const raw = JSON.stringify({ criteria: { a: { score: 1 }, b: { score: 0.5 } }, checklist: { K1: { status: "HIT", note: "ok" }, K9: { status: "hit" } } });
  const v = parseVerdict(raw, { a: 0.6, b: 0.4 }, rich.checklist);
  assert.equal(v.score, parseVerdict(raw, { a: 0.6, b: 0.4 }).score);
  assert.deepEqual(v.checklist, { K1: { status: "hit", note: "ok" }, K2: { status: null, note: null } });
  assert.match(v.checklist_problem, /K2/);
  const bare = parseVerdict(JSON.stringify({ criteria: { a: { score: 1 }, b: { score: 1 } } }), { a: 0.6, b: 0.4 }, rich.checklist);
  assert.equal(bare.score, 1);
  assert.equal(bare.invalid_reason, undefined);
  assert.match(bare.checklist_problem, /bez obiektu checklist/);
  assert.equal(parseVerdict(raw, { a: 0.6, b: 0.4 }).checklist, undefined);
});

test("bench-analysis: odczyt deklaracji rubryki bez yaml zgodny z runnerem", async () => {
  const { rubricDeclarations } = await skill("bench-analysis/analytics.mjs");
  const { parseRubric } = await lib("judge.ts");
  for (const front of [
    'version: "1"\nweights:\n  a: 0.5\n  b: 0.5\nfacets: [a, b]\nchecklist:\n  - id: K1\n    label: "Rank model lives in code: three ranks"\n  - id: 2\n    label: plain label # comment\n',
    'version: "1"\nweights:\n  a: 1\nfacets:\n  - a\nchecklist:\n  - { id: A-1, label: "with, comma" }\n  - { id: A-2, label: two }\n',
    'version: "1"\nweights:\n  a: 1\n',
  ]) {
    const mine = rubricDeclarations(front);
    const runner = parseRubric(`---\n${front}---\nbody`);
    assert.equal(runner.problem, undefined, front);
    assert.deepEqual(mine, { facets: runner.facets, checklist: runner.checklist }, front);
  }
});

test("runner: odcisk toolchainu — ten sam toolchain w przebudowanym obrazie ma ten sam id", async () => {
  const { toolchainFingerprint } = await lib("environment.ts");
  const a = toolchainFingerprint(["PATH=/usr/bin", "NODE_VERSION=26.1.0", "YARN_VERSION=1.22.22", "XDG_DATA_HOME=/bench"], "bench-env:abc123def456-0011aa");
  const b = toolchainFingerprint(["YARN_VERSION=1.22.22", "NODE_VERSION=26.1.0", "PATH=/x"], "bench-env:abc123def456-99ffee");
  assert.equal(a.id, b.id, "przebudowa kitu (inny hash kitu, te same deklaracje) = ten sam toolchain");
  assert.deepEqual(a.declared, { NODE_VERSION: "26.1.0", YARN_VERSION: "1.22.22" });
  assert.equal(a.environment, "abc123def456");
  assert.notEqual(a.id, toolchainFingerprint(["NODE_VERSION=22.14.0", "YARN_VERSION=1.22.22"], "bench-env:abc123def456-0011aa").id);
  assert.notEqual(a.id, toolchainFingerprint(["NODE_VERSION=26.1.0", "YARN_VERSION=1.22.22"], "bench-env:000000000000-0011aa").id);
  assert.equal(toolchainFingerprint(["NODE_VERSION=26.1.0"], "bench-base:0011aa").environment, null);
});

test("bench-analysis: taksonomia porażek, powód z logu guarda, środowisko wg wpływu, lista kontrolna, najbliższa zmiana", async () => {
  const a = await skill("bench-analysis/analytics.mjs");
  assert.equal(a.failureCategory({ redGuards: ["tests/x"], judge: 0.97, hasJudge: true, threshold: 0.7 }), "requirement");
  assert.equal(a.failureCategory({ redGuards: [], judge: 0.5, hasJudge: true, threshold: 0.7 }), "substance");
  assert.equal(a.failureCategory({ redGuards: ["tests/x"], judge: 0.5, hasJudge: true, threshold: 0.7 }), "both");
  assert.equal(a.failureCategory({ redGuards: [], judge: null, hasJudge: false, threshold: 0.7 }), "other");
  assert.deepEqual(
    a.guardReason({ checks: [{ name: "ok", exit: 0 }, { name: "research-artifact", exit: 1, log_tail: "[bench] anchors: x\n[bench] FAIL anchors: only 3/10 resolve\n" }] }),
    { check: "anchors", text: "anchors: only 3/10 resolve" },
  );
  assert.deepEqual(a.guardReason({ checks: [{ name: "vitest", exit: 2, log_tail: "boom" }] }), { check: "vitest", text: "vitest: kod wyjścia 2" });
  assert.equal(a.excludedKind({ quota: { reset_at: "t" } }).kind, "quota");
  assert.equal(a.excludedKind({ stopped: { reason: "budget" } }).kind, "stopped");
  assert.deepEqual(a.excludedKind({ infra_failure: true, failure_kind: "harness" }), { kind: "infra", detail: "harness" });

  // Środowisko: jeden obraz = nic; ten sam toolchain = kosmetyka; inny = istotne; brak zapisu = niepotwierdzone.
  assert.equal(a.classifyEnvironment([{ environment_id: "x", toolchain: null }, { environment_id: "x", toolchain: null }]), null);
  assert.equal(a.classifyEnvironment([{ environment_id: "x", toolchain: tc("26") }, { environment_id: "y", toolchain: tc("26") }]).severity, "cosmetic");
  const material = a.classifyEnvironment([{ environment_id: "x", toolchain: tc("22") }, { environment_id: "y", toolchain: tc("26", "e1") }]);
  assert.equal(material.severity, "material");
  assert.deepEqual(material.changed, ["NODE_VERSION 22→26", "environment/ zmienione"]);
  const legacy = [{ environment_id: "x", kit_version: "0.46.0" }, { environment_id: "y", kit_version: "0.46.1", toolchain: tc("26") }];
  assert.equal(a.classifyEnvironment(legacy).severity, "unverified");
  assert.deepEqual(a.classifyEnvironment(legacy).kits, ["0.46.0", "0.46.1"]);
  assert.equal(a.classifyEnvironment(legacy, { verified: true }).severity, "cosmetic");

  // Lista kontrolna: ten sam brak w każdej próbie modelu = uporczywy; brak u wszystkich = uniwersalny.
  const items = [{ id: "K1", label: "one" }, { id: "K2", label: "two" }];
  const cl = a.checklistSummary(items, [
    { model: "m1", trial: 1, passed: true, checklist: { K1: { status: "hit" }, K2: { status: "miss" } } },
    { model: "m1", trial: 2, passed: true, checklist: { K1: { status: "partial" }, K2: { status: "miss" } } },
    { model: "m2", trial: 1, passed: true, checklist: { K1: { status: "hit" }, K2: { status: "miss" } } },
    { model: "m2", trial: 2, passed: false, checklist: null },
  ]);
  assert.deepEqual(cl.models.find((m) => m.model === "m1").hit_rate, { K1: 0.75, K2: 0 });
  assert.deepEqual(cl.consistent_misses, [{ model: "m1", id: "K2", label: "two", trials: 2 }]);
  assert.deepEqual(cl.universal_misses, ["K2"]);
  assert.equal(cl.unscored_attempts, 1);

  // Najbliższa zmiana: zaliczona próba wybranego modelu tuż nad progiem, w szumie sędziego.
  const flip = a.closestFlip([
    { task: "t1", pick: [{ trial: 1, passed: true, judge: 0.95 }, { trial: 2, passed: true, judge: 0.75 }], rival: [{ trial: 1, passed: true, judge: 0.9 }, { trial: 2, passed: true, judge: 0.9 }] },
    { task: "t2", pick: [{ trial: 1, passed: true, judge: 0.9 }], rival: [{ trial: 1, passed: false, judge: 0.97, category: "requirement" }] },
  ], { threshold: 0.7, noise: 0.1 });
  assert.equal(flip.task, "t1");
  assert.equal(flip.trial, 2);
  assert.equal(flip.within_noise, true);
  assert.deepEqual(flip.task_outcome, { from: "remis", to: "porażka" });
  // Gdy jedyny ruch to wymóg rywala: wskazany jako wymóg, nie jako ocena.
  const req = a.closestFlip([{ task: "t2", pick: [{ trial: 1, passed: true, judge: null }], rival: [{ trial: 1, passed: false, judge: 0.97, category: "requirement" }] }], { threshold: 0.7 });
  assert.equal(req.kind, "requirement");
  assert.equal(req.side, "rival");
  assert.equal(a.plural(22, "zadanie", "zadania", "zadań"), "22 zadania");
  assert.equal(a.plural(12, "zadanie", "zadania", "zadań"), "12 zadań");
});

test("bench-analysis: dwa rodzaje pracy — fasety z deklaracji, metryki kodu tylko przy referencji kodowej, lista kontrolna, porażki, werdykt od pytania", () => {
  const root = analysisInstance([
    // Kod: przebudowa kitu (dwa digesty, ten sam toolchain) — tylko notka.
    codeTask({ trials: codeTask().trials.map((t, i) => ({ ...t, env: i % 2 ? "sha256:old" : "sha256:new", toolchain: tc("26") })) }),
    researchTask(),
  ]);
  const out = summarizeJson(ANALYSIS, root);

  // Werdykt prowadzi: pytanie z backlogu, odpowiedź, pewność, co by obaliło.
  assert.equal(Object.keys(out)[0], "verdict");
  assert.equal(out.verdict.question.text, "can bugfixes in app go to model-b instead of model-a?");
  assert.equal(out.verdict.question.source, "backlog");
  assert.ok(out.verdict.answer.pick);
  assert.equal(out.verdict.confidence.level, "provisional");
  assert.ok(out.verdict.confidence.reasons.some((r) => /poniżej 6/.test(r)));
  assert.ok(out.verdict.overturn.closest_flip);
  assert.match(out.verdict.narrative[0], /^Pytanie: can bugfixes/);
  assert.ok(out.verdict.narrative.some((l) => /^Co by to obaliło: /.test(l)));
  const flag = summarizeJson(ANALYSIS, root, "--question", "Which model for this repo?");
  assert.deepEqual([flag.verdict.question.text, flag.verdict.question.source], ["Which model for this repo?", "flag"]);

  // Środowisko: ten sam toolchain w dwóch obrazach to notka, nie blokada.
  assert.equal(out.health.status, "no_alerts");
  assert.equal(out.health.warnings.length, 0);
  assert.match(out.health.notes[0], /fix-rounding: 2 obrazy, ten sam toolchain/);

  // Fasety: zadanie kodowe na domyślnych, research na zadeklarowanych; unia ponad zadaniami.
  assert.deepEqual(out.quality.facets_by_task["fix-rounding"], { facets: ["scope-discipline", "convention-fit", "diff-economy", "tests-for-change"], source: "default" });
  assert.deepEqual(out.quality.facets_by_task["research-auth"], { facets: ["findings-correctness", "evidence"], source: "rubric" });
  assert.deepEqual(out.quality.criteria, ["scope-discipline", "convention-fit", "diff-economy", "tests-for-change", "findings-correctness", "evidence"]);
  const qa = out.quality.models.find((m) => m.model === "model-a");
  assert.equal(qa.criteria["findings-correctness"].tasks, 1);
  assert.equal(qa.criteria["convention-fit"].tasks, 1);
  assert.deepEqual(out.quality.rubric_gaps, [], "rubryka z deklaracją `facets` nie jest luką bloku jakości");

  // Metryki kodu: liczby przy referencji kodowej, null (nie 0) przy dokumencie.
  const code = out.tasks.find((t) => t.task === "fix-rounding");
  const doc = out.tasks.find((t) => t.task === "research-auth");
  assert.equal(code.reference.kind, "code");
  assert.equal(code.reference.prod_lines, 10);
  assert.equal(code.models[0].quality.size_vs_reference, 0.5);
  assert.deepEqual([doc.reference.kind, doc.reference.code_metrics, doc.reference.prod_lines], ["document", false, null]);
  for (const m of doc.models) assert.deepEqual([m.quality?.size_vs_reference ?? null, m.quality?.test_lines ?? null, m.quality?.outside_reference_files ?? null], [null, null, null]);
  assert.equal(out.quality.code_metrics_tasks, 1);
  assert.equal(qa.size_vs_reference_median, 0.5);

  // Lista kontrolna: heatmapa punktów × próby, model-b pudłuje K3 za każdym razem.
  assert.equal(code.checklist, undefined);
  assert.equal(doc.checklist.attempts.length, 6);
  assert.deepEqual(doc.checklist.consistent_misses.map((c) => [c.model, c.id]), [["model-b", "K3"]]);
  assert.equal(doc.checklist.models.find((m) => m.model === "model-a").hit_rate.K3, 5 / 6);
  assert.deepEqual(out.quality.checklist.models.find((m) => m.model === "model-b").consistent_misses.map((c) => c.id), ["K3"]);

  // Porażki: substancja (sędzia poniżej progu) kontra wymóg (czerwony guard przy dobrej ocenie), powód z logu guarda.
  const fb = out.failures.by_model.find((m) => m.model === "model-b");
  assert.deepEqual([fb.substance, fb.requirement, fb.both], [1, 1, 0]);
  const req = out.failures.list.find((f) => f.category === "requirement");
  assert.deepEqual([req.task, req.judge, req.check], ["research-auth", 0.95, "anchors"]);
  assert.match(req.reason, /^anchors: only 3\/10 anchors resolve/);
  const sub = out.failures.list.find((f) => f.category === "substance");
  assert.match(sub.reason, /^correctness 0\.20: correctness note/);

  // Guard opisuje się sam: komentarz nagłówka check.yaml zamiast "testy z PR-a".
  assert.equal(doc.evaluation.gates[0].what, "Research-only task: structural guard of the research document.");
  assert.equal(code.evaluation.gates[0].label, "testy z PR-a");

  // Strona: werdykt nad wszystkim, porażki, heatmapa listy; bez kolumn kodu tylko gdy żadnego zadania kodowego.
  const html = join(root, "s.html");
  execFileSync(process.execPath, [ANALYSIS, "--root", root, "--html", html], { stdio: "ignore" });
  const page = readFileSync(html, "utf8");
  const script = page.match(/<script>([\s\S]*?)<\/script>/g).map((x) => x.slice(8, -9)).join("\n");
  const nodeVm = execFileSync(process.execPath, ["-e", 'const vm=require("vm");const el={innerHTML:"",style:{},addEventListener(){}};vm.runInNewContext(require("fs").readFileSync(0,"utf8"),{document:{getElementById:()=>el}});process.stdout.write(el.innerHTML)'], { input: script, encoding: "utf8" });
  assert.ok(nodeVm.indexOf('class="task decision"') < nodeVm.indexOf("Zbiorczo"), "werdykt przed tabelami");
  assert.match(nodeVm, /class="vq">can bugfixes in app go to model-b instead of model-a\?</);
  assert.match(nodeVm, /Porażki — dlaczego próby nie zaliczyły/);
  assert.match(nodeVm, /Lista kontrolna rubryki — punkt po punkcie/);
  assert.match(nodeVm, /Rozmiar vs referencja/);
});

test("bench-analysis: istotna zmiana toolchainu blokuje werdykt; próby bez zapisu toolchainu — ostrożnie, z flagą operatora", () => {
  const material = analysisInstance([codeTask({ trials: codeTask().trials.map((t, i) => ({ ...t, env: i % 2 ? "sha256:a" : "sha256:b", toolchain: tc(i % 2 ? "22" : "26") })) })], { template: false });
  const m = summarizeJson(ANALYSIS, material);
  assert.equal(m.health.status, "review");
  assert.equal(m.health.items[0].severity, "material");
  assert.match(m.health.warnings[0], /zmiana toolchainu między próbami \(NODE_VERSION (22→26|26→22)\)/);
  assert.equal(m.verdict.answer.provisional, true);
  assert.equal(m.verdict.overturn.gated_by[0].severity, "material");

  const legacy = analysisInstance([codeTask({ trials: codeTask().trials.map((t, i) => ({ ...t, env: i % 2 ? "sha256:a" : "sha256:b", kit: i % 2 ? "0.46.0" : "0.46.1" })) })], { template: false });
  const l = summarizeJson(ANALYSIS, legacy);
  assert.equal(l.health.status, "review");
  assert.match(l.health.warnings[0], /2 obrazy środowiska \(kit 0\.46\.0 → 0\.46\.1\) bez zapisanego toolchainu/);
  const ok = summarizeJson(ANALYSIS, legacy, "--environment-verified");
  assert.equal(ok.health.status, "no_alerts");
  assert.match(ok.health.notes[0], /potwierdzone przez operatora/);
});

test("bench-analysis: zgodność wstecz — instancja bez deklaracji daje wszystkie pola 0.46.2 bez zmian", () => {
  // Zadanie kodowe, nic nie zadeklarowane (bez facets/checklist/Reference kind/
  // toolchainu), jeden obraz, porażka substancji. Wyjście 0.46.2 musi być
  // podzbiorem nowego — nowe pola wolno tylko dodać.
  const root = analysisInstance([codeTask({ decision: null, trials: codeTask().trials.map((t) => ({ ...t, env: "sha256:one" })) })], { template: false });
  const strip = (o) => { delete o.generated_at; delete o.root; return o; };
  const before = strip(summarizeJson(BASELINE, root));
  const after = strip(summarizeJson(ANALYSIS, root));
  const subset = (old, now, path) => {
    if (old === null || typeof old !== "object") return assert.deepEqual(now, old, path);
    assert.equal(typeof now, "object", path);
    if (Array.isArray(old)) {
      assert.equal(now.length, old.length, path);
      return old.forEach((v, i) => subset(v, now[i], `${path}[${i}]`));
    }
    for (const k of Object.keys(old)) subset(old[k], now[k], `${path}.${k}`);
  };
  subset(before, after, "$");
  assert.equal(after.verdict.question.text, null);
  assert.match(after.verdict.narrative[0], /nie zadeklarowane/);
  assert.equal(after.failures.list[0].category, "substance");
});

// ---------------------------------------------------------------------------
// bench-analysis: executive view (executive.mjs, summarize.mjs --exec)
// ---------------------------------------------------------------------------

const ID = {
  "model-a": { model: "claude-code:claude-opus-5-5", auth: "subscription", underlying: "anthropic/claude-opus-5.5" },
  "model-b": { model: "codex:gpt-6.1-sol", auth: "api_key", underlying: "openai/gpt-6.1-sol" },
  "model-c": { model: "antigravity:gemini-4-neon", auth: "subscription", underlying: "google/gemini-4-neon" },
};
const withIdentity = (task) => ({ ...task, trials: task.trials.map((tr) => ({ ...tr, identity: ID[tr.model] })) });
/** Renders the executive page for an analysis instance; returns { html, text }. */
function execPage(root, ...args) {
  const out = join(root, "exec.html");
  execFileSync(process.execPath, [ANALYSIS, "--root", root, "--exec", out, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const html = readFileSync(out, "utf8");
  const text = html.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
  return { html, text };
}
const assertNoCodes = (html, codes) => {
  for (const c of codes) assert.ok(!html.includes(c), `the executive page leaks "${c}"`);
  assert.ok(!/\[bench\]|FAIL |\d\.\d{3}/.test(html.replace(/<style>[\s\S]*?<\/style>/, "")), "raw guard lines or 3-decimal scores on the executive page");
};

test("executive: display names from identity — vendor casing, CLI and access", async () => {
  const { prettyModel, accessOf, humanizeSlug, firstSentence } = await skill("bench-analysis/executive.mjs");
  assert.equal(prettyModel("anthropic/claude-opus-5.5"), "Claude Opus 5.5");
  assert.equal(prettyModel("claude-code:claude-opus-5-5"), "Claude Opus 5.5");
  assert.equal(prettyModel("google/gemini-4-neon"), "Gemini 4 Neon");
  assert.equal(prettyModel("openrouter/openai/gpt-6.1-sol"), "GPT-6.1 Sol");
  assert.equal(prettyModel("openai/gpt-4o"), "GPT-4o");
  assert.equal(prettyModel("openai/gpt-5-1-codex"), "GPT-5.1 Codex");
  assert.equal(prettyModel("openai/o4-mini"), "o4-mini");
  assert.equal(prettyModel("anthropic/claude-sonnet-4-20250514"), "Claude Sonnet 4");
  assert.equal(prettyModel("deepseek/deepseek-r1:free"), "DeepSeek R1");
  assert.equal(prettyModel("meta-llama/llama-3-1-70b-instruct"), "Llama 3.1 70b Instruct");
  assert.equal(prettyModel("z-ai/glm-4.6"), "GLM 4.6");
  assert.deepEqual(accessOf(ID["model-a"]), { cli: "Claude Code", auth: "subscription" });
  assert.deepEqual(accessOf(ID["model-b"]), { cli: "Codex", auth: "api_key" });
  assert.deepEqual(accessOf(null, "openrouter/anthropic/claude-haiku-4.5"), { cli: null, auth: "api_key" });
  assert.equal(humanizeSlug("fix-rounding"), "Fix rounding");
  assert.equal(firstSentence("Rounding is off by one cent. Fix it in `src/money.ts`."), "Rounding is off by one cent.");
  assert.equal(firstSentence(null), null);
});

test("executive: code task without a checklist — names, backlog Title, no checklist figure, change size, no codes", () => {
  const root = analysisInstance([withIdentity(codeTask({ title: "Rounding of invoice totals", description: "Invoice totals round the wrong way. Fix the rounding." }))], { template: false });
  const { html, text } = execPage(root);
  assertNoCodes(html, ["model-a", "model-b", "fix-rounding", "claude-code:", "codex:"]);
  assert.match(text, /Claude Opus 5\.5/);
  assert.match(text, /GPT-6\.1 Sol/);
  assert.match(text, /Rounding of invoice totals/);
  assert.match(text, /Invoice totals round the wrong way\./);
  assert.doesNotMatch(text, /checklist/i);
  assert.match(text, /Accepted results/);
  assert.match(text, /× the size of the team's own/, "code reference → change size");
  assert.match(text, /Claude Code, subscription/);
  assert.match(text, /the work itself fell short: the judge scored it 50, below the bar of 70/);
  assert.match(text, /This holds for these model versions/);
});

test("executive: research task with a checklist — checklist figure and per-task coverage, no change size, editorial overrides", () => {
  const root = analysisInstance([withIdentity(researchTask())], { template: false });
  const { html, text } = execPage(root);
  assertNoCodes(html, ["model-a", "model-b", "research-auth"]);
  assert.match(text, /Checklist items covered/);
  assert.match(text, /of checklist items/);
  assert.doesNotMatch(text, /size of the team's own/);
  assert.match(text, /Research auth/, "no Title, no editorial → humanized slug");
  assert.match(text, /missed a stated requirement \(the automatic “anchors” check failed\), although the judge scored the work 95/);

  const ed = join(root, "edit.json");
  writeFileSync(ed, JSON.stringify({
    headline: "A <b>bold</b> claim", models: { "model-b": "Contender" },
    tasks: { "research-auth": { title: "Who may see what", ask: "How is access decided?" } },
    labels: { "fig.checklist": "Key findings found", "bar.checklist": "{pct} of key findings" },
    failure_text: { anchors: "shortened file paths; the work itself scored {judge}" },
    recommendation: ["Pick {pick}, provisionally."], nonsense: 1,
  }));
  const r = spawnSync(process.execPath, [ANALYSIS, "--root", root, "--exec", join(root, "e2.html"), "--editorial", ed], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /unknown key "nonsense"/, "a misspelt editorial key is reported, not dropped silently");
  const html2 = readFileSync(join(root, "e2.html"), "utf8");
  assert.match(html2, /A &lt;b&gt;bold&lt;\/b&gt; claim/, "editorial values are escaped");
  assert.match(html2, /Contender/);
  assert.match(html2, /Who may see what/);
  assert.match(html2, /How is access decided\?/);
  assert.match(html2, /Key findings found/);
  assert.match(html2, /of key findings/);
  assert.match(html2, /shortened file paths; the work itself scored 95/);
  assert.match(html2, /Provisional result|Confirmed result|No result yet/, "the confidence line is computed, never editorial");
  assert.match(html2, /This holds for these model versions/, "expiry stays");
});

test("executive: three models — the pick and every rival from verdict.comparisons", () => {
  const task = codeTask({
    trials: [
      ...[1, 2, 3].map((n) => ({ model: "model-a", trial: n, judge: 0.9, cost: 1 })),
      ...[1, 2, 3].map((n) => ({ model: "model-b", trial: n, judge: 0.88, cost: 0.4 })),
      ...[1, 2, 3].map((n) => ({ model: "model-c", trial: n, judge: n === 1 ? 0.5 : 0.85, cost: 0.2 })),
    ],
  });
  const root = analysisInstance([withIdentity(task)], { template: false });
  const summary = summarizeJson(ANALYSIS, root);
  assert.equal(summary.verdict.comparisons.length, 2);
  const { html, text } = execPage(root);
  assertNoCodes(html, ["model-a", "model-b", "model-c", "fix-rounding"]);
  for (const n of ["Claude Opus 5.5", "GPT-6.1 Sol", "Gemini 4 Neon"]) assert.match(text, new RegExp(`${n.replace(".", "\\.")}`));
  const pick = { "model-a": "Claude Opus 5.5", "model-b": "GPT-6.1 Sol", "model-c": "Gemini 4 Neon" }[summary.verdict.answer.pick];
  assert.match(html, new RegExp(`<div class="val pick"><b>[^<]+</b><span>${pick.replace(".", "\\.")}</span>`));
  assert.equal((text.match(/came out ahead of/g) ?? []).length, 2, "one reliability line per rival");
  assert.match(text, /over (Claude Opus 5\.5|GPT-6\.1 Sol|Gemini 4 Neon) and (Claude Opus 5\.5|GPT-6\.1 Sol|Gemini 4 Neon)/);
});

test("executive: a single model — measured, nothing to compare; unknown cost is 'unknown', never $0; Polish", () => {
  const task = codeTask({ trials: [1, 2, 3].map((n) => ({ model: "model-c", trial: n, judge: 0.9, cost: 0, costSource: null })) });
  const root = analysisInstance([withIdentity(task)], { template: false });
  const { html, text } = execPage(root);
  assertNoCodes(html, ["model-c", "fix-rounding"]);
  assert.match(text, /Gemini 4 Neon: measured on 1 task/);
  assert.match(text, /One model measured/);
  assert.match(text, /nothing to compare it with yet/);
  assert.match(text, /Measure at least one alternative/);
  assert.doesNotMatch(text, /provisional pick|came out ahead/);
  assert.match(text, /Cost per accepted result unknown Gemini 4 Neon/);
  assert.doesNotMatch(text, /\$0/);
  assert.doesNotMatch(html, /class="val pick"/);
  const pl = execPage(root, "--lang", "pl");
  assert.match(pl.html, /<html lang="pl">/);
  assert.match(pl.text, /Koszt zaakceptowanego wyniku nieznany/);
  assert.match(pl.text, /Zmierzono jeden model/);
  assert.throws(() => execFileSync(process.execPath, [ANALYSIS, "--root", root, "--exec", join(root, "x.html"), "--lang", "de"], { stdio: "pipe" }));
});

test("kill diagnosis: distinguish engine observations from the cause of memory pressure", async () => {
  const { killDiagnosis, containerOomKilled } = await lib("containers.ts");
  assert.equal(containerOomKilled("bench-no-such-engine", "bench-x"), null);
  const oom = killDiagnosis(true, 6144);
  assert.equal(oom.cause, "oom_reported");
  assert.match(oom.summary, /OOMKilled=true.*6144 MiB/);
  assert.match(oom.hint, /log.*jądra/);
  assert.match(oom.hint, /harness/);
  assert.doesNotMatch(oom.summary, /przekroczył|przekroczony/);
  const external = killDiagnosis(false, 6144);
  assert.equal(external.cause, "oom_not_reported");
  assert.match(external.summary, /OOMKilled=false/);
  assert.doesNotMatch(external.summary, /to nie limit/);
  assert.match(killDiagnosis(true, null).summary, /bez jawnego limitu/);
  assert.equal(killDiagnosis(null, 6144).cause, "unknown");
});

test("trial containers: preserve a unique suffix for ambiguous and truncated names", async () => {
  const { containerName } = await lib("progress.ts");
  assert.notEqual(containerName("demo-x", "model", 1, 1), containerName("demo", "x-model", 1, 1));
  const long = () => containerName("task".repeat(80), "model", 1, 1);
  assert.notEqual(long(), long());
  assert.ok(long().length <= 200);
});

// Execute the real attempt loop without Docker, a provider, or a network connection.
function runTrialFixture(scenario) {
  const root = planInstance();
  const docker = join(root, ".bench-kit", "docker");
  mkdirSync(docker);
  for (const file of ["Dockerfile", "cli.Dockerfile"]) writeFileSync(join(docker, file), "FROM scratch\n");
  writeFileSync(join(docker, "opencode.version"), "1.18.3\n");
  const engine = join(root, "fake-engine");
  const id = "a".repeat(64);
  writeFileSync(engine, `#!/bin/sh
set -eu
cd "$(dirname "$0")"
case "$1" in
  info|image) exit 0 ;;
  inspect)
    echo "$*" >> control.log
    if [ "$SCENARIO" = external ]; then echo false; else echo true; fi
    exit 0 ;;
  rm) echo "$*" >> control.log; exit 0 ;;
  run) ;;
  *) exit 99 ;;
esac
case "$*" in *start-sha*) echo ${"a".repeat(40)}; exit 0 ;; esac
echo run >> runs.log
cid=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --cidfile) cid="$2" ;;
    --rm) exit 99 ;;
    *:/bench/out) out="\${1%:/bench/out}" ;;
  esac
  shift
done
[ "$SCENARIO" != conflict ] || exit 125
[ -z "$cid" ] || echo ${id} > "$cid"
[ "$SCENARIO" != container ] || exit 137
[ "$SCENARIO" != error ] || exit 1
code=137
timeout=false
if [ "$SCENARIO" = timeout ]; then timeout=true; fi
if [ "$SCENARIO" = segv ]; then code=139; fi
if [ "$SCENARIO" = retry ] && [ -f second ]; then
  cp "$out/running.json" live.json
  code=0
fi
touch second
printf '{"agent_exit":%s,"timed_out":%s,"wall_duration_s":3}\\n' "$code" "$timeout" > "$out/execution.json"
`, { mode: 0o755 });
  const result = benchCli(["attempt", "--root", root, "--engine", engine, "--prepared", "--smoke"], { SCENARIO: scenario });
  const trial = join(root, "attempts", "demo-hello-bench", "openrouter-openai-gpt-6.1-sol", "trial-1");
  const read = path => JSON.parse(readFileSync(path, "utf8"));
  assert.equal(result.status, ["retry", "timeout"].includes(scenario) ? 0 : 1, result.stdout + result.stderr);
  const lines = name => existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8").trim().split("\n") : [];
  return {
    attempt: read(join(trial, "attempt.json")), runs: lines("runs.log").length,
    signal: existsSync(join(trial, "signal.json")) ? read(join(trial, "signal.json")) : null,
    live: existsSync(join(root, "live.json")) ? read(join(root, "live.json")) : null,
    control: lines("control.log"), id,
  };
}

test("trial containers: a failed create must never inspect or remove another container", { skip: process.platform === "win32" }, () => {
  const { attempt, control } = runTrialFixture("conflict");
  assert.equal(attempt.failure_kind, "container");
  assert.deepEqual(control, []);
});

test("trial containers: OOM before execution.json survives without an extra paid retry", { skip: process.platform === "win32" }, async () => {
  const { attempt, signal, control, id, runs } = runTrialFixture("container");
  assert.equal(runs, 1);
  assert.deepEqual(control, ["inspect --format {{.State.OOMKilled}} " + id, "rm -f " + id]);
  assert.equal(attempt.infra_failure, true);
  assert.equal(attempt.resource_kill, true);
  assert.equal(attempt.execution, null);
  assert.equal(signal.agent_exit, null);
  assert.equal(signal.container_exit, 137);
  assert.equal(signal.cause, "oom_reported");
  assert.match(signal.summary, /OOMKilled=true/);
  const { trialKillCounts } = await lib("queue.ts");
  assert.deepEqual(trialKillCounts(attempt), { kills: 1, oom_kills: 1, retries: 0 });
});

test("trial containers: an engine OOM flag cannot turn a timeout or exit 1 into SIGKILL", { skip: process.platform === "win32" }, () => {
  for (const scenario of ["timeout", "error"]) {
    const { attempt, signal, runs } = runTrialFixture(scenario);
    assert.equal(runs, 1);
    assert.equal(signal, null);
    assert.equal(attempt.failure_kind, scenario === "timeout" ? "timeout" : "container");
    assert.deepEqual(attempt.signal_kills, []);
  }
});

test("trial containers: a SIGKILL without an OOM event stays unconfirmed", { skip: process.platform === "win32" }, async () => {
  const { trialKillCounts } = await lib("queue.ts");
  const { attempt, signal } = runTrialFixture("external");
  assert.equal(signal.cause, "oom_not_reported");
  assert.equal(signal.likely_oom, false);
  assert.deepEqual(trialKillCounts(attempt), { kills: 2, oom_kills: 0, retries: 1 });
});

test("trial containers: SIGSEGV stays diagnostic but never increments SIGKILL counters", { skip: process.platform === "win32" }, () => {
  const { attempt, signal } = runTrialFixture("segv");
  assert.equal(signal.signal_name, "SIGSEGV");
  assert.equal(attempt.infra_failure, true);
  assert.deepEqual(attempt.signal_kills, []);
});

test("trial containers: OOM counts agree during retry and after success", { skip: process.platform === "win32" }, async () => {
  const { trialKillCounts } = await lib("queue.ts");
  const { attempt, live } = runTrialFixture("retry");
  assert.equal(attempt.infra_failure, false);
  assert.deepEqual(trialKillCounts(live), { kills: 1, oom_kills: 1, retries: 1 });
  assert.deepEqual(trialKillCounts(attempt), trialKillCounts(live));
});

test("bench run: kill · retry column counts kills hidden by the retry, in the table, health and --json", async () => {
  const { trialKillCounts, killRetryCell, runHealth } = await lib("queue.ts");
  const { renderRun } = await command("run.ts");
  // Killed once (OOM), passed on retry: the attempt is not excluded but the kill shows.
  const retried = trialKillCounts({ attempts: 2, signal_kills: [{ attempt: 1, agent_exit: 137, signal_name: "SIGKILL", oom_killed: true }] });
  assert.deepEqual(retried, { kills: 1, oom_kills: 1, retries: 1 });
  assert.equal(killRetryCell(retried), "1 OOM · 1");
  // Killed twice, once without the OOM flag.
  const twice = trialKillCounts({ attempts: 2, signal_kills: [{ signal_name: "SIGKILL", oom_killed: true }, { signal_name: "SIGKILL", oom_killed: false }] });
  assert.equal(killRetryCell(twice), "2 (1 OOM) · 1");
  // Provider retry without a kill; clean trial; older attempt without the field.
  assert.equal(killRetryCell(trialKillCounts({ attempts: 2 })), "0 · 1");
  assert.equal(killRetryCell(trialKillCounts({ attempts: 1, signal_kills: [] })), "");
  assert.equal(killRetryCell(trialKillCounts({ attempts: 1 })), "");
  // In progress: running.json carries kills so far and the current attempt.
  assert.deepEqual(trialKillCounts({ attempt: 2, kills: 1 }), { kills: 1, oom_kills: 0, retries: 1 });

  assert.equal(trialKillCounts({ signal_kills: [{ signal_name: "SIGABRT", oom_killed: true }] }).kills, 0);
  const base = { task: "t", model: "m", identity: undefined, phase: "done", reason: null, queued_at: "", started_at: null, finished_at: null, eval_started_at: null,
    cost_usd: 0.1, live: null, heartbeat_age_s: null, result: { passed: true, total: 80, pass_reason: "ok" }, dir: "attempts/t/m/trial-1", timeout_s: 60, memory_mb: 6144 };
  const jobs = [{ ...base, id: "a", trial: 1, ...retried }, { ...base, id: "b", trial: 2 }];
  const health = runHealth(jobs);
  assert.equal(health.status, "review");
  assert.match(health.warnings.join("\n"), /1 × SIGKILL.*1 × OOMKilled=true/);
  const unlimited = runHealth([{ ...jobs[0], memory_mb: null }]);
  assert.doesNotMatch(unlimited.warnings.join("\n"), /przekroczony|resources.memory_mb/);
  const run = { id: "r1", status: "done", host: "h", created_at: new Date().toISOString(), options: { parallel: 1, eval_parallel: 1, budget_usd: null }, jobs, spent_usd: 0.2, live_usd: 0, breaker: null, stop_reason: null };
  const table = renderRun(run, "finished");
  assert.match(table, /kill · retry/);
  assert.match(table, /t × m × 1 .*1 OOM · 1/);
  // --json serializes the job as is.
  assert.equal(JSON.parse(JSON.stringify(jobs[0])).kills, 1);
});

test("doctor: parallel × memory_mb above engine memory warns, with the era note", async () => {
  const { memoryFitCheck, hasMeasurements } = await command("doctor.ts");
  const GiB = 1024 ** 3;
  const over = memoryFitCheck({ engineBytes: 15.6 * GiB, parallel: 2, memoryMb: 12288, hasMeasurements: false });
  assert.equal(over.status, "WARN");
  assert.match(over.detail, /2 × resources\.memory_mb 12288 MiB = 24576 MiB > pamięć maszyny silnika 15974 MiB/);
  assert.match(over.fix, /--parallel do 1/);
  assert.match(over.fix, /przed pierwszą próbą/);
  const withResults = memoryFitCheck({ engineBytes: 15.6 * GiB, parallel: 2, memoryMb: 12288, hasMeasurements: true });
  assert.match(withResults.fix, /zachowane próby/);
  const fits = memoryFitCheck({ engineBytes: 15.6 * GiB, parallel: 2, memoryMb: 6144, hasMeasurements: false });
  assert.equal(fits.status, "OK");
  assert.match(fits.detail, /przed pierwszą próbą/);
  assert.match(memoryFitCheck({ engineBytes: 15.6 * GiB, parallel: 1, memoryMb: 6144, hasMeasurements: true }).detail, /ery/);
  assert.equal(memoryFitCheck({ engineBytes: null, parallel: 2, memoryMb: 6144, hasMeasurements: false }), null);
  assert.equal(memoryFitCheck({ engineBytes: 16 * GiB, parallel: 2, memoryMb: null, hasMeasurements: false }), null);

  const single = memoryFitCheck({ engineBytes: 4 * GiB, parallel: 1, memoryMb: 6144, hasMeasurements: true });
  assert.doesNotMatch(single.fix, /równoległość|--parallel/);
  assert.match(single.fix, /pamięć maszyny/);
  const root = tempDir("bench-doctor-results-");
  assert.equal(hasMeasurements(root), false);
  mkdirSync(join(root, "results", "t", "m", "trial-1"), { recursive: true });
  assert.equal(hasMeasurements(root), false);
  writeFileSync(join(root, "results", "t", "m", "trial-1", "result.json"), "{}");
  assert.equal(hasMeasurements(root), true);

  const pending = tempDir("bench-doctor-attempts-");
  const trial = join(pending, "attempts", "t", "m", "trial-1");
  mkdirSync(join(trial, "workspace"), { recursive: true });
  writeFileSync(join(trial, "workspace", "attempt.json"), "{}");
  assert.equal(hasMeasurements(pending), false);
  writeFileSync(join(trial, "attempt.json"), "{}");
  assert.equal(hasMeasurements(pending), true);
  const saved = memoryFitCheck({ engineBytes: 16 * GiB, parallel: 1, memoryMb: 6144, hasMeasurements: hasMeasurements(pending) });
  assert.match(saved.detail, /zachowane próby/);
  assert.doesNotMatch(saved.detail, /wymusi|zrób to teraz/);
});
