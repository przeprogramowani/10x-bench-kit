/**
 * analytics.mjs — statystyka decyzji nad wynikami (czyste funkcje, bez I/O).
 *
 * Zasada przewodnia: jednostką dowodu dla twierdzeń o KLASIE pracy jest
 * zadanie, nie próba. Pięć prób jednego zadania mierzy to zadanie; o klasie
 * mówi dopiero wiele zadań. Dlatego przedziały klas i porównania modeli
 * liczymy po zadaniach (bootstrap), a próby tylko uśredniają wynik zadania.
 *
 * Wszystko deterministyczne: bootstrap ma stałe ziarno — te same wyniki,
 * te same liczby.
 */

/** Generator liniowy z ziarnem — powtarzalny bootstrap. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** 95% przedział percentylowy średniej przez bootstrap po elementach. */
export function bootstrapMean(values, { iterations = 2000, seed = 7 } = {}) {
  if (values.length === 0) return null;
  if (values.length === 1) return { mean: values[0], lo: values[0], hi: values[0] };
  const draw = rng(seed);
  const means = [];
  for (let i = 0; i < iterations; i++) {
    let sum = 0;
    for (let j = 0; j < values.length; j++) sum += values[Math.floor(draw() * values.length)];
    means.push(sum / values.length);
  }
  means.sort((a, b) => a - b);
  return { mean: mean(values), lo: means[Math.floor(0.025 * iterations)], hi: means[Math.ceil(0.975 * iterations) - 1] };
}

/** pass^k (τ-bench): estymator C(c,k)/C(n,k) — k prób z rzędu, wszystkie zaliczone. */
export function passHatK(n, c, k) {
  if (k < 1 || k > n) return null;
  let p = 1;
  for (let i = 0; i < k; i++) p *= (c - i) / (n - i);
  return Math.max(0, p);
}

/**
 * Ile zadań potrzeba, żeby porównanie PAROWANE dwóch modeli (te same
 * zadania) rozstrzygnęło różnicę δ w odsetku rozwiązanych zadań
 * (α = 0.05 dwustronnie, moc 0.8). Przybliżenie McNemara z założeniem,
 * że modele rozjeżdżają się na ψ = δ + 0.1 zadań (część niezgodności
 * idzie w obie strony) — założenie jawne, nie ukryte.
 */
export function tasksNeeded(delta) {
  const za = 1.96;
  const zb = 0.8416;
  const psi = Math.min(1, delta + 0.1);
  return Math.ceil((za * Math.sqrt(psi) + zb * Math.sqrt(Math.max(0, psi - delta * delta))) ** 2 / (delta * delta));
}

/**
 * Najmniejsza różnica (w punktach proc.), którą n zadań rozstrzyga parowo.
 * Poniżej 6 zadań test znaków nie osiąga p < 0.05 nawet przy samych
 * wygranych (min p = 0.0625 dla n = 5) — wtedy żadna różnica (null),
 * niezależnie od przybliżenia McNemara.
 */
export function resolvableGap(nTasks) {
  if (nTasks < 6) return null;
  for (let pp = 5; pp <= 100; pp++) if (tasksNeeded(pp / 100) <= nTasks) return pp;
  return null;
}

/**
 * Widok klasa × model. `taskRates`: Map<task, Map<model, {passes, trials}>>,
 * `classOf`: Map<task, klasa>. Wynik per klasa: per model średni odsetek
 * zaliczeń zadań (każde zadanie waży tyle samo) z bootstrapem po zadaniach.
 */
export function classView(taskRates, classOf) {
  const byClass = new Map();
  for (const [task, models] of taskRates) {
    const klass = classOf.get(task) ?? "(bez klasy)";
    if (!byClass.has(klass)) byClass.set(klass, new Map());
    for (const [model, { passes, trials }] of models) {
      if (!trials) continue;
      const m = byClass.get(klass);
      if (!m.has(model)) m.set(model, []);
      m.get(model).push({ task, rate: passes / trials });
    }
  }
  return [...byClass].map(([klass, models]) => {
    const tasks = new Set([...models.values()].flatMap((rows) => rows.map((r) => r.task)));
    return {
      class: klass,
      tasks: tasks.size,
      // Poniżej 5 zadań klasa to hipoteza z kilku przypadków, nie twierdzenie.
      claim: tasks.size >= 5 ? "class" : "hypothesis",
      resolvable_gap_pp: resolvableGap(tasks.size),
      models: [...models]
        .map(([model, rows]) => ({
          model,
          tasks: rows.length,
          // Twierdzenie o klasie per model: liczą się zadania TEGO modelu.
          claim: rows.length >= 5 ? "class" : "hypothesis",
          ...bootstrapMean(rows.map((r) => r.rate)),
        }))
        .sort((a, b) => b.lo - a.lo),
    };
  });
}

