#!/usr/bin/env node
// Release template'u — jedyna wspierana ścieżka wydania (AGENTS.md).
// Robi atomowo wszystkie kroki, których rozjazd już raz kosztował
// force-move tagu (0.19.0: tag i CHANGELOG poszły bez bumpu
// .bench-kit/VERSION, więc `bench-kit update` widział starą wersję —
// CLI porównuje wersje z TEGO pliku, nie z tagów gita).
//
// Użycie:  node .github/scripts/release.mjs <wersja> "<opis do commita>" [--skip-paid-e2e]
// Przykład: node .github/scripts/release.mjs 0.20.0 "bench-create-task: ..."
//
// Kroki: walidacja (semver, wpis w CHANGELOG, brak tagu, master) →
// bramka płatnego e2e → zapis .bench-kit/VERSION → commit
// `chore(release): <wersja> — <opis>` → tag vX.Y.Z → push master + tag.
// Opcjonalny trailer commita przez env RELEASE_TRAILER.
//
// Bramka płatnego e2e: pull requesty i push na master biegną w CI
// offline (job `check`); jedyny sygnał z prawdziwym dostawcą to job
// `e2e` workflow `ci`, uruchamiany ręcznie
// (`gh workflow run ci.yaml --ref master -f paid_e2e=true`). Release
// wymaga, by job `e2e` zakończył się `success` (nie `skipped`) na
// BIEŻĄCYM HEAD. Commit release'u tworzy ten skrypt, więc płatny bieg
// z konieczności dotyczy jego rodzica: commit release'u to HEAD + wpis
// w CHANGELOG.md + bump VERSION. Gdy bump i wpis CHANGELOG weszły już
// przez PR (czyste drzewo, VERSION == wersja), skrypt niczego nie
// commituje: po bramce taguje HEAD mastera i wypycha tag. Dlatego drzewo robocze musi być
// czyste poza CHANGELOG.md i .bench-kit/VERSION — inaczej wydalibyśmy
// kod, którego płatny bieg nie widział. (Wpisu CHANGELOG nie da się
// zacommitować przed biegiem: job `check` pilnuje VERSION == CHANGELOG,
// a `e2e` zależy od `check`.) Sprawdzenie idzie przez `gh` — brak `gh`
// albo logowania to błąd, nie ciche pominięcie. Awaryjnie (offline,
// pilna poprawka) `--skip-paid-e2e` pomija bramkę z głośnym
// ostrzeżeniem i trailerem `Paid-e2e: skipped` w commicie.
//
// Skrypt żyje w .github/ (strefa repo template'u, wycinana przy
// materializacji instancji) — instancje go nie dostają.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const fail = (msg) => { console.error(`release: ${msg}`); process.exit(1); };

// Pliki, które commit release'u może dołożyć do przetestowanego HEAD.
const RELEASE_PATHS = new Set(["CHANGELOG.md", ".bench-kit/VERSION"]);
const SKIP_FLAG = "--skip-paid-e2e";

