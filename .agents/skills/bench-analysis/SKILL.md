---
name: bench-analysis
description: >-
  Agent-supported analysis of the benchmark's results, in conversation
  with the user, ending in a decision: which model (and which tool — Claude
  Code, Codex, OpenCode) gets which class of work, at what cost per
  acceptable result, with how much confidence. Three axes, in order:
  reliability, quality of the passing work, price. Computes everything
  deterministically with summarize.mjs over the tracked results/ tree —
  per task: pass rate with interval, pass^k, cost per acceptable
  result, quality of passing attempts (the rubric's declared quality
  facets, diff size vs a reference code change), a per-item checklist
  heatmap when the rubric declares one, failures sorted into substance /
  requirement / excluded, review burden; across tasks:
  class × model (tasks as the unit), paired comparisons on shared
  tasks (sign test) for pass rate and for quality, defects the tests
  missed, and how big a difference the task set can resolve. Leads with
  the question being decided (backlog Decision), a provisional verdict
  with its confidence and what would overturn it; renders by default an
  executive page (plain model and task names, four key figures, task
  cards, rejections in plain words, certainty, recommendation; prose
  from an editorial file drafted from the computed JSON, EDITORIAL.md),
  with the detailed leaderboard page second, for diagnosis; explains
  surprising results from preserved attempts (EXPLAIN.md). Use after bench-evaluate, when a new
  model is compared with the incumbent, or when the user asks "analyse
  the results / summarize / what do we use / why did X fail".
---

# bench-analysis — the one-peek answer

The third of the benchmark's three concepts:

1. **create task**: what we measure (bench-create-task);
2. **evaluate**: run models on it and judge the attempts (bench-evaluate);
3. **analysis**: what the results mean (this skill).

A surprising single result is explained from its preserved attempt with
[EXPLAIN.md](EXPLAIN.md) (template: [EXPLAIN_TEMPLATE.md](EXPLAIN_TEMPLATE.md)).

The leaderboard exists to compare models in public. This skill exists
to settle an internal decision: **which model gets this class of work,
and what does one acceptable result cost.** Same `results/` tree, a
different question, and a different unit — not the median score but:

```
expected cost per acceptable result = mean API-equivalent cost per attempt ÷ pass rate
```

That number folds reliability and price into one figure, because a
model that fails half the time costs double per usable output. A model
with no passes has no such number — that is reported as **"brak"**,
never as a large one.

It does not fold in **how the passing work is built**. Two models that
both pass can differ in what a reviewer gets: a race the tests missed,
a diff twice the size it needs to be, a second pattern next to the
repo's own. When several models pass — and on a good task set they
often all do — that difference *is* the decision, together with price.
So the decision runs on three axes, in this order:

1. **reliability** — pass rate (the gate), ranked on the interval's
   lower bound;
2. **quality of the passing work** — the judge's score of passing
   attempts, the rubric's **quality facets** (declared with `facets` in
   the rubric frontmatter; without a declaration the code quality block
   `scope-discipline`, `convention-fit`, `diff-economy`,
   `tests-for-change` — RUBRIC_AUTHORING.md), and, only when the task's
   reference is a code change (`Reference kind`, default `code`), the
   size of the change against the reference commit and files touched
   outside it;
3. **price** — cost per acceptable result; the cheaper of two models
   indistinguishable on 1 and 2 is the better pick.

A model drops out only on a **resolved** difference (sign test over
tasks) on axis 1, then on axis 2; among those left, price decides.

Read `health` before presenting rankings. `health.items` are ranked by
impact (`material` → `unverified` → `review` → `info`). Only the first
three set `status: review` and make the verdict provisional; `info`
lands in `health.notes`. For `review`, lead with the warnings and
withhold a routing decision until the flagged cases have been
inspected. Report timeouts separately, including timed-out passes.

Environment warnings come from the attempts' toolchain fingerprint
(`attempt.json.toolchain`, recorded from 0.47.0: `*_VERSION`
declarations of the base image plus the `environment/` hash):

- `material`: different toolchains between attempts of one task. The
  comparison may measure the environment. This gates the verdict.
- `info` (cosmetic): different image digests, same toolchain (e.g. a
  kit rebuild). Mention it, nothing to do.