/** Dokładny dwustronny test znaków: p dla `wins` wygranych z `n` niezremisowanych. */
export function signTestP(wins, n) {
  if (n === 0) return 1;
  const k = Math.min(wins, n - wins);
  let tail = 0;
  let c = 1; // C(n, 0)
  for (let i = 0; i <= k; i++) {
    tail += c;
    c = (c * (n - i)) / (i + 1);
  }
  return Math.min(1, (2 * tail) / 2 ** n);
}

/**
 * Porównanie parowe dwóch modeli na WSPÓLNYCH zadaniach: różnica odsetków
 * per zadanie, bilans wygranych/remisów/przegranych, bootstrap wielkości
 * różnicy. Rozstrzygnięte = dokładny test znaków po zadaniach p < 0.05 —
 * przy kilku zadaniach bootstrap percentylowy jest zbyt pewny siebie,
 * a test znaków nie zakłada nic poza niezależnością zadań.
 */
export function pairedComparisons(taskRates, tasksFilter = null) {
  const models = [...new Set([...taskRates.values()].flatMap((m) => [...m.keys()]))].sort();
  const out = [];
  for (let i = 0; i < models.length; i++) {
    for (let j = i + 1; j < models.length; j++) {
      const [a, b] = [models[i], models[j]];
      const diffs = [];
      for (const [task, m] of taskRates) {
        if (tasksFilter && !tasksFilter.has(task)) continue;
        const ra = m.get(a);
        const rb = m.get(b);
        if (!ra?.trials || !rb?.trials) continue;
        diffs.push(ra.passes / ra.trials - rb.passes / rb.trials);
      }
      if (!diffs.length) continue;
      const ci = bootstrapMean(diffs, { seed: 11 });
      out.push({
        a,
        b,
        shared_tasks: diffs.length,
        a_wins: diffs.filter((d) => d > 0).length,
        ties: diffs.filter((d) => d === 0).length,
        b_wins: diffs.filter((d) => d < 0).length,
        mean_diff: ci.mean,
        lo: ci.lo,
        hi: ci.hi,
        sign_test_p: signTestP(diffs.filter((d) => d > 0).length, diffs.filter((d) => d !== 0).length),
        resolved: signTestP(diffs.filter((d) => d > 0).length, diffs.filter((d) => d !== 0).length) < 0.05,
        resolvable_gap_pp: resolvableGap(diffs.length),
      });
    }
  }
  return out;
}

/**
 * Pola zlecenia z tasks/backlog.md: klasa per zadanie.
 * Ta sama gramatyka co parseBacklog w runnerze (commands/backlog.ts):
 * `- **Pole**: wartość` z kontynuacjami wcięć, PIERWSZE wystąpienie
 * wygrywa, klasa = tekst do "—" / "(" / ";" (max 32 znaki).
 */
