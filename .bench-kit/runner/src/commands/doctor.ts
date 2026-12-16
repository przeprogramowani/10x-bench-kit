/**
 * bench doctor — deterministyczna checklista środowiska instancji.
 *
 * To, co dotąd było prozą w preflighcie skilla bench-evaluate (i pracą agenta powtarzaną
 * w każdej firmie), a jest w 100% deterministyczne: silnik kontenerów,
 * wersja node, zależności runnera, klucze API (sama obecność, nigdy
 * wartości), remote repo instancji, klonowalność repo bazowych, workflows.
 *
 * Wyjście: tabela OK/BRAK + jedno zdanie "co zrobić" przy każdym braku.
 * Kod 0 gdy wszystko OK (warningi dopuszczalne), 1 gdy jakikolwiek BRAK.
 *
 * `--json`: jeden obiekt { root, checks, missing, warns } na stdout — tak
 * bootstrap `bench-kit init` pokazuje stan maszyny, zanim ktokolwiek
 * otworzy agenta (sesja agenta dziedziczy env, w którym ją uruchomiono).
 *
 * `--warm`: po checkliście buduje obraz bazowy prób (jednorazowo 1–4 min,
 * potem cache silnika) — bench-status puszcza to w tle, zanim użytkownik
 * skończy wybierać zadania, więc pierwsza budowa zadania na nim nie czeka.
 *
 * Użycie: bench doctor [--offline] [--json] [--warm] [--engine docker|podman] [--root <dir>]
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { findInstanceRoot, loadConfig } from "../lib/instance.ts";
import type { BenchConfig } from "../schemas/config.ts";
import { baseImageTag, colimaProfile, engineMemoryBytes, engineStartHint, ensureBaseImage, environmentDockerfile, sh } from "../lib/containers.ts";
import { gitAuthArgs } from "../lib/git-auth.ts";
import { checkSubscriptions } from "../lib/subscription.ts";
import { antigravityQuotaReports, formatQuotaReport } from "../lib/antigravity-quota.ts";
import { subscriptionJudge, requiredKeysFor, resolveModel } from "../lib/harness.ts";
import { fundsVerdict, openRouterFunds, usesOpenRouter } from "../lib/funds.ts";

interface Options {
  root: string;
  offline: boolean;
  json: boolean;
  warm: boolean;
  engine: string | null;
}

function parseArgs(args: string[]): Options | null {
  const opts: Options = { root: process.cwd(), offline: false, json: false, warm: false, engine: null };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--offline") opts.offline = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--warm") opts.warm = true;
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
  return opts;
}

interface CheckResult {
  name: string;
  status: "OK" | "BRAK" | "WARN";
  detail: string;
  fix?: string;
}

/**
 * Rozwiązywanie nazw Z WNĘTRZA kontenera. Host może mieć sprawny DNS,
 * a maszyna silnika nie (wbudowany resolver colimy/limy potrafi milczeć,
 * np. obok VPN-a z własnym DNS) — wtedy padają budowy obrazów (apt, npm),
 * pobieranie obrazów i każde wywołanie modelu z próby, a objawem jest
 * dopiero nieczytelny błąd budowy. null = obraz próbny nie ma `getent`,
 * nie ma czym sprawdzić.
 */
