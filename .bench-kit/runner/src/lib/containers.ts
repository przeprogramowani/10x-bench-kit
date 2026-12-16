/**
 * Wspólna obsługa kontenerów — silnik (docker/podman) i obraz bazowy.
 * Używane przez run / evaluate / assert / validate --assert.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { antigravityPin, harnessVersion, type HarnessName } from "./harness.ts";
import { downloadAntigravity } from "./antigravity.ts";

export function sh(cmd: string, args: string[], opts: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv } = {}) {
  return spawnSync(cmd, args, { encoding: "utf8" as const, maxBuffer: 64 * 1024 * 1024, ...opts });
}

/**
 * Asynchroniczny odpowiednik sh() — dla równoległych prób (`bench attempt
 * --parallel`): spawnSync blokuje pętlę zdarzeń, więc pool kontenerów
 * potrzebuje wariantu na spawn. Ten sam kształt wyniku co sh()
 * (status/stdout/stderr); timeout kończy proces SIGKILL-em.
 */
export function shAsync(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env });
    let stdout = "";
    let stderr = "";
    const timer = opts.timeout ? setTimeout(() => child.kill("SIGKILL"), opts.timeout) : null;
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      done({ status: null, stdout, stderr: stderr + String(err) });
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      done({ status: code, stdout, stderr });
    });
  });
}

export function must(cmd: string, args: string[], what: string, opts: Parameters<typeof sh>[2] = {}): string {
  const result = sh(cmd, args, opts);
  if (result.status !== 0) {
    throw new Error(`${what}: ${cmd} ${args.join(" ")}\n${(result.stderr || result.stdout || "").trim()}`);
  }
  return result.stdout;
}

/**
 * Sprzątanie katalogu tymczasowego (workspace referencyjny, wyjście oceny)
 * — wołane w `finally`, więc NIGDY nie rzuca: porażka sprzątania nie może
 * przykryć właściwego wyniku. Pliki utworzone w kontenerze bywają własnością
 * roota albo subuid-ów (docker rootful, rootless podman z użytkownikiem
 * kontenera ≠ root) i host-owy rmSync kończy się EACCES — wtedy próba
 * w przestrzeni nazw silnika: `podman unshare rm -rf` albo `docker run --rm`
 * z katalogiem nadrzędnym zamontowanym do podanego obrazu. Na koniec warn
 * ze ścieżką do ręcznego usunięcia.
 */
export function removeTree(dir: string, fallback: { engine: string; image: string } | null = null): void {
  let error: unknown;
  try {
    rmSync(dir, { recursive: true, force: true });
    return;
  } catch (err) {
    error = err;
  }
  if (fallback) {
    const args =
      fallback.engine === "podman"
        ? ["unshare", "rm", "-rf", dir]
        : ["run", "--rm", "-v", `${dirname(dir)}:/bench-cleanup`, fallback.image, "rm", "-rf", `/bench-cleanup/${basename(dir)}`];
    sh(fallback.engine, args, { timeout: 300_000 });
    if (!existsSync(dir)) return;
  }
  const why = error instanceof Error ? error.message.split("\n")[0] : String(error);
  console.error(`warn:  nie udało się usunąć katalogu tymczasowego ${dir} (${why}) — usuń ręcznie`);
}

/**
 * Profil colima, na który wskazuje docker: socket z DOCKER_HOST
 * (`~/.colima/<profil>/docker.sock`) albo nazwa kontekstu dockera
 * (`colima` = default, `colima-<profil>`). null = to nie colima.
 */
export function colimaProfile(dockerHost: string | undefined, dockerContext: string | undefined): string | null {
  const fromHost = dockerHost?.match(/\/\.colima\/([^/]+)\/docker\.sock$/)?.[1];
  if (fromHost) return fromHost;
  const ctx = dockerContext?.trim().match(/^colima(?:-(.+))?$/);
  return ctx ? (ctx[1] ?? "default") : null;
}

