/**
 * Strefy plików kitu — jedyne źródło prawdy o tym, co jest czym.
 *
 * - template-only: rozwija i prezentuje sam template, nigdy nie ląduje
 *   w instancji (`.github/` to self-test template'u, `benchkit.png` to
 *   grafika README).
 * - shared root: pliki korzenia synchronizowane przy update jako
 *   propozycja do review (git diff).
 * - skille: źródło w template'cie, cel zależny od profilu narzędzia
 *   (podaje go CLI w żądaniu).
 * - workflows: `.bench-kit/workflows/` → `.github/workflows/` instancji
 *   (GitHub odpala workflowy tylko stamtąd).
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
} from "node:fs";
import { join, sep } from "node:path";

// README.md i CHANGELOG.md opisują template, nie instancję — instancja
// dostaje własne README z bootstrapu, a notatki wydań są pod linkiem w nim.
export const TEMPLATE_ONLY_PATHS = [".github", "benchkit.png", "docs", "todo.md", "README.md", "CHANGELOG.md"];

export const SHARED_ROOT_FILES = ["AGENTS.md", ".gitattributes"];

/** True, gdy `relPosix` jest wpisem template-only (lub leży w nim). */
export function isTemplateOnly(relPosix) {
  return TEMPLATE_ONLY_PATHS.some(
    (path) => relPosix === path || relPosix.startsWith(`${path}/`),
  );
}

/** Gdzie template trzyma skille (migracja na .agents/skills wykrywana automatycznie). */
export function templateSkillSource(templateDir) {
  return existsSync(join(templateDir, ".agents", "skills"))
    ? ".agents/skills"
    : ".claude/skills";
}

/**
 * Kopiuje klon do celu bez historii gita. W trybie repair istniejące
 * pliki nie są nadpisywane — treść firmy jest nietykalna. `skip` wyklucza
 * poddrzewa obsługiwane osobno (skille idą wg profilu narzędzia).
 * Zwraca liczbę skopiowanych plików.
 */
export function materialize(srcDir, destDir, opts) {
  let copied = 0;
  const walk = (rel) => {
    for (const entry of readdirSync(join(srcDir, rel), { withFileTypes: true })) {
      if (rel === "" && entry.name === ".git") continue;
      const relPath = join(rel, entry.name);
      if (opts.skip?.(relPath)) continue;
      const from = join(srcDir, relPath);
      const to = join(destDir, relPath);
      if (entry.isDirectory()) {
        mkdirSync(to, { recursive: true });
        walk(relPath);
        // Katalog, którego całą zawartość pominięto (np. `.claude/`, gdy
        // skille idą gdzie indziej), nie może zostać pusty w instancji.
        if (readdirSync(to).length === 0) rmdirSync(to);
        continue;
      }
      if (opts.skipExisting && existsSync(to)) continue;
      cpSync(from, to);
      copied++;
    }
  };
  walk("");
  return copied;
}

/**
 * Rekurencyjnie synchronizuje `srcDir` do `destDir`, licząc wyniki
 * per plik. Pliki są tylko dodawane albo nadpisywane — nigdy kasowane —
 * więc pliki firmy żyjące obok template'owych przeżywają. Przy
 * `overwrite: false` istniejące pliki zostają i liczą się jako unchanged.
 */
