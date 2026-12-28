import { nodeBin } from "./environment.ts";
/**
 * Przygotowanie obrazu zadania — wspólne dla `bench attempt` (wykonanie)
 * i `bench evaluate` (ocena zachowanej próby, gdy obraz nie istnieje
 * lokalnie — ocena jest niezależnym procesem i musi umieć odtworzyć
 * środowisko z samego task.yaml).
 *
 * Obraz `bench-task-<nazwa>` = obraz bazowy + repo@pin + overlay
 * + commit startowy (+ opcjonalny etap `prepare` z task.yaml).
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageId, must, removeTree, sh } from "./containers.ts";
import { fetchPin, initWorkspace, localPinClone } from "./pin-source.ts";
import { unifyContextFiles } from "./context-files.ts";
import { loadConfig } from "./instance.ts";
import type { Task } from "../schemas/task.ts";

export const sanitize = (s: string): string => s.replace(/[^A-Za-z0-9._-]+/g, "-");

export interface PreparedTask {
  name: string;
  task: Task;
  image: string;
  startSha: string;
}

/** Image label with the hash of everything the task image was built from. */
const INPUTS_LABEL = "bench.task-inputs";

/** Bump when the build recipe below changes what ends up in the image. */
const RECIPE = 1;

/** Overlay as it lands in the image: paths, contents, exec bits, symlink targets, empty directories. */
function overlayEntries(dir: string, prefix = ""): string[][] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap((entry) => {
    if (entry.endsWith(".gitkeep")) return [];
    const full = join(dir, entry);
    const path = prefix + entry;
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) return [["link", path, readlinkSync(full)]];
    if (stat.isDirectory()) return [["dir", path], ...overlayEntries(full, `${path}/`)];
    return [["file", path, stat.mode & 0o111 ? "x" : "-", createHash("sha256").update(readFileSync(full)).digest("hex")]];
  });
}

/**
 * Hash of the task image inputs. An existing image is reused only when its
 * label carries the same hash, so anything that changes the image content
 * has to be here. The kit version stands for the runner code that builds it.
 */
export function taskImageInputs(root: string, baseImageId: string, name: string, task: Pick<Task, "commit" | "prepare">): string {
  const version = join(root, ".bench-kit", "VERSION");
  return createHash("sha256")
    .update(JSON.stringify({
      recipe: RECIPE,
      kit: existsSync(version) ? readFileSync(version, "utf8").trim() : null,
      base: baseImageId,
      pin: task.commit,
      prepare: task.prepare ?? null,
      context: loadConfig(root).defaults.context_files,
      prompt: createHash("sha256").update(readFileSync(join(root, "tasks", name, "prompt.md"))).digest("hex"),
      overlay: overlayEntries(join(root, "tasks", name, "overlay")),
    }))
    .digest("hex");
}

/** Start commit baked into a task image; null = image missing or unreadable. */
export function imageStartSha(engine: string, image: string): string | null {
  const read = sh(engine, ["run", "--rm", image, "cat", "/bench/start-sha"], { timeout: 120_000 });
  const startSha = read.stdout?.trim() ?? "";
  return read.status === 0 && /^[0-9a-f]{40}$/.test(startSha) ? startSha : null;
}

/**
 * Zapieka repo@pin + overlay + commit startowy w obraz `bench-task-<nazwa>`.
 * Obraz zbudowany z tych samych wejść (etykieta `bench.task-inputs`) jest
 * brany bez budowy; wymuszenie: `docker rmi bench-task-<nazwa>`.
 */