/** `colima start` dla profilu — default bez flagi. */
export function colimaStartCommand(profile: string): string {
  return profile === "default" ? "colima start" : `colima start --profile ${profile}`;
}

/**
 * Podpowiedź startu silnika, gdy nie odpowiada: colima wykryta z
 * DOCKER_HOST / kontekstu dockera (VM zatrzymana, socket martwy) albo
 * obecna w PATH — inaczej Docker Desktop / podman machine.
 */
export function engineStartHint(env: NodeJS.ProcessEnv = process.env): string {
  const context = env.DOCKER_HOST ? undefined : sh("docker", ["context", "show"], { timeout: 5_000 }).stdout;
  const profile = colimaProfile(env.DOCKER_HOST, context);
  if (profile) return `\`${colimaStartCommand(profile)}\` (docker wskazuje na colimę, profil ${profile})`;
  if (sh("colima", ["version"], { timeout: 5_000 }).status === 0) return "`colima start` / Docker Desktop / `podman machine start`";
  return "Docker Desktop / `podman machine start`";
}

/** docker jeśli daemon odpowiada, inaczej podman — albo wymuszony --engine. */
export function detectEngine(forced: string | null): string {
  const candidates = forced ? [forced] : ["docker", "podman"];
  for (const engine of candidates) {
    if (sh(engine, ["info"], { timeout: 15_000 }).status === 0) return engine;
  }
  throw new Error(
    forced
      ? `${forced} nie odpowiada — czy daemon/machine działa?`
      : `ani docker, ani podman nie odpowiada — uruchom ${engineStartHint()} albo wskaż --engine`,
  );
}

/**
 * Trwały cache artefaktów zależności dla kontenerów OCENY (N1 z
 * OPTIMIZATION.md): nazwany wolumen silnika współdzielony między
 * wywołaniami `assert` / `validate --assert` / `evaluate`. Asercje dalej
 * same instalują swoje zależności (kontrakt bez zmian), ale instalacje
 * trafiają w ciepły cache zamiast w zimną sieć. Kontenery PRÓBY agenta
 * celowo go nie dostają — próba mierzy agenta w zastanym środowisku.
 *
 * Źródłem jest nazwany wolumen silnika; env BENCH_DEPS_CACHE_DIR podmienia
 * go na bind-mount katalogu hosta — dla CI, gdzie wolumen żyje tylko przez
 * czas joba, a katalog da się przenieść actions/cache między runami.
 */
export function depsCacheArgs(enabled: boolean): string[] {
  if (!enabled) return [];
  let source = "bench-deps-cache";
  const hostDir = process.env.BENCH_DEPS_CACHE_DIR;
  if (hostDir && hostDir.trim() !== "") {
    source = resolve(hostDir.trim());
    mkdirSync(source, { recursive: true });
  }
  return [
    "-v",
    `${source}:/bench/deps-cache`,
    "-e",
    "npm_config_cache=/bench/deps-cache/npm",
    "-e",
    "YARN_CACHE_FOLDER=/bench/deps-cache/yarn",
    "-e",
    "npm_config_store_dir=/bench/deps-cache/pnpm-store",
    "-e",
    "PIP_CACHE_DIR=/bench/deps-cache/pip",
    "-e",
    "UV_CACHE_DIR=/bench/deps-cache/uv",
    "-e",
    "PLAYWRIGHT_BROWSERS_PATH=/bench/deps-cache/ms-playwright",
    // Go: moduły i cache kompilacji (adresowany treścią, bezpieczny przy
    // współbieżności) — ciężkie pakiety testów nie kompilują się od zera
    // w każdej ocenie, a log guarda nie tonie w `go: downloading`.
    "-e",
    "GOMODCACHE=/bench/deps-cache/go-mod",
    "-e",
    "GOCACHE=/bench/deps-cache/go-build",
    "-e",
    "XDG_CACHE_HOME=/bench/deps-cache/xdg",
  ];
}