export function syncDir(srcDir, destDir, opts) {
  const counts = { added: 0, updated: 0, unchanged: 0 };
  if (!existsSync(srcDir)) return counts;
  const walk = (rel) => {
    for (const entry of readdirSync(join(srcDir, rel), { withFileTypes: true })) {
      const relPath = join(rel, entry.name);
      const from = join(srcDir, relPath);
      const to = join(destDir, relPath);
      if (entry.isDirectory()) {
        mkdirSync(to, { recursive: true });
        walk(relPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!existsSync(to)) {
        mkdirSync(join(destDir, rel), { recursive: true });
        cpSync(from, to);
        counts.added++;
      } else if (readFileSync(from).equals(readFileSync(to))) {
        counts.unchanged++;
      } else if (opts.overwrite) {
        cpSync(from, to);
        counts.updated++;
      } else {
        counts.unchanged++;
      }
    }
  };
  mkdirSync(destDir, { recursive: true });
  walk("");
  return counts;
}

/** Synchronizuje pojedynczy plik z semantyką add/overwrite jak syncDir. */
export function syncFile(from, to) {
  const counts = { added: 0, updated: 0, unchanged: 0 };
  if (!existsSync(from)) return counts;
  if (!existsSync(to)) {
    cpSync(from, to);
    counts.added++;
  } else if (readFileSync(from).equals(readFileSync(to))) {
    counts.unchanged++;
  } else {
    cpSync(from, to);
    counts.updated++;
  }
  return counts;
}

export function addSync(into, counts) {
  into.added += counts.added;
  into.updated += counts.updated;
  into.unchanged += counts.unchanged;
}

/**
 * Workflowy wycofane przez pivot local-first (0.24.0): GH Actions
 * przestało być substratem wykonania prób — update usuwa je z instancji
 * (bez kompatybilności wstecznej; stara ścieżka CI idzie do kosza).
 */
export const RETIRED_WORKFLOWS = ["bench-run.yaml", "bench-cell.yaml"];

/**
 * Instaluje workflowy instancji z `.bench-kit/workflows/` do
 * `.github/workflows/`. W trybie repair istniejące pliki zostają —
 * firma mogła dostosować triggery albo sekrety. Poza repair usuwa też
 * workflowy wycofane (RETIRED_WORKFLOWS) — liczone w `removed`.
 */
export function installWorkflows(targetDir, opts) {
  const counts = syncDir(
    join(targetDir, ".bench-kit", "workflows"),
    join(targetDir, ".github", "workflows"),
    { overwrite: !opts.skipExisting },
  );
  counts.removed = 0;
  if (!opts.skipExisting) {
    for (const name of RETIRED_WORKFLOWS) {
      // Usuwamy tylko workflowy, których BIEŻĄCY template już nie wysyła —
      // gdyby wrócił do zestawu, przestaje być wycofany.
      if (existsSync(join(targetDir, ".bench-kit", "workflows", name))) continue;
      const path = join(targetDir, ".github", "workflows", name);
      if (existsSync(path)) {
        rmSync(path);
        counts.removed++;
      }
    }
  }
  return counts;
}

/**
 * Skille wycofane: najpierw konsolidacja w trzy koncepty (0.33.0), potem
 * zmiana nazw define / measure / decide (0.35.0). Ich procedury żyją dziś
 * jako pliki w bench-create-task/, bench-evaluate/ i bench-analysis/.
 * syncDir nigdy nie kasuje, więc bez tej listy instancja po update
 * trzymałaby duchy z nieaktualnymi procedurami.
 */
export const RETIRED_SKILLS = [
  "bench-new-task",
  "bench-build",
  "bench-refresh-task",
  "bench-wiring",
  "rate-attempt",
  "bench-rubric",
  "bench-summary",
  "bench-explain-results",
  // 0.35.0: define / measure / decide → create-task / evaluate / analysis
  "bench-define",
  "bench-measure",
  "bench-decide",
];

/**
 * Usuwa z instancji skille wycofane — tylko te, których BIEŻĄCY template
 * już nie wysyła (gdyby wrócił, przestaje być wycofany). Kasowanie jest
 * częścią propozycji update'u: widać je w `git diff` i przechodzi przez
 * PR jak każda zmiana strefy współdzielonej, więc lokalne dostosowania
 * zostają w historii gita. Zwraca nazwy usuniętych skilli.
 */
export function removeRetiredSkills(templateSkillDir, instanceSkillDir) {
  const removed = [];
  for (const name of RETIRED_SKILLS) {
    if (existsSync(join(templateSkillDir, name))) continue;
    const dir = join(instanceSkillDir, name);
    if (!existsSync(dir)) continue;
    rmSync(dir, { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

export const relPosix = (rel) => rel.split(sep).join("/");