export function prepareTaskImage(engine: string, root: string, baseImage: string, name: string, task: Task, repoUrl: string): PreparedTask {
  const image = `bench-task-${sanitize(name)}:latest`;
  const baseId = imageId(engine, baseImage);
  const inputs = baseId ? taskImageInputs(root, baseId, name, task) : null;
  if (inputs) {
    const label = sh(engine, ["image", "inspect", "--format", `{{index .Config.Labels "${INPUTS_LABEL}"}}`, image], { timeout: 30_000 });
    const startSha = label.status === 0 && label.stdout.trim() === inputs ? imageStartSha(engine, image) : null;
    if (startSha) {
      console.log(`prepare: ${name} → ${image} (bez zmian od ostatniej budowy, używam istniejącego)`);
      return { name, task, image, startSha };
    }
  }
  const context = mkdtempSync(join(tmpdir(), `bench-prepare-${sanitize(name)}-`));
  try {
    const workspace = join(context, "workspace");
    mkdirSync(workspace);
    initWorkspace(workspace, "git init workspace");
    fetchPin(workspace, repoUrl, task.commit, localPinClone(root, task.repo, task.commit), `fetch pinowanego commita ${name}`);
    must("git", ["-C", workspace, "checkout", "-q", task.commit], "checkout pinowanego commita");

    const overlay = join(root, "tasks", name, "overlay");
    if (existsSync(overlay)) {
      cpSync(overlay, workspace, {
        recursive: true,
        filter: (src) => !src.endsWith(".gitkeep"),
      });
    }

    // Pliki instrukcji projektu wyrównane między harnessami (context-files.ts)
    // — przed commitem startowym, więc poza patch.diff.
    const unified = unifyContextFiles(workspace, loadConfig(root).defaults.context_files);

    // Commit startowy = punkt odniesienia dla patch.diff (repo@pin + overlay).
    must("git", ["-C", workspace, "add", "-A"], "git add punktu startowego");
    must(
      "git",
      ["-C", workspace, "-c", "user.name=bench", "-c", "user.email=bench@local", "commit", "-q", "--allow-empty", "-m", "bench: punkt startowy próby"],
      "commit punktu startowego",
    );
    const startSha = must("git", ["-C", workspace, "rev-parse", "HEAD"], "rev-parse punktu startowego").trim();

    cpSync(join(root, "tasks", name, "prompt.md"), join(context, "prompt.md"));
    writeFileSync(join(context, "start-sha"), startSha + "\n");
    // task.prepare: środowisko zapiekane raz na obraz zadania (etap z siecią)
    // zamiast płacone przy każdym wejściu do kontenera oceny/próby.
    // Artefakty prepare są commitowane, a start-sha w obrazie aktualizowany —
    // inaczej `git add -A` w trial.sh wciągnąłby np. node_modules do patch.diff.
    const bin = nodeBin(workspace);
    const prepareLines = task.prepare
      ? [
          `RUN cd /workspace && ( ${task.prepare} ) \\`,
          ` && git add -A \\`,
          ` && git -c user.name=bench -c user.email=bench@local commit -q --allow-empty -m "bench: prepare środowiska zadania" \\`,
          ` && git rev-parse HEAD > /bench/start-sha`,
        ]
      : [];
    writeFileSync(
      join(context, "Dockerfile"),
      [`FROM ${baseImage}`, ...(bin ? [`ENV PATH="${bin}:\${PATH}"`] : []), "COPY workspace/ /workspace/", "COPY prompt.md start-sha /bench/", ...prepareLines, ...(inputs ? [`LABEL ${INPUTS_LABEL}=${inputs}`] : []), ""].join("\n"),
    );

    console.log(
      `prepare: ${name} → ${image} (pin ${task.commit.slice(0, 12)}…)${task.prepare ? " + prepare środowiska" : ""}` +
        (unified.length ? ` + ${unified.join(", ")}` : ""),
    );
    must(engine, ["build", "-q", "-t", image, context], `budowa obrazu zadania ${name}`, { timeout: 1_800_000 });
    const effectiveStartSha = task.prepare
      ? must(engine, ["run", "--rm", image, "cat", "/bench/start-sha"], `odczyt start-sha obrazu ${name}`, { timeout: 120_000 }).trim()
      : startSha;
    return { name, task, image, startSha: effectiveStartSha };
  } finally {
    // Kontekst budowy pisze tylko host (prepare biegnie w RUN obrazu) — bez fallbacku silnika.
    removeTree(context);
  }
}

/** True, gdy obraz o tym tagu istnieje lokalnie w silniku. */
export function imageExists(engine: string, image: string): boolean {
  return sh(engine, ["image", "inspect", image], { timeout: 30_000 }).status === 0;
}