export function dnsCheck(engine: string, image: string, host = "registry.npmjs.org"): CheckResult | null {
  const probe = sh(engine, ["run", "--rm", image, "getent", "hosts", host], { timeout: 60_000 });
  if (probe.status === 0) return { name: "DNS w kontenerze", status: "OK", detail: `${host} rozwiązuje się z kontenera` };
  // 125–127: silnik nie uruchomił polecenia (brak getent w obrazie) — to nie werdykt o DNS.
  if (probe.status === null || probe.status >= 125) return null;
  const context = process.env.DOCKER_HOST ? undefined : sh("docker", ["context", "show"], { timeout: 5_000 }).stdout;
  const profile = engine === "docker" ? colimaProfile(process.env.DOCKER_HOST, context) : null;
  return {
    name: "DNS w kontenerze",
    status: "BRAK",
    detail: `kontener nie rozwiązuje nazwy ${host} — budowa obrazów i wywołania modeli z prób padną`,
    fix: profile
      ? `colima: wbudowany resolver maszyny nie odpowiada — ustaw w ~/.colima/${profile}/colima.yaml \`docker: { dns: [1.1.1.1, 8.8.8.8] }\` (kontenery i budowy pytają publiczny DNS wprost) i zrestartuj (\`colima restart${profile === "default" ? "" : ` --profile ${profile}`}\`) — obrazy i loginy zostają`
      : `sprawdź DNS maszyny silnika: \`${engine} run --rm ${image} getent hosts ${host}\` (Docker Desktop: Settings → Docker Engine → "dns"; podman machine: /etc/resolv.conf maszyny)`,
  };
}