/**
 * Jawne limity zasobów kontenera (OOM.md, warstwa 2). memory-swap = memory
 * (bez swapu): przekroczenie limitu kończy się killem OZNACZONYM przez
 * mechanizm kontenera, zamiast cichego SIGKILL-a z jądra maszyny silnika.
 */
export function resourceLimitArgs(memoryMb: number | null, pidsLimit: number | null): string[] {
  // Bez zrzutów pamięci: proces zabity za limitem (Node OOM → abort)
  // zostawiłby w workspace plik `core` rzędu GB, który wciągnięty do
  // patch.diff wywraca jego zapis — próba traci zmiany agenta.
  const args: string[] = ["--ulimit", "core=0"];
  if (memoryMb !== null) args.push("--memory", `${memoryMb}m`, "--memory-swap", `${memoryMb}m`);
  if (pidsLimit !== null) args.push("--pids-limit", String(pidsLimit));
  return args;
}

/** Nazwy sygnałów istotne w triage'u kodów wyjścia 128+N. */
const SIGNAL_NAMES: Record<number, string> = {
  4: "SIGILL",
  6: "SIGABRT",
  7: "SIGBUS",
  8: "SIGFPE",
  9: "SIGKILL",
  11: "SIGSEGV",
  15: "SIGTERM",
};

/**
 * Klasyfikacja kodu wyjścia z rodziny sygnałowej (128+N). SIGKILL przy
 * braku timeoutu prawie zawsze oznacza wyczerpanie zasobów (OOM killer) —
 * OOM.md, warstwa 3. Zwraca null dla zwykłych kodów (w tym 124 = timeout).
 */
export function signalFromExit(exitCode: number): { signal: number; name: string; likely_oom: boolean } | null {
  if (exitCode <= 128 || exitCode > 128 + 64) return null;
  const signal = exitCode - 128;
  return { signal, name: SIGNAL_NAMES[signal] ?? `SIG${signal}`, likely_oom: signal === 9 };
}

/**
 * Flaga OOM silnika dla zakończonego kontenera (`State.OOMKilled` —
 * docker i podman). true = jądro zabiło proces w cgroupie kontenera
 * OOM killerem; false = silnik nie widział OOM w kontenerze; null = nie
 * da się odczytać (kontener już usunięty, inny silnik, błąd). Kontener
 * próby nie startuje z --rm właśnie po to, żeby dało się to odczytać.
 */
export function containerOomKilled(engine: string, container: string): boolean | null {
  const result = sh(engine, ["inspect", "--format", "{{.State.OOMKilled}}", container], { timeout: 30_000 });
  if (result.status !== 0) return null;
  const value = (result.stdout ?? "").trim();
  return value === "true" ? true : value === "false" ? false : null;
}

export interface KillDiagnosis {
  /** container_oom = OOMKilled; not_container_oom = SIGKILL bez flagi OOM; unknown = flaga nieznana. */
  cause: "container_oom" | "not_container_oom" | "unknown";
  /** Krótko, do linii logu (retry, porażka po retry, powód w bench run status). */
  summary: string;
  /** Co zrobić — trafia do signal.json. */
  hint: string;
}

/**
 * Przyczyna SIGKILL-a agenta z flagi OOM kontenera. Zamiast "prawdopodobnie
 * OOM" mówi wprost: przekroczony limit resources.memory_mb (podnieś go) albo
 * kill spoza limitu kontenera (podnoszenie memory_mb nie pomoże).
 */
