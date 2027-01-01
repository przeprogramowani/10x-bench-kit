# .bench-kit — strefa narzędzia (runtime)

**Nie edytuj plików w tej strefie.** Przy `10x bench-kit update` cały
katalog jest podmieniany atomowo na wersję z nowszego tagu template'u —
lokalne zmiany przepadną bez ostrzeżenia. Wszystko, co firmowe, żyje w
`tasks/`, `evaluation-pool/`, `bench.config.yaml`, `results/`,
`attempts/` i `.agents/skills/`.

Zawartość:

- `VERSION` — wersja template'u, z którego pochodzi ta strefa; stemplowana
  w każdym `result.json`.
- `SCORING_VERSION` — wersja scoringu (podbijana tylko przy release'ach
  scoring-breaking); klucz ery porównywalności.
- `ATTEMPT_FORMAT.md` — kontrakt ZACHOWANEJ PRÓBY (format katalogu
  `attempts/<zadanie>/<model>/trial-N/`): jedyny punkt styku między
  wykonaniem a oceną, wersjonowany.
- `runner/` — CLI `bench` (`attempt` / `evaluate` / `status` /
  `backlog` / `changes` / `shell` /
  `validate` / `report` / `leaderboard` / `assert` / `judge` /
  `calibrate` / `doctor`); schematy kontraktów w `runner/src/schemas/`.
- `docker/` — `Dockerfile` obrazu bazowego `bench-base:<hash wejść>`
  (OS, Node, Git, skrypty cyklu próby i oceny; bez żadnego CLI agenta),
  obrazy CLI agentów budowane na nim (`cli.Dockerfile` dla OpenCode,
  Claude Code i Codexa; `cli-antigravity.Dockerfile`) z pinami wersji
  (`opencode.version`, `claude-code.version`, `codex.version`,
  `antigravity.pin.json` z wersją, buildem i sha512), adaptery metryk
  per harness (`metrics-adapter/`). Każde CLI to osobny obraz
  `bench-cli-<nazwa>:<wersja>-<hash>` z jednym katalogiem
  `/opt/bench/cli/<nazwa>` (`shim/<bin>` w PATH; CLI będące skryptem
  Node startuje na Node obrazu bazowego, po ścieżce absolutnej). Obraz
  zadania `bench-task-<zadanie>` nie ma CLI — na nim działają guardy;
  próba działa na `bench-attempt-<zadanie>-<cli>` = obraz zadania +
  jeden `COPY --from` katalogu CLI. Budowane są tylko CLI potrzebne
  w danym biegu, więc bump pinu jednego CLI przebudowuje tylko jego
  obraz i obrazy prób, a wyniki guardów zostają świeże.
  Obrazy bazowy i `environment/` są rozpoznawane po tagu. W `environment/`
  zmiana uprawnień, celu dowiązania lub pustego katalogu też wymusza
  nową budowę. Pierwsza część tagu zachowuje dotychczasowy identyfikator
  środowiska dla analizy wyników.
  Obraz zadania rozpoznaje etykieta `bench.task-inputs` (pin, overlay,
  prompt, `prepare`, polityka plików instrukcji, obraz bazowy, wersja
  kitu), więc kolejny `bench run` bez zmian w zadaniu bierze istniejący.
  Wymuszenie ponownego `prepare` (np. zależności bez lockfile'a):
  `docker rmi bench-task-<zadanie>`.
- `workflows/` — workflows GitHub Actions instancji (GHA = zwykłe CI/CD,
  NIE wykonanie prób): `readiness` (spójność instancji on push),
  `leaderboard` (statyczny build dashboardu z `results/` po commicie
  wyników). `bench-kit init`/`update` kopiuje je do `.github/workflows/`
  (update usuwa też wycofane bench-run/bench-cell z czasów wykonania
  w CI).
- `bootstrap/` — logika instancji (`init`/`update`/`repair`) wykonywana
  przez `10x bench-kit` z klonu template'u: żądanie JSON na stdin,
  odpowiedź JSON w ostatniej linii stdout. Zasada podziału: kit zna
  siebie (układ plików, strefy, manifest), CLI zna maszynę użytkownika
  (sieć, profil narzędzia). Dzięki temu `update` wykonuje migrację
  z NOWEJ wersji kitu. Testy: `.github/tests/` (strefa template-only).