export async function doctorCommand(args: string[]): Promise<number> {
  const opts = parseArgs(args);
  if (!opts) {
    console.error("usage: bench doctor [--offline] [--json] [--warm] [--engine docker|podman] [--root <dir>]");
    return 2;
  }
  const root = findInstanceRoot(opts.root);
  if (!root) {
    console.error(`error: nie znaleziono bench.config.yaml od ${opts.root} w górę — to nie jest instancja benchmarku`);
    return 1;
  }

  const checks: CheckResult[] = [];

  // --- silnik kontenerów ---
  const engines = opts.engine ? [opts.engine] : ["docker", "podman"];
  const alive = engines.find((engine) => sh(engine, ["info"], { timeout: 15_000 }).status === 0);
  checks.push(
    alive
      ? { name: "silnik kontenerów", status: "OK", detail: alive }
      : {
          name: "silnik kontenerów",
          status: "BRAK",
          detail: `${engines.join("/")} nie odpowiada`,
          fix: `uruchom ${engineStartHint()} (próby i ocena biegną w kontenerach)`,
        },
  );

  // `info` odpowiada też wtedy, gdy kontener nie wystartuje (np. po OOM padł
  // menedżer systemd użytkownika: crun "sd-bus call: Access denied") — próbny
  // start na obrazie, który już jest lokalnie; bez obrazów nie ma czego sprawdzić.
  if (alive) {
    const probeImage =
      sh(alive, ["image", "inspect", baseImageTag(root)], { timeout: 30_000 }).status === 0
        ? baseImageTag(root)
        : (sh(alive, ["images", "-q"], { timeout: 30_000 }).stdout ?? "").split("\n").find(Boolean);
    if (probeImage) {
      const run = sh(alive, ["run", "--rm", "--network", "none", probeImage, "true"], { timeout: 120_000 });
      if (run.status !== 0) {
        const out = `${run.stderr ?? ""}${run.stdout ?? ""}`;
        const line = out.split("\n").find((l) => /error|denied|failed/i.test(l))?.trim() ?? `exit ${run.status}`;
        checks.push({
          name: "start kontenera",
          status: "BRAK",
          detail: line.slice(0, 200),
          fix: /sd-bus|systemd|Access denied/i.test(out)
            ? "menedżer systemd użytkownika nie działa (częste po OOM): `sudo systemctl restart user@$(id -u)`; doraźnie w tym shellu: plik containers.conf z `[engine]\\ncgroup_manager = \"cgroupfs\"` wskazany przez CONTAINERS_CONF_OVERRIDE"
            : `sprawdź silnik: \`${alive} run --rm ${probeImage} true\``,
        });
      } else {
        checks.push({ name: "start kontenera", status: "OK", detail: `próbny kontener (${probeImage.slice(0, 40)})` });
        checks.push(tmpMountCheck(alive, probeImage, tmpdir()));
        if (!opts.offline) {
          const dns = dnsCheck(alive, probeImage);
          if (dns) checks.push(dns);
        }
      }
    }
  }

  // --- node ---
  checks.push(nodeCheck());

  // --- końce linii (Windows: core.autocrlf=true → `bash\r` w kontenerze) ---
  checks.push(lineEndingsCheck(root));

  // --- zależności runnera ---
  const runnerModules = join(root, ".bench-kit", "runner", "node_modules");
  checks.push(
    existsSync(runnerModules)
      ? { name: "zależności runnera", status: "OK", detail: ".bench-kit/runner/node_modules" }
      : {
          name: "zależności runnera",
          status: "BRAK",
          detail: "node_modules nie istnieje",
          fix: "npm ci --prefix .bench-kit/runner (po init i po każdym `bench-kit update`)",
        },
  );

  // --- config + klucze API (sama obecność, nigdy wartości) ---
  let config: BenchConfig | null = null;
  try {
    config = loadConfig(root);
    checks.push({ name: "bench.config.yaml", status: "OK", detail: "parsuje się schematem" });
  } catch {
    checks.push({
      name: "bench.config.yaml",
      status: "BRAK",
      detail: "nie parsuje się schematem",
      fix: "uruchom `bench validate` i popraw zgłoszone pola",
    });
  }

  // --- pamięć maszyny silnika kontenerów (OOM.md, warstwa 1) ---
  // Za mały pułap = próby zabijane SIGKILL-em w trakcie weryfikacji pracy
  // przez agenta — kara spada dokładnie na modele, które pracują porządnie.
  if (alive) {
    const memBytes = engineMemoryBytes(alive);
    const MIN_GIB = 4;
    if (memBytes === null) {
      checks.push({ name: "pamięć maszyny silnika", status: "WARN", detail: "nie udało się odczytać", fix: "sprawdź `docker info` / `podman info` ręcznie" });
    } else {
      const gib = memBytes / 1024 ** 3;
      const configuredMb = config?.resources.memory_mb ?? null;
      if (configuredMb !== null && memBytes < configuredMb * 1024 ** 2) {
        checks.push({
          name: "pamięć maszyny silnika",
          status: "BRAK",
          detail: `${gib.toFixed(1)} GiB < resources.memory_mb (${configuredMb} MiB) z bench.config.yaml`,
          fix: `podnieś pamięć maszyny silnika (${memoryRaiseHint(alive, configuredMb)}) albo obniż limit w configu`,
        });
      } else if (gib < MIN_GIB) {
        checks.push({
          name: "pamięć maszyny silnika",
          status: "WARN",
          detail: `${gib.toFixed(1)} GiB — poniżej ${MIN_GIB} GiB instalacja zależności dużego projektu ginie od OOM (agent exit 137)`,
          fix: "podnieś pamięć maszyny silnika do pułapu najcięższej operacji stacku z zapasem (duże monorepo JS/TS: ~8 GiB)",
        });
      } else {
        const limitNote = configuredMb !== null ? `, limit prób/oceny: ${configuredMb} MiB (resources.memory_mb)` : ", bez jawnego limitu prób (rozważ resources.memory_mb — stempel ery i atrybucja OOM)";
        checks.push({ name: "pamięć maszyny silnika", status: "OK", detail: `${gib.toFixed(1)} GiB${limitNote}` });
      }
      const fit = memoryFitCheck({
        engineBytes: memBytes,
        parallel: config?.defaults.parallel ?? null,
        memoryMb: configuredMb,
        hasResults: hasResults(root),
      });
      if (fit) checks.push(fit);
    }
  }

  // --- wolne miejsce: attempts/ (workspace każdej zachowanej próby) i TMPDIR
  // (stan startowy assert/validate, kontekst budowy obrazu zadania) ---
  const MIN_FREE_GB = 10;
  for (const [label, target] of [
    ["attempts/", join(root, "attempts")],
    ["TMPDIR", tmpdir()],
  ] as const) {
    let probe = target;
    while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
    try {
      const fs = statfsSync(probe);
      const freeGb = (fs.bavail * fs.bsize) / 1e9;
      // tmpfs: df pokazuje wolne miejsce, a zapis potrafi dostać EDQUOT
      // (limit per użytkownik) dużo wcześniej — i trzyma dane w RAM-ie.
      const tmpfsNote = fs.type === 0x01021994 ? "; tmpfs — dane zajmują RAM, a limit per użytkownik może odciąć zapis wcześniej niż pokazuje df" : "";
      const perTrial = label === "attempts/" ? workspacePerTrialMb(target) : null;
      const capacity = perTrial ? `; zachowany workspace ≈${perTrial} MB/próbę → miejsce na ~${Math.floor((freeGb * 1000) / perTrial)} prób` : "";
      const detail = `${freeGb.toFixed(1)} GB wolne (${target})${capacity}${tmpfsNote}`;
      checks.push(
        freeGb >= MIN_FREE_GB
          ? { name: `dysk ${label}`, status: "OK", detail }
          : {
              name: `dysk ${label}`,
              status: "WARN",
              detail: `${detail} — poniżej ${MIN_FREE_GB} GB`,
              fix:
                label === "TMPDIR"
                  ? "workspace stanu startowego (assert/validate, z task.prepare) to setki MB na wywołanie — wskaż większy dysk: `export TMPDIR=<katalog>`"
                  : "workspace każdej zachowanej próby to setki MB — zwolnij miejsce albo trzymaj instancję na większym dysku (próby są nienaruszalne, nie kasuj ich)",
            },
      );
    } catch (err) {
      checks.push({ name: `dysk ${label}`, status: "WARN", detail: `nie udało się odczytać (${err instanceof Error ? err.message : String(err)})` });
    }
  }

  // --- pozostałości przerwanych procesów (OOM, kill): katalogi bench-* w TMPDIR
  // i /tmp starsze niż 12 h — finally ich nie sprzątnęło ---
  const leftovers = staleBenchTempDirs([tmpdir(), "/tmp"]);
  if (leftovers.length > 0) {
    checks.push({
      name: "pozostałości tymczasowe",
      status: "WARN",
      detail: `${leftovers.length} katalog(ów) bench-* starszych niż 12 h (przerwane procesy): ${leftovers.slice(0, 3).join(", ")}${leftovers.length > 3 ? ", …" : ""}`,
      fix: `usuń, gdy nic nie biegnie: rm -rf ${[...new Set(leftovers.map((d) => `${dirname(d)}/bench-*`))].join(" ")} (pliki z kontenera: podman unshare rm -rf …)`,
    });
  }

  const presentKeys = Object.keys(process.env).filter((name) => /_API_KEY$/.test(name));
  if (config) {
    // Alternatywy (np. OPENAI_API_KEY | CODEX_API_KEY): wystarczy którakolwiek.
    const needed = new Map<string, string[]>();
    for (const id of [config.judge.model, ...config.defaults.models]) {
      const spec = id === config.judge.model && config.judge.mode === "subscription"
        ? subscriptionJudge(id) : resolveModel(id, config);
      if (spec.identity.auth === "subscription") {
        try {
          if (!alive) throw new Error("No container engine");
          checkSubscriptions(alive, [spec]);
          // Antigravity reports its remaining quota without a conversation (`agy usage`); informational, never BRAK.
          const quota = spec.harness === "antigravity"
            ? opts.offline ? "Quota unverified (--offline)." : `Quota: ${formatQuotaReport(antigravityQuotaReports(alive, root, [spec])[0]!).replace(/^[^:]*: /, "")}.`
            : "Quota unverified.";
          checks.push({ name: id, status: "OK", detail: `Subscription volume present. Login validity unverified. ${quota}` });
        } catch (error) {
          checks.push({ name: id, status: "BRAK", detail: String(error), fix: `bench login ${spec.harness}` });
        }
        continue;
      }
      const keys = requiredKeysFor(spec.identity.model);
      if (keys) needed.set(keys.join(" | "), keys);
    }
    for (const [label, keys] of [...needed].sort(([a], [b]) => a.localeCompare(b))) {
      checks.push(
        keys.some((k) => !!process.env[k])
          ? { name: `klucz ${label}`, status: "OK", detail: "obecny w env" }
          : {
              name: `klucz ${label}`,
              status: "BRAK",
              detail: "brak w env",
              fix: `wyeksportuj ${keys[0]} w env maszyny operatora (benchmark pracuje lokalnie — sekrety repo są potrzebne tylko workflowom publikacji)`,
            },
      );
    }
    // Środki OpenRouter: limit klucza i kredyty konta (wyczerpany limit = HTTP 402 w połowie biegu).
    const routed = [config.judge.model, ...config.defaults.models.map(id => resolveModel(id, config).identity.model)];
    if (!opts.offline && usesOpenRouter(routed) && process.env.OPENROUTER_API_KEY) {
      const funds = await openRouterFunds(process.env.OPENROUTER_API_KEY);
      const verdict = fundsVerdict(funds);
      checks.push({
        name: "środki OpenRouter",
        status: verdict.level === "refuse" ? "BRAK" : "OK",
        detail: verdict.message,
      });
    }
  } else if (presentKeys.length === 0) {
    checks.push({
      name: "klucze API",
      status: "BRAK",
      detail: "żaden *_API_KEY w env",
      fix: "wyeksportuj klucze modeli i sędziego (np. OPENROUTER_API_KEY)",
    });
  }

  // --- remote repo instancji (publikacja: readiness CI + leaderboard) ---
  // Benchmark pracuje LOKALNIE — remote nie blokuje prób ani oceny;
  // potrzebny do współdzielenia wyników (results/ w repo) i publikacji.
  const remote = spawnSync("git", ["-C", root, "remote", "get-url", "origin"], { encoding: "utf8", timeout: 10_000 });
  checks.push(
    remote.status === 0
      ? { name: "remote instancji", status: "OK", detail: remote.stdout.trim() }
      : {
          name: "remote instancji",
          status: "WARN",
          detail: "brak origin",
          fix: "utwórz repo instancji i `git remote add origin …` (lokalne próby działają bez tego; remote = współdzielenie results/ i publikacja leaderboardu)",
        },
  );

  // --- workflows (GHA = readiness + publikacja, NIE wykonanie prób) ---
  for (const workflow of ["readiness.yaml", "leaderboard.yaml"]) {
    const path = join(root, ".github", "workflows", workflow);
    checks.push(
      existsSync(path)
        ? { name: `workflow ${workflow}`, status: "OK", detail: `.github/workflows/${workflow}` }
        : {
            name: `workflow ${workflow}`,
            status: "WARN",
            detail: "nie istnieje",
            fix: "skopiuj z .bench-kit/workflows/ (init/update robi to automatycznie)",
          },
    );
  }

  // --- klonowalność repo bazowych ---
  if (opts.offline) {
    if (!opts.json) console.log("info:  --offline — pomijam klonowalność repo bazowych");
  } else if (config) {
    for (const repo of config.base_repos) {
      const result = spawnSync("git", [...gitAuthArgs(), "ls-remote", "--heads", repo.url], {
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      });
      checks.push(
        result.status === 0
          ? { name: `base_repos/${repo.name}`, status: "OK", detail: repo.url }
          : {
              name: `base_repos/${repo.name}`,
              status: "BRAK",
              detail: `nieosiągalne (${repo.url})`,
              fix: "sprawdź URL (https); dla repo prywatnych ustaw BASE_REPO_TOKEN (fine-grained PAT, contents:read) — sekret w repo instancji, lokalnie eksport w env albo własne poświadczenia gita",
            },
      );
    }
  }

  // --- obraz bazowy (opcjonalnie, długie) ---
  if (!opts.warm && alive) {
    const image = baseImageTag(root);
    checks.push(
      sh(alive, ["image", "inspect", image], { timeout: 30_000 }).status === 0
        ? { name: "obraz bazowy", status: "OK", detail: environmentDockerfile(root) ? `${image} (+ environment/)` : image }
        : {
            name: "obraz bazowy",
            status: "WARN",
            detail: "jeszcze nie zbudowany",
            fix: "`bench doctor --warm` buduje go teraz (1–4 min, jednorazowo); inaczej zbuduje się przy pierwszej budowie zadania",
          },
    );
  }
  if (opts.warm) {
    if (!alive) {
      checks.push({ name: "obraz bazowy", status: "BRAK", detail: "brak silnika kontenerów", fix: "uruchom silnik i powtórz `bench doctor --warm`" });
    } else {
      const started = Date.now();
      try {
        const image = ensureBaseImage(alive, root);
        checks.push({ name: "obraz bazowy", status: "OK", detail: `${image} (${Math.round((Date.now() - started) / 1000)} s)` });
      } catch (err) {
        checks.push({
          name: "obraz bazowy",
          status: "BRAK",
          detail: (err instanceof Error ? err.message : String(err)).split("\n")[0] ?? "budowa nie powiodła się",
          fix: environmentDockerfile(root)
            ? "sprawdź environment/Dockerfile, sieć i miejsce na dysku silnika; pełny log: `<engine> build --build-arg BENCH_BASE=<obraz kitu> environment`"
            : "sprawdź sieć i miejsce na dysku silnika; pełny log: `<engine> build .bench-kit/docker`",
        });
      }
    }
  }

  const missing = checks.filter((c) => c.status === "BRAK").length;
  const warns = checks.filter((c) => c.status === "WARN").length;
  if (opts.json) {
    console.log(JSON.stringify({ root, checks, missing, warns }));
    return missing > 0 ? 1 : 0;
  }

  // --- tabela ---
  const nameWidth = Math.max(...checks.map((c) => c.name.length));
  console.log(`bench doctor: ${root}\n`);
  for (const check of checks) {
    console.log(`${check.status.padEnd(4)}  ${check.name.padEnd(nameWidth)}  ${check.detail}`);
    if (check.fix) console.log(`${"".padEnd(6 + nameWidth)}  → ${check.fix}`);
  }
  console.log(`\nbench doctor: ${missing} BRAK, ${warns} WARN — ${missing === 0 ? "środowisko gotowe" : "uzupełnij braki powyżej"}`);
  return missing > 0 ? 1 : 0;
}