export function killDiagnosis(oomKilled: boolean | null, memoryMb: number | null): KillDiagnosis {
  if (oomKilled === true) {
    if (memoryMb === null) {
      return {
        cause: "container_oom",
        summary: "OOM w kontenerze bez jawnego limitu (OOMKilled) — skończyła się pamięć maszyny silnika",
        hint: "ustaw resources.memory_mb (atrybucja OOM, stempel ery — przed pierwszymi wynikami) i sprawdź pamięć maszyny silnika: bench doctor",
      };
    }
    return {
      cause: "container_oom",
      summary: `kontener przekroczył limit pamięci resources.memory_mb = ${memoryMb} MiB (OOMKilled)`,
      hint:
        `podnieś resources.memory_mb (albo memory_mb w task.yaml) powyżej ${memoryMb} MiB — limit nie mieści szczytu harnessu i projektu. ` +
        "memory_mb jest stemplem ery: zmiana przy istniejących wynikach zamyka erę, więc ustaw go przed pierwszymi wynikami. " +
        "Równoległość × memory_mb musi zmieścić się w pamięci maszyny silnika (bench doctor); w razie potrzeby zmniejsz --parallel. " +
        "Jeśli OOM wraca także przy wyższym limicie, podejrzewaj harness (CLI agenta) — np. wyciek pamięci w przypiętej wersji — zamiast dalej podnosić limit; spróbuj innej wersji harnessu albo innego profilu CLI",
    };
  }
  if (oomKilled === false) {
    return {
      cause: "not_container_oom",
      summary: "SIGKILL bez OOM kontenera (OOMKilled=false) — to nie limit resources.memory_mb",
      hint:
        "kill spoza limitu kontenera: OOM killer całej maszyny silnika (za mało pamięci VM na parallel × memory_mb) albo proces zabity z zewnątrz; " +
        "sprawdź bench doctor i log jądra maszyny silnika — samo podniesienie memory_mb tego nie naprawi",
    };
  }
  return {
    cause: "unknown",
    summary: "prawdopodobnie OOM (flaga OOM kontenera nieznana)",
    hint:
      memoryMb !== null
        ? `SIGKILL przy limicie ${memoryMb} MiB — podnieś resources.memory_mb / task.memory_mb albo zapiecz środowisko polem prepare w task.yaml`
        : "SIGKILL bez jawnego limitu — najpewniej OOM killer maszyny silnika; ustaw resources.memory_mb (atrybucja) i sprawdź pamięć maszyny (bench doctor)",
  };
}

/**
 * OOM narzędzia budowania WEWNĄTRZ kontenera guarda: kontener kończy się
 * normalnie (guard zwraca exit 1), ale padł kompilator/linker Go albo
 * instalacja zależności, nie kod próby. Taki "czerwony" guard nie jest
 * ani dowodem na pinie, ani porażką modelu — to awaria środowiska.
 * Celowo wąsko: zabity proces TESTU może być winą próby (np. nieograniczona
 * rekursja), więc go tu nie łapiemy.
 */
const TOOLCHAIN_OOM = [
  /\/(compile|link|asm|cgo|vet)(\.exe)?: signal: killed/,
  /\bKilled\b[^\n]*\b(npm|yarn|pnpm)\b[^\n]*\b(ci|install)\b/,
  /\b(npm|yarn|pnpm)\b[^\n]*\b(ci|install)\b[^\n]*\b(exit|code) 137\b/,
];

/** Błędy wykonania guardów obejmują awarie instalacji i OOM narzędzi. */
export function guardExecutionError(outcomes: Record<string, { checks?: Array<{ name: string; exit: number; log_tail?: string }> } | undefined>): string | null {
  for (const [ref, outcome] of Object.entries(outcomes)) {
    for (const check of outcome?.checks ?? []) {
      if (check.exit === 0) continue;
      const diagnostic = (check.log_tail ?? "").split("\n").find(l =>
        /^(?:instalacja nie przeszła:|\[bench\] (?:SETUP_FAILED|TIMEOUT)|(?:bash|sh|\/bin\/(?:ba)?sh): .*: (?:command )?not found$|ERR_PNPM_FETCH_|npm error code (?:EAI_AGAIN|ENETUNREACH|ECONNRESET|ETIMEDOUT))/.test(l.trim()));
      if (diagnostic || [-1, 126, 127, 137].includes(check.exit))
        return `${ref} › ${check.name}: nie udało się wykonać guarda (exit ${check.exit}) — ${diagnostic ?? (check.log_tail ?? "").slice(-400)}`;
      const line = (check.log_tail ?? "").split("\n").find((l) => TOOLCHAIN_OOM.some((re) => re.test(l)));
      if (line) {
        return (
          `${ref} › ${check.name}: narzędzie budowania zabite w kontenerze (prawdopodobnie OOM) — awaria środowiska, nie wynik: ` +
          `${line.trim().slice(0, 200)}; daj silnikowi więcej pamięci (\`bench doctor\`) albo zmniejsz równoległość i powtórz`
        );
      }
    }
  }
  return null;
}

