/**
 * bench-analysis: executive view — one self-contained page for a person
 * who decides, not for the engineer who diagnoses.
 *
 * Input: the summarize.mjs JSON (every number) plus an optional editorial
 * object (prose only: headline, lede, plain task titles, plain failure
 * wording, certainty lines, recommendation, footer — EDITORIAL.md). The
 * page never prints a profile id, a task slug, a trial number, a p-value,
 * an era stamp or a raw guard line: names come from the attempt's
 * recorded identity, titles from the backlog (`Title`, `Description`) or
 * the editorial file, failure reasons from the failure category and the
 * guard's check name.
 *
 * Generic over task kinds: nothing assumes research or code. A section
 * that needs data appears only when the data exists (checklist figure and
 * per-task coverage only with a checklist, change size only with a code
 * reference). A cost that was never recorded is "unknown", never $0.
 *
 * Wired as `summarize.mjs --exec <out.html> [--editorial <file.json>] [--lang en|pl]`.
 */

// ---------------------------------------------------------------------------
// Display names: from data, not codes.
// ---------------------------------------------------------------------------

const CLI = { "claude-code": "Claude Code", codex: "Codex", antigravity: "Antigravity", opencode: "OpenCode" };
// Vendor casing that a plain capitalize gets wrong.
const WORDS = {
  gpt: "GPT", glm: "GLM", deepseek: "DeepSeek", qwen: "Qwen", qwq: "QwQ", llama: "Llama", grok: "Grok", kimi: "Kimi",
  minimax: "MiniMax", mistral: "Mistral", codestral: "Codestral", devstral: "Devstral", ai: "AI", xl: "XL", moe: "MoE",
  oss: "OSS", it: "IT", hf: "HF", vl: "VL",
};
const DROP = new Set(["latest", "free", "beta"]);

/**
 * "anthropic/claude-opus-5.5" → "Claude Opus 5.5"; "openai/gpt-6.1-sol" →
 * "GPT-6.1 Sol"; "o4-mini" → "o4-mini"; "claude-sonnet-4-20250514" →
 * "Claude Sonnet 4"; "deepseek/deepseek-r1:free" → "DeepSeek R1".
 */
export function prettyModel(raw) {
  if (!raw) return "";
  let s = String(raw).split("/").pop();
  if (s.includes(":")) {
    // "claude-code:claude-opus-5-5" (harness prefix) or "model:free" (route suffix).
    const [a, b] = s.split(":");
    s = CLI[a] ? b : a;
  }
  // o-series: OpenAI writes them lowercase, hyphenated.
  if (/^o\d+(-(mini|pro|nano|preview|high|low))*$/.test(s)) return s;
  const tokens = s.split(/[-_\s]+/).filter((w) => w && !DROP.has(w.toLowerCase()) && !/^\d{8}$/.test(w) && !/^\d{4}-?\d{2}-?\d{2}$/.test(w));
  const out = [];
  for (const w of tokens) {
    const prev = out[out.length - 1];
    // Consecutive short numbers are one version: "opus-5-5" → "5.5".
    if (/^\d{1,2}$/.test(w) && prev && /^\d+(\.\d+)*$/.test(prev.text) && !prev.text.includes(".")) {
      prev.text += "." + w;
      continue;
    }
    const lower = w.toLowerCase();
    let text;
    if (WORDS[lower]) text = WORDS[lower];
    else if (/^\d/.test(w)) text = w; // "4o", "3.5", "70b"
    else if (/^[a-z]\d+$/i.test(w)) text = w.toUpperCase(); // r1, v3, k2
    else text = w[0].toUpperCase() + w.slice(1);
    // GPT joins its version with a hyphen ("GPT-6.1"), as OpenAI writes it.
    if (prev && prev.text === "GPT" && /^\d/.test(text)) {
      prev.text += "-" + text;
      prev.joined = true;
      continue;
    }
    out.push({ text });
  }
  // A version merged into GPT ("GPT-6") can still take a minor ("GPT-6.1").
  return out.map((t) => t.text).join(" ").replace(/(GPT-\d+) (\d+)\b/, "$1.$2");
}

/** CLI (harness) and access from the recorded identity; API when no harness prefix. */
export function accessOf(identity, modelId) {
  const m = identity?.model ?? modelId ?? "";
  const prefix = m.includes(":") ? m.split(":")[0] : null;
  const cli = prefix && CLI[prefix] ? CLI[prefix] : null;
  const auth = identity?.auth ?? (cli ? null : "api_key");
  return { cli, auth };
}