/** Minimalna wersja Node na maszynie operatora — engines runnera, ta sama linia co obraz prób. */
export const MIN_NODE_MAJOR = 26;

export function nodeCheck(version: string = process.versions.node): CheckResult {
  return Number(version.split(".")[0]) >= MIN_NODE_MAJOR
    ? { name: "node", status: "OK", detail: `v${version}` }
    : {
        name: "node",
        status: "BRAK",
        detail: `v${version}`,
        fix: `zainstaluj node >= ${MIN_NODE_MAJOR} (engines runnera; ta sama wersja co w obrazie prób)`,
      };
}

export interface LineEndingsState {
  /** Treść .bench-kit/docker/trial.sh albo null, gdy pliku nie ma. */
  trialSh: string | null;
  /** Wynik `git config core.autocrlf` w instancji ("" gdy nieustawione). */
  autocrlf: string;
  /** Czy .gitattributes instancji wymusza LF (`eol=lf`). */
  gitattributesLf: boolean;
}

function readLineEndingsState(root: string): LineEndingsState {
  const trialPath = join(root, ".bench-kit", "docker", "trial.sh");
  const attrsPath = join(root, ".gitattributes");
  const autocrlf = spawnSync("git", ["-C", root, "config", "core.autocrlf"], { encoding: "utf8", timeout: 10_000 });
  return {
    trialSh: existsSync(trialPath) ? readFileSync(trialPath, "utf8") : null,
    autocrlf: autocrlf.status === 0 ? autocrlf.stdout.trim().toLowerCase() : "",
    gitattributesLf: existsSync(attrsPath) && /\beol=lf\b/.test(readFileSync(attrsPath, "utf8")),
  };
}