export function parseBacklogMeta(text) {
  const entries = new Map();
  let fields = null;
  let lastField = null;
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^## +(.+?)\s*$/);
    if (heading) {
      fields = new Map();
      entries.set(heading[1], fields);
      lastField = null;
      continue;
    }
    if (!fields) continue;
    const field = line.match(/^- \*\*(.+?)\*\*:\s*(.*)$/);
    if (field) {
      const key = field[1].toLowerCase();
      lastField = fields.has(key) ? null : key;
      if (!fields.has(key)) fields.set(key, field[2].trim());
      continue;
    }
    if (lastField && /^\s+\S/.test(line)) fields.set(lastField, `${fields.get(lastField)} ${line.trim()}`.trim());
    else if (line.trim() === "") lastField = null;
  }
  const meta = new Map();
  for (const [name, f] of entries) {
    const rawClass = f.get("class");
    const klass = rawClass && !rawClass.startsWith("<") ? rawClass.split(/\s+[—–-]\s+|\(|;/)[0]?.trim().toLowerCase().slice(0, 32) || null : null;
    // Referencja (zmergowany commit) — do porównania rozmiaru zmian z tym,
    // ile kodu ta sama zmiana zajęła człowiekowi.
    const reference = f.get("reference")?.match(/\b[0-9a-f]{40}\b/)?.[0] ?? null;
    // Pytanie, które rozstrzyga wynik (pole Decision) — nagłówek werdyktu.
    const rawDecision = f.get("decision");
    const decision = rawDecision && !rawDecision.startsWith("<") ? rawDecision : null;
    // Rodzaj referencji (pole "Reference kind"): czy zmergowany commit to
    // ZMIANA KODU, do której ma sens przykładać rozmiar diffu modelu. Brak
    // pola = "code" (zachowanie sprzed deklaracji); każda inna wartość
    // (document, none, …) wyłącza metryki kodu dla zadania.
    const rawKind = f.get("reference kind");
    const referenceKind = rawKind && !rawKind.startsWith("<") ? rawKind.split(/[\s—–(;,]/)[0].toLowerCase() || null : null;
    // Nazwa dla człowieka (pole "Title") i opis zamiaru ("Description") —
    // widok dla zarządu pokazuje je zamiast sluga zadania.
    const plain = (key) => {
      const raw = f.get(key);
      return raw && !raw.startsWith("<") ? raw : null;
    };
    meta.set(name, { class: klass, reference, decision, reference_kind: referenceKind, title: plain("title"), description: plain("description") });
  }
  return meta;
}

/**
 * Blok jakości rubryki (RUBRIC_AUTHORING.md): cztery kryteria o stałych
 * nazwach w każdej rubryce — dzięki nim jakość da się porównać PONAD
 * zadaniami, a nie tylko zaliczenie.
 */
export const QUALITY_CRITERIA = ["scope-discipline", "convention-fit", "diff-economy", "tests-for-change"];

/**
 * Porównanie parowe ocen (nie zaliczeń) na wspólnych zadaniach.
 * `scores`: Map<task, Map<model, number>>. Różnica nie większa niż `tie`
 * (szum sędziego) to remis — inaczej 0.97 vs 0.93 liczyłoby się jako
 * wygrana, a to ta sama ocena przeczytana dwa razy. Rozstrzygnięte = test
 * znaków po zadaniach p < 0.05, jak przy zaliczeniach.
 */
export function pairedScores(scores, { tie = 0 } = {}) {
  const models = [...new Set([...scores.values()].flatMap((m) => [...m.keys()]))].sort();
  const out = [];
  for (let i = 0; i < models.length; i++) {
    for (let j = i + 1; j < models.length; j++) {
      const [a, b] = [models[i], models[j]];
      const diffs = [];
      for (const [, m] of scores) {
        const sa = m.get(a);
        const sb = m.get(b);
        if (typeof sa !== "number" || typeof sb !== "number") continue;
        diffs.push(sa - sb);
      }
      if (!diffs.length) continue;
      const win = diffs.filter((d) => d > tie + 1e-9).length;
      const loss = diffs.filter((d) => d < -tie - 1e-9).length;
      const ci = bootstrapMean(diffs, { seed: 13 });
      const p = signTestP(win, win + loss);
      out.push({
        a,
        b,
        shared_tasks: diffs.length,
        a_wins: win,
        ties: diffs.length - win - loss,
        b_wins: loss,
        mean_diff: ci.mean,
        lo: ci.lo,
        hi: ci.hi,
        sign_test_p: p,
        resolved: p < 0.05,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Deklaracje rubryki: fasety jakości i lista kontrolna (RUBRIC_AUTHORING.md).
// Analiza renderuje to, co zadeklarowano — nic nie zależy od rodzaju zadania.
// ---------------------------------------------------------------------------

/**
 * Domyślny zestaw faset jakości — dla rubryk, które nie deklarują `facets`.
 * To blok jakości zadań zmieniających kod (cztery stałe nazwy). Rubryka
 * innego rodzaju pracy deklaruje własne fasety we frontmatterze.
 */
export const DEFAULT_FACETS = QUALITY_CRITERIA;

const unquote = (v) => {
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    try { return t.startsWith('"') ? JSON.parse(t) : t.slice(1, -1).replace(/''/g, "'"); } catch { return t.slice(1, -1); }
  }
  return t.replace(/\s+#.*$/, "");
};
/** Elementy listy płynnej `[a, "b, c", d]` z poszanowaniem cudzysłowów. */
const flowItems = (inner) => {
  const out = [];
  let cur = "", q = null;
  for (const ch of inner) {
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === ",") { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map(unquote).filter((x) => x !== "");
};
/** `{ id: K1, label: "…" }` → obiekt (płaska mapa skalarów). */
const flowMap = (inner) => Object.fromEntries(
  flowItems(inner).map((kv) => {
    const i = kv.indexOf(":");
    return i < 0 ? [kv, ""] : [kv.slice(0, i).trim(), unquote(kv.slice(i + 1))];
  }),
);

/**
 * `facets` i `checklist` z frontmattera rubryki, bez zależności yaml (skill
 * działa także bez zainstalowanego runnera). Obsługiwane formy — te same,
 * które RUBRIC_AUTHORING.md pokazuje w przykładach:
 *   facets: [a, b]            facets:\n  - a\n  - b
 *   checklist:\n  - id: K1\n    label: "…"\n  - { id: K2, label: … }
 * Runner parsuje ten sam frontmatter pełnym YAML-em (lib/judge.ts); test
 * jednostkowy pilnuje zgodności obu odczytów.
 */
export function rubricDeclarations(front) {
  const lines = (front ?? "").split(/\r?\n/);
  const block = (key) => {
    const i = lines.findIndex((l) => new RegExp(`^${key}:`).test(l));
    if (i < 0) return null;
    const inline = lines[i].slice(key.length + 1).trim();
    const body = [];
    for (let j = i + 1; j < lines.length && (/^\s+\S/.test(lines[j]) || lines[j].trim() === ""); j++) body.push(lines[j]);
    return { inline, body };
  };
  let facets = null;
  const f = block("facets");
  if (f) {
    if (f.inline.startsWith("[")) facets = flowItems(f.inline.replace(/^\[|\]\s*$/g, ""));
    else facets = f.body.map((l) => l.match(/^\s+-\s+(.+)$/)?.[1]).filter(Boolean).map(unquote);
    if (!facets.length) facets = null;
  }
  let checklist = null;
  const c = block("checklist");
  if (c) {
    const items = [];
    let cur = null;
    for (const line of c.body) {
      const dash = line.match(/^\s+-\s+(.*)$/);
      if (dash) {
        const rest = dash[1].trim();
        if (rest.startsWith("{")) { items.push(flowMap(rest.replace(/^\{|\}\s*$/g, ""))); cur = null; continue; }
        cur = {};
        items.push(cur);
        const kv = rest.match(/^([A-Za-z_]+):\s*(.*)$/);
        if (kv) cur[kv[1]] = unquote(kv[2]);
        continue;
      }
      const kv = line.match(/^\s+([A-Za-z_]+):\s*(.*)$/);
      if (kv && cur) cur[kv[1]] = unquote(kv[2]);
      else if (cur && line.trim() && cur.label !== undefined) cur.label = `${cur.label} ${line.trim()}`.trim();
    }
    checklist = items
      .map((x) => ({ id: x.id === undefined ? "" : String(x.id), label: String(x.label ?? "").trim() }))
      .filter((x) => x.id && x.label);
    if (!checklist.length) checklist = null;
  }
  return { facets, checklist };
}

// ---------------------------------------------------------------------------
// Taksonomia porażek — z tego, co zapisała bramka, bez wiedzy o rodzaju zadania.
// ---------------------------------------------------------------------------

/**
 * Kategoria niezaliczonej próby:
 * - `substance`   — sędzia sam poniżej progu (praca słaba na własnych warunkach);
 * - `requirement` — czerwony guard z wagą > 0, a sędzia ≥ progu (dobra praca,
 *                   oblany stwierdzony wymóg);
 * - `both`        — jedno i drugie;
 * - `other`       — nie da się przypisać (wynik sprzed bramki, brak rozbicia).
 */
export function failureCategory({ redGuards = [], judge = null, hasJudge = false, threshold }) {
  const low = hasJudge && typeof judge === "number" && judge < threshold;
  const red = redGuards.length > 0;
  if (red && low) return "both";
  if (red) return "requirement";
  if (low) return "substance";
  return "other";
}

/**
 * Jedna linia powodu z checks.json guarda: pierwsza linia `[bench] FAIL
 * <check>: …` z logu (konwencja guardów), inaczej nazwa sprawdzenia
 * z kodem wyjścia. Każdy przyszły guard tłumaczy się sam.
 */
export function guardReason(entry) {
  for (const check of entry?.checks ?? []) {
    if (check?.exit === 0) continue;
    const line = String(check?.log_tail ?? "").split(/\r?\n/).find((l) => /\[bench\]\s+FAIL\b/.test(l));
    if (line) {
      const m = line.match(/\[bench\]\s+FAIL\s+([^:]+):\s*(.*)$/);
      const text = m ? `${m[1].trim()}: ${m[2].trim()}` : line.replace(/^.*\[bench\]\s+FAIL\s*/, "").trim();
      return { check: m?.[1]?.trim() ?? check?.name ?? null, text: text.length > 220 ? text.slice(0, 217) + "…" : text };
    }
    return { check: check?.name ?? null, text: `${check?.name ?? "sprawdzenie"}: kod wyjścia ${check?.exit}` };
  }
  return null;
}

/** Rodzaj próby wyłączonej z oceny: quota / stopped / infra (z detalem). */
export function excludedKind(meta) {
  if (meta?.quota || meta?.failure_kind === "quota") return { kind: "quota", detail: meta?.quota?.reset_at ?? null };
  if (meta?.stopped || meta?.failure_kind === "stopped") return { kind: "stopped", detail: meta?.stopped?.reason ?? null };
  return { kind: "infra", detail: meta?.failure_kind ?? (meta?.provider_error ? "provider" : meta?.resource_kill ? "signal" : null) };
}

// ---------------------------------------------------------------------------
// Środowisko: istotna zmiana toolchainu kontra kosmetyczna przebudowa obrazu.
// ---------------------------------------------------------------------------

/**
 * `trials`: [{ environment_id, toolchain: {id, declared, environment} | null,
 * kit_version }]. Zwraca null (jeden obraz) albo { severity, … }:
 * - `material`   — różne toolchainy (deklaracje wersji albo environment/);
 * - `cosmetic`   — różne obrazy, ten sam toolchain (np. przebudowa kitu);
 * - `unverified` — różne obrazy, a część prób nie zapisała toolchainu (sprzed
 *                  0.47.0): nie da się odróżnić jednego od drugiego, więc
 *                  traktowane ostrożnie, chyba że operator potwierdził
 *                  (`verified`) — wtedy `cosmetic` z adnotacją.
 */
export function classifyEnvironment(trials, { verified = false } = {}) {
  const withImage = trials.filter((t) => t.environment_id);
  const images = [...new Set(withImage.map((t) => t.environment_id))];
  if (images.length <= 1) return null;
  const kits = [...new Set(withImage.map((t) => t.kit_version).filter(Boolean))].sort();
  const known = withImage.filter((t) => t.toolchain?.id);
  const toolchains = [...new Map(known.map((t) => [t.toolchain.id, t.toolchain])).values()];
  if (known.length === withImage.length) {
    if (toolchains.length > 1) {
      const keys = [...new Set(toolchains.flatMap((t) => Object.keys(t.declared ?? {})))].sort();
      const changed = keys.filter((k) => new Set(toolchains.map((t) => t.declared?.[k] ?? "—")).size > 1)
        .map((k) => `${k} ${[...new Set(toolchains.map((t) => t.declared?.[k] ?? "—"))].join("→")}`);
      if (new Set(toolchains.map((t) => t.environment ?? "—")).size > 1) changed.push("environment/ zmienione");
      return { severity: "material", images: images.length, toolchains: toolchains.length, kits, changed };
    }
    return { severity: "cosmetic", images: images.length, toolchains: 1, kits, changed: [] };
  }
  return { severity: verified ? "cosmetic" : "unverified", images: images.length, toolchains: null, kits, changed: [], operator_verified: verified };
}

// ---------------------------------------------------------------------------
// Lista kontrolna: punkty × próby, trafienia per model, uporczywe braki.
// ---------------------------------------------------------------------------

export const CHECKLIST_VALUE = { hit: 1, partial: 0.5, miss: 0 };

/**
 * `items`: [{id, label}] z rubryki; `trials`: [{model, trial, passed,
 * checklist: {id: {status}} | null}]. Wynik: macierz do heatmapy, odsetek
 * trafień per model i punkt (hit = 1, partial = 0.5), punkty, które model
 * pudłuje w KAŻDEJ ocenionej próbie (≥ 2), i punkty pudłowane przez wszystkich.
 */
export function checklistSummary(items, trials) {
  const scored = trials.filter((t) => t.checklist);
  const models = [...new Set(scored.map((t) => t.model))];
  const perModel = models.map((model) => {
    const mine = scored.filter((t) => t.model === model);
    const hit_rate = {};
    for (const it of items) {
      const vals = mine.map((t) => CHECKLIST_VALUE[t.checklist[it.id]?.status]).filter((v) => typeof v === "number");
      hit_rate[it.id] = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    }
    const all = Object.values(hit_rate).filter((v) => v !== null);
    return { model, trials: mine.length, hit_rate, mean: all.length ? all.reduce((a, b) => a + b, 0) / all.length : null };
  });
  const consistent = [];
  for (const m of models) {
    const mine = scored.filter((t) => t.model === m);
    for (const it of items) {
      const st = mine.map((t) => t.checklist[it.id]?.status).filter(Boolean);
      if (st.length >= 2 && st.every((s) => s === "miss")) consistent.push({ model: m, id: it.id, label: it.label, trials: st.length });
    }
  }
  const universal = items
    .filter((it) => {
      const st = scored.map((t) => t.checklist[it.id]?.status).filter(Boolean);
      return models.length >= 2 && st.length >= 2 && st.every((s) => s === "miss");
    })
    .map((it) => it.id);
  return {
    items,
    attempts: scored.map((t) => ({ model: t.model, trial: t.trial, passed: t.passed, items: Object.fromEntries(items.map((it) => [it.id, t.checklist[it.id]?.status ?? null])) })),
    unscored_attempts: trials.length - scored.length,
    models: perModel,
    consistent_misses: consistent,
    universal_misses: universal,
  };
}

// ---------------------------------------------------------------------------
// Co by obaliło werdykt: najbliższa zmiana komórki zadanie × model.
// ---------------------------------------------------------------------------

/**
 * `shared`: [{task, pick: [{trial, passed, judge, category}], rival: […]}]
 * dla wspólnych zadań wybranego modelu i rywala. Szukamy próby, której
 * zmiana wyniku bramki najtaniej zmienia wynik pary na jakimś zadaniu
 * (wygrana ↔ remis ↔ porażka) — w którąkolwiek stronę, bo każda zmiana
 * przesuwa porównanie. Ranking: najmniej zmienionych prób, potem próba
 * z liczbowym marginesem |sędzia − próg| (w szumie = ocena na granicy)
 * przed czerwonym wymogiem, potem najmniejszy margines.
 */
export function closestFlip(shared, { threshold, noise = 0.1 } = {}) {
  const sign = (d) => (Math.abs(d) < 1e-9 ? 0 : d > 0 ? 1 : -1);
  const label = { 1: "wygrana", 0: "remis", [-1]: "porażka" };
  // Margines zmiany jednej próby: zaliczona → niezaliczona to spadek oceny
  // pod próg; niezaliczona → zaliczona to ocena nad progiem (substancja)
  // albo spełniony wymóg (czerwony guard) — ten nie ma marginesu oceny.
  const moveOf = (x) => x.passed
    ? { kind: "judge", margin: typeof x.judge === "number" ? x.judge - threshold : null }
    : x.category === "substance"
      ? { kind: "judge", margin: typeof x.judge === "number" ? threshold - x.judge : null }
      : { kind: x.category === "requirement" || x.category === "both" ? "requirement" : "unknown", margin: null };
  let best = null;
  for (const t of shared) {
    const nP = t.pick.length, nR = t.rival.length;
    if (!nP || !nR) continue;
    const pP = t.pick.filter((x) => x.passed).length;
    const pR = t.rival.filter((x) => x.passed).length;
    const o = sign(pP / nP - pR / nR);
    for (const dir of [-1, 1]) {
      // dir −1 (przeciw wybranemu): jego zaliczenia → porażki, porażki rywala → zaliczenia; dir +1 odwrotnie.
      const pickPool = t.pick.filter((x) => x.passed === (dir < 0));
      const rivalPool = t.rival.filter((x) => x.passed === (dir > 0));
      const outcome = (a, b) => sign((pP + dir * a) / nP - (pR - dir * b) / nR);
      const needWith = (side) => {
        let need = null;
        for (let a = side === "pick" ? 1 : 0; a <= pickPool.length; a++) {
          for (let b = side === "rival" ? 1 : 0; b <= rivalPool.length; b++) {
            if (dir * (outcome(a, b) - o) > 0 && (need === null || a + b < need.moves)) need = { moves: a + b, a, b };
          }
        }
        return need;
      };
      const need = { pick: needWith("pick"), rival: needWith("rival") };
      const cands = [
        ...pickPool.map((x) => ({ side: "pick", x, ...moveOf(x) })),
        ...rivalPool.map((x) => ({ side: "rival", x, ...moveOf(x) })),
      ].filter((c) => need[c.side]);
      for (const c of cands) {
        const n = need[c.side];
        const key = [n.moves, c.margin === null ? (c.kind === "requirement" ? 1 : 2) : 0, c.margin ?? 0];
        const better = !best || key[0] < best.key[0] || (key[0] === best.key[0] && (key[1] < best.key[1] || (key[1] === best.key[1] && key[2] < best.key[2] - 1e-12)));
        if (!better) continue;
        best = {
          key,
          task: t.task,
          side: c.side,
          trial: c.x.trial,
          from: c.x.passed ? "pass" : "fail",
          kind: c.kind,
          judge: c.x.judge ?? null,
          margin: c.margin,
          within_noise: c.margin !== null && c.margin <= noise + 1e-9,
          moves_needed: n.moves,
          direction: dir < 0 ? "against_pick" : "for_pick",
          task_outcome: { from: label[o], to: label[outcome(n.a, n.b)] },
        };
      }
    }
  }
  if (!best) return null;
  const { key, ...out } = best;
  return out;
}

const f2 = (x) => (typeof x === "number" ? x.toFixed(2) : "—");
/** Polska odmiana liczebnika: 1 zadanie, 2–4 zadania, 5+ zadań (12–14 → zadań). */
export function plural(n, one, few, many) {
  const n10 = n % 10, n100 = n % 100;
  const w = n === 1 ? one : n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14) ? few : many;
  return `${n} ${w}`;
}
const tasksPl = (n) => plural(n, "zadanie", "zadania", "zadań");
const trialsPl = (n) => plural(n, "próba", "próby", "prób");
const ACCUSATIVE = { wygrana: "wygraną", remis: "remis", porażka: "porażkę" };
const GATE_LABEL = {
  material: "zmiana toolchainu między próbami",
  unverified: "obrazy środowiska bez zapisanego toolchainu (niepotwierdzone)",
  guard: "guard oblany przez większość prób wielu modeli",
  excluded: "próby wykluczone z oceny",
  timeout: "powtarzające się timeouty",
};

/**
 * Narracja werdyktu — WYŁĄCZNIE z pól policzonych wcześniej (żadnej liczby
 * spoza `v`). Kolejność: pytanie → odpowiedź → pewność → co by ją obaliło.
 */
export function verdictNarrative(v) {
  const out = [];
  if (v.question?.text) out.push(`Pytanie: ${v.question.text}`);
  else out.push("Pytanie: nie zadeklarowane (pole Decision w tasks/backlog.md albo --question) — odpowiedź dotyczy wyboru modelu dla zadań w zakresie.");
  const a = v.answer;
  if (!a?.pick) out.push("Odpowiedź: brak — żaden model nie ma zaliczonej próby w bieżącej erze.");
  else if (a.provisional) {
    out.push(`Wstępna odpowiedź: ${a.pick}${a.decided_by === "cena" ? " — wybór po cenie wśród modeli, których skuteczności i jakości ten zbiór zadań nie rozróżnia" : ` — rozstrzygnięte na osi ${a.decided_by}`}${a.still_in.length > 1 ? ` (nierozróżnialne: ${a.still_in.join(", ")})` : ""}.`);
  } else out.push(`Odpowiedź: ${a.pick} — rozstrzygnięte na osi ${a.decided_by}${a.dropped.length ? ` (odpadły: ${a.dropped.map((d) => `${d.model}, ${d.axis}, p=${d.p.toFixed(3)}`).join("; ")})` : ""}.`);
  for (const c of v.comparisons ?? []) {
    out.push(
      `${c.pick} wobec ${c.rival}: skuteczność ${c.reliability.wins}/${c.reliability.ties}/${c.reliability.losses} (wygr./remis/przegr. zadań), ` +
        `średnio ${c.reliability.mean_diff_pp >= 0 ? "+" : ""}${c.reliability.mean_diff_pp} pp, ${c.reliability.resolved ? "rozstrzygnięte" : "nierozstrzygnięte"} (p=${c.reliability.p.toFixed(2)})` +
        (c.quality ? `; jakość zaliczonych ${f2(c.quality.pick)} vs ${f2(c.quality.rival)}${c.quality.within_noise ? " — w szumie sędziego" : ""}` : "") +
        (c.price ? `; koszt dobrego wyniku $${c.price.pick.toFixed(2)} vs $${c.price.rival.toFixed(2)}` : "") + ".",
    );
  }
  const CAT = { substance: "praca poniżej progu", requirement: "oblany wymóg", both: "wymóg i praca poniżej progu", other: "nieprzypisane" };
  for (const f of v.failures ?? []) {
    const counts = Object.entries(f.counts).filter(([, n]) => n > 0).map(([k, n]) => `${n} × ${CAT[k]}`).join(", ");
    const r = f.first;
    const reason = r.reason ? (r.reason.length > 110 ? r.reason.slice(0, 107) + "…" : r.reason) : null;
    out.push(`Porażki ${f.model}: ${counts}${reason ? ` — np. ${r.task} #${r.trial}: ${reason}` : ""}${typeof r.judge === "number" ? ` (sędzia ${f2(r.judge)})` : ""}.`);
  }
  const conf = v.confidence;
  out.push(
    `Pewność: ${conf.level === "resolved" ? "rozstrzygnięte" : "tymczasowe"} — ${tasksPl(conf.tasks)}, ${trialsPl(conf.trials)}` +
      (conf.reasons.length ? `; ${conf.reasons.join("; ")}` : "") + ".",
  );
  const o = v.overturn;
  const parts = [];
  if (o?.gap) {
    parts.push(o.gap.tasks_needed === null
      ? `obserwowanej różnicy skuteczności (${o.gap.observed_pp} pp) nie da się rozstrzygnąć przy tej liczbie zadań`
      : `obserwowaną różnicę skuteczności ${o.gap.observed_pp} pp rozstrzyga ~${o.gap.tasks_needed} wspólnych zadań (jest ${o.gap.tasks_now}${o.gap.tasks_more > 0 ? `, brakuje ${o.gap.tasks_more}` : ""})`);
  }
  if (o?.closest_flip) {
    const c = o.closest_flip;
    const who = c.side === "pick" ? v.answer.pick : o.rival;
    const how = c.kind === "requirement"
      ? `niezaliczona na wymogu (czerwony guard) przy ocenie sędziego ${f2(c.judge)} — spełniony wymóg`
      : c.kind === "unknown"
        ? "niezaliczona z nieprzypisanej przyczyny — zaliczenie"
      : c.from === "pass"
        ? `sędzia ${f2(c.judge)} przy progu ${f2(o.threshold)}${c.within_noise ? " (w szumie sędziego)" : ""} — ocena niższa o ${f2(c.margin)}`
        : `sędzia ${f2(c.judge)} przy progu ${f2(o.threshold)}${c.within_noise ? " (w szumie sędziego)" : ""} — ocena wyższa o ${f2(c.margin)}`;
    parts.push(`najbliżej zmiany jest ${c.task} × ${who}, próba ${c.trial}: ${how}${c.moves_needed > 1 ? ` (razem z ${c.moves_needed - 1} kolejną zmianą)` : ""} zamienia ${ACCUSATIVE[c.task_outcome.from] ?? c.task_outcome.from} ${v.answer.pick} na tym zadaniu w ${ACCUSATIVE[c.task_outcome.to] ?? c.task_outcome.to}`);
  }
  if (o?.gated_by?.length) {
    parts.push(`najpierw wyjaśnij ostrzeżenia, które wstrzymują werdykt: ${o.gated_by
      .map((g) => `${GATE_LABEL[g.severity] ?? GATE_LABEL[g.kind] ?? g.kind} (${g.tasks.length ? tasksPl(g.tasks.length) : plural(g.count, "pozycja", "pozycje", "pozycji")})`)
      .join(", ")}`);
  }
  if (parts.length) out.push(`Co by to obaliło: ${parts.join("; ")}.`);
  return out;
}
