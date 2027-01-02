# ATTEMPT_FORMAT — kontrakt zachowanej próby (format 1)

Zachowana próba to **jedyny punkt styku** między wykonaniem
(`bench attempt`) a oceną (`bench evaluate`).
Wykonanie nie wie nic o rubrykach; ocena nie wie nic o kontenerze agenta
(ma własny kontener do build/testów). Próba raz opłacona **nigdy nie
jest wyrzucana** — nowa rubryka czy nowy sędzia to re-ocena zachowanych
prób, nie nowy bieg macierzy.

Wersja formatu: pole `format` w `attempt.json` (obecnie `1`).
`bench evaluate` odmawia oceny formatu nowszego niż zna; zmiana łamiąca
układ katalogu = bump `format` + nota migracyjna w CHANGELOG.

## Profile i rozliczenia

Pole `model` przechowuje nazwę profilu lub bezpośredni identyfikator.
Opcjonalne `identity` w planie, próbie i wyniku zawiera konkretny `model`,
`auth` oraz `underlying` do porównań z sędzią. Zmiana modelu lub sposobu
logowania wymaga nowej nazwy. Stare próby pozostają bez zmian.

`cost_usd` oznacza koszt porównawczy przy cenach API. `cost_source: null`
oznacza brak wyceny nawet przy liczbowym zerze. `duration_s` mierzy sesję
agenta, bez oczekiwania w kolejce i oceny. `billing` przyjmuje `api` lub
`subscription`. `paid_usd` to dodatkowy wydatek, a `paid_source` wskazuje
szacunek (`estimate`), pomiar (`metered`) lub potwierdzone pokrycie
(`covered`). Jawne `null` zachowuje niewiadomą. Dla starszych danych API
wydatek odpowiada znanemu kosztowi. Sędzia ma osobne `judge_cost_usd`.

Próby subskrypcyjne bez potwierdzenia kwoty mają `paid_usd: null`. Kontrakt
kolejki przewiduje potwierdzone przerwanie `quota` z UUID wykonania,
kontem, oknami resetu, czasem i wydatkiem. Archiwum
`trial-N.quota-<UUID>` zachowuje częściową pracę poza oceną i historią
ukończonych prób. Sam HTTP 429 nie potwierdza wyczerpania subskrypcji.