/**
 * Skrypty kontenera muszą mieć LF. Git for Windows ma domyślnie
 * `core.autocrlf=true`: bez `.gitattributes` z `eol=lf` checkout instancji
 * zapisuje trial.sh z CRLF, obraz bazowy dostaje go w tej postaci, a każda
 * próba kończy się po kilku sekundach `/usr/bin/env: 'bash\r'` jako awaria
 * infrastruktury.
 */
export function lineEndingsCheck(root: string, state: LineEndingsState = readLineEndingsState(root)): CheckResult {
  const name = "końce linii (LF)";
  if (state.trialSh !== null && state.trialSh.includes("\r\n")) {
    return {
      name,
      status: "BRAK",
      detail: `.bench-kit/docker/trial.sh ma CRLF (core.autocrlf=${state.autocrlf || "nieustawione"}) — każda próba padnie na \`bash\\r\``,
      fix:
        "dodaj .gitattributes z `* text=auto eol=lf` (jest w template'cie, `10x bench-kit update`), " +
        "przepisz pliki: `git checkout -- .bench-kit evaluation-pool`, potem usuń obrazy `bench-base*`, `bench-cli-*`, `bench-task-*` i `bench-attempt-*` (zbudowane z CRLF)",
    };
  }
  if (state.autocrlf === "true" && !state.gitattributesLf) {
    return {
      name,
      status: "WARN",
      detail: "core.autocrlf=true, a .gitattributes instancji nie wymusza LF — następny checkout może zapisać skrypty kontenera z CRLF",
      fix: "dodaj .gitattributes z `* text=auto eol=lf` (`10x bench-kit update` przynosi go z template'u)",
    };
  }
  return { name, status: "OK", detail: state.gitattributesLf ? ".gitattributes wymusza LF" : "skrypty kontenera z LF" };
}