- `unverified`: different digests, and attempts from before 0.47.0
  recorded no toolchain. This is treated as gating. Check the
  `environment/` and kit history between those attempts. If the
  toolchain did not change, say so and pass `--environment-verified`
  (the page records that the operator confirmed it). Never pass the
  flag without that check.

## Hard rules

1. **Arithmetic is computed, never estimated.** Every figure comes
   from `summarize.mjs` in this skill's directory — run it, read its
   JSON. Do not do the division in your head and do not retype numbers
   from a previous message: rounding drift and a mis-ranked tie are
   exactly what this skill exists to prevent.
2. **You never change scoring.** No edits to `results/`, `attempts/`,
   tasks, rubrics or `bench.config.yaml`. This skill reads and
   renders. A wrong score is EXPLAIN.md's job; a missing cell is
   bench-evaluate.
3. **Reliability first, then quality, then price — and ties are
   reported as ties.** Ranking runs on the LOWER bound of the pass-rate
   interval, never on the median score and never on price alone: a
   small sample is itself uncertainty and has to count against a
   model, otherwise 2/2 reads as "100% reliable" and the cheapest model
   wins on two trials. When reliability is unresolved, compare the
   quality of the passing work (`quality` block); when that is
   unresolved too, the cheaper model is the pick — stated as
   **provisional**, with what would overturn it (the gap the task set
   cannot resolve on either axis), never as "the models are equal".
   Reading a tie on reliability as "equal, so take the cheaper one"
   while skipping quality is the single most common way a summary
   misleads; reading it as "nothing to say until more trials" is the
   second — the passing attempts already say a lot. The headline is
   `verdict`: the question, the answer, its confidence and what would
   overturn it. `verdict.narrative` is assembled from computed fields
   only. Quote it or paraphrase it, and do not add numbers it does not
   contain.
4. **Eras are not mixed.** `summarize.mjs` keeps only each task's
   current era (highest scoring version, preferring the era judged on
   the configured `judge.mode` path) and counts the rest per cell as
   `other_era_trials`. Those are results from an older rubric, judge,
   judge path, pass threshold or scoring rule. Say how many were left out; re-evaluating
   the preserved attempts brings them back.
5. **An unmeasured cell is not a zero.** A model absent from
   `results/`, or present only through `infra_failure` /
   `provider_error`, is reported as **unmeasured, with the reason**.
   A provider outage is not a capability finding.
6. **The recommendation carries its confidence and its expiry.** Say
   how many trials it rests on, and that model versions move underneath
   it. `n=2` supports "this model can do the task", not "this model
   does it 100% of the time".
7. **Review burden never enters scoring.** It is reported as a column
   about the operator's time. The moment it is weighted it becomes an
   axis models are optimized against, and it stops being an honest
   observation. It does enter the *analysis*: the size of the code
   change against the reference and files outside it are part of the
   quality axis — read next to the judge's score, never alone (a short
   diff that skipped a requirement is not economy). They exist only
   for tasks whose reference is a code change. Elsewhere they are
   `null` and hidden, never zero.

11. **Quality differences need the noise threshold.** One judge reading
    of one attempt moves by about ±0.1 between evaluations; a
    difference within `quality.judge_noise` is a tie, and the quality
    comparison is per task (sign test), like reliability. Say whether
    the noise was measured in this instance or assumed
    (`judge_noise_source`); re-evaluating a sample of preserved
    attempts measures it, and `--judge-noise` feeds it back.