/**
 * Komunikat o nieudanym kontenerze oceny. status null = proces silnika
 * zabity sygnałem albo niewystartowany (spawn error, timeout) — wtedy
 * "kodem null:" z pustym ogonem nic nie mówi; nazywamy przyczynę i krok.
 */
export function containerFailureMessage(
  result: { status: number | null; signal?: NodeJS.Signals | null; error?: Error; stdout?: string | null; stderr?: string | null },
  memoryMb: number | null = null,
): string {
  const tail = (result.stderr || result.stdout || "").slice(-1000).trim();
  let what: string;
  if (result.status === null) {
    const cause = result.error ? result.error.message : result.signal ? `sygnał ${result.signal}` : "przyczyna nieznana";
    what =
      `kontener oceny przerwany przed końcem (${cause}) — to awaria maszyny/silnika, nie wynik próby; ` +
      "sprawdź `bench doctor` (silnik, pamięć; przy wielu równoległych ocenach zmniejsz ich liczbę) i powtórz ocenę tej próby";
  } else {
    const signal = signalFromExit(result.status);
    const signalNote = signal
      ? ` (${signal.name}${signal.likely_oom ? ` — prawdopodobnie OOM; limit: ${memoryMb !== null ? `${memoryMb} MiB` : "brak, sufit = pamięć maszyny silnika"}` : ""})`
      : "";
    what = `kontener oceny zakończony kodem ${result.status}${signalNote}`;
  }
  return tail ? `${what}:\n${tail}` : `${what} (brak wyjścia kontenera)`;
}

/** Pamięć maszyny silnika kontenerów w bajtach (docker/podman), null gdy nieznana. */
export function engineMemoryBytes(engine: string): number | null {
  const format = engine === "podman" ? "{{.Host.MemTotal}}" : "{{.MemTotal}}";
  const result = sh(engine, ["info", "--format", format], { timeout: 15_000 });
  const bytes = Number(result.stdout?.trim());
  return result.status === 0 && Number.isFinite(bytes) && bytes > 0 ? bytes : null;
}