/**
 * Czy silnik widzi katalog tymczasowy runnera. Ocena montuje do kontenera
 * katalogi z TMPDIR (stan startowy, wyjście asercji); silnik z maszyną
 * wirtualną (colima, podman machine), który tego katalogu nie udostępnia,
 * montuje w jego miejsce pusty — `info` i zwykły start kontenera są zielone,
 * a każda ocena pada na `ENOENT … /bench/out/eval-plan.json`. Próbny
 * kontener montuje więc katalog z TMPDIR i szuka w nim pliku.
 */
export function tmpMountCheck(engine: string, image: string, tmp: string, run: typeof sh = sh): CheckResult {
  const name = "TMPDIR w kontenerze";
  let dir: string;
  try {
    mkdirSync(tmp, { recursive: true });
    dir = mkdtempSync(join(tmp, "bench-doctor-"));
    writeFileSync(join(dir, "probe"), "ok\n");
  } catch (err) {
    return { name, status: "WARN", detail: `nie udało się utworzyć katalogu próbnego w ${tmp} (${err instanceof Error ? err.message : String(err)})` };
  }
  try {
    const probe = run(engine, ["run", "--rm", "--network", "none", "-v", `${dir}:/bench/probe:ro`, image, "test", "-f", "/bench/probe/probe"], { timeout: 120_000 });
    if (probe.status === 0) return { name, status: "OK", detail: `silnik widzi ${tmp}` };
    return {
      name,
      status: "BRAK",
      detail: `silnik nie widzi ${tmp} — katalog zamontowany stamtąd do kontenera jest pusty; każda ocena padnie na ENOENT /bench/out/eval-plan.json`,
      fix:
        "wskaż katalog tymczasowy, który silnik udostępnia kontenerom: `export TMPDIR=<instancja>/.bench-tmp` " +
        "(colima i podman machine montują domyślnie tylko katalog domowy) albo dodaj ten katalog do montowań silnika",
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Katalogi tymczasowe runnera (mkdtemp bench-*) starsze niż maxAgeH — pozostałości procesów zabitych przed finally. */
export function staleBenchTempDirs(dirs: string[], maxAgeH = 12, now = Date.now()): string[] {
  const found = new Set<string>();
  for (const dir of new Set(dirs)) {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!/^bench-(reference|assert-out|prepare|validate)-/.test(name)) continue;
      try {
        if (now - statSync(join(dir, name)).mtimeMs > maxAgeH * 3_600_000) found.add(join(dir, name));
      } catch {
        // zniknął w międzyczasie
      }
    }
  }
  return [...found].sort();
}

/** Rozmiar (MB) najnowszego zachowanego workspace/ w attempts/ — miara "ile prób się zmieści"; null bez prób. */
function workspacePerTrialMb(attemptsDir: string): number | null {
  if (!existsSync(attemptsDir)) return null;
  const found = spawnSync("sh", ["-c", 'ls -td "$1"/*/*/trial-*/workspace 2>/dev/null | head -1 | xargs -r du -sm | cut -f1', "sh", attemptsDir], {
    encoding: "utf8",
    timeout: 30_000,
  });
  const mb = Number(found.stdout?.trim());
  return Number.isFinite(mb) && mb > 0 ? mb : null;
}

/** Czy instancja ma już jakikolwiek wynik (results/<zadanie>/…/result.json). */
export function hasResults(root: string): boolean {
  const walk = (dir: string, depth: number): boolean => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name === "result.json") return true;
      if (entry.isDirectory() && depth < 4 && walk(join(dir, entry.name), depth + 1)) return true;
    }
    return false;
  };
  return walk(join(root, "results"), 0);
}