12. **Defects the tests missed are named.** A passing attempt scored
    clearly below the best passing attempt of the same task
    (`quality.below_best`) is the most useful thing the run tells a
    team choosing a cheaper model: what slipped through green guards.
    Name each one in a sentence (task, model, the criterion and the
    judge's justification). They are judgements of one judge reading,
    not proven bugs — EXPLAIN.md confirms one from the attempt when it
    matters.

8. **Class claims rest on tasks, not trials.** Five trials of one task
   measure that task. A statement about "bugfixes" needs bugfix
   *tasks*. `classes[].claim` is `class` only from 5 tasks up;
   below that it is a `hypothesis`, and you say so in those words.
   Model A "beats" model B only when the paired comparison on their
   shared tasks is `resolved` (exact sign test, p < 0.05). Otherwise
   the difference is unresolved, and you name the gap the current
   task count *can* resolve (`resolvable_gap_pp`) and how many tasks a
   smaller gap needs (`power.tasks_needed`). More tasks, which are
   cheap to mine (bench-create-task), is usually the honest next step.
9. **Excluded attempts are visible.** Infrastructure failures and
   resource kills do not enter `n`. When a model has a high exclusion
   rate (a caveat in the JSON), its pass rate may be flattering it, and
   that goes into the narrative.
10. **Anchors are not decisions.** Tasks in class `anchor` (mined from
    public repos, MINING.md) check the setup against published numbers.
    `summarize.mjs` keeps them out of `paired` and `power`
    and reports them in a separate `anchors` block (`classes` still
    lists the anchor class). Report them apart; never route work on
    them.

13. **A failure has a category, and the category is the lesson.**
    `failures` sorts every non-passing, non-excluded attempt by its own
    gate: `substance` (the judge alone is below the threshold),
    `requirement` (a weighted guard is red while the judge passed:
    good work that missed a stated requirement), `both`, `other`.
    Excluded attempts (`infra`, `quota`, `stopped`) are counted apart.
    The reason is the guard's own `[bench] FAIL <check>: …` line, or
    the lowest judge criterion. Never report a bare "FAIL 0.78". Say
    which category it was, next to the judge's score.
15. **Prose adds words, never facts.** The executive page's numbers,
    names and comparisons are computed; the editorial file
    (EDITORIAL.md) adds only prose, and you write it from the computed
    JSON: a number in it is a `{placeholder}` or a figure read from the
    JSON, a failure is the record's own reason in plain words, a
    provisional pick reads as provisional and a tie as a tie. The page
    names products and models, not bench codes: no profile ids, task
    slugs, trial numbers, p-values, era stamps or raw guard lines. If
    the prettified name or the backlog title is wrong, fix it in the
    editorial file, not by putting the code back.

14. **A checklist is an observation, not a score.** When a rubric
    declares `checklist`, `tasks[].checklist` holds the items ×
    attempts matrix, per-model hit rates and `consistent_misses` (an
    item a model misses in every trial). Name a consistent miss in a
    sentence. An item every model misses (`universal_misses`) points
    at the task or the rubric before the models.

## Tools

From the instance root, with this skill's directory as `<skill>`:

```bash
node <skill>/summarize.mjs --root . --out summary.json    # data
node <skill>/summarize.mjs --root . --exec decision.html \
  --editorial editorial.json [--lang en|pl]               # executive page (default deliverable)
node <skill>/summarize.mjs --root . --html summary.html   # detailed page (diagnosis)
node <skill>/summarize.mjs --root . --task <slug>         # one task

# detailed page header — editorial, asked for, never invented silently
node <skill>/summarize.mjs --root . --html summary.html \
  --eyebrow "<kicker>" --title "<title>" --lede "<one or two sentences>"
```

`--exec <file>` writes the executive page; `--editorial <file.json>`
supplies its prose (EDITORIAL.md: every field optional, unknown keys
warned about); `--lang en|pl` picks the language of its fixed strings
(default `en`; the editorial prose is whatever you write). The flags
combine with `--out` and `--html` in one run, so all outputs come from
one computation.

`--question "<text>"` sets the question the verdict answers (default:
the backlog's `Decision` of the tasks in scope; several different
decisions are listed as `verdict.question.variants`).
`--environment-verified` marks image differences without a recorded
toolchain as confirmed cosmetic (see `health` above).

`--judge-noise <x>` sets the threshold below which two quality scores
are a tie (default 0.1, assumed; pass the value this instance
measured).

`--title`, `--lede` and `--eyebrow` set the masthead. Omit one and the
page falls back to the template's neutral default; pass `""` to drop
that element entirely.

It reads only git-tracked trees — `results/**/result.json` for score,
cost, duration and stamps, `results/**/judge.json` for per-criterion
judge scores, `attempts/**/checks.json` for per-guard results,
`attempts/**/patch.diff` for review burden and diff size, the task's
`task.yaml` plus its rubric for what the task is graded on, and the
reference commit (Reference in `tasks/backlog.md`, else the build
report) from the local clone `.repos/<repo>` for the size of the
human change (absent clone → `tasks[].reference.reason`, size
columns empty) — so it works on a fresh
clone, without `workspace/`. It writes nothing
except the files you name.

**There are two views, both rendered from the same computed JSON in
the same run, so their numbers cannot disagree:**

- **Executive** (`--exec`, `executive.mjs` in this skill's directory):
  the preferred view and the default deliverable, for the person who
  decides. A kicker, the finding as a headline, a short lede, the
  computed provisional/confirmed line, four key figures per model
  (accepted results; checklist items covered, only when a rubric
  declares a checklist; quality of accepted work /100; cost per
  accepted result, API-equivalent, "unknown" when a run recorded no
  cost), task cards with a bar per model, why results were rejected
  in plain words, how certain this is, a recommendation and a one-line
  method footer. Model names come from the attempts' recorded identity
  (`identity.underlying`, CLI and access from `identity.model` and
  `auth`), task titles from the backlog's `Title` and the first
  sentence of `Description`, failure wording from the failure category
  and the guard's check name. Generic over task kinds: a section that
  needs data appears only when the data exists (the checklist figure
  and per-task coverage with a checklist, change size with a code
  reference). One model alone renders a "measured, nothing to compare"
  page. The executive page exists only here, because only this skill
  computes the verdict it presents.
- **Detailed** (`--html`): the leaderboard template
  (`.bench-kit/runner/assets/leaderboard/`: `template.html` +
  `style.css` + `app.js`), for engineers and diagnosis: profile ids,
  per-task tables, gates and criteria, checklist heatmaps, eras,
  health. This skill does not ship its own copy — it feeds the shared
  template, so `--html` here and `bench leaderboard` produce the same
  page, with the same labels, the same tooltips and the same verdict
  banner. Changing it means editing those three shared files, and it
  changes both surfaces at once — which is the point.

Both outputs are single self-contained files (no bundler, assets
inlined, values escaped); the executive page's only external resource
is the Libre Franklin web font, with a system-font fallback.

Each task section carries a **"Jak oceniane jest to zadanie"** card:
the gates (guards with weight > 0 — every one must pass) and the judge's
rubric criteria with their weights, one row per model — how many trials
passed each gate, the median score on each criterion — and under the
table one plain sentence per gate and criterion (the first sentence of
the rubric's criterion text; the full text is in the header tooltip).
Only this skill supplies that data (`evaluation` on the era, `breakdown`
on each row); `bench leaderboard` does not, so the card is absent there.
The same breakdown lands in the JSON as `tasks[].evaluation` and
`tasks[].models[].breakdown` — use it to answer "where does this model
lose points" instead of opening judge.json by hand.

`--html` needs `--root` to point at an instance, because that is where
the shared template lives.

## Procedure

### 1. Establish what exists

`bench status` first: which cells are preserved, which are evaluated,
which are still running, which are empty. A summary written over a
half-evaluated matrix reads as a verdict on models when it is a verdict
on how far the run got. Say plainly what is missing.

### 2. Compute

Run `summarize.mjs` and read the JSON. Start from `verdict`:

- `question` — `{text, source: backlog|flag|null, tasks, variants}`;
- `answer` — `{pick, provisional, decided_by, still_in, dropped}` (the
  reliability → quality → price decision);
- `comparisons[]` — pick vs each rival: reliability (wins/ties/losses
  over tasks, mean pp, sign-test p), quality of passes (within judge
  noise or not), cost per acceptable result;
- `confidence` — `{level: resolved|provisional|none, tasks, trials,
  reasons[]}`;
- `overturn` — `gap` (the observed reliability gap, the shared tasks
  that would resolve it and how many more are needed), `closest_flip`
  (the single attempt whose gate outcome is nearest to changing a
  task's win/tie/loss for the pair: its judge margin to the threshold,
  whether that is within judge noise, or a red requirement), `gated_by`
  (the health items that hold the verdict);
- `failures` (per-model counts by category per rule 13, the reason per
  attempt) and `narrative`.

**Per task × model** — keep separate rows for different profile IDs,
even when the concrete model is identical. Use the result's saved
`identity.model` and `identity.auth` to identify CLI, provider and route.
Older API results use their original model ID. Never relabel a historical
row using the current config. Subscription charges remain unknown without billing evidence.

Read passes from the gate, the Wilson interval, `pass_hat_k`, median total,
diff size, exclusions and other-era counts. Apply rule 3. When
`recommendation.resolved` is false, report the tie and how many tasks
would resolve it. `cheapest_in_tie` is context only.

- Compare API-equivalent `cost_usd` per pass after reliability and quality. With
  no passes or any unknown cost, report `expected_cost_per_pass` as
  unavailable. `cost_source: null` overrides a numeric zero placeholder.
- Report `total_spend_usd` as the sum of known comparable costs and
  `total_paid_usd` separately as incremental charges for measured results.
  Preserve explicit nulls. Legacy API results use known cost when
  `paid_usd` is absent. Label estimates. Fixed fees and judge charges are
  separate. The summary excludes interrupted work. For a run's budget,
  read `bench run status --json` on the measurement host.
- `duration_s` measures agent session time. The existing summary field
  `mean_duration_s` contains the median of those times. Exclude queue
  waits and judging. Duration does not change the ranking rule.

**Across tasks:**

- `classes`: class × model, the mean of per-task pass rates with a
  bootstrap interval over tasks, and the claim level;
- `paired`: every model pair on shared tasks, overall and per class,
  with wins/ties/losses, mean difference, sign-test p and `resolved`;
- `power`: what the task set can resolve and what a smaller gap needs;
- `quality`: per model the judge score of passing attempts (mean over
  tasks with an interval), the quality facets (`quality.criteria` is the union, per task in
  `facets_by_task` with `source: rubric|default`, each with how many
  tasks carry it), code size against the reference (median ratio) and
  files outside it (only from tasks with a code reference:
  `code_metrics_tasks`), the checklist hit rate per model
  (`quality.checklist`), cost per acceptable result; `paired`
  quality comparisons with the noise threshold; `below_best` (defects
  the tests missed); `rubric_gaps` (tasks whose rubric declares
  no `facets` and lacks part of the default block, so the criteria
  columns rest on fewer tasks); and
  `decision`, which applies the order reliability → quality → price
  (`pick`, `provisional`, `dropped` with the axis and p);
- `anchors`: the `anchor`-class tasks (rule 10), reported per model on
  their own — excluded from `paired` and `power`, so a
  public-repo task never moves a routing comparison.

Class comes from `tasks/backlog.md`.

### 3. Draft the editorial file

The executive page is the deliverable; its prose is yours to draft,
in a file next to the page (`editorial.json`, schema and rules in
[EDITORIAL.md](EDITORIAL.md)). Draft it from the JSON of step 2 only
(hard rule 15):

- `headline` — the answer of `verdict.answer` as a finding, in the
  reader's words; `lede` — what was asked and what came out, two or
  three sentences;
- `tasks` — a plain title and the question, where the backlog has no
  `Title` or its `Description` does not open with a readable sentence;
- `labels` — the checklist figure named for this kind of work ("Key
  findings found" for research), only when a checklist exists;
- `failure_text` — the requirement or the error in plain words, from
  `failures.list[].reason`, with `{judge}` for the score;
- `certainty` and `recommendation` — only when the computed lines would
  read worse; same substance, never stronger;
- `models` — only when a prettified name is wrong.

Then ask the user about the headline in one AskUserQuestion: your
draft plus one or two alternatives, not a blank prompt. They decide what
the page leads with; everything else on it is computed or follows from
the JSON. If the user does not care, keep your draft.

Three rules for the headline and lede you propose (they apply to the
detailed page's `--title` / `--lede` too):

- **Not the scoring mechanics.** "Reliability first, price second" is
  already spelled out in the "how to read this" section and in the
  column footnotes. A header that repeats it reads like an internal
  memo to the tool's own author.
- **No vocabulary from the data model.** *era*, *stamps*, *rubric*,
  *task hash*, *pass rate*, *judge*, *scoring version*, *trial* are
  field names — they mean something precise inside the kit and nothing
  to a reader outside it. Write what a person would say out loud: not
  "wyniki bieżącej ery" but "co te modele zrobiły z tym zadaniem". If a
  word would need the footnotes to be understood, it belongs in the
  footnotes.
- **A subject, not a procedure.** Name the decision or the body of work
  — the class of task, the shortlist, the period — and let the lede say
  what a reader gets out of the page in one or two sentences.

If the user does not care, take the template's defaults and move on;
this is a question, not a gate.

### 4. Render — executive first, detailed second

Render the executive page with `--exec <page.html> --editorial
editorial.json` (`--lang pl` when the reader works in Polish) and show
it first. Read the page text back before presenting it: no profile id,
slug or raw guard line may be left, and every number in the prose must
match a figure on the page.

Then offer the detailed page (`--html`, with the header flags of
step 3) for diagnosis: it leads with the question and the verdict block
(answer, comparisons, failures, confidence, what would overturn it,
blocking warnings and notes), then the tables, the failures section,
and per task the checklist heatmap when the rubric declares one. It is
the engineers' view; render it when asked, or alongside when the user
is the one who diagnoses.

### 5. Write the narrative

The page carries the numbers; your text carries what the numbers do not
say. Keep it to a few lines and include, when true:

- **the question and the answer first**: `verdict.narrative[0..1]`,
  in the user's words where the Decision line was written for them;
- **the decision**: route this class of work to X at $N per acceptable
  result, and on which axis it was decided (reliability, quality, or
  price among the indistinguishable — then *provisional*). It is a
  *class* decision only when the class view says `class` and the
  paired comparison is `resolved`; otherwise it is a per-task
  observation, and you say so;
- **the quality of the passing work**, always when more than one model
  passes: who builds closer to the repo (quality block), whose diffs
  are economical or bloated against the reference, and the defects the
  tests missed (`below_best`), one sentence each;
- **the anchors**, when any exist: whether the instance's numbers on
  them sit near the published ones. A wild divergence points at the
  setup (harness, judge) before the models;
- **the resolution**: what difference these tasks can tell apart, and
  how many more tasks a closer call would need;
- **what the failures were**, if any model failed — the category per
  rule 13 and the guard's or judge's own reason, e.g. "2 × requirement:
  anchors guard red at judge 0.97" (EXPLAIN.md does the deep version;
  do not duplicate it here);
- **what would overturn it**: `overturn.gap` and `overturn.closest_flip`
  in one sentence each;
- **the confidence**: trial counts, and which comparisons the sample
  cannot support;
- **the gaps**: unmeasured cells with reasons, more than one era,
  guards that discriminated nothing, rubrics without declared facets or
  the quality block (`rubric_gaps`: their next version adds `facets`
  or the block, and a re-evaluation of the preserved attempts — no new
  attempts — fills the comparison);
- **the expiry**: this holds for these model versions and this task
  definition.

### 6. Hand over

The pages, the JSON and the editorial file are artifacts in the
working tree, not results. They are safe to regenerate at any time and
safe to delete — `results/` is the source of truth, and committing the
rendered pages (or keeping the editorial file to re-render after the
next run) is the user's choice. An editorial file written for one run
goes stale with the next: re-check its prose against the new JSON
before re-rendering.

## What this skill is not

- Not a diagnosis. A surprising score goes to [EXPLAIN.md](EXPLAIN.md)
  (one chain, one fault class, evidence from the attempt).
- Not a measurement. Missing cells and thin trial counts go back to
  **bench-evaluate** — and "buy more trials on the cheap models" is
  frequently the right recommendation to end on. When pass rates sit
  at the ceiling, more trials mostly confirm the ceiling; the
  decision then rests on quality and price, and harder tasks
  (bench-create-task) are what restores resolution on reliability.

## Closing message

End with: the decision in one line (with the axis that decided it),
the path to the executive page (and to the editorial file, so the user
can edit the wording and re-render), the offer of the detailed page,
the trial counts it rests on, the gaps
(unmeasured cells, eras, rubrics without the quality block), and one
next step — more trials where they are cheap, a new task class to widen
the conclusion, or nothing, because the decision is made.