export function humanizeSlug(slug) {
  const s = String(slug).replace(/[-_]+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/** First sentence of a backlog Description, without markdown code ticks. */
export function firstSentence(text) {
  if (!text) return null;
  const clean = String(text).replace(/`([^`]*)`/g, "$1").replace(/\s+/g, " ").trim();
  const m = clean.match(/^(.+?[.?!])(\s|$)/);
  return (m ? m[1] : clean).trim() || null;
}

// ---------------------------------------------------------------------------
// Fixed strings: one table per language. Every string is overridable from
// the editorial file (`labels`), with the same {placeholders}.
// ---------------------------------------------------------------------------

export const STRINGS = {
  en: {
    "page.title": "Model evaluation",
    "kicker": "Model evaluation · {month}",
    "kicker.class": "Model evaluation · {class} · {month}",
    "headline.pick": "{pick} is the pick for this work over {rivals}",
    "headline.provisional": "{pick} is the provisional pick for this work over {rivals}",
    "headline.single": "{model}: measured on {tasks}",
    "headline.none": "No model produced an accepted result yet",
    "lede": "{models} each ran {tasks}, {each}. Every result was checked against the task's stated requirements and scored by an independent model.",
    "lede.single": "{models} ran {tasks}, {each}. Every result was checked against the task's stated requirements and scored by an independent model.",
    "prov.provisional": "Provisional result: {tasks}, {runs}.",
    "prov.resolved": "Confirmed result: {tasks}, {runs}.",
    "prov.none": "No result yet: {tasks}, {runs}.",
    "prov.single": "One model measured: {tasks}, {runs}. Nothing to compare it with yet.",
    "fig.accepted": "Accepted results",
    "fig.checklist": "Checklist items covered",
    "fig.checklist.note": "Share of the items an expert listed for each task; a partial hit counts as half.",
    "fig.checklist.some": "Only {n} of {m} tasks have a checklist.",
    "fig.quality": "Quality of accepted work",
    "fig.quality.note": "Judge score out of 100, accepted results only. Gaps under {noise} points are within judging noise.",
    "fig.cost": "Cost per accepted result",
    "fig.cost.note": "Includes the cost of rejected attempts. API list prices.",
    "fig.cost.note.sub": "Includes the cost of rejected attempts. API-equivalent: what the same work costs at API list prices. Ran on a subscription: {list}.",
    "fig.cost.unknown": "Unknown where a run recorded no cost; never counted as zero.",
    "val.none_accepted": "none accepted",
    "val.unknown": "unknown",
    "val.na": "—",
    "tasks.h": "Task by task",
    "tasks.intro": "Each task comes from a past change in the codebase and was run {each} by each model.",
    "bar.accepted": "{p} of {n} accepted",
    "bar.checklist": "{pct} of checklist items",
    "bar.size": "change {x}× the size of the team's own",
    "bar.unmeasured": "not measured",
    "bar.excluded": "not measured: its runs stopped for technical reasons",
    "fail.h": "Why results were rejected",
    "fail.intro": "A result is accepted only if it meets every stated requirement and the judge scores it {bar} or above.",
    "fail.none": "No result was rejected.",
    "fail.substance": "the work itself fell short: the judge scored it {judge}, below the bar of {bar}",
    "fail.substance.noise": "the work itself fell short: the judge scored it {judge}, just below the bar of {bar} and within judging noise",
    "fail.requirement": "missed a stated requirement (the automatic “{check}” check failed), although the judge scored the work {judge}",
    "fail.requirement.nocheck": "missed a stated requirement checked automatically, although the judge scored the work {judge}",
    "fail.both": "missed a stated requirement (the “{check}” check) and the judge scored it {judge}, below the bar of {bar}",
    "fail.both.nocheck": "missed a stated requirement and the judge scored it {judge}, below the bar of {bar}",
    "fail.other": "rejected; the record does not say on which requirement",
    "fail.excluded": "{runs} did not count: they stopped for technical reasons (infrastructure, usage limits or a manual stop), not because of the work",
    "cert.h": "How certain this is",
    "cert.rel": "{pick} came out ahead of {rival} on {wins}, tied on {ties} and behind on {losses}.",
    "cert.rel.resolved": "That difference is statistically confirmed.",
    "cert.rel.unresolved": "That shows a direction but does not prove it.",
    "cert.gap": "A gap this size needs about {need} shared tasks to confirm; there are {now}, so {more} more.",
    "cert.quality.tie": "The quality difference between {pick} and {rival} ({a} against {b}) is within the judge's normal variation, so treat it as a tie.",
    "cert.quality.gap": "{better} produced better accepted work than {worse} ({a} against {b}), beyond the judge's normal variation.",
    "cert.class": "{tasks} of {class} work support a working hypothesis about this kind of work, not a firm conclusion (that needs at least 5).",
    "cert.gated": "Before this is final, someone needs to check: {items}.",
    "cert.anchors": "{tasks} on public reference code were left out of this page: they check the setup, not the choice.",
    "cert.single": "Only one model was measured, so there is nothing to compare it with yet.",
    "cert.expiry": "This holds for these model versions and these tasks. Measure again when a model is updated or the work changes.",
    "health.environment.material": "the test environment changed between runs",
    "health.environment.unverified": "runs used different builds of the test environment, not yet confirmed identical",
    "health.guard": "an automatic check failed most runs across models, which may point at the check itself",
    "health.excluded": "some runs stopped for technical reasons",
    "health.timeout": "some runs hit the time limit",
    "health.other": "a data warning listed in the detailed view",
    "rec.h": "Recommendation",
    "rec.pick": "Use {pick} for this work.",
    "rec.pick.provisional": "Use {pick} for this work for now, as a provisional choice.",
    "rec.axis.reliability": "It produced acceptable results more reliably.",
    "rec.axis.quality": "Its accepted work was of better quality.",
    "rec.axis.price": "The models could not be told apart on reliability or quality, so the cheaper one is the pick.",
    "rec.revisit": "Revisit this once more tasks are measured.",
    "rec.single": "Measure at least one alternative on the same tasks before deciding.",
    "rec.none": "No model can be recommended yet: none produced an accepted result.",
    "footer": "Method: {tasks} taken from past changes in the codebase; each model ran each task {each} in an isolated copy of the code. An independent model ({judge}) scored every result{checklist}, and automatic checks verified the stated requirements. Costs are API-list equivalents. Source: results as of {date}.",
    "footer.checklist": " against a checklist an expert wrote",
    "footer.judge.unknown": "the configured judge",
    "access.subscription": "subscription",
    "access.api_key": "API key",
    "access.api": "API",
    "each.one": "{k} time",
    "each.many": "{k} times",
    "each.range": "{min} to {max} times",
    "and": "and",
    "unit.task": ["task", "tasks"],
    "unit.run": ["run", "runs"],
    "unit.model": ["model", "models"],
  },
  pl: {
    "page.title": "Ocena modeli",
    "kicker": "Ocena modeli · {month}",
    "kicker.class": "Ocena modeli · {class} · {month}",
    "headline.pick": "{pick} to wybór do tej pracy zamiast {rivals}",
    "headline.provisional": "{pick} to wstępny wybór do tej pracy zamiast {rivals}",
    "headline.single": "{model}: pierwszy pomiar, {tasks}",
    "headline.none": "Żaden model nie dał jeszcze akceptowalnego wyniku",
    "lede": "{models} wykonały {tasks}, każde {each}. Każdy wynik sprawdzono pod kątem wymagań zadania i ocenił go niezależny model.",
    "lede.single": "{models} wykonał {tasks}, każde {each}. Każdy wynik sprawdzono pod kątem wymagań zadania i ocenił go niezależny model.",
    "prov.provisional": "Wynik wstępny: {tasks}, {runs}.",
    "prov.resolved": "Wynik potwierdzony: {tasks}, {runs}.",
    "prov.none": "Brak wyniku: {tasks}, {runs}.",
    "prov.single": "Zmierzono jeden model: {tasks}, {runs}. Nie ma go jeszcze z czym porównać.",
    "fig.accepted": "Zaakceptowane wyniki",
    "fig.checklist": "Pokryte punkty listy kontrolnej",
    "fig.checklist.note": "Odsetek punktów, które ekspert wypisał dla każdego zadania; częściowe trafienie liczy się za pół.",
    "fig.checklist.some": "Listę kontrolną ma tylko {n} z {m} zadań.",
    "fig.quality": "Jakość zaakceptowanej pracy",
    "fig.quality.note": "Ocena sędziego na 100, tylko zaakceptowane wyniki. Różnice poniżej {noise} pkt mieszczą się w szumie oceny.",
    "fig.cost": "Koszt zaakceptowanego wyniku",
    "fig.cost.note": "Wlicza koszt odrzuconych prób. Ceny katalogowe API.",
    "fig.cost.note.sub": "Wlicza koszt odrzuconych prób. Ekwiwalent API: tyle ta praca kosztuje po cenach katalogowych API. W abonamencie: {list}.",
    "fig.cost.unknown": "Nieznany, gdy próba nie zapisała kosztu; nigdy nie liczony jako zero.",
    "val.none_accepted": "brak akceptacji",
    "val.unknown": "nieznany",
    "val.na": "—",
    "tasks.h": "Zadanie po zadaniu",
    "tasks.intro": "Każde zadanie pochodzi z wcześniejszej zmiany w kodzie; każdy model wykonał je {each}.",
    "bar.accepted": "{p} z {n} zaakceptowanych",
    "bar.checklist": "{pct} punktów listy kontrolnej",
    "bar.size": "zmiana {x}× większa niż zespołu",
    "bar.unmeasured": "niezmierzony",
    "bar.excluded": "niezmierzony: próby przerwały się z przyczyn technicznych",
    "fail.h": "Dlaczego wyniki odrzucono",
    "fail.intro": "Wynik jest akceptowany tylko wtedy, gdy spełnia każde stwierdzone wymaganie, a sędzia ocenia go na {bar} lub wyżej.",
    "fail.none": "Żaden wynik nie został odrzucony.",
    "fail.substance": "sama praca była za słaba: sędzia ocenił ją na {judge}, poniżej progu {bar}",
    "fail.substance.noise": "sama praca była za słaba: sędzia ocenił ją na {judge}, tuż pod progiem {bar}, w granicach szumu oceny",
    "fail.requirement": "nie spełnił stwierdzonego wymagania (automatyczne sprawdzenie „{check}” nie przeszło), choć sędzia ocenił pracę na {judge}",
    "fail.requirement.nocheck": "nie spełnił wymagania sprawdzanego automatycznie, choć sędzia ocenił pracę na {judge}",
    "fail.both": "nie spełnił stwierdzonego wymagania (sprawdzenie „{check}”), a sędzia ocenił pracę na {judge}, poniżej progu {bar}",
    "fail.both.nocheck": "nie spełnił stwierdzonego wymagania, a sędzia ocenił pracę na {judge}, poniżej progu {bar}",
    "fail.other": "odrzucony; zapis nie mówi, na którym wymaganiu",
    "fail.excluded": "nie liczono prób przerwanych z przyczyn technicznych (infrastruktura, limity użycia albo ręczne zatrzymanie), a nie przez jakość pracy: {runs}",
    "cert.h": "Jak pewne to jest",
    "cert.rel": "{pick} wobec {rival} — zadania wygrane: {w}, zremisowane: {tt}, przegrane: {l}.",
    "cert.rel.resolved": "Ta różnica jest potwierdzona statystycznie.",
    "cert.rel.unresolved": "To wskazuje kierunek, ale go nie dowodzi.",
    "cert.gap": "Różnicę tej wielkości potwierdza około {need} wspólnych zadań; jest {now}, brakuje {more}.",
    "cert.quality.tie": "Różnica jakości między {pick} a {rival} ({a} wobec {b}) mieści się w zwykłym rozrzucie oceny sędziego — traktuj ją jako remis.",
    "cert.quality.gap": "{better} dał lepszą zaakceptowaną pracę niż {worse} ({a} wobec {b}), ponad zwykły rozrzut oceny sędziego.",
    "cert.class": "{tasks} typu {class} to hipoteza robocza o tym rodzaju pracy, nie mocny wniosek (ten wymaga co najmniej 5).",
    "cert.gated": "Zanim to będzie ostateczne, trzeba sprawdzić: {items}.",
    "cert.anchors": "{tasks} na publicznym kodzie referencyjnym pominięto na tej stronie: sprawdzają konfigurację, nie wybór.",
    "cert.single": "Zmierzono tylko jeden model, więc nie ma go jeszcze z czym porównać.",
    "cert.expiry": "To dotyczy tych wersji modeli i tych zadań. Zmierz ponownie, gdy model się zmieni albo zmieni się praca.",
    "health.environment.material": "środowisko testowe zmieniło się między próbami",
    "health.environment.unverified": "próby szły na różnych wersjach środowiska testowego, jeszcze niepotwierdzonych jako identyczne",
    "health.guard": "automatyczne sprawdzenie oblało większość prób wielu modeli, co może wskazywać na samo sprawdzenie",
    "health.excluded": "część prób przerwała się z przyczyn technicznych",
    "health.timeout": "część prób przekroczyła limit czasu",
    "health.other": "ostrzeżenie danych opisane w widoku szczegółowym",
    "rec.h": "Rekomendacja",
    "rec.pick": "Używaj {pick} do tej pracy.",
    "rec.pick.provisional": "Na razie używaj {pick} do tej pracy, jako wyboru wstępnego.",
    "rec.axis.reliability": "Częściej dawał akceptowalny wynik.",
    "rec.axis.quality": "Jego zaakceptowana praca była lepszej jakości.",
    "rec.axis.price": "Modeli nie dało się odróżnić pod względem skuteczności ani jakości, więc wybór pada na tańszy.",
    "rec.revisit": "Wróć do tej decyzji, gdy zmierzymy więcej zadań.",
    "rec.single": "Zanim zapadnie decyzja, zmierz na tych samych zadaniach co najmniej jedną alternatywę.",
    "rec.none": "Nie da się jeszcze polecić żadnego modelu: żaden nie dał akceptowalnego wyniku.",
    "footer": "Metoda: {tasks} z wcześniejszych zmian w kodzie; każdy model wykonał każde zadanie {each} w odizolowanej kopii kodu. Niezależny model ({judge}) ocenił każdy wynik{checklist}, a automatyczne sprawdzenia zweryfikowały stwierdzone wymagania. Koszty to ekwiwalent cen katalogowych API. Źródło: wyniki na dzień {date}.",
    "footer.checklist": " według listy kontrolnej napisanej przez eksperta",
    "footer.judge.unknown": "skonfigurowany sędzia",
    "access.subscription": "abonament",
    "access.api_key": "klucz API",
    "access.api": "API",
    "each.one": "{k} raz",
    "each.many": "{k} razy",
    "each.range": "od {min} do {max} razy",
    "and": "i",
    "unit.task": ["zadanie", "zadania", "zadań"],
    "unit.run": ["próba", "próby", "prób"],
    "unit.model": ["model", "modele", "modeli"],
  },
};

const LOCALE = { en: "en-GB", pl: "pl-PL" };

function pluralForm(lang, n, forms) {
  if (lang === "pl") {
    if (n === 1) return forms[0];
    const d = n % 10, h = n % 100;
    return d >= 2 && d <= 4 && (h < 12 || h > 14) ? forms[1] : forms[2];
  }
  return n === 1 ? forms[0] : forms[1];
}

const fill = (s, vars) => String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined || vars[k] === null ? m : String(vars[k])));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Editorial keys the renderer knows — anything else is reported (a typo
// silently dropping a headline is worse than a warning).
export const EDITORIAL_KEYS = ["page_title", "kicker", "headline", "lede", "models", "tasks", "labels", "failure_text", "certainty", "recommendation", "footer"];

export function editorialProblems(ed) {
  if (ed === null || typeof ed !== "object" || Array.isArray(ed)) return ["the editorial file must be a JSON object"];
  const out = [];
  for (const k of Object.keys(ed)) if (!EDITORIAL_KEYS.includes(k) && !k.startsWith("_")) out.push(`unknown key "${k}" (known: ${EDITORIAL_KEYS.join(", ")})`);
  for (const k of ["certainty", "recommendation"]) if (ed[k] !== undefined && !Array.isArray(ed[k])) out.push(`"${k}" must be a list of sentences`);
  for (const k of ["models", "tasks", "labels", "failure_text"]) if (ed[k] !== undefined && (typeof ed[k] !== "object" || Array.isArray(ed[k]))) out.push(`"${k}" must be an object`);
  return out;
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

/**
 * `summary`: summarize.mjs JSON. `editorial`: EDITORIAL.md object (all
 * optional). Returns the HTML document as a string.
 */
export function renderExecutive(summary, editorial = {}, { lang = "en" } = {}) {
  if (!STRINGS[lang]) throw new Error(`unknown language "${lang}" (known: ${Object.keys(STRINGS).join(", ")})`);
  const ed = editorial ?? {};
  const S = STRINGS[lang];
  const t = (key, vars = {}) => fill(ed.labels?.[key] ?? S[key] ?? key, vars);
  const count = (n, unit) => `${n} ${pluralForm(lang, n, ed.labels?.[`unit.${unit}`] ?? S[`unit.${unit}`])}`;
  const listJoin = (xs) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} ${t("and")} ${xs.at(-1)}`);
  const nf = (n, d = 0) => new Intl.NumberFormat(LOCALE[lang], { minimumFractionDigits: d, maximumFractionDigits: d }).format(n);
  // "$0.87" in English, "0,87 USD" in Polish; whole dollars from $100 up.
  const usd = (x) => (lang === "en" ? "$" + nf(x, x >= 100 ? 0 : 2).replace(/^-/, "") : `${nf(x, x >= 100 ? 0 : 2)} USD`);
  const pct = (x) => (x === null || x === undefined ? t("val.na") : `${Math.round(x * 100)}%`);
  const score = (x) => (x === null || x === undefined ? t("val.na") : String(Math.round(x * 100)));
  const range = (xs) => {
    const v = xs.filter((x) => typeof x === "number").map((x) => Math.round(x * 100));
    if (!v.length) return t("val.na");
    const lo = Math.min(...v), hi = Math.max(...v);
    return lo === hi ? String(lo) : `${lo}–${hi}`;
  };

  // --- scope: decision tasks (anchors are setup checks, reported apart) ---
  const allTasks = summary.tasks ?? [];
  const tasks = allTasks.filter((x) => x.class !== "anchor");
  const anchorCount = allTasks.length - tasks.length;
  const measuredRow = (row) => row && row.trials > 0;

  // --- models: identity → display name, CLI and access ---
  const identity = new Map();
  for (const tk of tasks) for (const m of tk.models ?? []) if (!identity.has(m.model_id) || (!identity.get(m.model_id) && m.identity)) identity.set(m.model_id, m.identity ?? null);
  const v = summary.verdict ?? {};
  const pick = v.answer?.pick ?? null;
  const rivals = (v.comparisons ?? []).map((c) => c.rival);
  const known = [...identity.keys()].filter((id) => tasks.some((tk) => measuredRow(tk.models?.find((m) => m.model_id === id))));
  const order = [...new Set([...(pick ? [pick] : []), ...rivals, ...(summary.quality?.models ?? []).map((m) => m.model), ...known])].filter((id) => known.includes(id));

  const accessText = (id) => {
    const o = ed.models?.[id];
    if (o && typeof o === "object" && o.access) return o.access;
    const { cli, auth } = accessOf(identity.get(id), id);
    const a = auth === "subscription" ? t("access.subscription") : auth === "api_key" ? (cli ? t("access.api_key") : null) : null;
    return [cli ?? t("access.api"), a].filter(Boolean).join(", ");
  };
  const baseName = (id) => {
    const o = ed.models?.[id];
    if (typeof o === "string") return o;
    if (o && typeof o === "object" && o.name) return o.name;
    const i = identity.get(id);
    return prettyModel(i?.underlying ?? i?.model ?? id) || id;
  };
  const names = new Map(order.map((id) => [id, baseName(id)]));
  // Two profiles of one model (Claude Code vs API): the access tells them apart.
  for (const id of order) {
    const same = order.filter((x) => names.get(x) === names.get(id));
    if (same.length > 1 && !(typeof ed.models?.[id] === "string" || ed.models?.[id]?.name)) {
      const withAccess = same.map((x) => `${baseName(x)} (${accessText(x)})`);
      same.forEach((x, i) => names.set(x, new Set(withAccess).size === withAccess.length ? withAccess[i] : `${withAccess[i]} #${i + 1}`));
    }
  }
  const name = (id) => names.get(id) ?? baseName(id);
  const single = order.length === 1;

  // --- per-model figures, all from computed fields ---
  const rowsOf = (id) => tasks.map((tk) => tk.models?.find((m) => m.model_id === id)).filter(measuredRow);
  const qual = (id) => (summary.quality?.models ?? []).find((m) => m.model === id) ?? null;
  const checklistModels = summary.quality?.checklist?.models ?? [];
  const checklistTasks = summary.quality?.checklist?.tasks ?? tasks.filter((tk) => tk.checklist).map((tk) => tk.task);
  const hasChecklist = checklistModels.some((m) => typeof m.hit_rate_mean === "number");
  const figs = order.map((id) => {
    const rows = rowsOf(id);
    const passes = rows.reduce((a, r) => a + r.passes, 0);
    const trials = rows.reduce((a, r) => a + r.trials, 0);
    const q = qual(id);
    const unknownCost = rows.some((r) => (r.cost_unknown_trials ?? 0) > 0 || (r.passes > 0 && r.expected_cost_per_pass === null));
    const cost = passes === 0 ? { kind: "none" } : unknownCost || q?.cost_per_pass_mean == null ? { kind: "unknown" } : { kind: "usd", value: q.cost_per_pass_mean };
    const subscription = rows.some((r) => r.billing === "subscription" || r.identity?.auth === "subscription");
    return {
      id, passes, trials, subscription, cost,
      checklist: checklistModels.find((m) => m.model === id)?.hit_rate_mean ?? null,
      quality: q?.judge_of_passes?.mean ?? null,
    };
  });

  const threshold = summary.pass_threshold ?? v.overturn?.threshold ?? 0.7;
  const bar = score(threshold);
  const noise = summary.quality?.judge_noise ?? 0.1;
  const conf = v.confidence ?? { level: "none", tasks: tasks.length, trials: figs.reduce((a, f) => a + f.trials, 0) };
  const cellTrials = tasks.flatMap((tk) => (tk.models ?? []).filter(measuredRow).map((m) => m.trials));
  const kMin = cellTrials.length ? Math.min(...cellTrials) : 0, kMax = cellTrials.length ? Math.max(...cellTrials) : 0;
  const each = kMin === kMax ? t(kMin === 1 ? "each.one" : "each.many", { k: kMin }) : t("each.range", { min: kMin, max: kMax });
  const date = summary.generated_at ? new Date(summary.generated_at) : new Date();
  const month = new Intl.DateTimeFormat(LOCALE[lang], { month: "long", year: "numeric" }).format(date);
  const day = new Intl.DateTimeFormat(LOCALE[lang], { day: "numeric", month: "long", year: "numeric" }).format(date);
  const classes = [...new Set(tasks.map((tk) => tk.class).filter(Boolean))];
  const gap = v.overturn?.gap ?? null;

  // Placeholders the editorial prose may use (all computed).
  const vars = {
    tasks: conf.tasks, trials: conf.trials, runs: conf.trials, bar, threshold: bar,
    pick: pick ? name(pick) : "", rival: rivals[0] ? name(rivals[0]) : "",
    need: gap?.tasks_needed ?? "?", more: gap?.tasks_more ?? "?", now: gap?.tasks_now ?? conf.tasks,
  };
  const edText = (s) => fill(s, vars);

  // --- masthead ---
  const kicker = ed.kicker !== undefined ? edText(ed.kicker) : classes.length === 1 ? t("kicker.class", { class: classes[0], month }) : t("kicker", { month });
  const rivalNames = listJoin(rivals.map(name));
  const headline = ed.headline !== undefined ? edText(ed.headline)
    : single ? t("headline.single", { model: name(order[0]), tasks: count(conf.tasks, "task") })
      : !pick ? t("headline.none")
        : t(conf.level === "resolved" ? "headline.pick" : "headline.provisional", { pick: name(pick), rivals: rivalNames });
  const lede = ed.lede !== undefined ? edText(ed.lede)
    : t(single ? "lede.single" : "lede", { models: listJoin(order.map(name)), tasks: count(tasks.length, "task"), each });
  // Provisional stays provisional: this line is computed, never editorial.
  const provKey = single ? "prov.single" : conf.level === "resolved" ? "prov.resolved" : conf.level === "provisional" ? "prov.provisional" : "prov.none";
  const prov = t(provKey, { tasks: count(conf.tasks, "task"), runs: count(conf.trials, "run") });

  // --- key figures ---
  const figRow = (label, value, note) => `<div class="fig"><div class="lbl">${esc(label)}</div>${figs.map((f) => `<div class="val${f.id === pick && !single ? " pick" : ""}"><b>${esc(value(f))}</b><span>${esc(name(f.id))}</span></div>`).join("")}${note ? `<div class="note">${esc(note)}</div>` : ""}</div>`;
  const subs = figs.filter((f) => f.subscription);
  const costNote = [
    subs.length ? t("fig.cost.note.sub", { list: subs.map((f) => `${name(f.id)}: ${accessText(f.id)}`).join("; ") }) : t("fig.cost.note"),
    figs.some((f) => f.cost.kind === "unknown") ? t("fig.cost.unknown") : null,
  ].filter(Boolean).join(" ");
  const figures = [
    figRow(t("fig.accepted"), (f) => `${f.passes}/${f.trials}`),
    hasChecklist
      ? figRow(t("fig.checklist"), (f) => pct(f.checklist), [t("fig.checklist.note"), checklistTasks.length < tasks.length ? t("fig.checklist.some", { n: checklistTasks.length, m: tasks.length }) : null].filter(Boolean).join(" "))
      : "",
    figRow(t("fig.quality"), (f) => score(f.quality), t("fig.quality.note", { noise: Math.round(noise * 100) })),
    figRow(t("fig.cost"), (f) => (f.cost.kind === "usd" ? usd(f.cost.value) : f.cost.kind === "unknown" ? t("val.unknown") : t("val.none_accepted")), costNote),
  ].join("\n");

  // --- task by task ---
  const titleOf = (slug) => {
    const tk = allTasks.find((x) => x.task === slug);
    return ed.tasks?.[slug]?.title ?? tk?.title ?? humanizeSlug(slug);
  };
  const taskCards = tasks.map((tk) => {
    const ask = ed.tasks?.[tk.task]?.ask ?? tk.question ?? null;
    const bars = order.map((id) => {
      const m = tk.models?.find((x) => x.model_id === id);
      const isPick = id === pick && !single;
      if (!measuredRow(m)) {
        return `<div class="bar"><span class="who">${esc(name(id))}</span><span class="track"></span><span class="num">${esc(t(m?.excluded ? "bar.excluded" : "bar.unmeasured"))}</span></div>`;
      }
      const parts = [t("bar.accepted", { p: m.passes, n: m.trials })];
      const cl = tk.checklist?.models?.find((x) => x.model === id)?.mean;
      if (typeof cl === "number") parts.push(t("bar.checklist", { pct: pct(cl) }));
      const size = tk.reference?.code_metrics ? m.quality?.size_vs_reference : null;
      if (typeof size === "number") parts.push(t("bar.size", { x: nf(size, 1) }));
      return `<div class="bar"><span class="who">${esc(name(id))}</span><span class="track"><i style="width:${Math.round((m.passes / m.trials) * 1000) / 10}%"${isPick ? ' class="pick"' : ""}></i></span><span class="num">${esc(parts.join(" · "))}</span></div>`;
    }).join("");
    return `<article><h3>${esc(titleOf(tk.task))}</h3>${ask ? `<p class="ask">${esc(ask)}</p>` : ""}${bars}</article>`;
  }).join("\n");

  // --- failures in plain words ---
  const failText = (f, judges) => {
    const ft = ed.failure_text ?? {};
    const keyed = ft[`${f.task}/${f.check ?? f.category}`] ?? (f.check ? ft[f.check] : undefined) ?? ft[f.category];
    const judge = range(judges);
    const check = f.check ? f.check.replace(/[-_]+/g, " ") : null;
    if (keyed !== undefined) return fill(keyed, { ...vars, judge, check: check ?? "" });
    const nearBar = judges.every((j) => typeof j === "number" && threshold - j <= noise + 1e-9);
    switch (f.category) {
      case "substance": return t(nearBar ? "fail.substance.noise" : "fail.substance", { judge, bar });
      case "requirement": return t(check ? "fail.requirement" : "fail.requirement.nocheck", { judge, check });
      case "both": return t(check ? "fail.both" : "fail.both.nocheck", { judge, check, bar });
      default: return t("fail.other");
    }
  };
  const groups = new Map();
  for (const f of (summary.failures?.list ?? []).filter((x) => tasks.some((tk) => tk.task === x.task))) {
    const ft = ed.failure_text ?? {};
    const key = [f.model, ft[`${f.task}/${f.check ?? f.category}`] !== undefined ? `${f.task}/${f.check ?? f.category}` : f.check && ft[f.check] !== undefined ? f.check : `${f.category}/${f.check ?? ""}`].join("\0");
    const g = groups.get(key) ?? { first: f, judges: [], tasks: new Set(), n: 0 };
    g.n++;
    g.judges.push(f.judge);
    g.tasks.add(f.task);
    groups.set(key, g);
  }
  const failItems = [...groups.values()].map((g) => `<li><b>${g.n} × ${esc(name(g.first.model))}</b> — ${esc(failText(g.first, g.judges))}. <span class="muted">(${esc([...g.tasks].map(titleOf).join("; "))})</span></li>`);
  for (const bm of summary.failures?.by_model ?? []) {
    const n = (bm.excluded?.infra ?? 0) + (bm.excluded?.quota ?? 0) + (bm.excluded?.stopped ?? 0);
    if (n && order.includes(bm.model)) failItems.push(`<li><b>${esc(name(bm.model))}</b> — ${esc(t("fail.excluded", { runs: count(n, "run") }))}.</li>`);
  }

  // --- certainty: computed lines unless the editor supplies them; the
  // gating warnings, anchors and expiry are always computed ---
  const computedCertainty = [];
  if (single) computedCertainty.push(t("cert.single"));
  for (const c of v.comparisons ?? []) {
    const r = c.reliability;
    if (r) {
      computedCertainty.push(`${t("cert.rel", { pick: name(c.pick), rival: name(c.rival), wins: count(r.wins, "task"), ties: count(r.ties, "task"), losses: count(r.losses, "task"), w: r.wins, tt: r.ties, l: r.losses, shared: r.shared_tasks })} ${t(r.resolved ? "cert.rel.resolved" : "cert.rel.unresolved")}`);
    }
    if (c.quality) {
      const better = c.quality.diff >= 0 ? c.pick : c.rival, worse = better === c.pick ? c.rival : c.pick;
      computedCertainty.push(c.quality.within_noise
        ? t("cert.quality.tie", { pick: name(c.pick), rival: name(c.rival), a: score(c.quality.pick), b: score(c.quality.rival) })
        : t("cert.quality.gap", { better: name(better), worse: name(worse), a: score(Math.max(c.quality.pick, c.quality.rival)), b: score(Math.min(c.quality.pick, c.quality.rival)) }));
    }
  }
  if (gap?.tasks_needed && gap.tasks_more > 0) computedCertainty.push(t("cert.gap", { need: gap.tasks_needed, now: gap.tasks_now, more: gap.tasks_more }));
  for (const c of (summary.classes ?? []).filter((c) => c.class !== "anchor" && c.claim === "hypothesis" && classes.includes(c.class))) {
    computedCertainty.push(t("cert.class", { tasks: count(c.tasks, "task"), class: c.class }));
  }
  const certainty = Array.isArray(ed.certainty) ? ed.certainty.map(edText) : computedCertainty;
  const gated = (v.overturn?.gated_by ?? []).map((g) => {
    const k = g.kind === "environment" ? `health.environment.${g.severity === "material" ? "material" : "unverified"}` : `health.${g.kind}`;
    return S[k] || ed.labels?.[k] ? t(k) : t("health.other");
  });
  const always = [
    ...(gated.length ? [t("cert.gated", { items: listJoin([...new Set(gated)]) })] : []),
    ...(anchorCount ? [t("cert.anchors", { tasks: count(anchorCount, "task") })] : []),
    t("cert.expiry"),
  ];

  // --- recommendation ---
  const axis = { "skuteczność": "reliability", "jakość": "quality", "cena": "price" }[v.answer?.decided_by] ?? null;
  const recommendation = Array.isArray(ed.recommendation) ? ed.recommendation.map(edText)
    : single ? [t("rec.single")]
      : !pick ? [t("rec.none")]
        : [
          `${t(conf.level === "resolved" ? "rec.pick" : "rec.pick.provisional", { pick: name(pick) })}${axis ? " " + t(`rec.axis.${axis}`) : ""}`,
          ...(conf.level !== "resolved" ? [t("rec.revisit")] : []),
        ];

  // --- footer ---
  const judgeModel = tasks.map((tk) => tk.site_stamps?.judge_model).find(Boolean);
  const footer = ed.footer !== undefined ? edText(ed.footer)
    : t("footer", {
      tasks: count(tasks.length, "task"), each,
      judge: judgeModel ? prettyModel(judgeModel) : t("footer.judge.unknown"),
      checklist: hasChecklist ? t("footer.checklist") : "", date: day,
    });
  const pageTitle = ed.page_title !== undefined ? edText(ed.page_title) : t("page.title");

  return `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(pageTitle)}</title>
<meta name="description" content="${esc(headline)}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Libre+Franklin:wght@400;600;800&display=swap" rel="stylesheet">
<style>${CSS}</style></head><body><main>
${kicker ? `<p class="kick">${esc(kicker)}</p>` : ""}
<h1>${esc(headline)}</h1>
${lede ? `<p class="lede">${esc(lede)}</p>` : ""}
<span class="prov">${esc(prov)}</span>
<section class="figs">
${figures}
</section>
<h2>${esc(t("tasks.h"))}</h2><p>${esc(t("tasks.intro", { each }))}</p>
<div class="tasks">${taskCards}</div>
<h2>${esc(t("fail.h"))}</h2><p>${esc(t("fail.intro", { bar }))}</p>
<ul>${failItems.join("") || `<li>${esc(t("fail.none"))}</li>`}</ul>
<h2>${esc(t("cert.h"))}</h2>
<ul>${[...certainty, ...always].map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
${recommendation.length ? `<section class="rec"><h2>${esc(t("rec.h"))}</h2>${recommendation.map((p) => `<p>${esc(p)}</p>`).join("")}</section>` : ""}
${footer ? `<footer>${esc(footer)}</footer>` : ""}
</main></body></html>
`;
}

