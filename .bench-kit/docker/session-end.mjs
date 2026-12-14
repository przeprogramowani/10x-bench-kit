/**
 * Koniec sesji po zdarzeniu wyniku — strażnik uruchamiany przez trial.sh
 * obok agenta.
 *
 * Problem (Claude Code 2.1.302, `-p --output-format stream-json`, sesja
 * z subagentami w tle): CLI wypisuje końcowe zdarzenie `result`, a potem
 * proces nie schodzi. Praca jest skończona i zapisana, ale bez strażnika
 * próbę zabijał dopiero watchdog runnera po STALL_S (15 min) i liczył ją
 * jako awarię harnessu (infra_failure).
 *
 * Strażnik co POLL_MS czyta agent.log. Gdy OSTATNIE zdarzenie strumienia
 * jest zdarzeniem końcowym harnessu (`finalEvent`), nie ma zadań w tle
 * w toku, a log nie rośnie przez grace_s sekund, strażnik:
 * 1. zapisuje znacznik (JSON: result_epoch_s = mtime logu = chwila
 *    zdarzenia końcowego, detected_at, grace_s, result_error, subtype),
 * 2. wysyła SIGINT do `timeout` agenta (PID z /bench/agent.pid) — ta sama
 *    ścieżka co zatrzymanie z runnera; timeout --kill-after domyka SIGKILL-em.
 * trial.sh przenosi znacznik do execution.json (`stopped_after_result`),
 * a runner klasyfikuje próbę po wyniku ze zdarzenia, nie po kodzie wyjścia.
 *
 * Prawdziwe zawieszenie (brak zdarzenia końcowego) strażnika nie dotyczy —
 * nim zajmuje się watchdog runnera jak dotąd.
 *
 * `finalEvent` jest czystą funkcją, której używa też
 * `bench attempt --reclassify` (re-klasyfikacja prób zachowanych przed
 * poprawką) — jedna logika dla biegu na żywo i dla odczytu z dysku.
 *
 * Użycie: node session-end.mjs <harness> <agent.log> <grace_s> <marker> <pid-file>
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Co ile ms strażnik sprawdza log. */
export const POLL_MS = 2000;

const jsonLines = (text) =>
  text.split("\n").flatMap((line) => {
    if (!line.startsWith("{")) return [];
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });

/**
 * Zadania w tle Claude Code wciąż w toku: ostatnie `background_tasks_changed`
 * z niepustą listą albo `task_started` bez `task_notification`.
 */
function claudeBackgroundPending(events) {
  const changed = events.findLast((e) => e.type === "system" && e.subtype === "background_tasks_changed");
  if (Array.isArray(changed?.tasks) && changed.tasks.length > 0) return true;
  const open = new Set();
  for (const e of events) {
    if (e.type !== "system" || !e.task_id) continue;
    if (e.subtype === "task_started") open.add(e.task_id);
    if (e.subtype === "task_notification") open.delete(e.task_id);
  }
  return open.size > 0;
}

/**
 * Zdarzenie końcowe sesji, gdy jest OSTATNIM zdarzeniem strumienia, albo null.
 * Czysta funkcja (testy: .github/tests/units.test.mjs).
 *
 * - claude-code: `{"type":"result"}` (przy subagentach w tle bywa ich kilka
 *   z rzędu — liczy się ostatnie), bez zadań w tle w toku,
 * - codex: `turn.completed` / `turn.failed` (`codex exec` to jedna tura),
 * - antigravity: `{"event":"result"}`,
 * - opencode: brak strumienia zdarzeń → null.
 *
 * Zwraca { harness, subtype, is_error, duration_s } — duration_s z samego
 * zdarzenia (Claude Code: duration_ms), null gdy zdarzenie go nie niesie.
 */
export function finalEvent(harness, log) {
  const events = jsonLines(log);
  const last = events.at(-1);
  if (!last) return null;
  if (harness === "claude-code") {
    if (last.type !== "result" || claudeBackgroundPending(events)) return null;
    return {
      harness,
      subtype: last.subtype ?? null,
      is_error: last.is_error === true || (typeof last.subtype === "string" && last.subtype !== "success"),
      duration_s: typeof last.duration_ms === "number" ? Math.round(last.duration_ms / 100) / 10 : null,
    };
  }
  if (harness === "codex") {
    if (last.type !== "turn.completed" && last.type !== "turn.failed") return null;
    return { harness, subtype: last.type, is_error: last.type === "turn.failed", duration_s: null };
  }
  if (harness === "antigravity") {
    if (last.event !== "result") return null;
    const status = last.result?.status ?? null;
    return { harness, subtype: status, is_error: status !== "SUCCESS", duration_s: null };
  }
  return null;
}

const TAIL_BYTES = 256 * 1024;

function readTail(path, size) {
  const start = Math.max(0, size - TAIL_BYTES);
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString("utf8");
    return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    closeSync(fd);
  }
}

function main() {
  const [harness, logPath, graceArg, marker, pidFile] = process.argv.slice(2);
  const graceS = Number(graceArg);
  if (!harness || !logPath || !marker || !pidFile || !Number.isFinite(graceS) || graceS < 0) {
    console.error("usage: session-end.mjs <harness> <agent.log> <grace_s> <marker> <pid-file>");
    process.exit(2);
  }
  // Harness bez strumienia zdarzeń (OpenCode) — nie ma czego pilnować.
  if (!["claude-code", "codex", "antigravity"].includes(harness)) process.exit(0);

  // Ostatnio widziany rozmiar logu i od kiedy jest niezmienny ze zdarzeniem końcowym na końcu.
  let seenSize = -1;
  let finalSince = null;
  let final = null;
  const tick = () => {
    try {
      if (!existsSync(logPath)) return;
      const { size, mtimeMs } = statSync(logPath);
      if (size !== seenSize) {
        seenSize = size;
        finalSince = null;
        final = null;
        // Najpierw końcówka logu (log bywa dziesiątkami MB); cały log tylko,
        // gdy na końcu jest zdarzenie końcowe — potwierdzenie zadań w tle.
        if (finalEvent(harness, readTail(logPath, size))) final = finalEvent(harness, readFileSync(logPath, "utf8"));
        if (final) finalSince = Date.now();
        return;
      }
      if (!final || finalSince === null || Date.now() - finalSince < graceS * 1000) return;
      const pid = Number(readFileSync(pidFile, "utf8").trim());
      if (!Number.isInteger(pid) || pid <= 0) return;
      const note = {
        result_epoch_s: Math.floor(mtimeMs / 1000),
        detected_at: new Date().toISOString(),
        grace_s: graceS,
        result_error: final.is_error,
        subtype: final.subtype,
      };
      // Znacznik PRZED sygnałem: trial.sh czyta go zaraz po wyjściu agenta.
      writeFileSync(`${marker}.tmp`, JSON.stringify(note) + "\n");
      renameSync(`${marker}.tmp`, marker);
      try {
        process.kill(pid, "SIGINT");
      } catch {
        // Agent zszedł sam między odczytem a sygnałem — zwykłe zakończenie, bez znacznika.
        rmSync(marker, { force: true });
      }
      process.exit(0);
    } catch {
      // strażnik nigdy nie przerywa próby
    }
  };
  setInterval(tick, POLL_MS);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