/** Wywołanie `gh` w repo; zwraca stdout albo rzuca z czytelnym powodem. */
function gh(...args) {
  try {
    return execFileSync("gh", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("brak CLI `gh` w PATH — zainstaluj GitHub CLI (https://cli.github.com) i zaloguj się `gh auth login`");
    throw new Error(`gh ${args.join(" ")} nie powiodło się: ${(error.stderr || error.message).trim()}`);
  }
}

/**
 * Bramka płatnego e2e: czy job `e2e` workflow `ci` zakończył się `success`
 * na danym commicie. Tylko odczyt. Zwraca { ok, runUrl?, reason }.
 */
export function paidE2eStatus(sha) {
  try {
    gh("auth", "status");
  } catch (error) {
    throw new Error(error.message.includes("brak CLI") ? error.message
      : "`gh` nie jest zalogowane — `gh auth login` (potrzebny odczyt Actions w repo)");
  }
  const runs = JSON.parse(gh(
    "run", "list", "--workflow", "ci.yaml", "--commit", sha, "--event", "workflow_dispatch",
    "--limit", "20", "--json", "databaseId,conclusion,status,headSha,url,createdAt",
  ));
  const seen = [];
  for (const run of runs.filter((r) => r.headSha === sha)) {
    const { jobs } = JSON.parse(gh("run", "view", String(run.databaseId), "--json", "jobs"));
    const e2e = jobs.find((job) => job.name === "e2e");
    const state = e2e ? (e2e.conclusion || e2e.status) : "brak jobu e2e";
    if (e2e?.conclusion === "success") return { ok: true, runUrl: run.url, reason: `e2e success w ${run.url}` };
    seen.push(`${run.url} → e2e: ${state}`);
  }
  return {
    ok: false,
    reason: seen.length
      ? `żaden ręczny bieg ci na ${sha.slice(0, 12)} nie ma zielonego e2e:\n  ${seen.join("\n  ")}`
      : `brak ręcznego (workflow_dispatch) biegu ci na ${sha.slice(0, 12)}`,
  };
}

function main(argv) {
  const skipPaidE2e = argv.includes(SKIP_FLAG);
  const positional = argv.filter((arg) => arg !== SKIP_FLAG);
  const unknown = positional.filter((arg) => arg.startsWith("--"));
  if (unknown.length) fail(`nieznana flaga: ${unknown.join(" ")}`);
  const [version, description] = positional;
  if (!version || !description) fail(`użycie: release.mjs <wersja> "<opis do commita>" [${SKIP_FLAG}]`);
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`"${version}" nie jest wersją semver (X.Y.Z)`);

  // CHANGELOG: najnowszy wpis (pierwszy nagłówek `## `) musi być dla tej wersji.
  const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  const top = changelog.match(/^## (\d+\.\d+\.\d+)/m)?.[1];
  if (top !== version) fail(`najnowszy wpis CHANGELOG to ${top ?? "brak"}, oczekiwano ${version} — najpierw wpis w CHANGELOG.md`);

  // Tag nie może istnieć (release się nie powtarza; poprawka = kolejny patch).
  if (git("tag", "--list", `v${version}`)) fail(`tag v${version} już istnieje — poprawki wydawaj jako kolejny patch`);

  // Gałąź: release wychodzi z mastera.
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");
  if (branch !== "master") fail(`release wychodzi z mastera, jesteś na "${branch}"`);

  // Drzewo: poza CHANGELOG.md i VERSION wszystko musi być w HEAD, bo to HEAD
  // przeszedł płatny bieg (commit release'u = HEAD + te dwa pliki).
  // Bez trim() (`git` helper obcina wiodącą spację statusu " M"); -z daje
  // surowe ścieżki, a przy rename/copy drugie pole to ścieżka źródłowa.
  const entries = execFileSync("git", ["status", "--porcelain", "-z", "--untracked-files=all"], { cwd: root, encoding: "utf8" })
    .split("\0");
  const stray = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    if (/^[RC]/.test(entry)) i++; // pomiń ścieżkę źródłową rename/copy
    const path = entry.slice(3);
    if (!RELEASE_PATHS.has(path)) stray.push(path);
  }
  if (stray.length) {
    fail(`drzewo robocze ma zmiany poza CHANGELOG.md i .bench-kit/VERSION:\n  ${stray.join("\n  ")}\n` +
      "Zacommituj je i wypchnij na master, puść płatny e2e na tym commicie, potem wydawaj — " +
      "commit release'u może dołożyć do przetestowanego HEAD tylko wpis CHANGELOG i bump VERSION.");
  }

  // Bramka płatnego e2e na HEAD (rodzicu przyszłego commita release'u).
  const head = git("rev-parse", "HEAD");
  const runCommand = `gh workflow run ci.yaml --ref ${branch} -f paid_e2e=true`;
  if (skipPaidE2e) {
    console.error([
      "",
      "!!! ================================================================ !!!",
      `!!! release: ${SKIP_FLAG} — POMIJAM bramkę płatnego e2e.`,
      `!!! Commit ${head.slice(0, 12)} NIE ma potwierdzonego zielonego e2e z prawdziwym dostawcą.`,
      "!!! Tylko awaryjnie (offline / pilna poprawka). Po fakcie puść:",
      `!!!   ${runCommand}`,
      "!!! ================================================================ !!!",
      "",
    ].join("\n"));
  } else {
    let status;
    try {
      status = paidE2eStatus(head);
    } catch (error) {
      fail(`nie mogę sprawdzić płatnego e2e: ${error.message}\nAwaryjnie: ${SKIP_FLAG} (głośno, z trailerem w commicie).`);
    }
    if (!status.ok) {
      fail(`release wymaga zielonego jobu e2e (workflow ci) na bieżącym HEAD ${head.slice(0, 12)} — ` +
        "to rodzic commita release'u, który ten skrypt dopiero utworzy (HEAD + CHANGELOG + VERSION).\n" +
        `${status.reason}\n` +
        `Upewnij się, że HEAD jest wypchnięty na origin/${branch}, i uruchom płatny bieg:\n  ${runCommand}\n` +
        `Po zielonym e2e ponów release. Awaryjnie: ${SKIP_FLAG}.`);
    }
    console.log(`release: bramka płatnego e2e OK — ${status.reason}`);
  }

  writeFileSync(join(root, ".bench-kit", "VERSION"), `${version}\n`);

  git("add", "-A");
  if (!git("status", "--porcelain")) {
    // Bump i wpis CHANGELOG weszły już przez PR (HEAD mastera ma tę wersję):
    // nie ma czego commitować — tagujemy HEAD, który przeszedł bramkę powyżej.
    git("tag", `v${version}`);
    git("push", "origin", `v${version}`);
    console.log(`release: ${version} wydane — tag v${version} na ${head.slice(0, 12)} (bump wszedł przez PR), wypchnięty.`);
    return;
  }

  const trailers = [
    skipPaidE2e ? `Paid-e2e: skipped (${SKIP_FLAG})` : null,
    process.env.RELEASE_TRAILER || null,
  ].filter(Boolean);
  const trailer = trailers.length ? `\n\n${trailers.join("\n")}` : "";
  git("commit", "-m", `chore(release): ${version} — ${description}${trailer}`);
  git("tag", `v${version}`);
  git("push", "origin", "master");
  git("push", "origin", `v${version}`);

  console.log(`release: ${version} wydane — commit ${git("rev-parse", "--short", "HEAD")}, tag v${version}, wypchnięte.`);
}

// Import (np. sprawdzenie bramki na sucho) nie uruchamia release'u.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
