# Changelog

Konwencja: każdy release (tag) dostaje wpis oznaczony jako **neutralny**
albo **`[scoring-breaking]`**. Release `[scoring-breaking]` zamyka erę
porównywalności wyników — dashboard nie miesza wyników sprzed i po takim
release. Zmiany łamiące schemat `task.yaml` lub `bench.config.yaml` zawsze
są `[scoring-breaking]` i wymagają noty migracyjnej.

## 0.49.0 — 2027-01-02

**Diagnostyka pamięci i ponowień prób.** Neutralny. Bez zmian w regułach
oceny, stemplach ery, domyślnym limicie pamięci ani liczbie płatnych
podejść. Starsze próby pozostają czytelne.

- Runner zatrzymuje i usuwa kontenery prób po ID zapisanym przez silnik.
  Konflikt nazw przy starcie nie przerywa innej próby.
- `bench run status` pokazuje SIGKILL i ponowienia, również w trakcie
  ponowienia. `attempt.json` zyskuje opcjonalne `signal_kills` (format 1).
  Runner zachowuje informację o OOM również po śmierci kontenera przed
  zapisem `execution.json`. Sama flaga silnika nie rozstrzyga, czy zabrakło
  pamięci całej maszynie, czy kontener przekroczył limit.
- `bench doctor` porównuje `defaults.parallel × resources.memory_mb`
  z pamięcią silnika i uwzględnia próby czekające na ocenę. Gdy limit jednej
  próby przekracza pamięć maszyny, wskazuje potrzebę zmiany pamięci lub limitu.

## 0.48.0 — 2026-12-14

**bench-analysis: widok dla zarządu jako domyślny produkt.** Neutralny:
zmiana wyłącznie prezentacji. Bramka zaliczenia, wersja scoringu, prompt
sędziego, rubryki i stemple ery są bez zmian. Zachowane próby i wyniki
pozostają świeże, a JSON `summarize.mjs` dostaje tylko pola addytywne.

- **Dwa widoki z jednego JSON-a.** Nowy widok dla zarządu
  (`summarize.mjs --exec <plik.html> [--editorial <plik.json>] [--lang en|pl]`,
  renderer `executive.mjs` w katalogu skilla) to preferowany produkt
  analizy. Zawiera nagłówek-wniosek, policzoną linię „wynik wstępny /
  potwierdzony”, cztery liczby na model (zaakceptowane wyniki; pokrycie
  listy kontrolnej, tylko gdy rubryka ją deklaruje; jakość zaakceptowanej
  pracy /100; koszt zaakceptowanego wyniku, ekwiwalent API, „nieznany”,
  gdy próba nie zapisała kosztu, nigdy $0). Dalej są karty zadań z paskiem
  na model, powody odrzuceń prostymi słowami, pewność, rekomendacja i
  stopka metody. Widok szczegółowy (`--html`, wspólny szablon
  leaderboardu) zostaje dla inżynierów i diagnozy. Oba renderują się z
  tego samego obiektu w jednym biegu, więc ich liczby nie mogą się
  rozjechać.
- **Nazwy z danych, nie kody.** Nazwa modelu pochodzi z
  `identity.underlying` (`anthropic/claude-opus-5.5` → „Claude Opus 5.5”,
  z pisownią producentów: GPT, seria o, DeepSeek…). CLI i dostęp pochodzą
  z prefiksu `identity.model` i `auth`. Strona nie pokazuje id profili,
  slugów, numerów prób, p-wartości, stempli ery ani surowych linii
  `[bench] FAIL`.
- **Ogólny wobec rodzajów zadań.** Sekcja wymagająca danych pojawia się
  tylko wtedy, gdy dane istnieją. Obsługuje N modeli (wybór i każdy rywal
  z `verdict.comparisons`) oraz jeden model („zmierzony, nie ma z czym
  porównać”). Stałe teksty w jednej tabeli: `en` (domyślny) i `pl`.
- **Plik redakcyjny** (`EDITORIAL.md`). Wszystkie pola są opcjonalne.
  Zawiera nagłówek, lead, tytuły i pytania zadań, nazwy modeli, nadpisania
  etykiet, opis porażek wg zadania, nazwy sprawdzenia albo kategorii,
  pewność, rekomendację, stopkę oraz policzone `{placeholdery}`. Liczby
  wnosi wyłącznie JSON. Linia pewności, ostrzeżenia wstrzymujące werdykt
  i linia ważności są zawsze policzone. Nowa twarda zasada 15: proza
  dodaje słowa, nigdy fakty.
- **Backlog: opcjonalne pole `Title`.** To nazwa zadania prostym językiem.
  Razem z pierwszym zdaniem `Description` jest tytułem i pytaniem karty
  zadania. JSON dostaje addytywne `tasks[].title`, `tasks[].question` i
  `tasks[].class`. bench-create-task proponuje `Title` przy zleceniu.
- SKILL.md: procedura kończy się widokiem dla zarządu (szkic pliku
  redakcyjnego z policzonego JSON-a, pytanie o nagłówek, render, widok
  szczegółowy w drugiej kolejności). Zasada „jednej prezentacji” opisuje
  teraz uczciwie dwa widoki.

## 0.47.0 — 2026-12-14

**bench-analysis zaczyna od pytania i renderuje to, co zadeklarowano.**
Neutralny — bramka zaliczenia, wersja scoringu, prompt sędziego i stemple
ery bez zmian dla istniejących rubryk; zachowane próby i wyniki pozostają
świeże. Analiza nie zna rodzajów zadań: wszystko, czego potrzebuje widok,
deklaruje rubryka albo backlog, a zadanie bez deklaracji wygląda jak dotąd
(test zgodności wstecz porównuje wyjście z zamrożonym 0.46.2).

- **Werdykt od pytania.** JSON i strona zaczynają się od `verdict`:
  pytanie (pole `Decision` z `tasks/backlog.md` zadań w zakresie albo
  `--question`), wstępna odpowiedź z osi skuteczność → jakość → cena,
  porównania wybranego modelu z rywalami, pewność z powodami i „co by to
  obaliło”: ile wspólnych zadań rozstrzyga obserwowaną różnicę oraz
  komórka najbliższa zmiany (próba, której ocena leży najbliżej progu, w
  szumie sędziego albo z czerwonym wymogiem). Narracja (`verdict.narrative`)
  składa się wyłącznie z policzonych pól.
- **Fasety jakości z deklaracji.** Rubryka może zadeklarować `facets`
  (kryteria porównywane ponad zadaniami). Bez deklaracji fasetami jest
  blok jakości kodu (`scope-discipline`, `convention-fit`, `diff-economy`,
  `tests-for-change`), jak dotąd. Metryki kodu (rozmiar wobec referencji,
  linie testów, pliki poza referencją) liczą się tylko dla zadań z
  referencyjną zmianą kodu. Decyduje o tym opcjonalne pole backlogu
  `Reference kind` (domyślnie `code`). Gdzie indziej mają `null` i są
  ukryte, nie zerowe.
- **Lista kontrolna rubryki** (`checklist`: `[{id, label}]`). Sędzia
  raportuje każdy punkt jako `hit` / `partial` / `miss`: runner dopisuje
  sekcję listy do promptu, a `judge.json` dostaje addytywne pole `checklist`
  (i `checklist_problem`). Lista nie wchodzi do score. bench-analysis
  rysuje heatmapę punkty × próby i liczy trafienia per model oraz punkty
  pudłowane przez model w każdej próbie. **Migracja:** dodanie `facets`
  albo `checklist` to zmiana rubryki. Wymaga bumpu `version` i re-oceny
  zachowanych prób (`bench evaluate`, bez nowych prób), co otwiera nową erę
  dla zadań tej rubryki. To decyzja instancji. Rubryki bez tych kluczy
  działają bez zmian.
- **Taksonomia porażek** (`failures`): `substance` (sędzia poniżej progu),
  `requirement` (czerwony guard z wagą przy sędzi ≥ progu), `both`,
  `other`. Próby wykluczone (`infra` / `quota` / `stopped`) liczone są
  osobno. Powód to własna linia guarda `[bench] FAIL <check>: …` z
  `checks.json` albo najniższe kryterium sędziego, obok oceny sędziego.
  Guard `-pr` opisuje się komentarzem nagłówka swojego `check.yaml`.
- **Ostrzeżenia wg wpływu.** `attempt.json` dostaje addytywne pole
  `toolchain` (deklaracje `*_VERSION` obrazu bazowego i hash
  `environment/`). Inny toolchain to `material`: blokuje werdykt. Ten sam
  toolchain w przebudowanym obrazie to notka (`health.notes`). Próby sprzed
  0.47.0 bez zapisu przy różnych obrazach to `unverified`: blokuje, z jasnym
  opisem, do czasu potwierdzenia operatora flagą `--environment-verified`.
  `health.items` porządkuje wszystkie pozycje od największego wpływu.
- Rubryka: `bench validate` odrzuca `facets` spoza `weights` i błędne
  punkty `checklist`. RUBRIC_AUTHORING.md opisuje deklaracje z trzema
  przykładami (bugfix, research, code review), a BUILD.md i
  BACKLOG_TEMPLATE.md mówią, kiedy je stosować.

## 0.46.2 — 2026-12-14

**Wyczerpany limit subskrypcji Antigravity to przerwanie quota, nie awaria
harnessu.** Neutralny — bramka zaliczenia, wersja scoringu i stemple ery
bez zmian; zachowane próby i wyniki pozostają świeże.