/**
 * Preflight dopasowania pamięci: `parallel × resources.memory_mb` wobec
 * pamięci maszyny silnika. Limit per kontener to sufit, nie rezerwacja,
 * ale równoczesne piki się sumują — powyżej pamięci maszyny OOM killer
 * całej VM zabija próby bez flagi OOMKilled kontenera (nieatrybuowalne).
 * Do tego memory_mb jest stemplem ery: podnosić go trzeba przed pierwszymi
 * wynikami, nie po nich. null = brak limitu w configu albo nieznana pamięć.
 */
export function memoryFitCheck(input: { engineBytes: number | null; parallel: number | null; memoryMb: number | null; hasResults: boolean }): CheckResult | null {
  const { engineBytes, memoryMb, hasResults } = input;
  const parallel = input.parallel ?? 1;
  if (engineBytes === null || memoryMb === null) return null;
  const engineMb = Math.floor(engineBytes / 1024 ** 2);
  const totalMb = parallel * memoryMb;
  const era = hasResults
    ? "resources.memory_mb jest stemplem ery, a wyniki już istnieją — jego zmiana zamknie erę i wymusi powtórzenie prób; bezpieczniej zmniejszyć równoległość"
    : "resources.memory_mb jest stemplem ery — jeśli trzeba go podnieść, zrób to teraz, zanim powstaną pierwsze wyniki (później zmiana zamyka erę)";
  if (totalMb > engineMb) {
    const fits = Math.max(1, Math.floor(engineMb / memoryMb));
    return {
      name: "równoległość × limit pamięci",
      status: "WARN",
      detail:
        `defaults.parallel ${parallel} × resources.memory_mb ${memoryMb} MiB = ${totalMb} MiB > pamięć maszyny silnika ${engineMb} MiB — ` +
        "równoczesne piki grożą OOM całej maszyny silnika (SIGKILL bez OOMKilled kontenera, nieatrybuowalny)",
      fix: `zmniejsz defaults.parallel / bench run --parallel do ${fits} albo podnieś pamięć maszyny silnika; ${era}`,
    };
  }
  return {
    name: "równoległość × limit pamięci",
    status: "OK",
    detail: `${parallel} × ${memoryMb} MiB = ${totalMb} MiB ≤ ${engineMb} MiB${hasResults ? "" : `; ${era}`}`,
  };
}

/** Jak podnieść pamięć maszyny silnika — colima ma własną komendę. */
function memoryRaiseHint(engine: string, configuredMb: number): string {
  const context = process.env.DOCKER_HOST ? undefined : sh("docker", ["context", "show"], { timeout: 5_000 }).stdout;
  const profile = engine === "docker" ? colimaProfile(process.env.DOCKER_HOST, context) : null;
  if (profile) {
    const gib = Math.ceil(configuredMb / 1024) + 2;
    const flag = profile === "default" ? "" : ` --profile ${profile}`;
    return `colima: \`colima stop${flag} && colima start${flag} --memory ${gib}\``;
  }
  return "Docker Desktop → Resources / `podman machine set -m …`";
}