Pierwszym adapterem jest Antigravity (`lib/antigravity-quota.ts`).
Potwierdzenie pochodzi wyłącznie z wyjścia samego CLI w katalogu próby,
nigdy z `/workspace`: końcowe zdarzenie `result` ze statusem `ERROR`
i komunikatem agy („Individual quota reached. … Resets in 5s.") w polu
`error` albo linia `AGY_ERROR:` na stderr ze `status: RESOURCE_EXHAUSTED`
i tym samym komunikatem. Nowsze agy potrafią wysłać komunikat jako
zwykłą odpowiedź udanej tury; liczy się to tylko wtedy, gdy CAŁA
odpowiedź jest tym komunikatem (jedna linia, opcjonalnie z `⚠`),
a sesja ma najwyżej 2 kroki narzędzi. Odpowiedź, która jedynie wspomina
429, limity czy `RESOURCE_EXHAUSTED`, nie pasuje. Goły 429 bez
komunikatu agy zostaje błędem dostawcy.

`Resets in <n>s|m|h|d` (także złożone, np. `3h6m59s`) daje bezwzględny
czas resetu liczony od końca sesji; nieczytelny reset to `null`, czyli
wznowienie ręczne. Taka próba ma `quota`, `failure_kind: "quota"`
i `infra_failure: true` (czytelnicy sprzed quota też ją pomijają), bez
retry na ten sam limit. Pod `bench run` supervisor archiwizuje ją do
`trial-N.quota-<UUID>/`, nie wyzwala bezpiecznika i wstawia próbę z powrotem
do kolejki tego konta po resecie; inne konta i próby API biegną dalej.
Trzecie przerwanie tej samej próby albo nieznany reset wymaga człowieka.
Samodzielny `bench attempt` archiwizuje próbę sam i nie startuje
kolejnych prób tego konta w tym procesie; top-up po resecie ją dogoni.

## Układ katalogu

```
attempts/<zadanie>/<model-sanitized>/trial-<n>/
├── attempt.json        # metadane próby (schemat: runner/src/schemas/attempt.ts)
├── patch.diff          # workspace vs commit startowy (git diff --binary)
├── agent.log           # wyjście agenta: `opencode run` (tekst) / zdarzenia JSONL
│                       #   Claude Code i Codexa (na dysku; *.log poza gitem)
├── agent.stderr.log    # stderr harnessu JSONL (Claude Code, Codex; poza gitem)
├── metrics.json        # koszt/tokeny/czas ze stanu harnessu tej próby
│                       #   (+ wycena runnera ze źródłem — metrics-adapter/README.md)
├── execution.json      # surowy status wykonania (agent_exit, timed_out, wall,
│                       #   stopped_after_result — patrz „Harness, który nie schodzi")
├── workspace/          # stan /workspace po pracy agenta — POZA gitem (GB)
├── signal.json         # końcowa awaria sygnałowa agenta lub kontenera
│                       #   (oom_killed, cause, summary, hint, kills)
├── container.log       # tylko przy awarii infrastruktury — także awarii
│                       #   harnessu po retry (pierwsza linia mówi, co zawiodło)
├── running.json        # TYLKO w trakcie wykonania — marker próby w toku (poza gitem)
├── heartbeat.json      # TYLKO w trakcie — puls z kontenera (poza gitem)
├── progress.json       # TYLKO w trakcie — puls wyceniony przez runner (poza gitem)
├── stop.json           # TYLKO w trakcie — prośba o zatrzymanie próby (poza gitem)
├── evaluating.json     # TYLKO w trakcie oceny — marker oceny w toku (poza gitem)
└── provider-error-attempt-1/   # artefakty pierwszego podejścia przy retry
    (analogicznie harness-error-attempt-1/ i signal-kill-attempt-1/)
```

Obok `trial-<n>/` mogą leżeć katalogi odłożone, pomijane przez ocenę
i agregację: `trial-<n>.superseded-<stempel>/` (re-run z `--force`)
i `trial-<n>.aborted-<stempel>/` (artefakty częściowe próby, której
proces `bench attempt` zginął bez sprzątania — patrz „Próba w toku")
oraz `trial-<n>.quota-<UUID>/` (próba przerwana wyczerpanym limitem
subskrypcji — patrz „Profile i rozliczenia").

`<model-sanitized>` = identyfikator modelu z `[^A-Za-z0-9._-]` → `-`
(np. `openrouter/anthropic/claude-sonnet-5` →
`openrouter-anthropic-claude-sonnet-5`); pole `model` w `attempt.json`
trzyma oryginał — dopasowania robi się po treści, nie po nazwie katalogu.

## Próba w toku (running.json)

`bench attempt` zajmuje numer próby PRZED startem kontenera: zapisuje
`running.json` (`task`, `model`, `trial`, `started_at`, `timeout_s`,
`pid`, `host`) atomowo (`O_EXCL`) i usuwa go po zapisie `attempt.json`.
Dzięki temu wiele niezależnych procesów `bench attempt` — per model,
w tle (tmux/nohup), na drugiej maszynie ze wspólnym drzewem — dogania
braki tej samej macierzy bez koordynacji: katalog z żywym markerem jest
dla planu „w toku" (nie do dublowania, także przy `--force`), a
`bench evaluate` go pomija do czasu pojawienia się `attempt.json`.
Marker przeterminowany (`started_at + timeout_s + 15 min` minęło)
znaczy, że proces zginął: następne zajęcie tego numeru odkłada katalog
do `trial-<n>.aborted-<stempel>/` (artefakty częściowe zostają — praca
opłacona nie ginie) i wykonuje próbę od nowa. Stan macierzy z dysku —
zachowane / w toku / przeterminowane / ocenione — pokazuje
`bench status`.

W trakcie próby `bench attempt` dopisuje do markera nazwę kontenera
z unikalnym UUID (`container`), numer podejścia (`attempt`) oraz
`kills` i `signal_kills` z poprzednich podejść. Zatrzymanie, inspekcja
i sprzątanie po awarii procesu używają wyłącznie ID zapisanego przez
silnik w `--cidfile` obok katalogu próby, poza montowaniem `/bench/out`.
Gdy start nie utworzył kontenera, runner nie usuwa niczego po nazwie.

### Puls, zatrzymanie, ocena w toku (pliki przejściowe)

Obok `running.json` żyją pliki, które nie należą do zachowanej próby —
`bench attempt` / `bench evaluate` usuwają je po sobie, a po crashu
procesu są rozpoznawane jako martwe (wiek / PID) i pomijane przez
`bench changes` (`.gitignore` szablonu też je wyklucza):

- **`heartbeat.json`** — co ~20 s pisze go w kontenerze
  `docker/heartbeat.mjs` (uruchamiany przez `trial.sh` obok agenta):
  `at`, `elapsed_s`, `log_bytes`, `events` (liczba tur/elementów),
  `activity` (ostatnia czynność z WŁASNEGO strumienia zdarzeń harnessu),
  `tokens` / `cost_usd` / `cost_source` (adapter metryk na stanie sesji
  w trakcie). Niczego nie dodaje do promptu ocenianego modelu.
- **`progress.json`** — ten puls przepisany przez `bench attempt` co
  ~15 s z kosztem wycenionym tą samą polityką co po próbie
  (`lib/pricing.ts`). To czytają `bench status` (czynność, `~$`,
  ostrzeżenie o ciszy pulsu > 120 s) i supervisor `bench run` (budżet
  liczony na żywo).
- **`stop.json`** (`reason`, `requested_at`, `by`) — prośba
  o zatrzymanie: pisze ją supervisor `bench run` (wyczerpany budżet,
  `bench run cancel`). `bench attempt` wysyła wtedy SIGINT do `timeout`
  agenta (`<silnik> exec <kontener> sh -c 'kill -INT "$(cat /bench/agent.pid)"'`;
  PID zapisuje `trial.sh`), a gdy agent nie zejdzie w 90 s — zabija
  kontener. Zatrzymana próba jest ZACHOWANA (transkrypt, `patch.diff`,
  metryki — pieniądze wydane) z `attempt.json.stopped` = treść
  `stop.json` i `infra_failure: true`, więc ocena ją pomija. Prośba
  zastana przed startem kontenera kończy próbę bez wydatku.
- **`evaluating.json`** (`started_at`, `timeout_s`, `pid`, `host`) —
  `bench evaluate` pisze go na czas oceny tej próby; żywotność jak
  `running.json`.

Bieg `bench run` trzyma własny stan kolejki w `attempts/.runs/<id>/`
(`run.json`, `events.jsonl`, logi procesów) — katalog sam się ignoruje
i nie jest częścią kontraktu próby.

## Podział dysk / git

- **Commitowalne (KB)**: `attempt.json`, `patch.diff`, `metrics.json`,
  `execution.json`, `signal.json`, `container.log` — pełne metadane
  i diff wystarczają do re-oceny diffowej i triage'u.
- **Tylko dysk**: `workspace/` (`.gitignore`: `attempts/**/workspace/`),
  `agent.log` (`*.log`) i przejściowe `running.json`, `heartbeat.json`,
  `progress.json`, `stop.json`, `evaluating.json`. `workspace/` jest
  bez katalogów `node_modules` (próba biegnie offline, więc pochodzą z
  obrazu zadania — `task.prepare`) i bez głównego `.git` (commit startowy
  z obrazu; zmiany agenta są w drzewie i w `patch.diff`); `bench shell`
  przenosi oba do kopii z obrazu. Kopia nieudana (pełny dysk) jest
  usuwana, a `attempt.json` ma wtedy `workspace_preserved: false`. Backup workspace'ów to osobna
  odpowiedzialność operatora (rsync/dysk); manifestem drzewa jest sam
  zestaw `attempt.json` — wystarcza do skip-logic (`bench attempt`
  dogania braki) i do agregacji.

## Gwarancje

- **Samowystarczalność**: ocena potrzebuje wyłącznie tego katalogu +
  bieżącej instancji (task.yaml odtwarza obraz zadania, gdy nie ma go
  lokalnie). Sędzia-z-narzędziami pracuje na KOPII `workspace/`
  w jednorazowym kontenerze z obrazu zadania (`bench shell --attempt`;
  oryginał zamontowany tylko do odczytu) — kod wyprodukowany przez
  oceniany model nigdy nie wykonuje się na hoście operatora.
- **Ocena tam, gdzie workspace**: metadane i `patch.diff` wędrują
  przez git między maszynami, `workspace/` nie — sędzia-z-narzędziami
  i `bench shell` biegną na maszynie, która wykonała próbę.
- **Nienaruszalność**: żaden proces nie nadpisuje zachowanej próby.
  Re-run (`bench attempt --force` / `--trial-index n --force`) przenosi
  stary katalog do `trial-<n>.superseded-<stempel>/` (pomijany przez
  ocenę i agregację), nowa próba wchodzi na jego miejsce.
- **Wiarygodność metryk**: `metrics.json` pochodzi ze stanu harnessu
  tej próby (OpenCode: `opencode.db`; Claude Code: linia `result` albo
  transkrypt; Codex: `turn.completed` albo rollout — zawsze z pustego na
  starcie katalogu stanu), nie z łańcucha adapter↔provider. Gdy harness
  nie daje wiarygodnego kosztu, runner wycenia tokeny i zapisuje źródło
  (`cost_source`, `pricing_usd_per_mtok`). `"incomplete": true` =
  brak danych — wartości nigdy nie są wymyślane.
- **Harness**: `attempt.json.harness` = `{name, version, route,
  image_id?}` — CLI agenta, jego pinowana wersja
  (`docker/<harness>.version`; Antigravity: `docker/antigravity.pin.json`),
  routing dostawcy (`native` / `openrouter`) i opcjonalnie `image_id` —
  id obrazu CLI (`bench-cli-<nazwa>:…`), z którego pochodzi katalog CLI
  w obrazie próby. Brak `image_id` = próba sprzed obrazów per CLI. Id modelu niesie harness jako
  prefiks (`claude-code:…`, `codex:…`; bez prefiksu = OpenCode), więc
  ten sam model w innym CLI to osobna komórka macierzy. Brak pola =
  próba sprzed harnessów (OpenCode). Pole jest addytywne — `format`
  pozostaje `1`.
- **Obraz**: `attempt.json.image` = tag obrazu zadania
  (`bench-task-<zadanie>:latest`, bez CLI agenta) — na nim działają
  guardy i `bench shell`. Kontener próby startuje z obrazu
  `bench-attempt-<zadanie>-<cli>:latest` (obraz zadania + katalog CLI
  `/opt/bench/cli/<nazwa>`), którego tag nie jest zapisywany; CLI
  identyfikuje `harness.image_id`. W próbach sprzed obrazów per CLI
  `image` wskazuje obraz zadania, który zawierał wszystkie CLI.
- Opcjonalne pola formatu 1 w `attempt.json` obejmują identyfikator
  obrazu środowiska `environment_id`, czas bez zmiany aktywności
  przy ostatnim odczycie pulsu `idle_s` (null przy braku danych)
  i `failure_kind` (`quota`, `signal`, `provider`, `harness`, `container`,
  `stopped`, `timeout`). Timeout pozostaje oceniany. Dane o środowisku
  pomagają wykryć różnice między próbami i nie zmieniają stempla ery.
- **Toolchain** (od 0.47.0): `attempt.json.toolchain` =
  `{id, declared, environment}` — odcisk toolchainu obrazu bazowego
  (`lib/environment.ts` → `toolchainFingerprint`): zmienne `*_VERSION`
  z konfiguracji obrazu (`NODE_VERSION`, `YARN_VERSION`…) i hash
  `environment/` z tagu obrazu (`null` bez `environment/`). Ten sam
  `id` przy innym `environment_id` = ten sam toolchain w przebudowanym
  obrazie (np. release kitu) — bench-analysis pokazuje to jako notkę,
  a różny `id` jako istotną zmianę środowiska. Brak pola = próba sprzed
  0.47.0. Pole jest addytywne — `format` pozostaje `1`; stempla ery nie
  zmienia.
- **Kille sygnałem** (pole addytywne, `format` pozostaje `1`):
  `attempt.json.signal_kills` zawiera wpisy `{attempt, agent_exit,
  signal_name, oom_killed}` dla SIGKILL, również po udanym ponowieniu.
  Inne sygnały, timeouty i zatrzymania na żądanie nie zwiększają
  liczników. Starsze próby mogą nie mieć tego pola. Gdy ginie kontener
  przed zapisem `execution.json`, wpis zawiera `agent_exit: null`
  i dodatkowe `container_exit`. Taka awaria infrastruktury pozostaje
  poza oceną i nie powoduje dodatkowego płatnego podejścia.
  Runner przed usunięciem kontenera odczytuje `State.OOMKilled`.
  Pole `oom_killed` przyjmuje `true`, jeśli silnik zgłosił OOM, `false`,
  jeśli go nie zgłosił, lub `null`, jeśli odczyt się nie udał.
  W `signal.json` odpowiadają im wartości `cause` dla SIGKILL
  (`oom_reported`, `oom_not_reported`, `unknown`). Flaga dotyczy całego
  kontenera. Do odróżnienia przekroczenia limitu próby od braku pamięci
  maszyny silnika potrzebny jest log jądra.
- **Atrybucja awarii**: `infra_failure`/`resource_kill`/`provider_error`
  w `attempt.json` wyłączają próbę z oceny zamiast wliczać zero do
  median; `bench evaluate` pomija je z warningiem. Awaria harnessu to też
  `infra_failure: true` (bez nowego pola): OpenCode nie zna modelu,
  OpenCode odrzucił prośbę o uprawnienie i zamknął sesję (kod 0, zwykle
  pusty diff), albo agent zakończył się kodem ≠ 0 bez żadnego tokenu —
  runner powtarza próbę raz, a gdy awaria wraca, zapisuje powód
  w `container.log`. `stopped` (obiekt
  `{reason, requested_at, by}` albo `null` / brak) = próba zatrzymana na
  żądanie (patrz „Puls, zatrzymanie…"); zawsze idzie w parze
  z `infra_failure: true`. Pole jest addytywne — `format` pozostaje `1`.
- **Harness, który nie schodzi po wyniku**: CLI potrafi wypisać
  zdarzenie końcowe sesji i nie zakończyć procesu (Claude Code 2.1.302
  z subagentami w tle: kilka `{"type":"result"}` z rzędu, potem cisza).
  `trial.sh` uruchamia obok agenta strażnika `docker/session-end.mjs`:
  gdy OSTATNIM zdarzeniem `agent.log` jest zdarzenie końcowe (Claude
  Code `result`, Codex `turn.completed` / `turn.failed`, Antigravity
  `result`; OpenCode — brak strumienia, nie dotyczy), nie ma zadań w tle
  w toku, a log stoi `RESULT_GRACE_S` = 45 s, strażnik wysyła SIGINT do
  `timeout` agenta (jak zatrzymanie z runnera; SIGKILL po 30 s). Próba
  kończy się normalnie: `patch.diff`, metryki i `workspace/` jak zawsze,
  a `execution.json` (i `attempt.json.execution`) dostaje
  `stopped_after_result` = `{result_at, grace_s, result_error, subtype,
  process_wall_s}`. `wall_duration_s` liczy się wtedy do zdarzenia
  końcowego, `process_wall_s` to pełny czas procesu z czekaniem.
  `agent_exit` zostaje prawdziwym kodem po sygnale (zwykle 130), ale
  klasyfikację robi zdarzenie końcowe: bez błędu = zwykłe zakończenie
  (bez retry, bez `infra_failure`), z błędem = zwykłe wykrywanie awarii
  providera / harnessu. Prawdziwe zawieszenie (brak zdarzenia końcowego)
  zostaje po staremu: watchdog runnera po 15 min ciszy, awaria harnessu.
  Pole jest addytywne — `format` pozostaje `1`; `null` / brak = agent
  zszedł sam.
- **Re-klasyfikacja** (`bench attempt --reclassify <katalog próby>`):
  próba zachowana przed 0.46.1 jako zawieszenie harnessu
  (`failure_kind: "harness"`, `infra_failure: true`, `container.log`
  zaczyna się od `awaria harnessu (…): zawieszenie`), choć `agent.log`
  kończy się zdarzeniem końcowym bez błędu. Runner sprawdza strumień tą
  samą funkcją co strażnik (`finalEvent`) i zmienia WYŁĄCZNIE
  `attempt.json`: `infra_failure: false`, bez `failure_kind`,
  `execution.wall_duration_s` z czasu zdarzenia końcowego (Claude Code:
  `duration_ms`), `execution.stopped_after_result` z `source:
  "reclassify"` (`result_at` / `grace_s` nieznane = `null`,
  `process_wall_s` = pierwotny czas), a pierwotna klasyfikacja trafia do
  `reclassified` = `{from: {infra_failure, failure_kind, idle_s,
  execution}, reason, kit_version, at}`. `patch.diff`, `agent.log`,
  `metrics.json` (koszt i tokeny już pochodzą ze zdarzenia końcowego),
  `execution.json` i `container.log` zostają nietknięte. Odmowa (kod 1,
  bez zapisu), gdy brak zdarzenia końcowego bez błędu, awaria jest inna
  niż zawieszenie, `metrics.json` nie pochodzi ze zdarzenia końcowego,
  próba jest w toku albo już przeklasyfikowana. Potem:
  `bench evaluate --attempt <katalog>`.
- **Świadomość dryfu**: `task_hash` w `attempt.json` to hash katalogu
  zadania W CHWILI WYKONANIA; `bench evaluate` porównuje go z bieżącym
  i głośno ostrzega przy rozjeździe (wynik dostaje stempel bieżącej
  definicji — era oceny jest odklejona od ery wykonania).

## Wyniki oceny

Ocena dokłada do katalogu próby `eval-plan.json`, `checks.json`
(guardy — exit codes i logi jako FAKTY), `checks.stamp.json` (z czego
powstały: task_hash, hashe asercji puli, obraz oceny, patch — fold
werdyktu reużywa guardów tylko przy pełnej zgodności), `judge.json` (werdykty
z uzasadnieniem; gdy rubryka deklaruje `checklist` — także `checklist`
`{<id>: {status: hit|partial|miss|null, note}}` i ewentualne
`checklist_problem`, addytywnie, bez wpływu na score) i `result.json`, a kanoniczną kopię
`result.json` + `judge.json` zapisuje w repo:

```
results/<zadanie>/<model-sanitized>/trial-<n>/{result.json, judge.json}
```

To drzewo commituje operator; historię wersji ocen (re-oceny po
kalibracji rubryki) trzyma git. Agregacja (`bench report`) i leaderboard
czytają `results/`, grupując wyniki w ery po stemplach z `result.json` —
nigdy nie mieszając er.