/** Short SHA-256 of a list of files (names + contents). */
function filesHash(files: string[]): string {
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(basename(file));
    hash.update("\0");
    hash.update(readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

const dockerDir = (root: string): string => join(root, ".bench-kit", "docker");

/** Files that belong to CLI images, not to the base image. */
const isCliInput = (name: string): boolean => /\.version$|\.pin\.json$|^cli.*\.Dockerfile$/.test(name);

/**
 * Kit base image: OS, Node, Git, trial and evaluation scripts. No agent
 * CLI. The tag is a hash of its own inputs, so a CLI pin never changes it.
 */
function kitImageTag(root: string): string {
  const dir = dockerDir(root);
  const walk = (d: string): string[] =>
    readdirSync(d).sort().flatMap((name) => {
      const full = join(d, name);
      return statSync(full).isDirectory() ? walk(full) : isCliInput(name) ? [] : [full];
    });
  return `bench-base:${filesHash(walk(dir))}`;
}

/**
 * Środowisko instancji — opcjonalny katalog `environment/` w korzeniu
 * (strefa firmy) z Dockerfile'em obrazu pochodnego: toolchainy stacku
 * firmy (Go, Python, JDK, przeglądarki…), których nie ma w obrazie kitu.
 * Dockerfile zaczyna się od `ARG BENCH_BASE` + `FROM ${BENCH_BASE}`;
 * runner podaje tam obraz kitu. Brak katalogu = zachowanie jak dotąd.
 */
export const ENVIRONMENT_DIR = "environment";

/** Ścieżka Dockerfile'a środowiska instancji albo null, gdy go nie ma. */
export function environmentDockerfile(root: string): string | null {
  const file = join(root, ENVIRONMENT_DIR, "Dockerfile");
  return existsSync(file) ? file : null;
}

/** Krótki SHA-256 katalogu environment/ (ścieżki + treści) — część tagu obrazu. */
function environmentHash(root: string): string {
  const dir = join(root, ENVIRONMENT_DIR);
  const hash = createHash("sha256");
  const walk = (d: string): string[] =>
    readdirSync(d)
      .sort()
      .flatMap((name) => {
        const full = join(d, name);
        return statSync(full).isDirectory() ? walk(full) : [full];
      });
  for (const file of walk(dir)) {
    hash.update(file.slice(dir.length + 1));
    hash.update("\0");
    hash.update(readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

/**
 * Tag of the image that tasks and guards build on. Without
 * `environment/` it is the kit base image. With it: a derived image whose
 * tag also carries the hash of environment/. No agent CLI is in either,
 * so a CLI version bump leaves this image, and guard results, untouched.
 */
export function baseImageTag(root: string): string {
  const kit = kitImageTag(root);
  if (!environmentDockerfile(root)) return kit;
  return `bench-env:${environmentHash(root)}-${kit.slice("bench-base:".length)}`;
}

/** Builds (or refreshes from cache) the kit base image and returns its tag. */
export function ensureKitImage(engine: string, root: string): string {
  const kit = kitImageTag(root);
  must(engine, ["build", "-q", "-t", kit, dockerDir(root)], "budowa obrazu bazowego", { timeout: 900_000 });
  return kit;
}

export function ensureBaseImage(engine: string, root: string): string {
  const kit = ensureKitImage(engine, root);
  const dockerfile = environmentDockerfile(root);
  if (!dockerfile) return kit;
  if (!/^\s*FROM\s+\$\{?BENCH_BASE\}?(\s|$)/m.test(readFileSync(dockerfile, "utf8"))) {
    throw new Error(
      `${ENVIRONMENT_DIR}/Dockerfile musi startować od obrazu kitu: \`ARG BENCH_BASE\` + \`FROM \${BENCH_BASE}\` — skrypty prób i ocena żyją w tym obrazie`,
    );
  }
  const image = baseImageTag(root);
  must(
    engine,
    ["build", "-q", "--build-arg", `BENCH_BASE=${kit}`, "-t", image, join(root, ENVIRONMENT_DIR)],
    `budowa środowiska instancji (${ENVIRONMENT_DIR}/Dockerfile)`,
    { timeout: 1_800_000 },
  );
  return image;
}

/**
 * Agent CLI images. Each CLI lives in one directory, /opt/bench/cli/<name>,
 * in its own image built on the kit base (bench-cli-<name>). Login and the
 * subscription judge run on that image directly. An attempt image is a
 * task image plus that one directory, so task dependencies install once
 * per task, and bumping one CLI pin rebuilds only that CLI.
 */
export const CLI_ROOT = "/opt/bench/cli";

const NPM_CLIS: Record<Exclude<HarnessName, "antigravity">, { pkg: string; bin: string }> = {
  opencode: { pkg: "opencode-ai", bin: "opencode" },
  "claude-code": { pkg: "@anthropic-ai/claude-code", bin: "claude" },
  codex: { pkg: "@openai/codex", bin: "codex" },
};

const cliDockerfile = (root: string, harness: HarnessName): string =>
  join(dockerDir(root), harness === "antigravity" ? "cli-antigravity.Dockerfile" : "cli.Dockerfile");

/** Tag from the CLI's own inputs: its pin, its Dockerfile and the base image. */
export function cliImageTag(root: string, harness: HarnessName): string {
  const inputs = createHash("sha256")
    .update(kitImageTag(root))
    .update(readFileSync(cliDockerfile(root, harness)))
    .update(harness === "antigravity" ? JSON.stringify(antigravityPin(root)) : "")
    .digest("hex")
    .slice(0, 12);
  return `bench-cli-${harness}:${harnessVersion(root, harness)}-${inputs}`;
}

const imagePresent = (engine: string, image: string): boolean => sh(engine, ["image", "inspect", image], { timeout: 30_000 }).status === 0;

/**
 * Builds the image of one agent CLI, unless it already exists (the tag
 * covers every input). Only the CLI a run needs is built: a failed
 * download of one CLI blocks only the runs that use it.
 */
export function ensureCliImage(engine: string, root: string, harness: HarnessName): string {
  const image = cliImageTag(root, harness);
  if (imagePresent(engine, image)) return image;
  const base = ensureKitImage(engine, root);
  const version = harnessVersion(root, harness);
  const common = ["build", "-q", "--build-arg", `BENCH_BASE=${base}`, "--build-arg", `CLI_VERSION=${version}`, "-t", image, "-f"];
  if (harness !== "antigravity") {
    const { pkg, bin } = NPM_CLIS[harness];
    must(
      engine,
      [...common, cliDockerfile(root, harness), "--build-arg", `CLI_NAME=${harness}`, "--build-arg", `CLI_PACKAGE=${pkg}`,
        "--build-arg", `CLI_BIN=${bin}`, dockerDir(root)],
      `budowa obrazu CLI ${harness}`,
      { timeout: 900_000 },
    );
    return image;
  }
  // The host downloads and verifies the archive; the image only copies it in.
  const arch = must(engine, ["image", "inspect", "--format", "{{.Architecture}}", base], "CLI architecture").trim();
  const context = mkdtempSync(join(tmpdir(), "bench-cli-antigravity-"));
  try {
    downloadAntigravity(antigravityPin(root), arch, join(context, "cli.tar.gz"));
    must(engine, [...common, cliDockerfile(root, harness), context], "budowa obrazu CLI antigravity", { timeout: 900_000 });
  } finally {
    removeTree(context);
  }
  return image;
}

/** Tag of the attempt image: one task plus one CLI. */
export function attemptImageTag(taskImage: string, harness: HarnessName): string {
  const task = taskImage.replace(/^bench-task-/, "").replace(/:latest$/, "");
  return `bench-attempt-${task}-${harness}:latest`;
}

/**
 * Attempt image = task image + one CLI directory copied in. One COPY
 * layer: the task's dependencies are not installed again per CLI.
 */
export function ensureAttemptImage(engine: string, taskImage: string, cliImage: string, harness: HarnessName): string {
  const image = attemptImageTag(taskImage, harness);
  const context = mkdtempSync(join(tmpdir(), "bench-attempt-image-"));
  try {
    writeFileSync(
      join(context, "Dockerfile"),
      [`FROM ${taskImage}`, `COPY --from=${cliImage} ${CLI_ROOT}/${harness} ${CLI_ROOT}/${harness}`, `ENV PATH="${CLI_ROOT}/${harness}/shim:\${PATH}"`, ""].join("\n"),
    );
    must(engine, ["build", "-q", "-t", image, context], `budowa obrazu próby ${image}`, { timeout: 900_000 });
  } finally {
    removeTree(context);
  }
  return image;
}

/** Image ID (not the tag) or undefined when the image does not exist. */
export function imageId(engine: string, image: string): string | undefined {
  return sh(engine, ["image", "inspect", "--format", "{{.Id}}", image], { timeout: 30_000 }).stdout?.trim() || undefined;
}