- **Adapter quota dla Antigravity** (`lib/antigravity-quota.ts`). agy
  1.5.30 kończy sesję zdarzeniem `result` ze statusem `ERROR`
  („Individual quota reached. … Resets in 5s.") i linią `AGY_ERROR`
  z `RESOURCE_EXHAUSTED` na stderr. Dotąd runner brał to za awarię
  harnessu: od razu powtarzał próbę na ten sam limit, a potem bezpiecznik
  wstrzymywał cały bieg, także próby innych kont. Teraz to potwierdzone
  przerwanie `quota` (wyłącznie z wyjścia CLI w katalogu próby, nie
  z workspace'u): bez retry, `failure_kind: "quota"`, reset z
  `Resets in …` (`5s`, `3h6m59s`, `2d3h`; nieczytelny = wznowienie
  ręczne). Supervisor archiwizuje próbę do `trial-N.quota-<UUID>/`, nie
  wyzwala bezpiecznika i wznawia ją po resecie tylko dla tego konta;
  status pokazuje czas resetu, limit 3 przerwań na próbę zostaje.
  Samodzielny `bench attempt` archiwizuje sam i nie startuje kolejnych
  prób tego konta.
- **Komunikat quota jako odpowiedź.** Nowsze agy wysyłają go czasem jako
  zwykłą odpowiedź udanej tury. Liczy się tylko odpowiedź, która CAŁA
  jest tym komunikatem, w sesji z najwyżej 2 krokami narzędzi; raport,
  który wspomina 429 czy limity, pozostaje wynikiem modelu.
- **Pozostały limit przed startem.** Punkt kontrolny `bench run` (pole
  `quota` w `--json`) i `bench doctor` pokazują dla profili Antigravity
  pozostały limit 5-godzinny i tygodniowy z `agy usage --json` (bez
  rozmowy, bez zużycia limitu). Informacyjnie — nigdy nie blokuje;
  nieczytelny wynik to „quota unverified".
- Budżet biegu nie traktuje nieznanej dopłaty przerwania quota jako
  nieznanego wydatku (przerwania dotyczą wyłącznie kont subskrypcji,
  tak jak zakończone próby subskrypcyjne).
- Schemat `attempt.json` przyjmuje `failure_kind: "quota"`.

## 0.46.1 — 2026-12-14

**Harness, który nie schodzi po wyniku sesji, to zwykłe zakończenie.**
Neutralny — bramka zaliczenia, wersja scoringu i stemple ery bez zmian;
zachowane próby i wyniki pozostają świeże.

- **Strażnik końca sesji.** Claude Code 2.1.302 w sesji z subagentami
  w tle potrafi wypisać końcowe zdarzenie `result` i nie zakończyć
  procesu. Dotąd próbę zatrzymywał dopiero watchdog runnera po 15 min
  ciszy i zapisywał ją jako awarię harnessu (`infra_failure`), retry
  wisiał tak samo, a bezpiecznik wstrzymywał cały bieg — mimo skończonej
  pracy. Teraz `trial.sh` uruchamia obok agenta `docker/session-end.mjs`:
  gdy ostatnim zdarzeniem strumienia jest zdarzenie końcowe (Claude Code
  `result`, Codex `turn.completed`/`turn.failed`, Antigravity `result`),
  bez zadań w tle w toku, a log stoi 45 s (`RESULT_GRACE_S`), agent
  dostaje SIGINT. Próba kończy się normalnie z wynikiem ze zdarzenia:
  `execution.stopped_after_result` (`result_at`, `grace_s`,
  `result_error`, `subtype`, `process_wall_s`), `wall_duration_s` do
  zdarzenia końcowego. Prawdziwe zawieszenie (bez zdarzenia końcowego)
  działa jak dotąd. Obraz bazowy przebudowuje się raz (nowy plik w
  `docker/`).
- **`bench attempt --reclassify <katalog próby>`** — próba zachowana
  wcześniej jako takie zawieszenie przechodzi na zwykłe zakończenie tą
  samą logiką co strażnik, z pierwotną klasyfikacją w
  `attempt.json.reclassified` (`from`, `reason`, `kit_version`, `at`).
  Zmienia tylko `attempt.json`; `patch.diff` i metryki zostają. Odmawia,
  gdy strumień nie kończy się zdarzeniem końcowym bez błędu. Potem
  `bench evaluate --attempt <katalog>` (ATTEMPT_FORMAT.md).
- Schemat `attempt.json` przyjmuje `failure_kind: null` i luźny obiekt
  `reclassified` (także ślad ręcznej re-klasyfikacji).

## 0.46.0 — 2026-12-13

**Subskrypcje CLI (eksperymentalnie), punkt kontrolny startu i osobne
obrazy CLI.** Neutralny — bramka zaliczenia, wersja scoringu i stemple
ery bez zmian; zachowane próby i wyniki pozostają świeże. Zmienia się
interfejs `bench run` (niżej).

- **Subskrypcje — eksperymentalne.** Claude Code, Codex i Google
  Antigravity (`agy`) mogą wykonywać próby i sędziować na loginie
  subskrypcji w kontenerze: `bench login <cli>`, profil z
  `auth: subscription`, `judge.mode: subscription`. Sprawdzone na
  atrapach i na prawdziwych CLI bez loginu (flagi, pola wyniku,
  komunikaty braku logowania); pełny bieg na prawdziwym koncie nie był
  jeszcze potwierdzony. Wykrywanie wyczerpanego limitu konta nie jest
  zaimplementowane. Przełączenie sędziego na `judge.mode: subscription`
  to nowa ścieżka oceny, czyli nowa era.
- **Punkt kontrolny zamiast `--dry-run`.** `bench run` raportuje READY
  albo NOT READY i czeka na `--confirm <kod>`. `--dry-run` i prognoza
  kosztu są usunięte. Wszystkie blokady (klucze, silnik, loginy, środki,
  dowody zadań) wychodzą w jednym przejściu. `--json` daje jeden obiekt
  ze statusem, kodem potwierdzenia i blokadami. Kody wyjścia: 10 = READY,
  czeka na potwierdzenie; 3 = wśród blokad są środki OpenRouter; 1 =
  inne NOT READY. `bench attempt --plan-out` jest usunięte.
- **Odrzucone logowanie w trakcie biegu** to awaria środowiska, nie
  wynik modelu: bez ponowienia, bezpiecznik wstrzymuje bieg, a powód
  wskazuje `bench login <cli>` i `bench run resume <id>`.
- **Obrazy.** `bench-base` nie zawiera już CLI agentów. Każde CLI ma
  własny obraz (`bench-cli-<nazwa>`), guardy biegną na obrazie zadania
  bez CLI, a próba na obrazie zadania z jedną warstwą CLI. Bump pinu
  jednego CLI przebudowuje tylko to CLI; budowane są tylko CLI potrzebne
  w biegu. Pierwszy bieg po aktualizacji buduje obrazy od nowa (sieć,
  kilka minut). `attempt.json` zapisuje `harness.image_id`.
- **Antigravity.** Pin (wersja, build, sumy) żyje w
  `antigravity.pin.json`; archiwum pobiera i weryfikuje host, a wolumen
  logowania trzyma wyłącznie poświadczenia.
- **`bench doctor`** sprawdza DNS z wnętrza kontenera i podaje naprawę
  (dla colimy: `docker.dns` w `colima.yaml`).
- **Wydania** wymagają zielonego płatnego e2e na wydawanym commicie
  (`release.mjs`; awaryjnie `--skip-paid-e2e`). Pull requesty zostają
  offline.

## 0.45.1 — 2026-12-13

**`bench doctor` rozpoznaje colimę.** Neutralny — bez zmian scoringu,
stempli ery i formatu prób.

- Gdy silnik nie odpowiada, a docker wskazuje na colimę (socket
  `~/.colima/<profil>/` w `DOCKER_HOST` albo kontekst `colima[-<profil>]`),
  doctor i runner podpowiadają `colima start --profile <profil>` zamiast
  Docker Desktop / `podman machine start`. Colima w PATH bez wskazania
  dockera dostaje ogólne `colima start`.
- Za mała pamięć VM colimy: podpowiedź `colima stop && colima start
  --memory <GiB>` z zapasem ponad `resources.memory_mb`.

## 0.45.0 — 2026-12-12

**Wiarygodność pomiaru przed uruchomieniem i podczas analizy.**
Neutralny dla bramki zaliczenia, wersji scoringu i stempli ery.
Korekta wykluczeń może zmienić historyczne agregaty, gdy zachowana
próba sygnalizuje awarię dostawcy mimo zapisanego wyniku.

- Zadania z PR wymagają SHA zmergowanej zmiany. Runner sprawdza pin,
  referencję oraz wersje narzędzi Node przed płatną próbą.
- Po pierwszej rundzie zadania ruszają powtórzenia. Status i analiza
  wskazują powtarzające się timeouty i porażki guarda na wielu modelach.
- Awaria dostawcy po ponowieniu wyklucza ocenę. Kod sygnału ma
  pierwszeństwo przed diagnostyką OpenCode. Zachowane próby i wyniki
  pozostają bez zmian.

## 0.44.0 — 2026-12-12

**Środki dostawcy, awarie środowiska i jakość zaliczonych prób.**
Neutralny — bez zmian bramki zaliczenia, stempli ery i formatu prób.

- Runner sprawdza limit klucza i kredyty OpenRouter dla wybranych tras
  i sędziego. Przy awarii środowiska wstrzymuje zlecanie do wznowienia.
- Opcjonalny obraz instancji, cache Go i wykrywanie zawieszenia CLI
  ułatwiają pomiary w dużych repozytoriach.
- Analiza porównuje skuteczność, jakość zaliczonych prac i koszt API.
  Zachowuje osobną kwotę wydatków. Zmiana istniejącej rubryki wymaga
  nowej wersji i ponownej oceny zachowanych prób.

## 0.43.0 — 2026-12-12

**Profile modeli i rozliczenia prób.** Neutralny — scoring, próg
zaliczenia, sędzia i stemple ery pozostają bez zmian. Dotychczasowe
identyfikatory modeli i zachowane wyniki API działają bez migracji.

- Opcjonalne `model_profiles` łączą konkretny model z `auth: api_key`
  lub `auth: subscription`. Nazwa profilu identyfikuje osobną historię.
  Subskrypcje Claude Code i Codexa obsługuje na razie tylko symulacja
  `bench run --dry-run` przy założeniu pełnego pokrycia. Próba wykonania
  takiego planu kończy się przed startem, bez przełączenia na klucz.
- Kontener próby dostaje klucz wybranego dostawcy. Dla własnego dostawcy
  OpenCode `acme/model` użyj `ACME_API_KEY`. Profile OpenCode wymagają
  usunięcia `OPENCODE_CONFIG_CONTENT`. Bezpośrednie ID nadal pozwalają
  użyć konfiguracji JSON wybranego dostawcy.
- Budżet i projekcja używają `paid_usd`. Raporty pokazują dodatkowy
  wydatek osobno od porównawczego kosztu API i opłat sędziego.
  Nieznana projekcja płatnych prób blokuje start z limitem.
- README template’u i nowych instancji zawierają przykład profili.
  AGENTS.md i skille opisują symulację, dobór profilu i raportowanie
  kosztów. Istniejące pliki README i konfiguracje pozostają bez zmian.

## 0.42.0 — 2026-11-27

**Pierwszy bieg kursu bez obejść: awarie harnessu nie udają porażek
modelu.** Neutralny — formuła scoringu, schematy, stemple ery
i `SCORING_VERSION` bez zmian. Uwaga o porównywalności: próby OpenCode
wykonane starszym kitem mogły skończyć się awarią harnessu zapisaną jako
zwykły FAIL (pusty diff po odrzuconym uprawnieniu, próba 1 s z $0.00) —
takie próby warto powtórzyć (`bench attempt <zadanie> <model>
--trial-index <n> --force`). Obraz prób przechodzi na Node 26, więc
obraz zadania dostaje nowe id i guardy liczą się od nowa przy
najbliższej ocenie.

#### Runner — próby

- **OpenCode z pełnymi uprawnieniami** (`docker/trial.sh`):
  `opencode run --auto`. Bez tego prośba o uprawnienie (np.
  `external_directory`, gdy model szuka `AGENTS.md` poza `/workspace`)
  była odrzucana automatycznie, sesja kończyła się kodem 0 z pustym
  diffem, a runner zapisywał FAIL modelu. Claude Code i Codex miały
  pełne uprawnienia od początku.
- **Modele i ceny deklarowane OpenCode przez runner**
  (`lib/opencode-config.ts`): próby OpenCode dostają
  `OPENCODE_CONFIG_CONTENT` z każdym modelem OpenCode biegu, ceną
  z `pricing` albo katalogu OpenRouter i limitami z katalogu. Koniec
  z `ProviderModelNotFoundError` ("UnknownError … Unexpected server
  error") dla id spoza katalogu OpenCode i z `cost_usd: 0` przy realnych
  tokenach. `OPENCODE_CONFIG_CONTENT` operatora zostaje u władzy: jego
  klucze nadpisują deklarację runnera, runner dopisuje resztę; treść,
  która nie jest obiektem JSON, idzie bez zmian, z ostrzeżeniem.
- **Awaria harnessu = `infra_failure`**, nie wynik modelu: OpenCode nie
  zna modelu, OpenCode odrzucił prośbę o uprawnienie, albo agent
  zakończył się kodem ≠ 0 bez żadnego tokenu. Jedno retry (pierwsze
  podejście w `harness-error-attempt-1/`); gdy awaria wraca, próba jest
  wyłączona z oceny, a powód stoi w pierwszej linii `container.log`.
  Bez nowego stanu wyniku.

#### Runner — bieg i budżet

- **`bench run --dry-run`**: plan i projekcja bez startu biegu (kod 0 —
  mieści się w budżecie, 3 — nie).
- **Odmowa startu mówi, co zrobić**, gdy projekcję zawyża SZACUNEK prób
  bez historii: ile prób jest szacunkiem i ścieżka "to samo polecenie
  z `--trials 1`, potem z docelowym `--trials`" z projekcją pierwszego
  kroku. Stały prior tokenów (`TOKEN_PRIOR`) zostaje — przed pierwszą
  próbą runner nie wie o zadaniu nic, co uczciwie skalowałoby koszt.

#### Runner — środowisko

- **macOS + colima / podman machine**: systemowy TMPDIR
  (`/var/folders/…`) nie jest montowany do VM silnika i każda ocena
  padała na `ENOENT … /bench/out/eval-plan.json`. Runner używa wtedy
  `<instancja>/.bench-tmp/`; TMPDIR wskazany przez operatora zostaje.
  Linux bez zmian.
- **`bench doctor`**: nowa pozycja "TMPDIR w kontenerze" — próbny
  kontener montuje katalog z TMPDIR; niewidoczny = BRAK.
- **Node 26**: obraz prób `node:26-bookworm-slim`; `engines` runnera
  i `bench doctor` wymagają Node >= 26 na maszynie operatora; CI
  i workflowy instancji na Node 26. `--experimental-strip-types`
  zostaje (Node 26 przyjmuje flagę bez ostrzeżenia).

#### evaluation-pool — szablon `static/lint`

- Repo npm bez `package-lock.json` / `npm-shrinkwrap.json`: `npm install
  --no-package-lock` zamiast `npm ci` (które kończyło się EUSAGE
  i czerwonym guardem na czystym pinie); paczka bez zależności nie
  instaluje niczego. **Migracja:** `evaluation-pool/` to strefa
  instancji — `bench-kit update` jej nie rusza; w istniejącej instancji
  przenieś zmianę ręcznie (zmiana asercji przy istniejących wynikach
  zamyka erę zadań, które jej używają).

#### Skille

- **bench-status**: rozgrzanie obrazu w tle bez `nohup` (w sesji agenta
  `nohup` potrafi nie wystartować i nic się nie buduje) —
  `(node … doctor --warm --offline > .bench-warm.log 2>&1 < /dev/null &)`.
- **bench-evaluate**: `--dry-run` i ścieżka pierwszego biegu przy odmowie
  z szacunku.
- **bench-analysis** (`EXPLAIN.md`): wiersze diagnozy dla awarii harnessu.

#### Raport HTML (szablon wspólny)

- Baner wniosku renderuje się dla bieżącej ery każdego zadania
  (`eraHtml` nie dostawał nazwy zadania).
- Wiersz "↕ tych modeli ta próba nie rozróżnia" pojawia się także przy
  jednym paśmie — remis dwóch modeli jest widoczny na stronie.
- Link do `data.json` w stopce tylko tam, gdzie plik powstaje
  (`bench leaderboard`); raport bench-analysis to jeden plik.

## 0.41.0 — 2026-10-29

**bench-analysis: strona pokazuje, jak oceniane było każde zadanie.**
Neutralny — scoring, ery i rubryki bez zmian; zmienia się wyłącznie
prezentacja i wyjście `summarize.mjs`.

#### bench-analysis

- Karta "Jak oceniane jest to zadanie" w sekcji każdego zadania:
  zasada zaliczenia jednym zdaniem, tabela model × (bramki + kryteria
  sędziego z wagami) — ile prób przeszło każdą bramkę, mediana każdego
  kryterium — i pod nią opis każdej bramki i kryterium wprost na stronie
  (pełne brzmienie kryterium w dymku nagłówka).
- `summarize.mjs` czyta `task.yaml`, rubrykę zadania,
  `results/**/judge.json` i `attempts/**/checks.json`; w JSON-ie nowe
  pola `tasks[].evaluation` i `tasks[].models[].breakdown`.
- `SKILL.md`: opis karty i nowych wejść.

#### Szablon leaderboardu (wspólny)

- Karta kryteriów renderuje się tylko, gdy dane ją podają (bench-analysis);
  `bench leaderboard` wygląda jak dotąd.
- Poprawiona kopia niezawodności: nagłówek "Niezawodność (co najmniej)",
  nowe objaśnienie z przykładami (3/3 → 0.44, 10/10 → 0.72), baner
  wniosku mówi "niezawodność co najmniej" zamiast "ostrożna ocena".

## 0.40.0 — 2026-10-29

**bench-create-task: ukryty guard odporny na uprawnioną zmienność.**
Próba, która robi to, o co prosi `prompt.md`, przechodzi guard także
wtedy, gdy zbudowano ją inaczej niż referencję tam, gdzie prompt
zostawił swobodę. Guard dalej jest fail-to-pass i ścisły wobec
żądanego zachowania — znikają fałszywe negatywy, nie ostrość.

#### bench-create-task

- `SKILL.md`, zasada 3: ukryte testy sprawdzają tylko to, o co prosi
  prompt. Każda asercja ma źródło w zdaniu `prompt.md` albo w zachowaniu
  pinu; decyzje referencji (przypadek brzegowy, którego prompt nie
  rozstrzyga, kolejność wywołań, dokładny tekst) trafiają do promptu,
  są luzowane albo odpadają — z zapisem w raporcie.
- `MINING.md` §3 "Coupling and shape": obok nazw wprowadzonych przez
  zmianę klasyfikacja kształtu (`call-order`, `call-count`,
  `exact-error`, `exact-copy`, `dom-structure`, `snapshot`) na kontrakt
  (prompt podaje go dosłownie) albo przypadek (luzować).
- `BUILD.md` krok 5 (nowy): audyt asercja → zdanie promptu, z listą
  przypadków brzegowych, w których chowają się decyzje referencji
  (puste wejście, "all", limity, stan częściowo załadowany, ścieżki
  błędów, kolejność), i dozwolonymi technikami luzowania skopiowanych
  testów (wolno tylko poszerzyć zbiór implementacji zgodnych z promptem;
  przypadek dalej czerwony na pinie; każda edycja z komentarzem
  `bench:` i wierszem w raporcie). Kroki 5–8 przesunięte na 6–9.
- `BUILD.md`, nowa sekcja "After the first run": porażki skupione na
  jednym ukrytym przypadku u wielu modeli przy wysokiej ocenie sędziego
  to podejrzenie błędu zadania. Domyślnie poprawka puli + re-ocena
  zachowanych prób (asercje puli nie wchodzą do klucza ery, więc
  re-ocenę trzeba zlecić); zmiana promptu to nowy `task_hash` i nowe
  próby (`bench attempt --tasks <zadanie> --force`).
- `REPORT_TEMPLATE.md`: sekcja **Guard audit** (asercja → źródło →
  decyzja, edycje testów z powodem, przypadek najmniej pewny na start
  pierwszego biegu); `BACKLOG_TEMPLATE.md`: decyzje kształtu w **Hidden
  tests**.
- `mine-prs.mjs`: pole `shape` w `scan --json` / `show` / `emit`
  (`meta.json`) — dodane linie testów przypinające kształt, z
  plik:linia; tekst błędu/UI i selektory liczą się tylko, gdy wprowadził
  je kod zmiany (literał z pinu i dane fixture'a nie są flagowane).
  Cache sprzężenia przelicza się sam (nowa wersja skryptu).

#### bench-evaluate

- Krok 4: porażki skupione na jednym ukrytym przypadku przy wysokiej
  ocenie sędziego są zgłaszane jako możliwy błąd zadania z odesłaniem
  do bench-create-task (BUILD.md, "After the first run").

#### Migracja

Brak. Scoring, schematy i istniejące zadania bez zmian; nowa procedura
dotyczy zadań budowanych od tej wersji. Istniejące zadania można
przejrzeć krokiem 5 — poprawka samej puli to re-ocena, nie nowy bieg.

## 0.39.0 — 2026-10-29

**`bench run`: bieg macierzy pod nadzorem w tle.** Agent nie blokuje tury
na długim biegu, crash jednego procesu nie zabiera macierzy, a postęp —
kolejka, faza, czynność agenta, koszt na żywo, powód czekania — widać
w każdej chwili. Zastępuje procedurę "jedna próba = jeden subagent"
z 0.38.0: izolacja procesów żyje teraz w runnerze, nie w subagentach LLM.

#### runner

- Nowa komenda `bench run`: plan i projekcja kosztu, bramka budżetu
  przed startem (projekcja > budżet = odmowa, kod 3), supervisor
  odłączony od terminala, powrót z id biegu od razu. Stan kolejki
  w `attempts/.runs/<id>/` (`run.json`, `events.jsonl`, logi procesów).
  `bench run status [--json|--watch]`, `list`, `pause|resume|cancel`;
  `bench run resume <id>` po śmierci supervisora odtwarza stan z dysku
  (adoptuje próby w toku, ocenia zachowane, resztę kolejkuje).
- Supervisor: obrazy raz na bieg (`bench attempt --prepared`), osobny
  proces `bench attempt --trial-index n` na próbę, `bench evaluate
  --attempt` zaraz po każdej zachowanej próbie (osobna pula,
  `--eval-parallel`), dopuszczenie wg wolnej pamięci maszyny silnika,
  kolejność trial-major (bieg ucięty budżetem mierzy każdą komórkę),
  budżet liczony na żywo (zakończone + puls prób w toku) — przekroczenie
  kończy zlecanie i zatrzymuje próby w toku. Kontener procesu, który
  zginął, jest sprzątany.
- Puls próby: `trial.sh` uruchamia `heartbeat.mjs` co 20 s →
  `heartbeat.json` (czas, liczba zdarzeń, ostatnia czynność z własnego
  strumienia harnessu, tokeny/koszt w trakcie); `bench attempt`
  przepisuje go do `progress.json` z wyceną jak po próbie. Nic nie
  trafia do promptu ocenianego modelu.
- Zatrzymanie próby: `stop.json` → SIGINT do `timeout` agenta
  (`/bench/agent.pid`), po 90 s kill kontenera. Zatrzymana próba jest
  zachowana z nowym polem `attempt.json.stopped` (addytywne, `format`
  zostaje 1) i `infra_failure: true` — bez oceny.
- Kontener próby ma nazwę (`running.json.container`, `attempt`);
  `bench evaluate` pisze `evaluating.json` na czas oceny.
- `bench status`: czynność, `~$` i ostrzeżenie o ciszy pulsu (> 120 s)
  dla prób w toku, lista ocenianych prób, aktywne biegi `bench run`,
  "następny krok" kieruje do `bench run`; `--wait` liczy oceny w toku
  (`--until-evaluated` czeka na ich koniec), marker supervisora
  odświeżany co godzinę (biegi dłuższe niż 6 h).
- `bench changes` pomija pliki przejściowe prób (heartbeat / progress /
  stop / evaluating.json) i nie zwija przez nie `git add` do katalogu;
  `.gitignore` szablonu je wyklucza.

#### bench-evaluate

- Krok 3: `bench run` w tle zamiast fal subagentów, briefu
  i `attempts/.logs/` — start, raport id, na "jak idzie?"
  `bench run status --json`, nigdy blokowanie tury.
- Krok 4: ocena jest automatyczna; gołe `bench evaluate` służy
  re-ocenie.
- Zasada 1: bramkę budżetu egzekwuje `bench run` (kod 3 = pytanie do
  użytkownika).

#### Migracja

Brak dla danych: format prób i wyników bez zmian (`stopped` addytywne),
scoring bez zmian. Instancje z `.gitignore` sprzed 0.39.0 mogą dopisać
`attempts/**/{heartbeat,progress,stop,evaluating}.json` i
`attempts/**/*.tmp` — `bench changes` i tak je pomija. Obraz bazowy
przebuduje się sam (nowy `heartbeat.mjs`).

## 0.38.0 — 2026-10-29

**bench-evaluate: jedna próba = jeden subagent.** Awaria jednego procesu
nie zabiera już całej macierzy.

#### bench-evaluate

- Krok 3 (Run): każda próba (zadanie × model × próba) biegnie w osobnym
  subagencie (tania klasa: Sonnet/Haiku/Flash) — `bench attempt
  --trial-index n` w tle, `bench status --wait`, potem `bench evaluate
  --attempt <próba>` i jedna linia raportu. Narzędzie bez subagentów:
  osobny proces `bench attempt` na próbę z tym samym briefem.
- Fale po `defaults.parallel`; pierwsza fala ma po jednej próbie na
  zadanie, żeby obraz zadania budował się raz.
- Budżet pilnuje agent główny: projekcja z `bench status` przed pierwszą
  falą, suma raportowanych kosztów po każdej, brak kolejnych fal po
  przekroczeniu `defaults.max_cost_usd`.
- Krok 4 (Evaluate): ocena per próba wewnątrz subagenta; gołe
  `bench evaluate` służy już tylko re-ocenie wszystkich zachowanych prób.
- Powód: runner izolował błędy prób wewnątrz jednego procesu, ale
  śmierć procesu (crash, zabita powłoka, zawieszenie) kończyła całą
  macierz.

#### Migracja

Brak. Runner, formaty prób i wyników bez zmian; scoring bez zmian.

## 0.37.0 — 2026-10-29

**Bez pola Human time i bez horyzontu czasowego.** Pole zlecenia, którego
nic poza jedną metryką nie czytało, i ta metryka znikają.

#### bench-create-task

- `BACKLOG_TEMPLATE.md`: usunięte pole **Human time**; `MINING.md` nie
  każe go już szacować przy pisaniu zleceń.

#### bench-analysis

- `summarize.mjs` nie liczy `horizons` (wyjście JSON nie ma tego klucza),
  `analytics.mjs` nie ma `timeHorizon`, a `parseBacklogMeta` zwraca samą
  klasę. Z `SKILL.md` znika zdanie o horyzoncie w narracji.
- Powód: horyzont wymagał ≥5 zadań o rozpiętości ≥4×, więc w typowej
  instancji był null, a minuty pod nim były w praktyce szacunkiem z
  rozmiaru diffu. Pole kosztowało pytanie przy każdym zleceniu.

#### Migracja

Brak. Istniejące wpisy `Human time` w `tasks/backlog.md` są ignorowane
(można je zostawić albo usunąć). Scoring, guardy, sędzia i ery bez zmian.

## 0.36.0 — 2026-10-28 [scoring-breaking]

**Budowa zadania jest statyczna, a ocena to komendy runnera.** Dwa skille
uproszczone do ścieżki, która daje większość wartości.

#### bench-create-task

- Budowa kończy się na plikach zadania, rubryce, raporcie i zielonym
  `bench validate`. Bez `bench assert`, `bench judge`, smoke runu,
  bramki partii, pustych/probe diffów i celowych złamań.
- Jedynym źródłem zadań są zmergowane PR-y z testami. Usunięte:
  `TASK_AUTHORING.md` (scalony w krótki `BUILD.md`), `INTERVIEW.md`,
  `REFRESH.md`, `REFRESH_PR_TEMPLATE.md`; nowe zadania bez overlayów
  i bez `expires`.
- `BACKLOG_TEMPLATE.md`, `REPORT_TEMPLATE.md` i `MINING.md` skrócone.
- Runner: `bench backlog` nie ma etapu `built` (`ready` = jest
  `task.yaml`), `bench changes` nie wymaga sekcji „Batch gate”.

#### bench-evaluate

- Przed pierwszą próbą nowego zadania jeden
  `bench validate --assert --tasks <nowe>` (guardy repo zielone,
  `tests/<zadanie>-pr` czerwony); zadanie czerwone nie wchodzi do
  macierzy.
- Ocena to `bench evaluate` (guardy + sędzia API na diffie). Usunięte:
  `RATE_ATTEMPT.md` (sędzia-agent per próba), `JUDGE_DIAGNOSTICS.md`,
  `WIRING.md`, `WIRING_PR_TEMPLATE.md`. Strategia prób i interpretacja
  wyników należą do bench-analysis.

#### Dlaczego `[scoring-breaking]`

Domyślne `judge.mode` w schemacie i w `bench.config.yaml` to teraz
`api` (było `agent`). Ścieżka oceny jest częścią ery, więc wyniki
ocenione sędzią-agentem pokażą się jako nieświeże („ścieżka oceny
agent→api”). **Migracja:** re-ocena zachowanych prób `bench evaluate
--overwrite-judged` (bez nowego biegu) albo jawne `judge.mode: agent`
w `bench.config.yaml`, żeby zostać w starej erze. Runner nadal
przyjmuje werdykty z pliku (`--verdict --judge-mode agent|human`).

## 0.35.1 — 2026-10-28 (neutralny)

**bench-status raportuje na bieżąco.** Każde sprawdzenie (doctor, repo
bazowe, config, validate, backlog) daje jedną linię postępu (`✓` / `✗` /
`!` / `…`) zaraz po wyniku, zanim ruszy następne — zamiast ciszy
i werdyktu na końcu. Długie kroki są zapowiadane przed startem; `✗` nie
przerywa przejścia, więc lista napraw jest pełna. Blok „Ready”
w przekazaniu to już tylko podsumowanie wyświetlonych linii.

## 0.35.0 — 2026-10-28 (neutralny)

**Skille pod nowymi nazwami i tworzenie zadań jako rozmowa.** Nic nie
zmienia liczenia oceny, bramki ani schematów — wyniki 0.34.0 zostają
w tej samej erze.

#### Zmiany

- **Nowe nazwy skilli:** `bench-define` → **bench-create-task**,
  `bench-measure` → **bench-evaluate**, `bench-decide` →
  **bench-analysis**. Koncepty: create task → evaluate → analysis.
  `bench-kit update` usuwa stare katalogi skilli z instancji
  (`RETIRED_SKILLS`); lokalne dostosowania zostają w historii gita.
- **bench-create-task — rozmowa zamiast zrzutu skanu** (MINING.md §1–2):
  - użytkownik wskazuje PR / SHA / tytuł → skill znajduje zmergowany
    commit, pokazuje go (pliki, testy, sprzężenie) i pyta „to ten?”;
  - użytkownik nie wskazuje nic → tani subagent (klasa Sonnet/Flash)
    przegląda ostatni kwartał (`mine-prs.mjs --since 90`) i proponuje
    3–5 kandydatów (bugfix, feature, refaktor); użytkownik wybiera
    wszystkie, część albo coś innego. Wynik jak dotąd: zlecenia
    w `tasks/backlog.md`.
- **bench-status — brief instancji:** gdy doctor i validate są zielone,
  przekazanie zaczyna się od skrótu: co testujemy, na jakich modelach,
  sędzia, kształt biegu, wyniki. Przy otwartych problemach brief jest
  pomijany.
- **bench-analysis:** opis jako analiza wyników wspierana przez agenta,
  w rozmowie; liczby i strona HTML bez zmian.
- **Pierwszy prompt po init:** „Use bench-status to check this
  instance, then bench-create-task to create our first tasks.”
- **Domyślny config template'u:** modele `gpt-6.1-sol`,
  `claude-sonnet-5.5`, `deepseek-v4.1-flash` (OpenRouter), sędzia
  `claude-opus-5.5`. `validate` ostrzega o wspólnej rodzinie Sonnet/Opus.

#### Migracja

Wywołania skilli po starych nazwach w promptach i notatkach zespołu
zamień na nowe. 10x-cli nie wymaga zmian (pierwszy krok bierze
z template'u).

## 0.34.0 — 2026-10-27 (neutralny)

**Pierwsze uruchomienie: od `bench-kit init` do zmierzonego zadania z
własnych PR-ów, bez demo.** Wyniki 0.33.0 zostają w tej samej erze:
nic tu nie zmienia liczenia oceny ani bramki.

#### Dlaczego

Przejście init → pierwsze zadanie z PR → pomiar 3 modeli na
prawdziwym repo (przeprogramowani-edu, PR #234) pokazało, gdzie
użytkownik czeka i gdzie się gubi: wskazówka po init kierowała do
nieistniejącego skilla, płytki klon psuł kopanie, PR #234 był 59.
kandydatem, skan trwał ponad 6 min, agenci pisali własne pętle
czekania (38 min straconych), log testów był ucięty i pełen ANSI,
a remis w bench-decide polecał najdroższy model.

#### Zmiany

- **Init** (z 10x-cli ≥ tej wersji): pełna historia klonu domyślnie
  (`--shallow` dla starego zachowania), `doctor` w trakcie init,
  instancja domyślnie w `../<repo>-bench`, własny README instancji;
  README/CHANGELOG/todo szablonu nie trafiają do instancji.
- **Bez demo w instancji.** Nowy skill **bench-status** sprawdza
  gotowość (doctor, repo bazowe, modele i sędzia, validate), grzeje
  obraz bazowy w tle i kieruje do bench-define. Demo zostaje w
  `.github/fixtures/` dla CI.
- **Kopanie PR-ów** (`mine-prs.mjs`): równoległe workery (`--jobs`),
  cache sprzężenia per sha (`--no-cache`), linia postępu; ranking
  produkt > utrzymanie, wąskie sprzężenie, rozmiar M>S>L; bez merge'ów
  synchronizacyjnych; `emit` pisze `merge.diff` (dowód guardów
  repo-level); `meta.json`: `post_merge_test_files` (było
  `snapshot_files`). Skan 60 dni: 380 s → 67 s na zimno, ~5 s z cache.
- **Pomiar:** `bench status --wait [--until-evaluated]` — od razu po
  starcie biegu (marker biegu `attempts/.runs/` obejmuje przygotowanie
  obrazów, zanim powstanie pierwszy `running.json`); fold
  `--verdict` używa świeżych guardów (`checks.stamp.json`,
  `--rerun-guards`); linia `eval:` podaje PASS/FAIL i `pass_reason`;
  prognoza kosztu bez historii; ścieżki prób z surowym id modelu;
  `log_tail` bez ANSI, początek + koniec logu.
- **Dowody:** `bench assert --task` i `validate --assert` stosują
  `task.prepare` — ten sam stan startowy co obraz zadania.
- **Zadania z `prepare` na małym dysku:** zachowany `workspace/` próby
  jest bez `node_modules` (wcześniej ~800 MB na próbę w monorepo pnpm;
  13 prób zapełniło 12 GB), `bench shell` bierze je z obrazu zadania.
  `trial.sh` pisze `metrics.json`/`execution.json` przed kopią
  workspace'u, a pusty lub ucięty plik to awaria infrastruktury tej
  próby z podpowiedzią „pełny dysk?" — nie `Unexpected end of JSON
  input`, który przerywał cały bieg.
- **Bieg przeżywa pełny dysk:** zapis na pełny dysk (ENOSPC, limit
  tmpfs per użytkownik — Node: „Unknown system error -122") jest awarią
  jednej próby, zatrzymuje zlecanie kolejnych i kończy bieg podsumowaniem
  z wydaną kwotą zamiast wywrotki procesu. Nieudana kopia `workspace/`
  jest usuwana (ucięta myliła `bench shell`), a `attempt.json` ma
  `workspace_preserved: false`. `workspace/` jest też bez głównego
  `.git` (−40% na próbę; `bench shell` bierze commit startowy z obrazu).
- **Bez zapychania RAM-u i bez zbędnej sieci:** gdy /tmp jest tmpfs-em,
  a TMPDIR nie jest ustawiony, katalogi tymczasowe runnera lądują
  w `<instancja>/.bench-tmp/` (samoignorujący się) — na dysku attempts/,
  nie w RAM-ie. Pin zadania pochodzi z lokalnego klonu `.repos/<repo>/`
  (init klonuje go z pełną historią), gdy ten go zawiera: obraz zadania,
  `bench assert` i `validate --assert` bez fetchu z sieci, a sprawdzenie
  pinów w `bench validate` 25 s → 1.5 s. `task.prepare` w assert/validate
  korzysta z cache'u zależności (`evaluation.deps_cache`) jak kontener oceny.
- **Ocena:** przerwany kontener oceny (OOM hosta, padnięty silnik) mówi,
  co się stało i co dalej, zamiast „zakończony kodem null:" z pustym
  ogonem; podsumowanie `bench evaluate` wskazuje ponowną ocenę prób
  z błędem. „Następny krok" po `bench attempt` zna `judge.mode`: przy
  sędzi-agencie smoke idzie z `--no-write-results`, a bieg — do
  RATE_ATTEMPT. `bench shell -- sh -c '…'` cytuje argumenty.
- **Projekcja kosztu** modelu bez historii w zadaniu bierze jego koszt
  z innych zadań instancji, gdy wyższy niż tokeny innych modeli (smoke
  jednego modelu zaniżał projekcję ~3×), i mówi wprost, że szacunek
  bywa 2–5× za niski.
- **validate:** id modeli sprawdzane w katalogu OpenRouter; faza sieci
  dla wszystkich repo bazowych; `--assert --tasks a,b` dowodzi tylko
  zadań partii; pin, którego nie da się pobrać przez pełny TMPDIR, nie
  udaje brakującego pinu. **doctor:** `--json`, `--warm`, obecność
  obrazu bazowego, próbny start kontenera (silnik odpowiada na `info`,
  a kontener nie wystartuje — np. po OOM padł menedżer systemd
  użytkownika), ile prób zmieści się na dysku, ostrzeżenie o tmpfs,
  pozostałości `bench-*` po przerwanych procesach.
- **bench-decide:** remis = `resolved: false`, `cheapest_in_tie` i
  uczciwa nota (wcześniej nota „wybór po cenie" przeczyła regule 3);
  `tied_with` obejmuje też modele bez zaliczeń, których przedział
  nachodzi na lidera.
- **instance.json** zapisuje `skillRoot` (BUILD.md czyta stąd `<skills>`).
- **Dokumenty:** TASK_AUTHORING — limit 10 min na komendę, kiedy guardy
  repo-level (komenda, którą gatuje CI; czas mierzony w `bench assert`)
  i kiedy `prepare`, skrypty cyklu życia instalacji (`--ignore-scripts`
  lokalnie, `CI=true` w `prepare` i guardach); RATE_ATTEMPT — pole
  `notes` werdyktu, ponowne guardy po przebudowie obrazu, ilu sędziów
  naraz (pamięć silnika ÷ (memory_mb + 2 GiB)) i stop przy awarii
  silnika; BUILD — decyzja o guardach i `prepare` raz na repo, guard
  repo-level dowodzony per zadanie, a ten, który na danym zadaniu nie
  może być czerwony, wypada z jego `evaluation`; WIRING skrócony do zmian okablowania i publikacji.
- **Szablon:** sędzia `openrouter/anthropic/claude-opus-5.5`; guard
  `static/lint` pokazuje ogon nieudanej instalacji.

#### Migracja

`10x bench-kit update`. Instancje z 0.33.0 zachowują swoje demo w
`tasks/` (strefa użytkownika) — `bench status` nie liczy go już do
brakujących prób, gdy są prawdziwe zadania; usuń je, kiedy chcesz.

## 0.33.0 — 2026-10-17 [scoring-breaking]

Jeden release obejmuje trzy części, rozwijane na jednej gałęzi:
**(A)** trzy koncepty, kopanie PR-ów i bramka zaliczenia — niżej;
**(B)** Claude Code i Codex CLI jako harnessy; **(C)** stan wyprowadzany
z dysku i przegląd intencji (`bench backlog`, `bench changes`).

### (A) Trzy koncepty, kopanie PR-ów, bramka zaliczenia

**Trzy koncepty (define → measure → decide), kopanie PR-ów jako źródło
zadań, zaliczenie jako bramka.** `SCORING_VERSION` 2 → 3: wyniki
sprzed tego release'u to osobna era.

#### Dlaczego

Instancja zwykle kończy na 5–15 ręcznie budowanych zadaniach. Dwa
modele porównane na tych samych zadaniach (test znaków) dają się
rozróżnić dopiero przy wielu zadaniach: **10 zadań rozstrzyga różnicę
~70 pp, 40 zadań ~26 pp.** Więcej prób tego nie zmienia, liczba prób
mierzy pojedyncze zadanie. Do tego zaliczenie było progiem ważonej sumy,
więc czerwony guard dało się nadrobić hojnym werdyktem, a werdykt z
pliku nie miał autora.

#### Zmiany

- **Kopanie PR-ów** (`bench-define/MINING.md`, `mine-prs.mjs`).
  Zmergowana zmiana z testami staje się zadaniem: pin = rodzic zmiany,
  testy zmiany = ukryty guard `tests/<zadanie>-pr` (pliki po merge'u
  nadpisują workspace, potem repo-natywna komenda testów), kod zmiany =
  dowód wykonalności, którego agent nie widzi.
  - **Skrypt** czyta tylko lokalnego gita i ma tryby scan / show / emit.
    Wykrywa **sprzężenie**: identyfikatory, nazwy kontraktu (pola,
    klucze) i nowe pliki, które zmiana wprowadza, a jej testy używają.
    Testy sprzężone są dopuszczone tylko wtedy, gdy prompt podaje te
    nazwy dosłownie (istniejący wyjątek zasady neutralności kształtu).
    Testy sprzężone ze strukturą wewnętrzną odpadają.
  - **Dowód w obie strony** jest obowiązkowy: pusty diff → 0, `--patch
    reference.diff` → 1, czerwień z właściwego powodu.
  - **Repo publiczne** to tylko kotwice (`Class: anchor`), nigdy
    decyzja routingu.
  - Sprawdzone na prawdziwej historii tego repo. Kandydat 3fcf331: na
    pinie 17 testów zielonych i 3 nowe czerwone, z referencją 1.00;
    sprzężenie `deepClone` wykryte. 055049e oznaczony jako mocno
    sprzężony (nowy moduł).
- **Trzy skille zamiast dziewięciu.**
  - **bench-define**: MINING, INTERVIEW, REFRESH, BUILD →
    TASK_AUTHORING + RUBRIC_AUTHORING, BACKLOG_TEMPLATE,
    REPORT_TEMPLATE.
  - **bench-measure**: preflight WIRING, RATE_ATTEMPT,
    JUDGE_DIAGNOSTICS, nowa procedura „wyszedł nowy model".
  - **bench-decide**: summarize.mjs + analytics.mjs, EXPLAIN.
  - Procedury to pliki obok SKILL.md, ładowane dopiero, gdy krok ich
    potrzebuje. `bench-kit update` usuwa z instancji osiem wycofanych
    skilli (`RETIRED_SKILLS`, tylko te, których template już nie
    wysyła). Kasowanie widać w `git diff` i ostrzeżeniu, a lokalne
    dostosowania zostają w historii.
- **Zaliczenie = bramka** [scoring-breaking]. `passed` w result.json
  jest prawdą, gdy każdy guard z wagą > 0 = 1 ORAZ judge ≥
  `pass_threshold`; `pass_reason` mówi, co zawiodło. `total` zostaje
  miarą jakości. Czytają to `bench report` (pass@k, nowe pass^k),
  leaderboard i bench-decide. Wyniki legacy bez pola liczą się po
  staremu.
- **Werdykt ma autora** [scoring-breaking]. `bench evaluate --verdict`
  wymaga `--judge-mode agent --judge-model <id>` albo `--judge-mode
  human`. Werdykt agenta z modelu innego niż sędzia instancji jest
  odrzucany (porównanie po tożsamości modelu). `stamps.judge_mode`
  (api / agent / human / none) jest częścią klucza ery, więc ścieżki
  oceny już się nie mieszają. Autor trafia do `judge.json →
  declared_by`.
- **bench-decide: statystyka decyzji** (`analytics.mjs`, deterministyczna):
  - **bieżąca era per zadanie:** wcześniej `summarize.mjs` mieszał
    ery w komórce, teraz pozostałe wyniki są liczone jako
    `other_era_trials`;
  - **wykluczone próby:** infra i kill są widoczne, z ostrzeżeniem
    przy >20%;
  - **pass^k** (τ-bench);
  - **koszt nieznany jako nieznany**, nie $0;
  - **klasa × model po ZADANIACH** (bootstrap), z flagą `hypothesis`
    poniżej 5 zadań;
  - **porównania parowe** na wspólnych zadaniach (dokładny test
    znaków);
  - **rozdzielczość:** ile zadań na jaką różnicę;
  - **horyzont czasowy** (METR) z nowego pola backlogu **Human time**.
  - `bench backlog` drukuje rozdzielczość per klasa, zanim cokolwiek
    zostanie wydane.
- **Pliki instrukcji wyrównane między harnessami.** Claude Code czyta
  CLAUDE.md, a Codex i OpenCode AGENTS.md. `defaults.context_files:
  unified` (domyślnie) dokłada brakujący z pary przed commitem
  startowym: CLAUDE.md = `@AGENTS.md`, AGENTS.md = symlink. Działa w
  obrazie próby i w stanie referencyjnym asercji. `attempt.json →
  context_files` zapisuje, co agent zastał.
- **Czas API** (`metrics.json → api_duration_s`, Claude Code) odróżnia
  timeout „model myślał" od „provider dławił".
- **Backlog:** nowe pola Source, Human time, oraz dla zleceń `pr`: Pin,
  Reference, Hidden tests, Coupled names.
- **Pula oceny:** README dopuszcza jedyny wyjątek od wycofanych ukrytych
  testów, czyli testy PR-a w opisanych warunkach.
- **CI:** e2e-gate sprawdza kontrakt `passed` / `pass_reason` /
  `judge_mode`.

#### Poprawki z niezależnego przeglądu (przed wydaniem)

Trzech recenzentów ze świeżym kontekstem: kod runnera, spójność
procedur skilli, statystyka i kopanie na prawdziwych repo (JS, Python,
Go). Każde znalezisko odtworzone przed poprawką.

- **Era jest jedna wszędzie.**
  - Próg bramki jest stemplowany (`pass_threshold`) i należy do klucza
    ery.
  - `judge.mode` (agent | api, domyślnie agent) to ścieżka oceny
    bieżącej ery w `bench status`, `bench backlog`, raporcie i
    bench-decide.
  - bench-decide pyta runner (`bench status --json`), co jest bieżące,
    zamiast zgadywać po liczności. Wcześniej po edycji zadania stara,
    liczniejsza era wygrywała jako „bieżąca”.
  - `bench changes` traktuje `pass_threshold`, `judge.mode` i
    `context_files` jako pola ery i honoruje zapasową wersję rubryki.
- **Werdykty są bezpieczne.**
  - Masowe `bench evaluate` nie nadpisuje werdyktów agenta ani
    człowieka (wymuszenie: `--overwrite-judged`).
  - `--verdict` wskazujący katalog z kilkoma próbami jest odrzucany.
  - Niepoprawny werdykt sędziego API to błąd oceny, nie porażka
    modelu.
  - Bramka ma tolerancję 1e-9.
- **Koszt nieznany wszędzie jako nieznany:** w raporcie, leaderboardzie
  i projekcji budżetu. W bench-decide nie wygrywa remisu ceną.
- **Model bez bieżących wyników nie znika.** Jest raportowany jako
  NIEZMIERZONY, z powodem (inna era, same awarie).
- **Statystyka:**
  - rozdzielczość `null` poniżej 6 zadań, bo test znaków nie osiąga
    p < 0.05;
  - horyzont bez ekstrapolacji poza obserwowany zakres;
  - stałe k = 3 dla pass^k;
  - parser backlogu z tą samą gramatyką co runner (pierwsze
    wystąpienie, kontynuacje, zakresy, przecinek dziesiętny,
    „unconfirmed” = szacunek);
  - kotwice wyłączone z porównań, horyzontu i rozdzielczości;
  - udział szacowanych czasów człowieka raportowany przy horyzoncie.
- **Kopanie:**
  - działa na płytkim klonie (z ostrzeżeniem i `fetch
    --shallow-since`);
  - domyślny `--ref` to `origin/HEAD`;
  - `reference.diff` zawiera tylko kod z manifestami i lockfile'ami;
  - snapshoty liczą się jako testy;
  - poprawki dla binariów, ścieżek nie-ASCII, konfiguracji gita
    użytkownika, formatów merge GitLab/Bitbucket/Azure i sprzężenia
    (Go/Python/TS) — szczegóły w commicie kopania.
- **Guard PR-a przywraca workspace.** Asercje biegną w jednym
  workspace'ie bez resetu, więc pliki testów PR-a zostawione na dysku
  zaliczały się kolejnym guardom. Sprawdzone w kontenerze: guard 0/1
  zgodnie z oczekiwaniem, sonda po nim zielona w obu kierunkach.
- **Procedury:** ok. 40 poprawek spójności, w tym ścieżka odświeżania
  zadania wykopanego (pin nie może przejść za zmianę), wyjątek smoke
  dla ukrytych testów PR-a, brak gita w odświeżaniu oraz rozgraniczenie
  pól zlecenia wykopanego.

#### Migracja

1. **Wyniki sprzed 0.33.0** są w erze scoringu 2. `bench status` pokaże
   je jako „ocenione w innej erze". Re-ocena zachowanych prób
   (`bench evaluate`, sędzia z narzędziami przez bench-measure) wnosi
   je do ery 3 bez nowego biegu.
2. **Skrypty i notatki wołające `bench evaluate --verdict`** muszą dodać
   `--judge-mode`.
3. **Instancje z dostosowanymi skillami** (np. własny bench-build):
   update je usunie. Przenieś zmiany do odpowiedniego pliku procedury
   (np. `bench-define/BUILD.md`). Treść jest w historii gita.
4. **Pliki instrukcji:** kto chce zachować workspace bez dokładania
   pliku z pary, ustawia `defaults.context_files: native`.
5. **Nowe pola** `pricing`, `context_files`, pola backlogu i pola
   result.json są opcjonalne; stare pliki dalej się parsują.

### (B) Claude Code i Codex CLI jako harnessy prób obok OpenCode

**Claude Code i Codex CLI jako harnessy prób obok OpenCode.** Bez
`[scoring-breaking]`: dotychczasowe id modeli (bez prefiksu) dalej
wykonuje OpenCode tą samą ścieżką. Wyniki, katalogi prób i era
porównywalności nie zmieniają się. Nowe harnessy to nowi zawodnicy,
nie nowa definicja starych.

- **Harness w id modelu.** `claude-code:<model>` / `codex:<model>`,
  z `openrouter/` po prefiksie dla routingu przez OpenRouter (jeden
  klucz dla całej macierzy). Ten sam model w innym CLI to osobny
  wiersz wyników, bo mierzymy parę model × narzędzie. Parser i mapa
  kluczy żyją w `runner/src/lib/harness.ts`. `bench validate` łapie
  literówkę w prefiksie (`claude:…`) i harness w `judge.model`;
  `bench doctor` zna klucze per harness (Codex: `OPENAI_API_KEY` albo
  `CODEX_API_KEY`).
- **Obraz bazowy z trzema CLI** w pinowanych wersjach
  (`docker/opencode.version`, `claude-code.version` = 2.1.302,
  `codex.version` = 0.163.0), osobna warstwa per CLI. Wersje są w tagu
  (`bench-base:oc…-cc…-cx…`), a `attempt.json.harness` zapisuje
  `{name, version, route}` (pole addytywne, `format` bez zmian). Obraz
  rośnie o ~700 MB (Claude Code ~270 MB, Codex ~410 MB), raz na
  maszynę: warstwy są współdzielone przez wszystkie obrazy zadań.
- **`trial.sh` per harness** (`trial.sh <timeout_s> <harness> <route>
  <model>`):
  - **Claude Code:** `claude -p --permission-mode bypassPermissions
    --output-format stream-json --verbose`. Tryb uprawnień podany
    jawnie, bo domyślny tryb `-p` zależy od pobrania feature flag.
    `IS_SANDBOX=1` pozwala na bypass jako root, więc wszystkie harnessy
    mają te same uprawnienia. Telemetria i aktualizacje wyłączone.
    Przez OpenRouter: `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN`
    oraz jawnie pusty `ANTHROPIC_API_KEY`. Wszystkie aliasy (haiku do
    zadań w tle, subagenci) wskazują oceniany model.
  - **Codex:** `codex exec --json --dangerously-bypass-approvals-and-sandbox`
    (kontener jest granicą izolacji). Przez OpenRouter: provider w
    `CODEX_HOME/config.toml`, `wire_api` = responses, auth komendą.
    `OPENAI_API_KEY` jest mapowany na `CODEX_API_KEY`, bo `exec`
    czyta tylko ten drugi.
  - **Prompt** idzie przez stdin. Treść zaczynająca się od `-` nie
    zostanie wzięta za flagę, a otwarty stdin nie zawiesi Codexa.
  - **Timeout** wysyła SIGINT zamiast SIGTERM. SIGTERM gubił bufor
    stdout Claude Code, a po SIGINT zostają zdarzenia i transkrypt.
    Exit 137 po upływie limitu to timeout, nie kill zasobowy.
- **Adaptery metryk per harness** (`metrics-adapter/{opencode,claude-code,codex}.mjs`,
  wspólny kontrakt + `cost_source`):
  - **Claude Code:** koszt i tokeny z linii `result` (z subagentami).
    Po timeoucie tokeny z transkryptu sesji: finalne `usage`, bo
    zdarzenia stream-json niosą usage z początku wiadomości.
  - **Codex:** skumulowane `turn.completed.usage`. Po timeoucie ostatni
    `token_count` z rolloutu sesji, dlatego bez `--ephemeral`.
- **Wycena z tokenów** (`runner/src/lib/pricing.ts`) tam, gdzie harness
  nie daje wiarygodnego kosztu.
  - **Codex:** zawsze, bo nie raportuje USD.
  - **Claude Code przez OpenRouter:** zawsze. Sprawdzone: Claude Code
    wycenia slug `anthropic/claude-sonnet-4.5` jako `claude-sonnet-4-0`,
    zgadując po nazwie. Jego kwota zostaje jako `harness_cost_usd`.
  - **Claude Code natywnie:** tylko po timeoucie.
  - **Źródła ceny:** `pricing` w `bench.config.yaml` (USD / 1M
    tokenów, nowe opcjonalne pole), potem publiczny katalog OpenRouter.
  - **Przed startem:** cena jest ustalana przed biegiem. Model bez
    ceny nie startuje, bo koszt nieznany oznacza budżet, który nie
    działa, i $0 w ekonomii bench-summary.
- **Wykrywanie awarii providera** dla harnessów JSONL patrzy tylko w pola
  błędów (`result.is_error`, `turn.failed`, `error`) i stderr, nie w całą
  treść. Agent czytający kod o rate limitach to nie awaria.
- **Sędzia ≠ oceniany po tożsamości modelu, nie po stringu.** Z
  prefiksami harnessów `claude-code:openrouter/anthropic/claude-opus-5`
  przechodził porównanie stringów z sędzią
  `openrouter/anthropic/claude-opus-5`. Teraz `bench validate`
  normalizuje oba do `<vendor>/<model>` (`lib/harness.ts →
  underlyingModel`): ten sam model to błąd, ten sam dostawca to
  ostrzeżenie (ryzyko faworyzowania własnej rodziny). Domyślny config
  template'u (Opus ocenia Sonneta) dostaje to ostrzeżenie celowo.
- **Bramka/proxy firmy:** `BENCH_OPENROUTER_BASE_URL` jest przekazywane
  do próby i podmienia endpoint OpenRouter dla Claude Code i Codexa.
  Celowo NIE są przekazywane `ANTHROPIC_*` / `CLAUDE_*` hosta: operator
  pracujący w Claude Code ma je w env, a routing próby ustala trial.sh.

Sprawdzone offline, bez kluczy i bez kosztów. Mock API Anthropic
(Messages) i OpenAI (Responses) dał prawdziwe wywołania narzędzi i
zmiany w workspace:

- obraz zbudowany z prawdziwymi CLI, `trial.sh` uruchomiony w
  kontenerze dla Claude Code (natywnie i przez OpenRouter) i Codexa;
- obie ścieżki timeoutu z odzyskaniem tokenów;
- pełne `bench attempt` → koszt wyceniony z katalogu, `harness` w
  `attempt.json`;
- odmowa modelu bez ceny przed startem;
- `bench evaluate` z kosztem w `result.json`;
- regresja ścieżki OpenCode.

Nie zrobione: e2e w CI dalej mierzy tylko OpenCode. Płatna próba Claude
Code / Codexa w CI to decyzja o koszcie, nie o kodzie.

### (C) Stan wyprowadzany z dysku, przegląd intencji zamiast linii

**Stan się wyprowadza, a przegląd dotyczy intencji, nie linii.** Zmiana
procedur i dwie nowe komendy tylko do odczytu. Schematy (`task.yaml`,
`bench.config.yaml`, `result.json`, format próby), scoring i
`SCORING_VERSION` są bez zmian. Istniejące wyniki pozostają ważne, a era
porównywalności nienaruszona. Git zostaje: komendy go czytają, nigdy nie
commitują.

Inspiracja: projekt Scion (Anthropic, „Redesigning source control"),
wzięty selektywnie. Pochodne indeksy liczone z niezmiennych faktów
zamiast globalnego stanu, który wszyscy muszą ręcznie uzgadniać.
Przegląd intencji zmiany i semantyczne reguły akceptacji (inna ścieżka
dla zmiany neutralnej, inna dla zmiany ruszającej logikę) zamiast
przeglądu każdej linii. Stąd trzy problemy znalezione w tym repo:

- **Statusy backlogu dryfowały.** `in-progress → built → done`
  przepisywał ręcznie orkiestrator bench-build, choć każdy z tych stanów
  już leżał na dysku jako fakt: todo.md subagenta, task.yaml, raport z
  sekcją „Batch gate". Martwa sesja zostawiała zlecenie na zawsze
  `in-progress`, a partia N zleceń przepisywała N linii pliku, który
  równolegle edytował ktoś inny.
- **`bench status` uznawał re-ocenę za zbędną.** Świeżość oceny
  porównywała tylko `task_hash`. Po bumpie rubryki albo zmianie sędziego
  status meldował „wszystkie zachowane próby ocenione”, a tryb wsadowy
  rate-attempt nie widział, co ocenić ponownie. Tymczasem AGENTS.md
  mówi, że zmiana rubryki to RE-OCENA.
- **Użytkownik commitował listę ścieżek.** Skille zostawiały zadania,
  rubryki, raporty, wyniki i backlog w jednym drzewie roboczym. Co z
  tego zamyka erę, a co jest neutralne, trzeba było wyczytać samemu.
  Edycji rubryki bez bumpu `version` nic nie łapało, więc stare i nowe
  oceny nosiłyby ten sam stempel.

Zmiany:

- **`bench backlog`** wylicza etap każdego zlecenia z dysku: `ordered` →
  `building` → `built` → `ready` → `measuring` → `measured` (+
  `dropped`). Dorzuca pokrycie klas pracy („klasa jeszcze bez
  odpowiedzi”), uwagi o rozjazdach (osierocone `in-progress`, `done` bez
  bramki w raporcie, todo.md nieruszany od godzin, brak Decision,
  zdublowana lub zgubiona linia Status) i stan w gicie. Ma też `--json`.
- **Backlog trzyma decyzje, nie postęp.** Status to już tylko `pending`
  albo `dropped`. bench-build niczego nie przełącza, a porażki dopisuje
  jako datowane linie pola **Build log**. Statusy legacy są nadal
  czytane, rozjazd z dyskiem trafia do uwag. Odmowa subagenta kasuje
  wszystkie jego pliki (TASK_AUTHORING.md krok 0), więc zlecenie wraca
  do `ordered`.
- **`bench status`: świeżość = cała era oceny.** Liczy się `task_hash`,
  sędzia, wersje rubryk i scoring, czyli ten sam klucz, którym
  report i leaderboard grupują wyniki. Ocena z innej ery jest „stara”
  z powodem (np. `rubryka default-rubric@4→default-rubric@5`), a
  status wypisuje listę prób do re-oceny. Odczyt komórek przeniesiono
  do `lib/matrix.ts`, wspólnego dla `status` i `backlog`.
- **`bench changes [--base <ref>]`** dzieli zmiany drzewa roboczego
  względem HEAD (lub refa) wg intencji i wpływu na scoring. `neutral`
  to koordynacja, nowe zadanie z rubryką, nowymi guardami i raportem
  albo ustawienia biegu. `data` to nowe oceny, re-oceny i metadane
  prób. `era` (przez PR) to zmienione zadanie, bump rubryki razem z
  re-ocenami lub pole configu ze stempli. `blocked` (exit 1) to rubryka
  zmieniona bez bumpu przy istniejących wynikach z jej wersją, todo.md
  w katalogu zadania, workspace próby w gicie albo ręczna edycja
  `.bench-kit/`. Każda grupa dostaje gotowe `git add` i `git commit`.
- **Skille kończą przekazanie planem z `bench changes`**, a nie listą
  ścieżek: bench-build (Next step), bench-measure (handover),
  rate-attempt (closing). bench-build zaczyna od `bench backlog`
  (zakres = etap `ordered`). RUBRIC_AUTHORING.md wskazuje blokadę
  braku bumpu.

Odrzucone po teście: `merge=union` dla `tasks/backlog.md`. Przy dwóch
gałęziach dopisujących zlecenia union scalił wspólne linie kontekstu i
zgubił linię Status jednego z wpisów. Cichy błąd jest gorszy od
konfliktu, który trzeba rozwiązać ręcznie (zostaw oba bloki).

Znalezisko na później, celowo bez zmiany w tym release (byłaby
`[scoring-breaking]`): asercje puli (`static/`, `tests/`, `e2e/`) nie
wchodzą do stempli ery, więc zmiana guarda zmienia wyniki bez zmiany
ery. `bench changes` oznacza taką zmianę jako `era` i wymaga re-oceny
oraz noty w PR. Docelowo hash guardów zadania powinien wejść do
stempli.

## 0.32.0 — 2026-09-18 (neutralny)

**Nagłówek strony jest treścią redakcyjną, nie kodem.** Zmiana wyłącznie
prezentacyjna: schematy, scoring, `SCORING_VERSION`, ranking i
rekomendacja bez zmian, istniejące wyniki ważne, era porównywalności
nienaruszona.

Znalezione na realnym raporcie: strona otwierała się zdaniem „Pierwsze
kryterium to niezawodność — jak często model kończy zadanie na
zaliczeniu. Cena porównuje się dopiero między modelami o podobnej
niezawodności". To dosłowny opis mechaniki rankingu, wbity na stałe w
`app.js` — powtórzony słowo w słowo niżej, w sekcji „jak to czytać" i w
przypisach kolumn. Nagłówek jest jedyną powierzchnią strony, która nie
jest policzona, i marnował się na notatkę narzędzia do samego siebie.
Do tego jeden szablon obsługuje dwie strony mówiące do dwóch różnych
czytelników — publiczny leaderboard i wewnętrzny raport decyzyjny — a
oba dostawały ten sam wstęp.

- **`DATA.heading = { eyebrow, title, lede }`** w kontrakcie szablonu
  (`SiteData.heading`, opcjonalne). `bench leaderboard` go nie podaje i
  bierze neutralne domyślki z `HEADING_FALLBACK` — zachowanie bez
  zmian. `summarize.mjs` ustawia go flagami `--title` / `--lede` /
  `--eyebrow`; brak flagi to domyślka, `""` kasuje element.
- **Masthead pełnej szerokości** zamiast nagłówka i linijki szarego
  tekstu: pasek wychodzi poza kolumnę treści (`calc(50% - 50vw)`, tekst
  zostaje na siatce dzięki `.masthead-inner`), eyebrow, tytuł
  `clamp(28→40px)` z `text-wrap: balance`, lede 16px na mierze 62 znaków,
  a data i liczniki zeszły do cichej linii meta — przestały być
  końcówką zdania. `overflow-x: clip` na `body`, bo `100vw` liczy pasek
  przewijania.
- **`bench-summary` pyta o nagłówek** przed renderem (krok 3 w SKILL.md)
  — jedno pytanie z konkretnymi propozycjami, nie pustym promptem — i ma
  dwie reguły na to, co wolno zaproponować: nie mechanika oceniania, i
  **żadnego słownictwa z modelu danych** (*era*, *stemple*, *rubryka*,
  *hash zadania*, *pass rate*, *sędzia*, *wersja scoringu*, *próba*).
  To nazwy pól: znaczą coś dokładnego wewnątrz kitu i nic dla czytelnika
  spoza niego. Test: jeśli słowo wymaga przypisu, żeby je zrozumieć, to
  jego miejsce jest w przypisie. Pytanie nie jest bramką — brak
  odpowiedzi to domyślki.

## 0.31.0 — 2026-09-18 (neutralny)

**Niezawodność jest punktem wyjścia, cena rozstrzyga dopiero przy
porównywalnej niezawodności.** Zmiana dotyczy rankingu, rekomendacji i
prezentacji — schematy (`task.yaml`, `bench.config.yaml`, format
werdyktu), scoring i `SCORING_VERSION` bez zmian, istniejące wyniki bez
zmian, era porównywalności nienaruszona. Te same `results/` czytają się
inaczej, bo dotąd czytały się mylnie.

Znalezione na realnym biegu: leaderboard rankował po medianie wyniku, a
`bench-summary` rekomendował najtańszy koszt na akceptowalny wynik
spośród modeli z choć jednym zaliczeniem. Model z **1/4** udanych prób
wyszedł na rekomendowany, bo był 3× tańszy na wynik. Arytmetycznie
poprawne, praktycznie mylące: `koszt ÷ pass_rate` zakłada, że
ponowienie kosztuje tylko tokeny. Nie kosztuje, gdy porażka przechodzi
lint, typy, build i testy — wtedy wyłapuje ją człowiek, a tej pozycji
nie ma w żadnej kolumnie. Mediana z kolei mówi, jak dobra jest typowa
praca, a nie jak często jakakolwiek wychodzi.

- **Ranking po dolnej granicy przedziału Wilsona** dla pass rate
  (leaderboard i `bench-summary`, ta sama stała `RELIABILITY_TIE =
  0.02`). Mała próba jest niepewnością i liczy się na niekorzyść: 2/2
  nie udaje pewności, bo lewy koniec jest wtedy w okolicy 0.34, nie
  1.00. Dzięki temu „domierz prób" i „model jest gorszy" pchają w tę
  samą stronę rankingu, a tanim modelem nie da się wygrać małą próbką.
  Cena porównuje się dopiero między modelami o praktycznie równej
  niezawodności.
- **Pasmo nierozstrzygnięte zamiast cichej kolejności.** Gdy przedziały
  się nachodzą, tabela mówi to wprost — i mówi, że właściwą reakcją
  jest dolanie prób, a nie sięgnięcie po tańszy model.
- **bench-measure**: niezawodność jako jednostka biegu (reguła 1),
  komórka poniżej 3 prób nie orzeka o niezawodności (10), wyceniaj
  porażki, nie próby (11). Usunięty punkt „oba modele zdają wszystko →
  rozstrzygaj po cenie" — przy n=2 to nie remis, tylko dwie
  niezmierzone komórki (95% przedział ≈ 0.34–1.00). Dodane ostrzeżenie
  o asymetrii próby (dogrywanie tylko taniej strony produkuje dobrze
  zmierzony tani model naprzeciw ledwo zmierzonego drogiego) i
  handover prowadzony tabelą niezawodności, z opisem, jak wygląda
  porażka: czy guardy ją łapią, czy ponosi ją recenzent.
- **Jedna prezentacja w całym kicie.** `bench-summary` nie ma już
  własnego `template.html` — karmi wspólny szablon leaderboardu
  (`.bench-kit/runner/assets/leaderboard/`), więc `--html` i
  `bench leaderboard` dają tę samą stronę i ten sam wniosek. Przy
  scalaniu wyszło, po co: ta sama kolumna kosztu dostawała średnią z
  jednej drogi i medianę z drugiej. Wniosek liczy `app.js` z wierszy,
  żeby dwa wejścia nie mogły pokazać dwóch różnych rekomendacji z tych
  samych danych.
- **Zrozumiałość dashboardu.** Tabela zbiorcza liczy **zadania**,
  tabela zadania **próby**, i obie piszą jednostkę słowem („1 z 1
  zadań", „2 z 2 prób") — dotąd obie mówiły „Zaliczone" i dawały się
  pomylić przy jednym zadaniu. Prostsze etykiety („Jak często się
  udaje" zamiast „pass rate, 95%"), tooltip z wyjaśnieniem przy każdym
  nagłówku, zwijany panel „Jak czytać ten dashboard", kolumna kosztu
  jednego dobrego wyniku, baner z wnioskiem i jawnymi zastrzeżeniami
  (n < 3, pass rate < 0.5, asymetryczne pokrycie). Tooltip dostał
  `max-width` i clamp w obie strony — długie objaśnienia wyjeżdżały
  poza ekran.

Migracja: żadna. Dashboard i `summary.html` przebudowują się z
istniejących `results/`; przy okazji część dotychczasowych rekomendacji
zmieni model — to jest właśnie zamierzony efekt.

## 0.30.0 — 2026-09-18 (neutralny)

**Rubryka musi bramkować na własnej osi decydującej.** Zmiana dotyczy
wyłącznie procedury pisania i sprawdzania rubryk — schematy
(`task.yaml`, `bench.config.yaml`, format werdyktu sędziego) bez zmian,
istniejące wyniki bez zmian, era porównywalności nienaruszona.

Znalezione na realnej partii: rubryka wyceniała *gdzie* wylądowała
praca (kotwica 0.2 w kryterium głównym, poprawnie użyta przez
sędziego), ale pozostałe kryteria zostały niezależne — diff położony na
stronie, której URL nie serwuje, zebrał 1.0 za a11y i 0.8 za „stays
live" (subskrypcja zdarzenia na stronie, gdzie nie ma czego słuchać) i
wyszedł na 0.664 przy progu 0.7. Kryteria sumują się niezależnie, więc
0.0 na osi głównej wciąż sięgało 0.745 — praca niewidoczna dla
użytkownika mogła zostać oceniona jako sukces.

- **RUBRIC_AUTHORING**: nowa reguła **„Say what the OTHER criteria do
  when the work is misplaced"** — kotwica misplaced-work jest
  per-kryterium, a wada jest na poziomie rubryki; rubryka wyceniająca
  *gdzie* niesie odtąd **klauzulę capa** przed kryteriami: które
  kryteria stają się puste przy źle położonej pracy i na ile są
  ścinane (0.2 jako rozsądny dyskont, nie zero — zachowuje
  rozdzielczość), a które są liczone normalnie (zwykle scope
  discipline). Lustrzane odbicie istniejącej reguły „Price incompletion
  once".
- **RUBRIC_AUTHORING**: czwarty punkt listy kontrolnej czytanej —
  **„The rubric does not gate on its own primary axis"**. Arytmetyka,
  nie osąd, trzydzieści sekund: oś decydująca na 0.0, reszta na 1.0,
  zważyć, dołożyć wagi guardów, porównać z `pass_threshold`. Jeśli
  przechodzi — oś decydująca nie jest decydująca. Łapie wadę przy
  czytaniu, przed jakimkolwiek kontenerem.
- **bench-build SKILL, bramka partii pkt 3**: smoke czyta się
  **per kryterium, nie po totalu**. Wywołanie sędziego i tak jest
  opłacone, a diff ze smoke'u to jedyny realny „kompetentny, ale zły"
  diff, jaki partia zobaczy przed macierzą (bench-rubric kalibruje na
  realnych próbach i nie fabrykuje syntetycznych). Pytanie do zadania:
  czy diff oblewający oś decydującą ląduje blisko progu.

## 0.29.0 — 2026-09-18 (neutralny)

**Próg czasu zadania omawiany i zapisywany w minutach.** Zmiana
dotyczy wyłącznie warstwy rozmowy ze zlecającym i dokumentacji skilli —
format na dysku (`task.yaml: timeout_s`, `bench.config.yaml
defaults.timeout_s`) bez zmian, scoring i porównywalność wyników bez
zmian.

- **bench-new-task**: pole to teraz **„Difficulty and time limit"**
  podawane w minutach (typowo 5–15 min, do 30 min dla najszerszych
  zleceń product-level), z zakresami przypisanymi do poziomu
  naprowadzenia: product-level 15–30 min, directional 10–15 min,
  surgical 5–10 min. Sekundy są detalem implementacyjnym — nie trafiają
  przed oczy użytkownika. Tabela akceptacji partii pokazuje limit w
  minutach.
- **BACKLOG_TEMPLATE**: `- **Difficulty / time limit**:
  <easy|medium|hard> / <N> min`.
- **bench-build**: zlecenie niesie minuty, builder przelicza je na
  `timeout_s` w `task.yaml` (min × 60) i w raporcie mówi o limicie w
  minutach.

Uzasadnienie: decyzja „ile czasu na próbę" jest decyzją produktową, a
`900 s` to jednostka runnera, nie człowieka. Minuty czyta się bez
przeliczania i trudniej o nich pomyśleć za wąsko.

## 0.28.0 — 2026-09-18 (neutralny)

**Klon repo bazowego przy `bench-kit init` jest domyślnie płytki.**
Zmiana dotyczy wyłącznie bootstrapu i dokumentacji — schematy
`task.yaml`/`bench.config.yaml`, scoring i stemple er bez zmian, wyniki
pozostają porównywalne.

- **`baseRepoClone.depth`** w instrukcji klonu: `1` (sam HEAD,
  domyślnie) albo `null` (pełna historia, gdy żądanie niesie
  `deepClone: true` — flaga `--deep` w CLI). Decyzję podejmuje kit, klon
  wykonuje CLI — podział jak dotąd. Uzasadnienie: instancja startuje z
  pinem na HEAD, a skille autorskie czytają **drzewo plików, nie
  historię**; pełny klon dużego repo produktowego to minuty i gigabajty
  za dane, których nikt na tym etapie nie otwiera.
- **Historia jest do dobrania na miejscu**, nie do odklonowania na nowo:
  `git fetch --unshallow`, `git fetch --deepen=<n>`, a dla jednego
  commita `git fetch origin <sha>`. Objaw jej braku (`fatal: bad object
  <sha>`, puste `git log <old>..<new>`) jest udokumentowany jako płytki
  klon, nie jako zepsuty.
- **Dokumentacja tam, gdzie płytkość boli**: AGENTS.md (konwencja
  `.repos/<nazwa>/`), **bench-refresh-task** (deepen *przed* diffem
  pinów — stary pin zwykle jest poza klonem), **bench-build** reguła 6
  (deepen robi orkiestrator przed fan-outem, nigdy subagent — równoległe
  fetche biją się o locki), bench-wiring, README.
- **Migracja: żadna.** Kontrakt bootstrapu zostaje na wersji 1 —
  starsze CLI ignoruje `depth`, nowsze CLI ze starszym kitem `depth` nie
  dostaje; w obie strony fallbackiem jest dotychczasowe zachowanie (klon
  pełny). Płytkość wchodzi, gdy obie strony są nowe (10x-cli z flagą
  `--deep`). Istniejące klony w `.repos/` zostają, jakie są.

## 0.27.0 — 2026-09-17 (neutralny)

**Nowy skill `bench-summary` — migawka decyzyjna zamiast rankingu.**
Scoring, schematy i stemple er bez zmian; skill wyłącznie czyta
`results/` i renderuje.

- **Jednostka decyzji: koszt jednego akceptowalnego wyniku**
  (`koszt próby ÷ pass-rate`), a nie mediana. Model, który przechodzi
  połowę razy, kosztuje podwójnie za użyteczny wynik; model bez ani
  jednego zdania nie dostaje dużej liczby, tylko **„brak"**.
- **`summarize.mjs`** liczy to deterministycznie z drzew śledzonych
  przez gita (`results/**/result.json` + `attempts/**/patch.diff`),
  więc działa po `git clone`, bez `workspace/`. Dochodzą: przedział
  Wilsona dla pass-rate i **koszt przeglądu** (pliki / dodane linie),
  który celowo NIE wchodzi do scoringu — to koszt czasu operatora,
  nie oś, pod którą optymalizuje się modele.
- **Remisy raportowane jako remisy.** Gdy przedziały pass-rate nachodzą
  się, skill odmawia ustawiania modeli w kolejności i rozstrzyga po
  cenie. To najczęstszy sposób, w jaki podsumowanie wprowadza w błąd
  (różnica median, której próba nie utrzymuje).
- **`template.html`** — samowystarczalna strona z werdyktem na wejściu
  (model, cena akceptowalnego wyniku, nota o remisie), tabelą i
  przypisami definiującymi dwie nieoczywiste kolumny. Bez bundlera i
  bez sieci, jak asset leaderboardu.
- Rozgraniczenie: **bench-explain-results** zostaje debuggerem jednej
  anomalii, **bench-rubric** kalibracją sędziego, **bench-measure**
  kupowaniem prób. bench-summary niczego nie diagnozuje i nie mierzy —
  składa to, co już jest, w jedną odpowiedź.

**Cykl przestawiony na decyzję, nie na ranking.** Zmiany w skillach
upstream — schematy, scoring i stemple er bez zmian.

- **bench-new-task**: nowa reguła 7 — **zlecenie, które nie zmienia
  żadnej decyzji, nie jest zleceniem**. Wywiad pyta wprost o decyzję
  („czy możemy przestać wysyłać pracę featurową do modelu klasy
  sonnet?"), o **klasę pracy** (discovery-heavy / bugfix / refactor
  lokalny / komponent od zera) i o **koszt tej pracy dziś**. Nowe pola
  w `BACKLOG_TEMPLATE.md`: `Decision`, `Class`, `Work baseline`.
  Backlog porządkuje się **wartością decyzyjną** (częstotliwość ×
  dzisiejszy koszt), a nie atrakcyjnością zadania; akceptacja partii
  nazywa klasy, których backlog jeszcze nie pokrywa. Klasa jest tym,
  co pozwala bench-summary złożyć macierz **klasa × model** zamiast
  jednego wiersza — jedno zadanie to hipoteza o jednej klasie, nigdy
  reguła routingu dla repo.
- **bench-build**: nowa reguła 10 — **guard, który nie potrafi być
  czerwony, niczego nie mierzy**. Bramka partii dostaje krok **3a
  (kontrdowód dyskryminacji)**: dla każdej asercji zapis „czerwona na
  stanie startowym" / „czerwona na celowym zepsuciu" (wklejony output)
  / „nie potrafi być czerwona" → waga **0** z notą. Zielone na starcie
  dowodzi, że harness działa — nie że guard rozróżnia; guard, który
  jest zielony przed agentem i zielony po nim, przenosi swoją wagę do
  sędziego przez przypadek zamiast świadomie.
- **RUBRIC_AUTHORING.md**: trzy reguły opłacone pierwszym realnym
  biegiem. (1) Przy najcięższym kryterium pytanie **„czy to da się
  zaasertować?"** — kotwica opisująca obserwowalne zachowanie jest
  specyfikacją testu, a płacenie sędziemu za czytanie jej kupuje
  wariancję. (2) **Każdy wynik, który sędzia może zwrócić, jest
  kotwicą** — albo wyliczamy wartości pośrednie, albo mówimy wprost,
  że wolno tylko te z listy; milczenie gwarantuje dryf (sędziowie
  zwracali 0.8 i 0.9 przy kotwicach 1.0/0.5/0.0). (3) **Kotwica na
  pracę nie na tej powierzchni** — kompetentnie zrobioną, ale poza
  tym, co kryteria wyceniają; bez niej sędzia wymyśla wartość w biegu.
- **REPORT_TEMPLATE.md**: kontrdowód per asercja oraz projekcja
  kosztu mówiąca, **ile prób budżet naprawdę kupuje per model** —
  n=2 uzasadnia „model to potrafi", nigdy „robi to niezawodnie".
- **bench-measure**: próby rozdzielane asymetrycznie (dużo tam, gdzie
  kosztują grosze; dowód istnienia i wyjście tam, gdzie kosztują
  dolary), raportowanie komponentów, które niczego nie rozróżniły, i
  **bench-summary** jako następny krok, gdy pytaniem biegu było „który
  model do tej pracy".

## 0.26.0 — 2026-09-17 (neutralny)

**Rubryka powstaje w bench-build; bench-rubric to diagnostyka sędziego
na realnych próbach.** Scoring, schematy i stemple er bez zmian —
zmiana dotyczy wyłącznie skilli (kto pisze rubrykę i czym ją
kalibruje).

- **bench-build pisze rubrykę zadania** (`TASK_AUTHORING.md` krok 4a,
  nowy `RUBRIC_AUTHORING.md`): subagent — ten, który ma repo otwarte
  na pinie — zamienia oś oceny zlecenia w `evaluation-pool/judge/
  <zadanie>-rubric.md` (frontmatter `version`/`weights`, klauzula
  anty-nitpickingowa i kontrakt zwięzłości verbatim). Przewodnik
  dokłada: wycenę niekompletności raz (zadania fazowe), asymetrie
  repo kodowane w rubryce zamiast w prompcie, **reguły kciuka
  junior/senior/lead** per kryterium (rozpoznawalne wzorce
  i błędy z praktyki inżynierskiej, nie drabina złożoności) oraz
  checklistę wad wykrywanych czytaniem (brak podłogi dla pustego
  diffu, kotwice liczące zdarzenia zamiast ważące skutek, przeciek
  kompletności). Dowód: `bench validate --offline` + werdykt pustego
  diffu z `bench judge` wklejony do raportu. Sekcja raportu
  "Criteria digest for bench-rubric" → "Rubric" (REPORT_TEMPLATE.md).
  Rubryki nie podlegają decyzji o reużyciu (jedna na zadanie;
  `default-rubric` jest rubryką dema). Next step po judge-component:
  prosto do bench-measure — **pierwszy realny bieg jest kalibracją**;
  poprawka rubryki po nim to edycja + bump `version` + re-ocena
  zachowanych prób, nigdy re-run.
- **bench-rubric bez syntetyków** (`SKILL.md` napisany od nowa,
  `CALIBRATION_SET.md` usunięty): cienkie proxy nad `bench calibrate`
  — zbiór to `patch.diff` zachowanych prób (+ pusty diff) z ręczną
  oceną w `expected.md`; wymaga prób w `attempts/`, bez nich kończy
  się wskazaniem na bench-measure. Dwa kształty wywołania: stabilność
  jednego sędziego albo porównanie modeli sędziego (`--model`,
  kandydatów podaje użytkownik). Nie edytuje rubryk — wynik "rubryka
  źle rankuje" wraca jako edycja wg RUBRIC_AUTHORING.md. Skill mówi
  wprost, co mierzy: sędziego API, nie rate-attempt — stabilność
  przenosi się na sędziego-z-narzędziami tylko przez wspólny tekst
  rubryki. Powód zmiany: zbiór syntetyczny fabrykowała ta sama głowa,
  która pisała rubrykę (echo własnych kryteriów), kosztował realizm
  na pinie, a kalibrował instrument, którego leaderboard nie używa.
- Odwołania dostosowane: bench-measure (pierwszy pomiar = kalibracja,
  spot-check 2–3 diffów; edycje rubryk przez RUBRIC_AUTHORING.md),
  bench-explain-results (rozjazd rankingu → rubric fault jako edycja;
  rozrzut przy sensownym rankingu → bench-rubric), bench-refresh-task
  (rubryka czytana na nowo na nowym pinie: zmiana brzmienia = refresh,
  zmiana kryteriów = bump `version`; zbiór kalibracyjny ze starej ery
  nie jest portowany), bench-new-task + BACKLOG_TEMPLATE (oś oceny
  jako źródło rubryki), `evaluation-pool/judge/README.md`, AGENTS.md,
  README skilli.

## 0.25.0 — 2026-09-01 (neutralny)

**Minimalny kształt biegu nieblokującego: tracker na dysku, sędzia
w kontenerze, bench-build bez kontenerów per zadanie.** Scoring,
schematy i stemple er bez zmian; format zachowanej próby dalej `1`
(zmiany addytywne).

- **Marker próby w toku** (`attempt.ts`, ATTEMPT_FORMAT.md):
  `bench attempt` zajmuje numer próby plikiem `running.json` PRZED
  startem kontenera (zapis atomowy `O_EXCL`), usuwanym po zapisie
  `attempt.json`. Dotąd `attempt.json` powstawał dopiero na końcu,
  więc dwa równoległe wywołania (per model, w tle, na drugiej maszynie
  ze wspólnym drzewem) planowały tę samą `trial-N` i się nadpisywały.
  Teraz próba w toku jest dla planu zajęta (także przy `--force`;
  `--trial-index` na niej = błąd), przegrany wyścig o numer pomija
  próbę, a `bench evaluate` pomija katalogi z markerem. Marker
  przeterminowany (`started_at + timeout_s + 15 min`) = proces zginął:
  następne zajęcie numeru odkłada artefakty częściowe do
  `trial-N.aborted-<stempel>/` (pomijane przez ocenę, jak superseded)
  i wykonuje próbę od nowa. `running.json` poza gitem.
- **`bench status` (nowa komenda)** — tracker macierzy czytany
  z dysku: per zadanie × model — zachowane/cel (`defaults.trials`),
  ocenione (result.json ze stemplem BIEŻĄCEGO task_hash; ocena starą
  definicją liczona osobno), brakujące, koszt prób, w toku (z czasem
  od startu), przeterminowane, infra, aborted; lista prób w toku,
  podpowiedź następnego kroku; `--json` dla skilli. Modele = z configu
  + wszystkie obecne w attempts/.
- **`bench shell` (nowa komenda)** — sandbox sędziego-z-narzędziami:
  jednorazowy kontener z obrazu zadania (odtwarzany z task.yaml, gdy
  brak) z kopią zachowanego `workspace/` w `/workspace`; oryginał
  zamontowany `:ro`, kopia robiona wewnątrz kontenera, limity zasobów
  i cache zależności jak w ocenie. `-- <komenda>` wykonuje jedno
  polecenie (`bash -lc`) i zwraca jego kod wyjścia; bez — powłoka
  interaktywna. Zamyka jedyną realną lukę izolacyjną modelu
  local-first: rate-attempt kazał kopiować workspace na hosta
  (`cp -a … $(mktemp -d)`) i tam uruchamiać build/testy/aplikację —
  czyli wykonywać kod wyprodukowany przez oceniany model na maszynie
  operatora. Reguła: ocena z narzędziami biegnie tam, gdzie leży
  workspace (metadane i patch.diff wędrują gitem, workspace nie).
- **bench-build bez kontenerów per zadanie** (SKILL.md,
  TASK_AUTHORING.md, REPORT_TEMPLATE.md, BACKLOG_TEMPLATE.md).
  Diagnoza „zamulania": po 0.20.0 asercje skryptowe to repo-natywne
  guardy współdzielone per repo, więc `bench validate --assert`
  i smoke per subagent dowodziły N razy tego samego faktu o repo@pin,
  a fale po 2–3 subagentów wynikały z rywalizacji kontenerów.
  Nowy podział: subagent robi pracę tekstową (pin w worktree, prompt,
  task.yaml, digest kryteriów, `bench validate --offline`), kontener
  wyłącznie dla WŁASNYCH dowodów (zasiany overlay, nowy guard);
  orkiestrator uruchamia całą paczkę naraz i na końcu JEDNĄ **bramkę
  partii**: `bench validate --assert` (wszystkie deklaracje
  `reference` paczki) + smoke `bench attempt` na wszystkich nowych
  zadaniach + `bench evaluate --no-write-results`, wklejając wyjścia
  do sekcji „Batch gate" każdego raportu. Nowy status backlogu `built`
  (pliki + raport, bramka w toku) między `in-progress` a `done`.
- **Skille**: rate-attempt — całe wykonanie przez `bench shell`, próba
  bez `workspace/` (inna maszyna) to stop z raportem, batch przez
  `bench status`; bench-measure — biegi odłączone (tmux/nohup),
  `bench status` przed i po, ocena tego, co gotowe, gdy reszta
  jeszcze biegnie, reguła „oceniaj tam, gdzie workspace"; AGENTS.md
  i README-i zaktualizowane.

## 0.24.0 — 2026-08-27 (neutralny)

**Pivot: benchmark local-first, wykonanie oddzielone od oceny
(BENCHMARK_PLAN.md — odpowiedź na BENCHMARK_ISSUES.md).** GitHub
Actions przestaje być substratem wykonania; benchmark pracuje na
maszynie operatora (lub VPS). Stemple er i schemat result.json bez
zmian — wyniki sprzed pivotu porównują się w swoich erach jak dotąd.

- **Kontrakt zachowanej próby** (`.bench-kit/ATTEMPT_FORMAT.md`,
  format 1): próba jest trwała i samowystarczalna —
  `attempts/<zadanie>/<model>/trial-N/` z `attempt.json` (schemat
  `runner/src/schemas/attempt.ts`), `patch.diff`, `metrics.json`
  (koszt/tokeny z lokalnego opencode.db), `execution.json` oraz
  ZAWSZE zachowanym `workspace/` (poza gitem). Próba raz opłacona
  nigdy nie jest wyrzucana — re-run odkłada starą do
  `trial-N.superseded-<stempel>/`. Jedyny punkt styku wykonanie ↔
  ocena; wykonanie nie wie nic o rubrykach.
- **`bench attempt` zastępuje `bench run`**: lokalne wykonanie macierzy
  z semantyką top-up (istniejące zachowane próby się liczą, doganiane
  są braki), projekcją kosztu z historii `results/` PRZED startem
  i sufitem budżetu na CAŁY bieg (`defaults.max_cost_usd` /
  `--max-cost`). Cukier `bench attempt <zadanie> <model>`.
- **`bench evaluate` pracuje na zachowanych próbach** — uruchamialne
  wielokrotnie, na dowolnej wersji rubryki, bez ponownego płacenia za
  wykonanie (nowa rubryka = re-ocena ~$/próba, nie nowa era za $1000+).
  Obraz zadania odtwarza z task.yaml, gdy nie ma go lokalnie; rozjazd
  task_hash próby i bieżącego zgłasza głośno. Wyniki lądują w
  **`results/<zadanie>/<model>/trial-N/`** (result.json + judge.json)
  w repo instancji — commituje operator, historię ocen wersjonuje git.
  Nowe flagi: `--skip-judge` (guardy jako fakty dla sędziego),
  `--verdict <plik>` (werdykt sędziego-agenta), `--no-write-results`.
- **Skille `bench-measure` i `rate-attempt` (nowe)** — pomiar zawsze
  przez skill, nigdy „npm ręcznie": bench-measure prowadzi cały bieg
  (zakres macierzy, projekcja vs budżet, `bench attempt`, ocena,
  tabela wyników + ścieżki `results/` do commita użytkownika);
  rate-attempt to sędzia jako agent Z NARZĘDZIAMI:
  rubryka jako kontrakt, guardy jako fakty, praca na jednorazowej
  kopii zachowanego workspace'u (build/testy/uruchomienie aplikacji
  „produktowo"), werdykt składany deterministycznie przez
  `bench evaluate --verdict`. Wprost adresuje case „0.92 za diff,
  który wygląda kompletnie, przy czerwonych testach".
- **Demontaż CI wykonania**: workflowy `bench-run`/`bench-cell`,
  komendy `bench matrix`/`bench snapshot`, gałąź bench-data, PR-owa
  ścieżka danych i warstwy odporności z 0.21–0.23 usunięte. Bootstrap
  `update` sam usuwa wycofane workflowy z instancji. GHA instancji =
  `readiness` (walidacja on push, bez sekretów) + `leaderboard`
  (statyczny build z `results/` po commicie wyników; Cloudflare/GH
  Pages jak dotąd). Migracja wyników z bench-data: skopiuj drzewo
  `results/` z gałęzi do `results/` na masterze — stary układ
  z katalogiem ery agreguje się poprawnie (grupowanie po stemplach,
  nie po ścieżce).
- `artifacts.workspace` znika z bench.config.yaml (workspace zachowany
  zawsze — nieznane klucze w starych configach są ignorowane);
  `bench doctor` sprawdza nowe workflowy i lokalny model pracy; skille
  (bench-wiring przepisany na local-first, bench-build,
  bench-refresh-task, bench-rubric, bench-explain-results), AGENTS.md
  i README-i zaktualizowane do nowego modelu.

## 0.23.1 — 2026-08-27 (neutralny)

**Lekcja z pierwszego runu per komórka (bench-platforma-edu): wyłączone
„Allow GitHub Actions to create and approve pull requests" położyło
wszystkie komórki na kroku PR — wyniki przeżyły na gałęziach
`results/*` (failure-proofing zadziałał), ale każdy PR trzeba było
otworzyć ręcznie.** bench-wiring: uprawnienie Actions do PR-ów dołącza
do STANDARDOWEGO zestawu „Your steps" w zamknięciu (obok sekretów) —
wiring ma je wymuszać przed pierwszym runem, nie odkrywać po nim;
weryfikacja przez API wymaga admina, więc bez potwierdzenia setting
zawsze ląduje na checkliście użytkownika.

## 0.23.0 — 2026-08-27 (neutralny)

**Nowy model operacyjny benchmarku: komórka (model × zadanie) jako
niezależna jednostka wykonania i zapisu.** Dotychczasowy run-monolit
(pełna macierz w jednym workflow, wyniki kluczowane run_id) utrudniał
śledzenie i punktowe powtórki — teraz:

- **`bench-cell` (nowy workflow)** — jedna komórka: model × zadanie,
  próby równolegle w jednym jobie (ekonomia job-minut z 0.22.0
  zachowana). Dispatchowany przez orkiestrator albo ręcznie —
  „powtórz sonnet × zadanie X, próbę 2" to input `trial`. Wyniki
  wracają jako **PR na gałąź bench-data** (tabela prób w opisie);
  merge ownera czyni je oficjalnymi. Wymaga włączenia w repo
  instancji „Allow GitHub Actions to create and approve pull
  requests" (Settings → Actions → General).
- **Kanoniczne drzewo wyników** na bench-data:
  `results/<zadanie>/<era12>/<model>/trial-<n>/result.json` +
  `era.json` ze stemplami — ścieżki kluczowane TREŚCIĄ, nie run_id:
  re-run komórki/próby nadpisuje w miejscu, nowa era dostaje świeży
  katalog obok starej, próba zawalona (budżet, awaria) nie produkuje
  result.json i niczego nie nadpisuje. Zapis przez nową komendę
  **`bench snapshot`** (`--run <dir> --out <drzewo>`); układ w
  `runner/src/lib/results-tree.ts`.
- **`bench-run` = orkiestrator** — walidacja, `bench matrix`
  (skip-logic czyta drzewo results/ zamiast historii report.json;
  uwaga: widzi tylko wyniki ZMERGOWANE) i dispatch bench-cell per
  komórka z retry i imienną listą nieudanych dispatchów (ślepy re-run
  całości dublowałby wystartowane komórki). Joby trial/aggregate
  i partials/ znikają — utrwaleniem jest gałąź `results/*` + PR.
- **`leaderboard` przebudowuje się po merge'u wyników** (push na
  bench-data zamiast workflow_run po bench-run); agregacja
  (mediany, pass@k) liczy się przy publikacji `bench report` na całym
  drzewie results/. Raporty legacy `runs/<run_id>.json` zostają na
  gałęzi i dalej zasilają historię er dashboardu.
- **Failure-proofing CI**: inputy workflow wyłącznie przez env (koniec
  z interpolacją `${{ inputs.* }}` w shellu — wektor wstrzyknięcia),
  concurrency per komórka i na orkiestratorze (duplikaty czekają
  zamiast ścigać się o ścieżki), retry na klonie/pushu wyników
  i na inicie bench-data (wyścig dwóch komórek o pierwszy commit),
  jawny komunikat przy odrzuconym `gh pr create` (wyniki są już
  bezpieczne na gałęzi `results/<run_id>-<slug>`).

Migracja: skip-logic nie czyta starych raportów — pierwszy bench-run
po update widzi puste drzewo results/ i zmierzy komórki od nowa
(historia na dashboardzie zostaje). Schematy result/report i klucz ery
bez zmian — release neutralny.

## 0.22.1 — 2026-08-27 (neutralny)

**Domknięcie 0.22.0 po pierwszym runie zbiorczym (bench-platforma-edu):
przekroczony budżet wywracał job PRZED oceną — 6 opłaconych prób
($10.21) przepadło bez result.json, choć wszystkie się wykonały.**
Warunek stopu doprecyzowany:

- **Budżet nie wyrzuca opłaconych prób** (run.ts). Przekroczenie
  `max_cost_usd` PO ostatniej próbie (nic niezlecone) to głośny warning
  i kod 0 — pieniądze już wydane, macierz domierzona; kod 1 dopiero,
  gdy budżet realnie pominął zaplanowane próby (podsumowanie mówi ile).
  Komunikat budżetu mówi wprost: wykonane próby zostają do oceny.
  Budżet obowiązuje per wywołanie `bench run` — w CI per job zadania,
  nie per próba jak przy jobach jednostkowych; komentarz w
  bench.config.yaml każe wymiarować go na sumę prób najdroższego
  zadania.
- **Ocena i utrwalenie niezależne od kodu bench run**
  (workflows/bench-run.yaml). Krok `bench run` ma continue-on-error;
  evaluate biegnie zawsze, gdy w out/run są trial.json, a status joba
  odtwarza końcowy krok „Status prób" — dopiero PO ocenie, artefaktach
  i partials. Awaria/budżet nie może już zostawić opłaconych prób bez
  result.json.

## 0.22.0 — 2026-08-26 (neutralny)

**Wnioski z runu bench-platforma-edu utrąconego limitem billingowym GH
Actions: joby zbiorcze tną minuty ~liczba-prób-razy, a wyniki prób są
utrwalane od razu po ocenie — awaria agregacji nie przepala kosztu LLM.**
Run 6 prób zapłacił ~305 job-minut za ~78 minut wall-clocku (job per
próba = runner bezczynnie czekający na API modelu), po czym blokada
billingowa ubiła aggregate i artefakty — opłacone wyniki przepadły.
Zmiany wykonawcze, bez wpływu na scoring:

- **`bench run --parallel` + `defaults.parallel`** (run.ts,
  containers.ts, schemas/config.ts, bench.config.yaml). Próby biegną
  w poolu równoczesnych kontenerów (`shAsync`; 1 = sekwencyjnie,
  default schematu). Próba spędza większość czasu na czekaniu na API
  modelu, więc równoległość tnie wall-clock niemal liniowo. Budżet
  `max_cost_usd` zatrzymuje zlecanie nowych prób, nie ubija biegnących.
  Sufit pamięci per kontener to nie rezerwacja — runner ostrzega, gdy
  `parallel × memory_mb` przekracza pamięć maszyny silnika.
- **`bench matrix --batch`** (matrix.ts). Jeden job = jedno zadanie
  (`{task, models CSV, trials, slug}`) zamiast jobu per próba; billing
  GH Actions liczy job-minuty, więc job zbiorczy z `--parallel` płaci
  ~max(próba) zamiast sumy prób. Skip-logic bez zmian — per komórka;
  `models` zawiera tylko modele z brakami w bieżącej erze.
- **Utrwalanie wyników na bench-data od razu po ocenie**
  (workflows/bench-run.yaml, permissions `contents: write`). Job próby
  pcha result.json (jedyne wejście `bench report`, kilka KB/próba) na
  gałąź bench-data pod `partials/<run_id>/<slug>/` (retry na wyścig
  równoległych jobów). Aggregate scala artefakty CI z partials (te same
  ścieżki względne) — utrata artefaktów (retencja, blokada billingowa
  w połowie runu) nie przepala opłaconych prób: „re-run failed jobs"
  odtwarza raport bez powtarzania prób.
- **Sprzątanie partials w leaderboard** (workflows/leaderboard.yaml).
  Run z raportem w `runs/<id>.json` ma trwały zapis — jego partials
  schodzą z gałęzi; partials runów bez raportu zostają jako materiał
  do odzyskania agregacji.

## 0.21.1 — 2026-08-26 (neutralny)

- **bench-rubric bez rytuału PR** (bench-rubric/SKILL.md). Usunięta
  twarda reguła "Output via PR" — kalibracja rubryki to normalna praca
  na working tree instancji, nie zmiana wymagająca gałęzi i PR. Sekcja
  "PR" procedury przemianowana na "Finalize": te same artefakty
  (rubryka, zestaw kalibracyjny, bump `version` w frontmatterze), ale
  tabela median, wnioski i koszt kalibracji trafiają do podsumowania
  zamiast do opisu PR. Reguła er (lista zadań z rubryką w
  `evaluation[]`) też raportowana w podsumowaniu.

## 0.21.0 — 2026-08-26 (neutralny)

**Wnioski z pierwszej instancji z zadaniem plan-execution
(bench-platforma-edu): raport buduje się jako plik, rubryka wycenia
niekompletność raz, prompt neutralizuje instrukcje human-in-the-loop.**
Przegląd end-state realnej budowy zadania pokazał, że procedury
działały — z jednym rozjazdem procesowym (raport dowodowy nie
przetrwał handoffu) i dwoma lukami projektowymi. Pięć zmian:

- **Raport bench-build to plik, nie wiadomość** (bench-build/SKILL.md,
  TASK_AUTHORING.md, REPORT_TEMPLATE.md, AGENTS.md). Kanoniczna
  ścieżka: `reports/<zadanie>-build.md` w rocie instancji — celowo poza
  `tasks/<name>/` (nie wchodzi do `task_hash`, nie wycieka do workspace
  agenta) i poza `evaluation-pool/`. Krok 8 TASK_AUTHORING kazał raport
  "zwrócić" orkiestratorowi — więc lądował w czacie i wyparowywał,
  zostawiając deklaracje `reference:` w task.yaml bez śladu dowodowego.
  Bramka `done` u orkiestratora: wpis backlogu przechodzi na `done`
  dopiero, gdy plik raportu istnieje, a sekcje dowodowe niosą wklejone
  wyjścia komend (`bench assert` za każdą deklaracją `reference`,
  `bench validate --assert`) — nie deklaracje.
- **Wycena niekompletności raz — zakaz "completion bleed"**
  (bench-rubric/SKILL.md, REPORT_TEMPLATE.md). Kryterium-własność,
  które daje 0.0, gdy faza z danym zachowaniem w ogóle nie powstała,
  jest ukrytym drugim kryterium kompletności: kompletność steruje wtedy
  własną wagą plus każdą taką osią, a rubryka traci rozdzielczość
  dokładnie wśród prób częściowych, które ma rangować. Runner liczy
  total mechanicznie (brak mechanizmu N/A), więc reguła jest
  projektowa: kotwice własności oceniają fragment zachowania, który
  powstał, a własność bez prekursora we wcześniejszych fazach wchodzi
  w kotwice kompletności zamiast dostawać osobne kryterium. Zestaw
  kalibracyjny zadań fazowych dostaje obowiązkową parę "wczesne fazy
  zrobione dobrze, późniejsza nieobecna" vs "ta sama kompletność,
  niechlujnie" — brak separacji = symptom bleedu, naprawiany
  re-kotwiczeniem, nie korektą oczekiwań. Digest kryteriów w raporcie
  bench-build nazywa osie obserwowalne dopiero w późniejszych fazach.
- **Skan human-in-the-loop w materiałach zadania** (TASK_AUTHORING.md
  krok 3, REPORT_TEMPLATE.md). Plany pisane dla ludzi rutynowo
  zawierają "pause for manual confirmation" / "zapytaj przed" — agent,
  który posłucha, staje po pierwszej fazie, a stall czyta się jako
  porażkę modelu, będąc porażką harnessu. Prompt jawnie nadpisuje każdą
  taką instrukcję z dokumentów, na które wskazuje; wynik skanu
  (per dokument) trafia do raportu.
- **Projekcja kosztu pełnego runu w raporcie** (REPORT_TEMPLATE.md,
  bench-build/SKILL.md "Next step"). Szacunek trials × models × koszt
  próby vs `defaults.max_cost_usd` (budżet jest współdzielony przez
  cały run); gdy się nie mieści — rekomendacja dispatchu
  jednomodelowego / samej bramki smoke, podniesienie budżetu osobno
  jako decyzja człowieka. Macierz ucięta w połowie marnuje wydatek
  i daje częściowy, mylący leaderboard.
- **Higiena komentarzy współdzielonych asercji** (TASK_AUTHORING.md
  krok 4). Nagłówek asercji opisuje, co guard sprawdza i czemu jest
  neutralny kształtem — nigdy, które zadania go konsumują (konsumenci
  są odkrywalni z `evaluation[]` w task.yaml; atrybucja starzeje się
  przy pierwszym reuse). Zastana atrybucja przy reuse = dług zgłaszany
  w raporcie.

## 0.20.1 — 2026-08-26 (neutralny)

**Skille: `bench` to internals benchmarku, nie komenda użytkownika.**
Skille zakładały skrót `bench <command>`, którego część dokumentów nigdy
nie definiowała — a w PATH nie ma żadnego executable `bench` (bin
z `.bench-kit/runner/package.json` nigdzie nie jest linkowany; CI woła
runner przez `npm run bench --prefix`). Ujednolicenie wokół dwóch
perspektyw:

- Konwencja zdefiniowana raz w `.agents/skills/README.md` i powtórzona
  w każdym miejscu definicji skrótu: `bench <command>` = entrypoint
  runnera (`node --experimental-strip-types
  .bench-kit/runner/src/index.ts <command>` z rootu instancji, po
  jednorazowym `npm ci --prefix .bench-kit/runner`).
- **Agent uruchamia `bench` sam i nigdy nie instruuje użytkownika, by
  odpalał `bench …`** — powierzchnia użytkownika to workflow
  `bench-run`, sekrety/klucze API i git. W raportach subagentów komendy
  `bench` mogą występować jako dowód wykonania, nie jako instrukcje.
- Uzupełnione luki: bench-build/SKILL.md (orkiestrator używał komend bez
  definicji — sekcja "Runner tools" + doprecyzowany wykonawca
  odroczonego smoke'a), bench-explain-results (definicja inline przy
  regule "proof by command"), bench-wiring i bench-refresh-task
  (prerequisite npm ci + reguła POV).

## 0.20.0 — 2026-08-26 (neutralny)

**Zasada neutralności kształtu — koniec ukrytych testów
behawioralnych.** Ukryte testy szyte pod zadanie (montowane
z `$ASSERTION_DIR`, importujące moduły po ścieżkach/symbolach z planu,
odkrywające pliki agenta grepem, wymuszające środowisko jsdom) okazały
się w praktyce flaky u korzenia: zadanie wielo-plikowe ma wiele
poprawnych implementacji, a taki test mierzy "czy zakodowano tak, jak
wyobraził sobie autor", nie pracę — kanarki środowiska i dynamiczna
detekcja to były łaty na ten problem, nie rozwiązanie. Nowa doktryna:

- **Asercje skryptowe = wyłącznie repo-natywne guardy wykonania**
  (lint/typecheck/build/suita własnymi komendami repo bazowego).
  Wiążący papierek lakmusowy: dwie poprawne implementacje muszą
  dostać identyczny wynik z każdej asercji skryptowej. Jeden zestaw
  guardów per repo, współdzielony przez zadania.
- **Sędzia główną miarą treści implementacji** (domyślnie waga
  0.7–0.9): rubryka opisuje dobre i złe implementacje językiem
  zachowań; obowiązkowa **klauzula anty-nitpickingowa** (wybory
  pozostawione agentowi — układ plików, nazewnictwo, dekompozycja —
  nigdy nie są karane) i podział pracy z guardami (żadnych kryteriów
  wymagających uruchomienia kodu). `default-rubric` → v4 z klauzulą.
- **Overlay bugfixowy**: dwie ścieżki obserwowalności — guard-observed
  (suita repo czerwona na seedzie, kontrdowody jak dotąd) albo
  judge-observed (symptom buga verbatim w kryteriach rubryki; dowód =
  podłoga pustego diffa). Zakaz dowodzenia obserwowalności ukrytym
  testem.
- Procedury zaktualizowane spójnie: TASK_AUTHORING (krok 4 przepisany,
  self-check "shape-neutrality review" zamiast przeglądu odporności),
  REPORT_TEMPLATE, bench-new-task (osie jako zachowania), bench-rubric
  (trzy kontrakty rubryki), bench-refresh-task, bench-explain-results
  (diagnoza suspect-harness), README-y puli (`tests/` przepisane jako
  guard suity repo).

Runner bez zmian — schematy `check.yaml`/`task.yaml` te same; zmiana
jest proceduralna w skillach i konwencjach puli. Neutralny: nie
unieważnia policzonych wyników; bump `default-rubric` do v4 dotyczy
tylko zadań używających tej rubryki (w template — zadanie-demo).

## 0.19.1 — 2026-08-26 (neutralny)

**Niezawodny release: skrypt + bramka CI na spójność wersji.** Przy
0.19.0 tag i CHANGELOG poszły bez bumpu `.bench-kit/VERSION` — a to
z tego pliku (nie z tagów) CLI czyta wersję template'u, więc
`bench-kit update` odpowiadał "Already on template 0.18.0" i tag
trzeba było przesuwać siłą. Poprawki:

- **`.github/scripts/release.mjs <wersja> "<opis>"`** — jedyna
  wspierana ścieżka wydania: waliduje (semver, najnowszy wpis
  CHANGELOG == wersja, tag nie istnieje, gałąź master), bumpuje
  `.bench-kit/VERSION`, commituje, taguje i pushuje atomowo. Żyje
  w `.github/` — instancje go nie dostają.
- **CI (job check)**: bramka `.bench-kit/VERSION == najnowszy wpis
  CHANGELOG` na każdym pushu i PR — łapie dokładnie klasę rozjazdu
  z 0.19.0.
- **AGENTS.md**: reguła release'u wymienia bump `.bench-kit/VERSION`
  wprost i każe wydawać skryptem.

## 0.19.0 — 2026-08-26 (neutralny)

**Koniec implementacji referencyjnych — zadania definiują kryteria
oceny, nie diffy wzorcowe.** Dotychczas bench-build wymagał od
subagenta zaimplementowania całego zadania (reference.diff + warianty
kalibracyjne) jako materiału dowodowego i kalibracyjnego — przy dużych
zleceniach (kilkanaście plików, >1000 linii) nieutrzymywalne i zbędne
przy LLM-as-judge. Nowa doktryna: oczekiwania wobec przyszłych prób
wyraża **rubryka zbudowana z kryteriów oceny** (osie ze zlecenia:
do's/don'ts, mapa kamieni milowych) plus asercje **udowodnione na
stanie startowym**. Runner bez zmian — `reference:` w task.yaml zawsze
opisywał stan startowy, a sędzia czyta diff jako tekst; zmiana jest
wyłącznie proceduralna w skillach:

- **bench-build / TASK_AUTHORING.md**: zasada „you never implement the
  task"; dowody tylko ze stanu startowego; nowe **reguły odporności
  ukrytych testów** (test wyłącznie przez powierzchnie utrwalone
  verbatim w prompcie/planie, dynamiczne odkrywanie nazw wybieranych
  przez agenta, obowiązkowy kanarek środowiskowy); smoke run pełni
  rolę **sondy wykonalności** z regułą kwarantanny (asercja, której
  żadna próba nie zazielenia = suspect-harness, diagnoza lub waga 0 —
  nigdy obciążenie modeli); subagent oddaje **digest kryteriów**
  (greppowalne sygnały per oś) zamiast diffów kalibracyjnych.
- **Overlay bez zmian koncepcyjnych**; kontrdowód dla overlayi
  dodających pliki to teraz **sonda odwrotności buga** — minimalny,
  jednorazowy diff odsiewający seed (rozmiar ograniczony overlayem),
  wklejany do raportu i kasowany.
- **bench-rubric**: rubryka wyprowadzana z osi zlecenia; kalibracja na
  **zbiorze syntetycznym** wg nowego przewodnika `CALIBRATION_SET.md`
  (kanoniczny zestaw: empty / hard-violation / partial-milestone /
  complete-but-sloppy / complete-and-good; wiążące reguły realizmu —
  prawdziwe ścieżki i kontekst z repo na pinie; jeden diff = jedno
  pytanie; realne patch.diff z runów zastępują syntetyki z czasem).
- **bench-refresh-task**: bez portowania rozwiązania referencyjnego;
  przegląd odporności ukrytych testów przy każdym odświeżeniu.
- **bench-explain-results**: diagnoza asercji 0 przez sprawdzenie
  krzyżowe diffów prób zamiast odtwarzania reference.diff.
- **bench-new-task / BACKLOG_TEMPLATE**: oś oceny awansuje na
  **główne źródło gradingu** (dla dużych zadań z mapą faz dla
  partial credit).

Neutralny dla porównywalności: schematy i istniejące wyniki bez zmian;
zmienia się procedura budowy i kalibracji, nie definicje pomiaru.

## 0.18.0 — 2026-08-26 (neutralny)

**Archiwum workspace'u próby — `artifacts.workspace` w
`bench.config.yaml`** — dla wskazanych zadań każda próba zostawia
`workspace.tar.gz` (stan `/workspace` po pracy agenta, także po
timeoucie) obok `patch.diff` w katalogu próby; w CI archiwum jedzie
w istniejącym artefakcie `results-<slug>` joba próby. Cel:
obserwowalność — pobrać kod, który wyprodukował model, doinstalować
zależności, skonfigurować i uruchomić ręcznie, bez rekonstruowania
workspace'u z obrazu zadania i patch.diff.

Konfiguracja to mapa zadanie → opcje (`exclude`, default pomija
`node_modules`); wpis bez wartości = defaults. Ustawienie świadomie
żyje w `bench.config.yaml`, nie w `task.yaml`: nie jest częścią
definicji pomiaru, więc włączanie/wyłączanie nie zmienia `task_hash`
i nie zamyka ery porównywalności. Schemat configu rozszerzony
addytywnie (sekcja opcjonalna z defaults) — istniejące instancje
parsują się bez zmian; `bench validate` ostrzega o wpisach
wskazujących nieistniejące zadania. Zmiana `trial.sh` zmienia hash
obrazu bazowego w CI (jednorazowy rebuild + push do GHCR).

Decyzja o archiwum wchodzi też w cykl skilli: **bench-new-task** pyta
o nią w wywiadzie (pole opcjonalne z proponowanym defaultem — „tak"
dla zadań wartych ręcznego uruchomienia, „nie" gdy patch.diff mówi
wszystko; nowe pole `Workspace archive` w szablonie backlogu),
a **bench-build** — wyłącznie orkiestrator, nigdy subagenci (wspólny
plik a równoległość) — dopisuje wpis do `artifacts.workspace` po
przejściu zlecenia w `done` i raportuje to w sekcji „Next step".

## 0.17.1 — 2026-08-20 (neutralny)

Zmiana wyłącznie w skillu autorskim — bez wpływu na scoring, schematy
i runnera.

**bench-wiring: zakończenie jako checklista + jedno wezwanie do
działania** — luźna sekcja „Next step" ustępuje stałej strukturze
zamknięcia: potwierdzone fakty (każdy z dowodem od runnera), zmiany
wykonane w sesji (z plikiem), ponumerowane kroki użytkownika
w kolejności wykonania (modele w `bench.config.yaml` z podanymi
bieżącymi wartościami, zdalne repo, komendy `gh secret set`,
doładowanie konta providera przy płatnych modelach, decyzje czekające
na człowieka) i dokładnie jedno zdanie wezwania do działania.
Rekomendacja z alternatywami — jeśli jest — idzie nad checklisty, żeby
nie rozmywać finalnej prośby.

Dodatkowo w `AGENTS.md`: zasada „zmiana w skillach = release" — każda
pushowana zmiana strefy współdzielonej dostaje bump wersji wg SemVer
stosownie do wpływu, wpis w changelogu i tag.

## 0.17.0 — 2026-08-20 (neutralny)

Zmiana wyłącznie językowo-dokumentacyjna — bez wpływu na scoring,
schematy i runnera.

**Tłumaczenie na angielski** — wszystkie skille w `.agents/skills/`
(SKILL.md + szablony), README strefy skilli i główny README przechodzą
na angielski. Tłumaczenie idiomatyczne, nie 1:1 — workflow, kroki
i twarde zasady bez zmian merytorycznych. Ujednolicona terminologia:
order, guidance level (product-level / directional / surgical),
reference solution, task aging, precision ladder, model / task /
infrastructure fault. Placeholder-y w przykładach komend też po
angielsku (`wzorzec.diff` → `reference.diff`, `<nazwa>` → `<name>`).
Dodatkowo: sekcja Prerequisites w głównym README (użycie 10xCLI przez
npx) i drobne porządki w komentarzach `bench.config.yaml`
i zadania demo.

## 0.16.0 — 2026-08-20 (neutralny)

Zmiana wyłącznie w skillu autorskim — bez wpływu na scoring, schematy
i runnera.

**bench-wiring: podział na ścieżkę A (pierwszy czek) i ścieżkę B
(pierwszy run w CI)** — procedura rozjeżdża się na dwie części zamiast
jednej liniowej listy kroków. Ścieżka A ma budżet minuty i biegnie
lokalnie bez kontenerów: przeczytaj, co zrobił `bench-kit init`
(`instance.json`, `base_repos`, klon w `.repos/`, workflows),
uzupełnij **tylko** braki i zamknij temat zielonym `bench validate`.
Ścieżka B domyka pierwszy run: zdalne repo instancji, sekrety,
dispatch workflow `bench-run`, zielony run.

Dwie zasady rozdziału pracy stoją za tym podziałem: co zrobił init,
nie jest pracą wiringu (init odpalony z wnętrza repo produktowego sam
rejestruje repo bazowe, pinuje zadania-demo i klonuje), a co może
zrobić CI, nie jest pracą lokalnej maszyny (pierwszy run idzie przez
GH Actions z cache obrazów w GHCR). W konsekwencji brak silnika
kontenerów **nie blokuje** wiringu — lokalne kontenery są potrzebne
dopiero autorom zadań w `bench-build` (`bench assert`). Rozmowy
o modelach, sędzim i budżecie znikają z pierwszego czeku: co ma dobry
default w template, nie jest rozmową.

Dowodem wykonania jest teraz zielony run `bench-run` w CI, nie lokalny
smoke — PR_TEMPLATE wymaga linku do runu, a lokalny smoke jest
opcjonalny i jawnie oznaczony jako nietestujący sekretów repo. Wyjątek
z zasady 1 (commit na master świeżej instancji) dostał uzasadnienie:
`workflow_dispatch` wymaga workflowów na gałęzi domyślnej.

## 0.15.2 — 2026-08-18 (neutralny)

Zmiana wyłącznie w skillu autorskim — bez wpływu na scoring, schematy
i runnera.

**bench-explain-results: pytanie o źródło wyników na start** — nowy
krok 1 procedury pyta interaktywnie, czy diagnoza idzie z runu
lokalnego (`out/<run-id>/`), czy z CI; przy CI skill sam pobiera
artefakty (`gh run download`), a brak podanego id oznacza ostatni run
workflow `bench-run`. Gdy użytkownik wskazał źródło już w prośbie
(ścieżka, id, link, „ostatni run"), skill nie pyta, tylko potwierdza
wybór. Krok rozstrzyga też dwa przypadki brzegowe: wygasłe artefakty
(zostaje sam `bench-data/runs/<id>.json` → diagnoza kończy się na
poziomie raportu) i padnięty job `aggregate` (brak `report.json`, próby
czytane bez porównania z medianami). Pozostałe kroki przenumerowane
(1–7 → 2–8).

## 0.15.1 — 2026-08-18 (neutralny)

Zmiana wyłącznie w skillu autorskim — bez wpływu na scoring, schematy
i runnera.

**bench-wiring: jawne kroki dodania sekretów do zdalnego repo** —
checklista sekretów (krok 4) przy brakach wypisuje użytkownikowi gotową
komendę `gh secret set <NAZWA> --repo <owner/repo-instancji>` (lub
ścieżkę w UI) z jawnym rozróżnieniem, że sekret obecny tylko lokalnie
w env nie wystarczy workflowowi `bench-run`. PR_TEMPLATE analogicznie
wymaga komendy przy statusie „DO USTAWIENIA".

## 0.15.0 — 2026-08-18 (neutralny)

Zmiany wyłącznie w skillach autorskich — bez wpływu na scoring, schematy
i runnera. Rename przed szerszą adopcją instancji — bez aliasów wstecz.

**Rename skilli** — `bench-triage` → **`bench-explain-results`**
i `bench-refresh` → **`bench-refresh-task`**: katalogi, frontmatter
`name`, konwencja gałęzi (`bench-refresh-task/<nazwa>`), szablon
`TRIAGE_TEMPLATE.md` → `EXPLAIN_TEMPLATE.md` oraz wszystkie odwołania
krzyżowe (AGENTS.md, README stref, skille, komentarze runnera).
Historyczne wpisy changeloga zachowują stare nazwy.

**README strefy skilli zaktualizowane do stanu faktycznego** —
bench-refresh-task oznaczony jako dostępny (był „planowany"),
dopisany brakujący wpis bench-explain-results.

## 0.14.5 — 2026-08-18 (neutralny)

Zmiany wyłącznie w skillach autorskich — bez wpływu na scoring, schematy
i runnera.

**Smoke run warunkowy, bramka paczki zamiast rytuału** — krok 6.4
TASK_AUTHORING (próbny `bench run --smoke` + `bench evaluate`) wykonuje
się tylko, gdy sesja ma klucze API; bez sekretów subagent odnotowuje
odroczenie w raporcie i oddaje pracę, a jeden smoke wszystkich nowych
zadań paczki wykonuje się po przyjęciu plików, w środowisku z kluczami
(sekcja „Następny krok" bench-build). Bramki 6.1–6.3 (validate, wzorzec,
pusty diff) pozostają bezwarunkowe.

**Moc subagenta wg profilu zlecenia** — orkiestrator przy fan-oucie
obniża reasoning effort dla zleceń dokumentacyjnych/koncepcyjnych
(pełna procedura dowodowa bez zmian); zlecenia implementacyjne dostają
pełną moc.

## 0.14.4 — 2026-08-18 (neutralny)

Zmiany wyłącznie w skillach autorskich — bez wpływu na scoring, schematy
i runnera.

**Pin-kandydat od orkiestratora** — bench-build wyznacza przed
fan-outem pin-kandydata per repo bazowe (SHA + dowód zielonego CI)
i przekazuje go w promptach; subagent (TASK_AUTHORING) weryfikuje
tylko sens swojego zlecenia na kandydacie i może odstąpić
z uzasadnieniem w raporcie, zamiast przeglądać historię i CI od zera.

**Bramka środowiska oceny przed fan-outem** — orkiestrator doprowadza
środowisko (obraz `bench-base`, zależności runnera, docker) do stanu,
w którym `bench assert` na istniejącym zielonym zadaniu przechodzi,
zanim wystartują subagenci; awarie infrastrukturalne u subagenta to
odmowa z diagnozą w raporcie, nie samodzielna naprawa strefy wspólnej.

## 0.14.3 — 2026-08-18 (neutralny)

Zmiany wyłącznie w skillach autorskich — bez wpływu na scoring, schematy
i runnera.

**Oś oceny w zleceniu zadania** — wywiad bench-new-task pyta zawsze
o główną oś kalibracji rubryki (do's and dont's różnicujące oceny
w danym zadaniu); nowe pole **Oś oceny** we wpisie backlogu, a
bench-build (TASK_AUTHORING) traktuje je jako wiążące przy doborze
wariantów kalibracyjnych i przekazuje do bench-rubric.

**Chirurgiczne prompty przez subagenta** — przy poziomie naprowadzenia
*chirurgicznym* analizę repo bazowego z `.repos/` (ustalenie
plików/symboli do wpisu) bench-new-task wykonuje niezależnym
subagentem zamiast czytać repo w sesji wywiadu.

## 0.14.2 — 2026-08-17 (neutralny)

Refactor DX — artefakt dashboardu bajt w bajt bez zmian (poza źródłem).

**Frontend leaderboardu jako osobne pliki** — HTML/CSS/JS dashboardu
przeniesione z template literala w `leaderboard.ts` do
`runner/assets/leaderboard/` (`template.html`, `style.css`, `app.js`);
komenda skleja je w samowystarczalny `index.html` przez placeholdery.
Normalne podświetlanie i lintowanie frontendu, `app.js` testowalny
bezpośrednio w node. Tytuł strony jest teraz escapowany. Zero nowych
zależności; działa i z `src` (strip-types), i z `dist`.

## 0.14.1 — 2026-08-17 (neutralny)

Fix UI dashboardu — bez wpływu na scoring i schematy.

**Etykiety modeli bez kolizji** — na wykresie jakość vs koszt etykiety
punktów są rozmieszczane z detekcją kolizji (pozycje naprzemiennie
nad/pod punktem, łącznik przy odsunięciu); na trendzie median etykiety
końcówek serii są rozsuwane pionowo, a długie nazwy przycinane
z wielokropkiem (pełna nazwa w tooltipie). Przy okazji generowanie SVG
przepisane deklaratywnie (`el`/`chart`/`hGridLine`).

## 0.14.0 — 2026-08-17 (neutralny)

Benchmark stateless w obrębie ery scoringu + porządki na dashboardzie.
Scoring, stemple i schematy bez zmian — zmienia się tylko to, KTÓRE
komórki biegną i CO pokazuje dashboard.

**Skip-logic w `bench matrix`** — nowe flagi `--history <dir>`
(katalog raportów z gałęzi bench-data) i `--force`. Komórka
(model × zadanie), która w bieżącej — prospektywnej — erze ma już
w historii >= żądanej liczby prób, wypada z macierzy: dispatch
bench-run bez parametrów dogania tylko braki (nowe modele, zadania,
ery), zamiast palić budżet na re-runy. Prospektywny klucz ery liczy
się PRZED próbami z tych samych źródeł co stemple `bench evaluate`
(wspólny moduł `lib/era.ts` — jedno źródło prawdy dla evaluate,
report, leaderboard i matrix). Więcej prób niż w historii (top-up,
np. 3 → 5) = pełny re-run komórki od zera — próby między runami nie
są scalane. Workflow bench-run: nowy input `force`, job `plan`
pobiera gałąź bench-data (gdy istnieje), pusta macierz po
odfiltrowaniu pomija joby prób zamiast wywracać run.

**Dashboard tylko dla istniejących zadań** — `bench leaderboard`
dostał opcjonalny `--root <instancja>`: zadania nieobecne w `tasks/`
znikają z UI (historia zostaje na bench-data). Workflow leaderboard
przekazuje `--root` z workspace'u.

**Ranking przekrojowy modeli** — nad listą zadań zbiorcza tabela:
średnia nieważona median po bieżących erach zadań, śr. pass@1,
zaliczone zadania, pokrycie (X/Y zadań) i koszt pełnego przebiegu.
Przekrój idzie przez ery różnych zadań, więc UI opisuje go jako
orientację, nie pomiar.

## 0.13.0 — 2026-08-17 (neutralny)

Przyspieszenie runów CI ~3×: równoległe próby + obrazy przez GHCR.
Scoring, schematy i stemple ery bez zmian — kontener próby, limity
zasobów i punkt startowy patch.diff identyczne jak dotąd.

**Job per próba** — `bench matrix` emituje macierz model × zadanie ×
próba (flaga `--trials`, slug z sufiksem `--tN`), a `bench run` dostaje
`--trial-index n`: dokładnie jedna próba o numerze n (wyklucza się
z `--trials`/`--smoke`). Próby tej samej pary biegną równolegle w GH
Actions i składają się w komplet w `aggregate` — wall-clock runu spada
z trials × próba do ~1 × najdłuższa próba, przy tym samym koszcie
minut (billing per job-minuta). Lokalny `bench run` bez flagi działa
jak dotąd (sekwencyjnie). Uwaga: `defaults.max_cost_usd` odcina koszt
per wywołanie `bench run`, więc w CI działa teraz per próba, nie per
job z trzema próbami.

**Obrazy przez GHCR** — workflow loguje się do ghcr.io (GITHUB_TOKEN,
`permissions: packages: write`) i ciągnie obraz bazowy oraz obrazy
zadań po tagach-hashach treści (`.bench-kit/docker/**`, per zadanie
dodatkowo `tasks/<nazwa>/**`); zastępuje to docker save/load tar przez
actions/cache. Chybienie pull nie wywraca joba: runner buduje jak
dotąd, a job wypycha zbudowany obraz (push idempotentny,
continue-on-error). Nowa flaga `BENCH_REUSE_TASK_IMAGE=1` każe
runnerowi pominąć fetch + build obrazu zadania i czytać start-sha
z obrazu — kosztowny `task.prepare` (instalacja/build repo bazowego)
płacony raz per zmiana zadania, nie raz per job.

## 0.12.0 — 2026-08-17 (neutralny)

Przebudowa workflow autorstwa zadań: skill bench-task rozdzielony na
**bench-new-task** i **bench-build**; scoring i kontrakt asercji bez
zmian.

**bench-new-task** — krótki wywiad (jeden blok pytań na paczkę
pomysłów) kończy się zleceniem w stanowym backlogu `tasks/backlog.md`
zamiast pełną budową zadania: w jednej sesji można zdefiniować 5–10
zleceń bez czekania na piny, kontenery i samosprawdzenia. Backlog nie
wpływa na scoring (runner czyta w `tasks/` wyłącznie katalogi). Format
wpisu i cykl statusów (`pending` → `in-progress` → `done` /
`dropped`): BACKLOG_TEMPLATE.md w skillu.

**bench-build** — zamienia oczekujące zlecenia backlogu w zadania:
rozdziela je na subagentów (równolegle tylko przy izolowanych kopiach
repo, inaczej sekwencyjnie; wspólny fetch `.repos/` raz, przed
fan-outem), a każdy subagent wykonuje pełne dotychczasowe autorstwo —
pin, overlay, prompt, asercje, wagi, samosprawdzenie na referencji —
wg TASK_AUTHORING.md (dawna procedura bench-task, kroki po wywiadzie).
Orkiestrator pilnuje statusów w backlogu i raportuje zbiorczo; przy
pustym backlogu odsyła do bench-new-task.

**Zmiana zasady wyjścia dla nowych zadań: skille nie dotykają gita.**
bench-new-task i bench-build (wraz z subagentami) nie commitują, nie
tworzą gałęzi i nie pushują niczego — backlog to edytowany plik,
a zbudowane zadanie zostaje jako **pliki w drzewie roboczym** + raport
per zadanie z dowodami z referencji (REPORT_TEMPLATE.md w skillu,
dawny PR_TEMPLATE.md). Co dalej — commit, PR, review, odrzucenie —
decyduje wyłącznie użytkownik, na podstawie raportów. Rubryki
(bench-rubric), wiring i odświeżenia zadań (bench-refresh) dalej
wychodzą przez PR — zasada nadrzędna w AGENTS.md przeredagowana
z "zmiany scoringu wyłącznie przez PR" na "zmiany scoringu z dowodem
i śladem".

## 0.11.0 — 2026-08-17 (neutralny)

Warstwa narzędzia z OPTIMIZATION.md (N1–N3) — cięcie kosztu cyklu
autorstwa zadań; scoring i kontrakt asercji bez zmian.

**N1 — ciepłe środowisko oceny.** Kontenery oceny (`assert`,
`validate --assert`, `evaluate`) dostają trwały wolumen
`bench-deps-cache` z cache'ami menedżerów pakietów (npm/yarn/pnpm/
pip/uv/Playwright/XDG) — asercje dalej same instalują zależności,
ale instalacje trafiają w ciepły cache zamiast w zimną sieć.
Wyłączenie: `evaluation.deps_cache: false` w bench.config.yaml albo
`--no-deps-cache` per wywołanie. Kontenery próby agenta celowo cache'u
nie dostają. Drugi kierunek: opcjonalne pole `prepare` w task.yaml —
komenda bash zapiekana w obraz zadania na etapie `prepare` `bench run`
(raz na obraz, z siecią); jej artefakty są commitowane i start-sha
obrazu aktualizowany, więc nie zaśmiecają patch.diff. Agent też dostaje
przygotowany stan — jawna decyzja projektowa autora zadania.

**N2 — praca wsadowa i równoległość.** `bench assert` przyjmuje
`--patch` wielokrotnie: komplet diffów (wzorzec + warianty + pusty)
ocenia JEDNO wejście do kontenera — evaluate.mjs aplikuje każdy patch
na stan startowy, uruchamia komplet asercji i resetuje workspace
między patchami (katalogi zależności zostają, więc instalacja płaci
się raz na wsad); wynik per patch w `checks-batch.json`, patch
nieaplikowalny raportowany jako `patch_error`, nie wywrotka wsadu.
`bench calibrate` dostał `--parallel` (default 3) — werdykty rundy
lecą pulą o ograniczonej równoległości zamiast sekwencyjnie.

**N3 — wyjście maszynowe.** `--json` w `bench assert` (wyniki per
asercja / per patch) i `bench calibrate` (podsumowanie rundy: min/med/
max/rozrzut per diff, mediany kryteriów, koszt); postęp idzie wtedy na
stderr, stdout należy do struktury. `bench judge` wypisywał JSON już
wcześniej. Koniec parsowania tabelek w pętli „zmierz → porównaj →
zdecyduj" i klasy pomyłek „kod wyjścia zjedzony przez potok".

**N1 w CI — cache między runami GH Actions.** Wolumen
`bench-deps-cache` żyje tylko przez czas joba, a obraz bazowy budował
się od zera w każdym jobie macierzy. Workflow `bench-run` dostał:
(1) `actions/cache` na katalogu zależności ocen — runner wspiera
env `BENCH_DEPS_CACHE_DIR` (bind-mount katalogu hosta zamiast
nazwanego wolumenu), klucz per run z restore-keys po prefiksie, więc
cache akumuluje się między runami; (2) `docker save`/`load` obrazu
bazowego z kluczem `hashFiles('.bench-kit/docker/**')` — przy
trafieniu `BENCH_REUSE_BASE_IMAGE=1` każe runnerowi pominąć rebuild
(apt + `npm install -g opencode` raz per zmiana definicji obrazu,
nie raz per job). Świeżość gwarantuje klucz cache'u; lokalnie obu
env nie ustawiaj. Instancje dostają nowy workflow przy
`bench-kit update`.

**OOM (wada pomiaru z OOM.md) — warstwy 1–3.** Próby zabijane przez
OOM killer maszyny silnika wpływały do median jako wynik modelu, karząc
dokładnie te modele, które weryfikują swoją pracę. Zaadresowane:

- *Warstwa 1 (sygnał):* `bench doctor` sprawdza pamięć maszyny silnika
  kontenerów — WARN poniżej 4 GiB, BRAK gdy nie mieści skonfigurowanego
  limitu.
- *Warstwa 2 (jawny limit, stempel ery):* `resources.memory_mb` /
  `resources.pids_limit` w bench.config.yaml, nadpisanie per zadanie
  polem `memory_mb` w task.yaml. Limit obowiązuje w kontenerze próby
  ORAZ kontenerach oceny (`--memory` = `--memory-swap`, bez swapu),
  jest zapisywany w trial.json i stemplowany w result.json jako
  `stamps.memory_limit_mb` — zmiana pułapu zasobów zmienia miarę, więc
  nie może wyglądać jak poprawa modelu.
- *Warstwa 3 (klasyfikacja):* kody wyjścia 128+N bez timeoutu dostają
  mechanikę znaną z awarii providera — retry 1× (archiwum
  `signal-kill-attempt-1/`), a powtórka oznacza próbę jako
  nieinterpretowalną (`resource_kill` + `infra_failure` w trial.json →
  `bench evaluate` ją pomija, nie wlicza zera do median), zapisuje
  diagnostykę do `signal.json` (sygnał, hint, limit, ogon agent.log)
  i kończy run głośnym ostrzeżeniem oraz kodem 1. Kontener oceny przy
  kodzie sygnałowym nazywa sygnał i limit w komunikacie błędu.
- *Warstwa 4* to pole `prepare` (patrz N1): środowisko zapieczone
  w obraz usuwa główne źródło szczytu pamięci w próbie.

Nowy wiersz w tabeli objawów bench-triage (exit 137 / `signal.json`);
bench-wiring prowadzi przez ustawienie limitów. Rozstrzygnięcia
z OOM.md rozdz. 6 zapisane w dokumencie: kontener próby musi mieć sieć
(API providera), „offline" dotyczy materiału zadania.

Schematy: nowe pola `evaluation.deps_cache`, `resources.*` (config),
`prepare`, `memory_mb` (task.yaml) i `stamps.memory_limit_mb`
(result.json) są opcjonalne z defaultami — istniejące instancje
i wyniki przechodzą bez migracji. Skille bench-task / bench-rubric /
bench-refresh / bench-triage / bench-wiring odwołują się do nowych
możliwości.

## 0.10.1 — 2026-08-17 (neutralny)

Naprawa bootstrapu na macOS: CLI klonuje template do `mkdtemp(tmpdir())`,
a tam `/var/folders` jest symlinkiem do `/private/var` — Node rozwiązuje
symlinki w ścieżce entry (`import.meta.url`), więc guard „uruchomiony
jako skrypt" nie trafiał w surowe `argv[1]` i `main()` cicho nie
startował (pusty stdout → `bootstrap_failed: no parsable response`
w CLI). Guard porównuje teraz realpath obu stron; regresja pokryta
testem spawnu przez symlinkowaną ścieżkę.

## 0.10.0 — 2026-08-17 (neutralny)

Logika instancji przeniesiona z 10x-cli do kitu: nowy katalog
`.bench-kit/bootstrap/` (kontrakt v1) wykonuje `init`/`update`/`repair`
— żądanie JSON na stdin, odpowiedź JSON w ostatniej linii stdout.
Zasada podziału: **kit zna siebie, CLI zna maszynę użytkownika** —
CLI zostaje przy klonie template'u, wykryciu repo bazowego i profilu
narzędzia; strefy plików, manifest, rejestracja repo, pinowanie
zadań-demo i `git init` żyją w kicie. Najważniejszy skutek: `update`
wykonuje bootstrap z NOWEJ wersji kitu, więc template zmieniający układ
przywozi ze sobą własną migrację.

Przy okazji domknięty przeciek plików template-only: `.github/`
(self-test template'u), `benchkit.png` i `docs/` nigdy nie trafiają do
instancji — broni tego test w kicie (`.github/tests/`), nie w CLI.

Wymaga 10x-cli z obsługą kontraktu bootstrapu (starsze CLI init/update
nadal działa po staremu na starszych tagach). Zmiany nie dotykają
runnera ani scoringu istniejących zadań.

## 0.9.0 — 2026-08-16 (neutralny)

Konwencja lokalnych klonów rep bazowych: `.repos/<nazwa>/` w korzeniu
instancji (gitignorowane). `10x bench-kit init` (CLI ≥ wersji z tym
wsparciem) klonuje tam wykryte repo produktowe od razu przy tworzeniu
instancji, a skille bench-task / bench-refresh / bench-wiring używają
tego klonu zamiast klonować za każdym razem do scratchpada. Zasady
w AGENTS.md: sprawdź `.repos/` zanim sklonujesz gdziekolwiek, `git fetch
origin` przed wyborem pina (pin musi istnieć na remote), zero pushy.

Bench-task: wywiad jest teraz jawnie interaktywny (AskUserQuestion /
request_user_input) i pyta o **poziom naprowadzenia promptu**
(produktowy / kierunkowy / chirurgiczny) — decyzję, ile prompt zdradza
o miejscu zmiany, podejmuje użytkownik, nie agent; krok prompt.md
i szablon PR-a respektują wybrany poziom.

Zmiany nie dotykają runnera ani scoringu istniejących zadań.

## 0.8.0 — 2026-08-15 `[scoring-breaking]`

Wdrożenie safe defaults z przejścia pełnego cyklu instancji jako
konsument template'u 0.7.0 (IDEAS.md) — cięcie ręcznej roboty
i najdroższych błędów narzędzia. `SCORING_VERSION` 1 → 2.

- **Sędzia: koniec zerowania środka skali** (najdroższy znaleziony błąd):
  `judge.max_tokens` w bench.config.yaml (default 8192 zamiast stałych
  2048 — u sędziów z rozumowaniem reasoning liczy się do budżetu i limit
  ucinał JSON w połowie, systematycznie zerując diffy sporne
  i częściowe); dla OpenRouter `reasoning: { exclude: true }` +
  `usage: { include: true }`; **retry 1×** przy niepoprawnym JSON-ie
  (pierwsze podejście zostaje w judge.json — audyt nie cierpi); zapis
  `finish_reason` i `usage` w werdykcie ("model nagadał prozy" vs
  "ucięło na limicie" widać bez sondy do API).
- **Kontrakt zwięzłości w default-rubric (v3)**: zacznij od `{`,
  uzasadnienie jedno zdanie ≤ 150 znaków bez cudzysłowów i nowych linii,
  score jako pojedyncza liczba — na kalibracji 12/12 poprawnych
  werdyktów, rozrzut 0.000; ta wiedza jest uniwersalna, więc siedzi
  w template, nie w każdej firmie osobno.
- **Wersja rubryki per rubryka**: frontmatter `version` w rubryce;
  stempel `stamps.rubric_version` to `<rubryka>@<wersja>[+…]` liczone
  z rubryk faktycznie użytych przez zadanie ("none" bez składowej
  judge) — kalibracja rubryki otwiera nową erę tylko zadaniom, które
  jej używają, zamiast unieważniać całą instancję. `judge.rubric_version`
  w configu zostaje jako opcjonalny fallback legacy; `validate` zgłasza
  brak wersji (error) i legacy fallback (warning) — rozjazd configu
  z rubryką (0.7.0: config "1" vs rubryka v2) przestaje być możliwy.
- **`bench calibrate`** — pomiar rozdzielczości rubryki na zbiorze
  kalibracyjnym (`--task`, `--set`, `--repeats`, `--label`): min/med/max
  + rozrzut per diff, mediany per kryterium, koszt sędziego z usage,
  runda dopisywana do results.json zbioru; zastępuje bashową pętlę
  pisaną od nowa w każdej instancji. Skill bench-rubric zostaje przy
  osądzie (projekt zbioru, decyzja o iteracji).
- **`bench doctor`** — deterministyczna checklista środowiska (silnik
  kontenerów, node, zależności runnera, obecność kluczy — nigdy
  wartości, remote, workflows, klonowalność base_repos): tabela OK/BRAK
  z jednym zdaniem "co zrobić"; skill bench-wiring woła komendę zamiast
  odtwarzać prozę.
- **`bench run --smoke`** — 1 próba na pierwszym modelu z listy;
  sprawdzenie rur po wiringu bez dobierania flag.
- **Budżet zamiast rytuału zgody**: `defaults.max_cost_usd`
  w bench.config.yaml — `bench run` przerywa po przekroczeniu sumy
  kosztów prób; zgoda człowieka potrzebna przy podnoszeniu budżetu,
  nie przed każdym runem. Skille (task/rubric/wiring/refresh/triage,
  AGENTS.md) raportują koszt faktyczny zamiast negocjować szacunki.
- **Koszt sędziego widoczny**: `result.json.judge_cost_usd` (osobno od
  kosztu modelu), `report.json.total_judge_cost_usd` + kolumna
  `median_judge_cost_usd` — przy tanich modelach sędzia bywa
  porównywalną pozycją i "koszt na leaderboardzie" mylił.
- **`provider_error` + retry próby**: agent exit != 0 z 5xx/429
  w agent.log dostaje `provider_error: true` w trial.json i jeden retry
  (artefakty pierwszego podejścia w `provider-error-attempt-1/`) —
  awaria providera przestaje się wliczać do median jako pusta próba.
- **`static/lint` z detekcją package managera** po lockfile'u
  (pnpm/yarn/bun/npm) — realne monorepo nie traci składowej static
  z winy stacku; w README puli tests wzorzec **asercji zero
  zależności** (`node --test` z `$ASSERTION_DIR`).
- **Skille**: wyjątek "pierwsza konfiguracja bez PR-a" w bench-wiring
  jawnie obejmuje przepięcie zadania-demo; bench-wiring preferuje https
  dla publicznych repo (SSH wymusza klucz tam, gdzie https nie wymaga
  nic); bench-task ostrzega przed czytaniem `$?` po potoku; bench-triage
  zna `provider_error`.
- Release jest `[scoring-breaking]` (SCORING_VERSION → 2): zmienia się
  zachowanie sędziego (budżet tokenów, retry) i format stempla
  `rubric_version` — wyniki po adopcji otworzą nowe ery. Wsteczna
  zgodność schematów zachowana: stare result.json/report.json parsują
  się bez zmian (`judge_cost_usd` opcjonalne, legacy rubric_version
  spada na config).

## 0.7.0 — 2026-08-14 `[scoring-breaking]`

- **Stempel `scoring_version`** (fix
  [#1](https://github.com/przeprogramowani/10x-bench-kit/issues/1)):
  nowy plik `.bench-kit/SCORING_VERSION` (start: `1`), podbijany
  WYŁĄCZNIE przy release'ach `[scoring-breaking]`. `result.json`
  dostaje `stamps.scoring_version`; klucz ery w `bench report`
  i `bench leaderboard` używa `scoring_version` zamiast
  `template_version` — neutralne release'y template'u przestają
  rozdzielać ery na dashboardzie. `template_version` zostaje
  w stemplach jako informacja; meta ery na dashboardzie pokazuje
  "scoring vN" (era może obejmować wiele wersji template'u).
- **Wsteczna zgodność**: `scoring_version` jest opcjonalne w schemacie —
  wyniki i raporty sprzed tej wersji parsują się bez zmian, a ich klucz
  ery spada na `template_version`, więc historyczne ery się nie
  przetasowują. Zweryfikowane na realnej historii bench-data instancji
  referencyjnej + syntetycznych raportach (dwa neutralne bumpy przy tym
  samym scoringu → jedna era).
- Release jest `[scoring-breaking]`, bo zmienia grupowanie er: pierwszy
  run po adopcji otworzy nowe ery (klucz "1" zamiast wersji template'u)
  dla wszystkich zadań. Kolejne neutralne release'y już er nie ruszą —
  po to ta zmiana.

## 0.6.0 — 2026-08-14 (neutralne)

- **Skille `bench-refresh` i `bench-triage`** — komplet zestawu
  z SKILLS_DESIGN. `bench-refresh`: odświeżenie przeterminowanego
  zadania (nowy pin → werdykt sensowności → overlay i asercje ponownie
  na referencji → `expires` → PR = nowa era zadania; wycofanie zamiast
  sztucznego ratowania; zakaz zmian in-place asercji współdzielonych).
  `bench-triage`: diagnoza wyników runu (report → result → artefakty,
  tabela objaw→ścieżka), klasyfikacja wina modelu / zadania /
  infrastruktury, wyjście komentarz/issue — nigdy zmiana scoringu.
  Oba przetestowane odbiorczo na instancji referencyjnej (issue #8,
  PR #9).
- **`AGENTS.md`** w korzeniu template'u — instrukcje dla agentów
  pracujących w instancji: kolejność skilli (wiring → task → rubric →
  refresh → triage), przeznaczenie high-level, zasady nadrzędne.
  Wędruje z template'em do instancji; przy `update` synchronizowany
  jako propozycja diffu (strefa współdzielona, wsparcie w 10x-cli od
  PR #33).

Neutralne dla scoringu: żadnych zmian w runnerze, schematach ani
rubrykach.

## 0.5.0 — 2026-08-14 (neutralne)

- **Skille przeniesione do `.agents/skills/`** — mainstreamowa,
  tool-agnostyczna konwencja (jeden katalog czytany przez różne narzędzia
  agentowe). Bez symlinka kompatybilności: `10x bench-kit init`/`update`
  (od 10x-cli v1.14.0+) auto-wykrywają źródło skilli w template
  i materializują je w instancji pod ścieżką narzędzia wybranego przy
  `init` (`.claude/skills/` dla Claude Code itd., wybór w `instance.json`).
  Istniejące instancje: `update` zsynchronizuje skille pod dotychczasową
  ścieżką (domyślny profil claude-code) — nic do zrobienia ręcznie.
- Leaderboard: tabela i wykres jakość-vs-koszt bieżącej ery pokazują
  **najświeższy wynik per model** (unia modeli ze wszystkich runów ery),
  nie tylko wiersze ostatniego runu — rytuał "dispatch tylko z nowym
  modelem" nie chowa już starszych modeli; wiersze spoza najnowszego runu
  dostają stempel runu, z którego pochodzą. Zmiana czysto prezentacyjna
  (report.json bez zmian).

## 0.4.2 — 2026-08-14 (neutralne)

- Fix workflow `leaderboard`: przygotowanie gałęzi `bench-data` padało
  na drugim runie (`FETCH_HEAD` jest per-worktree — fetch w głównym
  worktree nie jest widoczny w `data/`); teraz jawny ref
  `refs/remotes/origin/bench-data`. Pierwszy run przechodził, bo szedł
  ścieżką orphan.

## 0.4.1 — 2026-08-14 (neutralne)

- Workflow `leaderboard`: opcjonalny deploy na **Cloudflare Pages** —
  aktywuje się, gdy instancja ma sekrety `CLOUDFLARE_API_TOKEN`
  (uprawnienie Cloudflare Pages: Edit) i `CLOUDFLARE_ACCOUNT_ID`;
  nazwa projektu z repo variable `CLOUDFLARE_PAGES_PROJECT` (default:
  nazwa repo), projekt tworzony automatycznie przy pierwszym deployu.
  Publikacja działa niezależnie od widoczności repo GitHuba — domyka
  lukę z 0.4.0 (GH Pages niedostępne dla prywatnych repo na darmowym
  planie). Bez sekretów krok jest pomijany; GH Pages i artefakt
  `leaderboard-site` bez zmian.

## 0.4.0 — 2026-08-14 (neutralne)

Leaderboard — pierwsza wersja z publikacją dashboardu. Zmiana neutralna
dla scoringu: nie dotyka wykonania prób, oceny ani schematów wyników.

- Nowa komenda `bench leaderboard --history <dir> [--out <dir>]
  [--title <s>]`: buduje statyczny dashboard z historii report.json
  (jeden plik = jeden run). Ery nigdy nie są mieszane — bieżącą erą
  zadania jest ta z najnowszym runem, starsze zostają widoczne jako
  historia. Widoki: tabela median (wynik + pass@1/pass@k + koszt/czas),
  jakość vs koszt (oś log), trend median między runami w obrębie ery.
  Samowystarczalny HTML (dane wbudowane, zero zależności sieciowych),
  tryb jasny i ciemny; obok ląduje data.json ze sklejoną historią.
- Realny workflow `leaderboard.yaml`: trwała historia raportów na
  gałęzi `bench-data` (`runs/<run_id>.json` — artefakty CI wygasają,
  gałąź nie), trigger po udanym bench-run + `workflow_dispatch`
  z backfillem z jeszcze żywych artefaktów, deploy na GitHub Pages.
  Pages wymaga repo publicznego albo płatnego planu — gdy niedostępne,
  deploy jest pomijany z warningiem, a dashboard zawsze zostaje
  artefaktem `leaderboard-site`.
- Nowy schemat `report.ts` (zod) — kontrakt report.json spisany jawnie
  (dotąd tylko implicit w `bench report`).

## 0.3.0 — 2026-08-13 `[scoring-breaking]`

`[scoring-breaking]` przez zmianę kontraktu sędziego i rubryki domyślnej:
adopcja rubryki z wagami we frontmatterze zmienia sposób liczenia
składowej judge (total liczy runner, nie model) — wyniki liczone starą
i nową ścieżką nie są porównywalne. Instancja, która zostaje przy
rubrykach bez frontmattera, zachowuje stary kontrakt (zmiana wstecznie
zgodna technicznie, era zamyka się przy adopcji rubryki).

- Total sędziego liczony przez runner: rubryka może deklarować wagi
  kryteriów we frontmatterze YAML (`weights:`, suma = 1) — wtedy
  `parseVerdict` liczy total z `criteria[*].score` (clamp do [0,1],
  brak kryterium = 0 z powodem), a arytmetyka modelu jest poza pętlą
  oceny (lekcja z kalibracji: "policz dokładnie" prowokowało wyrażenie
  zamiast liczby = niepoprawny JSON = 0). Nowe pole `total_source`
  (`runner`/`model`) w werdyktach (judge.json) rozróżnia tryby w audycie.
- `bench validate` dla rubryk z frontmatterem: wagi sumują się do 1,
  kryteria bloku formatu odpowiedzi pokrywają się z kluczami wag.
- `default-rubric` podbita do skalibrowanej v2 (correctness 0.6 /
  scope 0.25 / quality 0.15 + kotwice, z kalibracji na
  fix-auth-validation) z frontmatterem; format odpowiedzi bez `total`.
- Skill `bench-wiring` — od świeżego init do pierwszego zielonego runu:
  rozpoznanie stanu → repo bazowe → modele i sędzia → checklista
  sekretów (nazwy i obecność, nigdy wartości) → validate → smoke run
  (koszty jawne) → PR. Komplet skilli pierwszej fali poza odłożonymi
  bench-refresh/bench-triage.

Schemat `task.yaml` rozszerzony wstecznie zgodnie (nowe pole
opcjonalne) — `task_hash` zmienia się dopiero, gdy zadanie zadeklaruje
`reference`, co otwiera nową erę tylko tego zadania.

Enablery skilli (SKILLS_DESIGN): zasada "testuj na referencji, zanim
zaproponujesz" dostała tanie wejścia w runnerze.

- `bench assert` — pojedyncze asercje nie-LLM-owe z puli na referencji,
  bez pełnego cyklu próby: stan startowy (repo@pin + overlay + commit
  startowy) budowany na hoście i montowany do kontenera oceny (ten sam
  `evaluate.mjs`, wynik tożsamy z `bench evaluate`). Tryby `--task`
  (domyślnie wszystkie asercje nie-LLM-owe zadania, `--no-overlay` dla
  czystej referencji) albo `--repo`/`--commit` (+ `--overlay`);
  `--patch` nakłada diff (np. wzorcowe rozwiązanie). Exit 0 = wszystkie
  score 1, exit 1 = którakolwiek niżej — skill sprawdza oba kierunki.
- `bench judge` — pojedyncze wywołanie sędziego na zadanym diffie
  (`--task` + `--patch`, opcjonalnie `--rubric`, `--model` do porównań
  sędziów przy kalibracji); werdykty JSON na stdout, ta sama ścieżka
  co w `evaluate`. Fundament `bench-rubric`.
- `task.yaml`: opcjonalne pole `reference` — deklaracja oczekiwanego
  zachowania asercji nie-LLM-owych na stanie startowym (`pass` = guard,
  musi przechodzić na starcie; `fail` = miara pracy, ma nie przechodzić,
  inaczej zadanie przechodzi się pustym diffem).
- `bench validate`: spójność deklaracji `reference` (klucze ⊆
  `evaluation[]`, tylko nie-LLM-owe; ważona asercja bez deklaracji →
  warning) oraz nowa flaga `--assert` — weryfikacja referencyjna:
  zadeklarowane asercje biegną na stanie startowym, rozjazd z deklaracją
  = error. Domyka odłożoną część kontraktu `validate`; z deklaracją
  `static/lint: pass` obie lekcje pierwszego runu (brak `npm ci`,
  zastane błędy lintu referencji) zostałyby złapane przed CI.
- Refaktor wewnętrzny: wspólne `lib/containers.ts` (silnik, obraz
  bazowy) i `lib/reference.ts` (stan startowy, asercje na workspace)
  używane przez run / evaluate / assert / validate.

## 0.2.0 — 2026-08-13

Neutralny formalnie (0.1.0 nie liczyło jeszcze żadnych wyników — to
pierwsza wersja zdolna do scoringu, więc otwiera pierwszą realną erę
porównywalności).

- `bench validate` zaimplementowane: parsowanie schematami
  (bench.config.yaml, task.yaml), spójność referencji `evaluation[]`
  z evaluation-pool (rubryki judge muszą zawierać parsowalny format
  odpowiedzi), spójność wag z doborem asercji, sędzia ≠ modele oceniane,
  klonowalność repo bazowych i istnienie pinów (`--offline` pomija sieć),
  warning po `expires`.
- Asercja `static/lint` w evaluation-pool (używana przez zadanie-demo).
- `bench run` zaimplementowane: budowa obrazu bazowego + obrazów zadań
  (repo@pin + overlay + commit startowy zapieczone w obraz — próby bez
  sieci), próby w jednorazowych kontenerach (docker/podman) ze świeżym
  `XDG_DATA_HOME`, `opencode run` pod twardym timeoutem, artefakty per
  próba: `agent.log`, `patch.diff`, `metrics.json`, `execution.json`,
  `trial.json`. Sekrety wyłącznie przez env, nigdy w obrazie.
- Adapter metryk OpenCode (`adapter.mjs`): czyta SQLite
  (`opencode.db`), sumuje koszt/tokeny po sesjach, `duration_s` = czas
  sesji agenta; brak danych → `"incomplete": true`.
- Pin OpenCode podbity 0.6.4 → 1.18.3 (format storage SQLite, na którym
  opiera się adapter).
- `bench evaluate` zaimplementowane: asercje nie-LLM-owe (static → tests
  → e2e) w świeżym kontenerze z obrazu zadania — patch.diff nakładany na
  /workspace, asercje montowane :ro dopiero teraz; kontrakt `check.yaml`
  (schemat `schemas/check.ts`: score binary|fraction + lista komend,
  ASSERTION_DIR w env). LLM-as-judge host-side (anthropic/openrouter),
  brak poprawnego JSON-a = 0, surowa odpowiedź w judge.json. Wyjście:
  result.json ze stemplami er (template_version, task_hash = SHA-256
  katalogu zadania, judge_model, rubric_version).
- `bench validate` sprawdza też check.yaml asercji nie-LLM-owych.
- `bench report` zaimplementowane: mediana per (model × zadanie) dla
  total/kosztu/czasu, pass@k (estymator kombinatoryczny; próg "pass"
  w nowym opcjonalnym `defaults.pass_threshold`, domyślnie 0.7), koszt
  runu (na razie suma prób — `cost_scope: "trials"`), grupowanie w ery
  po krotce stamps → `report.json` dla dashboardu.
- Realny workflow `bench-run.yaml`: job `plan` (validate jako bramka +
  `bench matrix`), macierz per model × zadanie (próby sekwencyjnie
  w jobie — obraz zadania budowany raz), `run` + `evaluate` per job,
  `aggregate` scala artefakty i robi `report`. Leaderboard nadal jako
  artefakty CI (dashboard świadomie odłożony).
- Nowa komenda `bench matrix` — helper CI wypisujący macierz jobów.
- `10x bench-kit init` kopiuje `.bench-kit/workflows/` do
  `.github/workflows/` (zmiana po stronie 10x-cli, PR #30).

## 0.1.0 — 2026-08-13

Neutralny — pierwsza wersja, brak wcześniejszej ery.

- Szkielet trzech stref: `.bench-kit/`, `.claude/skills/`, strefa firmy
  (`tasks/`, `evaluation-pool/`, `bench.config.yaml`).
- Schematy kontraktów (zod): `task.yaml`, `bench.config.yaml`, `result.json`.
- Runner jako stuby komend (`run`, `evaluate`, `validate`, `report`) —
  implementacja w kolejnych wersjach.
- Zadanie-demo `tasks/demo-hello-bench/` (smoke test struktury).
