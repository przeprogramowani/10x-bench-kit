/**
 * Wspólna obsługa kontenerów — silnik (docker/podman) i obraz bazowy.
 * Używane przez run / evaluate / assert / validate --assert.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { HARNESSES, harnessVersion, type HarnessName } from "./harness.ts";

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

/** Tag obrazu kitu (harnessy w pinowanych wersjach), bez środowiska instancji. */
function kitImageTag(root: string): string {
  const versions = Object.fromEntries(HARNESSES.map((h) => [h, harnessVersion(root, h)])) as Record<HarnessName, string>;
  return `bench-base:oc${versions.opencode}-cc${versions["claude-code"]}-cx${versions.codex}-ag${versions.antigravity}`;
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
 * Tag obrazu bazowego prób i oceny. Bez `environment/` to obraz kitu
 * (wersje harnessów w tagu, więc bump pinu jednego CLI daje nowy obraz,
 * a nie cichą podmianę narzędzia pod istniejącymi próbami). Ze
 * środowiskiem: obraz pochodny, którego tag niesie też hash katalogu
 * environment/ — zmiana toolchainu to nowy obraz, nie cicha podmiana.
 */
export function baseImageTag(root: string): string {
  const kit = kitImageTag(root);
  if (!environmentDockerfile(root)) return kit;
  return `bench-env:${environmentHash(root)}-${kit.slice("bench-base:".length)}`;
}

/**
 * Buduje (lub odświeża z cache) obraz bazowy: obraz kitu ze wszystkimi
 * harnessami (OpenCode, Claude Code, Codex CLI) w pinowanych wersjach,
 * a gdy instancja ma `environment/Dockerfile` — na nim obraz pochodny
 * ze środowiskiem firmy. Zwraca tag obrazu, od którego startują obrazy zadań.
 */
export function ensureKitImage(engine: string, root: string): string {
  const versions = Object.fromEntries(HARNESSES.map((h) => [h, harnessVersion(root, h)])) as Record<HarnessName, string>;
  const kit = kitImageTag(root);
  must(
    engine,
    [
      "build",
      "-q",
      "--build-arg",
      `OPENCODE_VERSION=${versions.opencode}`,
      "--build-arg",
      `CLAUDE_CODE_VERSION=${versions["claude-code"]}`,
      "--build-arg",
      `CODEX_VERSION=${versions.codex}`,
      "-t",
      kit,
      join(root, ".bench-kit", "docker"),
    ],
    "budowa obrazu bazowego",
    { timeout: 900_000 },
  );
  return kit;
}

export function ensureBaseImage(engine: string, root: string): string {
  const kit = ensureKitImage(engine, root);
  const dockerfile = environmentDockerfile(root);
  if (!dockerfile) return kit;
  if (!/^\s*FROM\s+\$\{?BENCH_BASE\}?(\s|$)/m.test(readFileSync(dockerfile, "utf8"))) {
    throw new Error(
      `${ENVIRONMENT_DIR}/Dockerfile musi startować od obrazu kitu: \`ARG BENCH_BASE\` + \`FROM \${BENCH_BASE}\` — harnessy prób i ocena żyją w tym obrazie`,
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