// Newspaper-graphics-desk look: Libre Franklin (system fallback), pale pink
// ground, teal for the pick, claret for the provisional line, light + dark.
const CSS = `
:root{color-scheme:light dark;--bg:light-dark(#ffe3dc,#1c1512);--card:light-dark(#fff6f2,#26201c);--ink:light-dark(#1a1817,#f3ece8);--mut:light-dark(#5e5450,#b9aca6);--teal:light-dark(#0d7680,#4fc3cc);--cl:light-dark(#990f3d,#ff7aa2);--line:light-dark(#e9c9c0,#3a302b)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 "Libre Franklin",system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;overflow-x:clip}
main{max-width:1100px;margin:0 auto;padding:40px 20px 56px}
.kick{color:var(--mut);font-size:14px;margin:0 0 10px}
h1{font-weight:800;font-size:clamp(30px,4.6vw,48px);line-height:1.06;margin:0 0 14px;max-width:22ch}
.lede{font-size:18px;max-width:62ch;margin:0 0 8px}
.prov{display:inline-block;color:var(--cl);font-weight:600;font-size:14px;margin:4px 0 28px}
.figs{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:2px;background:var(--line);border-block:2px solid var(--ink);margin-bottom:44px}
.fig{background:var(--bg);padding:16px 14px}
.lbl{font-size:14px;font-weight:600;margin-bottom:8px}
.val{display:flex;align-items:baseline;gap:8px;margin:2px 0}
.val b{font-size:30px;font-weight:800;min-width:3.4em}
.val span{color:var(--mut);font-size:14px}
.val.pick b{color:var(--teal)}
.note{color:var(--mut);font-size:13px;margin-top:6px}
h2{font-size:24px;font-weight:800;margin:40px 0 6px;line-height:1.15}
h2+p{margin-top:0;color:var(--mut);max-width:66ch}
.tasks{display:grid;gap:14px}
article{background:var(--card);padding:16px 18px;border-left:4px solid var(--teal)}
h3{margin:0 0 2px;font-size:18px}
.ask{color:var(--mut);margin:0 0 12px;font-size:15px}
.bar{display:grid;grid-template-columns:9.5em minmax(0,1fr);gap:4px 12px;align-items:center;margin:6px 0}
.who{font-weight:600;font-size:15px}
.track{height:12px;background:var(--line);display:block}
.track i{display:block;height:100%;background:var(--mut)}.track i.pick{background:var(--teal)}
.num{grid-column:2;color:var(--mut);font-size:14px}
ul{padding-left:20px;max-width:72ch}li{margin:8px 0}
.muted{color:var(--mut)}
.rec{background:var(--ink);color:var(--bg);padding:20px 22px;margin-top:40px}
.rec h2{margin-top:0;color:inherit}.rec p{color:inherit;opacity:.92;margin:6px 0;max-width:72ch}
footer{color:var(--mut);font-size:13px;margin-top:32px;max-width:80ch}
@media(max-width:600px){.bar{grid-template-columns:1fr}.num{grid-column:1}}
`.trim();
