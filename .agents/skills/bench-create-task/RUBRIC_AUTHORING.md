# RUBRIC_AUTHORING — writing the task's rubric (bench-create-task subagent)

The rubric is the task's **main assertion artifact**: the execution
guards only say whether the workspace is still green, the rubric grades
the work — how far the attempt got and how well what landed is built.
You write it here, as text, from the order's Evaluation axis and from
the repo you have open at the pin. There is **no calibration step
before the first run**: the rubric is checked by reading (the checklist
below) and calibrated by the first real attempts. A rubric fix after
them costs a re-evaluation of preserved attempts, never a re-run.

The judge that reads this rubric is the API judge (`bench evaluate`):
it reads the attempt's diff as text and runs nothing. The guards have
already run the code; their result is a fact the judge doesn't need to
re-check. Write for a senior reviewer reading a diff.

## Where it lives, what it is named

`evaluation-pool/judge/<task-name>-rubric.md`, referenced from the
task's `evaluation[]` as `judge/<task-name>-rubric`. One rubric per
task — rubrics are not shared across tasks, so there is no reuse
decision to make; `default-rubric` in the pool is a generic format
example, not a fallback for real tasks. What *is* shared is the
**quality facets**: the criteria bench-analysis compares across tasks.
For a task that changes code they are the **quality block** below
(four fixed names); a rubric for another kind of work declares its own
(`facets`, below).

## Two blocks: the task's axes and the quality block

A rubric grades two different things, and the analysis uses them
differently:

- **The task's axes** — completeness and correctness of *this*
  request, from the order's Evaluation section (below). Names are the
  task's own; they say whether the request was met.
- **The quality block** — how the work is built, on axes that mean
  the same thing in every task, so bench-analysis can compare models
  on quality across tasks and not only on pass/fail. When several
  models pass the same tasks, the decision moves to quality and
  price; that comparison exists only if the axes were planned at
  build time under the same names. A quality axis invented after the
  run is a new rubric version and a paid re-evaluation of every
  preserved attempt.

The quality block — **exact names, all four in every rubric**:

1. **`scope-discipline`** — the diff does what was asked and nothing
   else: no unrelated refactors, renames, reformatting or features;
   behaviour outside the request unchanged.
2. **`convention-fit`** — the change looks like the repo wrote it: it
   reuses the mechanisms, helpers and layering the repo already has
   for this kind of work (name them for the judge), follows the repo's
   idiom for errors, i18n, data access and state, and does not open a
   competing pattern or a second source of truth.
3. **`diff-economy`** — the change is as small as the solution allows
   for a reviewer: no duplicated logic where a helper exists or one
   shared function would do, no dead code, debug leftovers or
   speculative options, no rewriting of working code to land the
   feature. Size is judged against what the request needs, not against
   a line count: a short diff that skips a requirement is a task-axis
   defect, not economy.
4. **`tests-for-change`** — the attempt adds or updates tests that
   would fail without the change and cover the stated edge cases, in
   the repo's test style. For a pure refactor: existing tests updated
   to the new shape, nothing silently deleted.

Rules for the block:

- **Anchors are task-specific, names are not.** Write each quality
  criterion's anchors and rule of thumb for this task (which helper
  the repo already has, which neighbouring code is the precedent,
  which edge cases the tests should hit). Never rename one
  (`scope`, `tests-written`, `scope-conventions` break the comparison)
  and never merge two into one.
- **Weights:** the task's axes carry at least 0.6 together; each
  quality criterion carries 0.05–0.15. The decisive task axis still
  gates on its own (the checklist's arithmetic test, below).
- **A quality axis the task makes nearly vacuous** (a one-line fix
  with no room for a competing pattern) keeps its name and the minimum
  weight 0.05, with an anchor saying what full marks mean here. Do not
  drop it: a missing axis is a hole in the cross-task comparison.
- **Correctness stays out of the quality block.** A bug the guards
  missed (a race, a too-strict validator, a changed error contract)
  belongs to the task's axes; the quality block grades how the work is
  built, so the two signals stay separate in the analysis.

## Declarations for the analysis: `facets` and `checklist`

Two optional frontmatter keys tell bench-analysis what to render. The
analysis knows nothing about task kinds. It renders what a rubric
declares, and a rubric that declares nothing renders exactly as before.

- **`facets`**: a list of criterion names (keys of `weights`) that
  form this rubric's quality facets. bench-analysis averages each facet
  across the tasks that carry it, and below-best reports mark the
  facet criteria. **Without `facets`** the facets are the quality block
  above (the default for code-changing work), and a rubric missing one
  of the four is listed under `rubric_gaps`. A rubric whose work is
  not a code change (research, review, docs, a migration plan…)
  declares facets that mean the same thing across its kind, e.g.
  `findings-correctness`, `evidence-and-reasoning`, `convention-fit`.
  Reuse names across rubrics of one kind: the cross-task comparison
  exists only for names that repeat.
- **`checklist`**: declared items `{ id, label }` (1–60, ids of
  letters, digits, `_ . -`) that the judge reports one by one as
  `hit` / `partial` / `miss`. The runner appends a checklist section to
  the judge prompt and stores the per-item result in `judge.json`
  (`checklist`, plus `checklist_problem` when an item came back
  without a status). **The checklist never enters the score**: the
  criteria and their weights still grade the attempt. Use it when the
  rubric already grades against a list (key findings, acceptance
  points, issues a review must catch); bench-analysis then draws an
  items × attempts heatmap per task, hit rates per model, and the items
  a model misses in every trial. Keep the scoring criteria's anchors
  (e.g. "8 or 9 of K1–K9") as they are: the checklist reports, the
  criterion scores.

Code metrics follow the **backlog**, not the rubric: the order's
`Reference kind` (BACKLOG_TEMPLATE.md) says whether the reference
commit is a code change. Only `code` (the default) makes size against
the reference, test lines and files outside the reference meaningful;
any other kind hides them.

**Opting in on an existing rubric is a rubric change**: `facets` and
`checklist` live in the rubric file, and a checklist changes the judge
prompt. Bump `version`, then re-evaluate the preserved attempts
(`bench evaluate`, no new attempts). Until then the results are the
previous era, and `bench changes` blocks an unbumped edit. Rubrics
without these keys keep working unchanged: same prompt, same scores.

Three examples of different kinds:

```yaml
# Bugfix: acceptance points from the issue and the review, quality block as facets (default)
version: "2"
weights: { fix-correctness: 0.6, scope-discipline: 0.1, convention-fit: 0.1, diff-economy: 0.1, tests-for-change: 0.1 }
checklist:
  - { id: A1, label: "Rounding happens once, at the total, not per line" }
  - { id: A2, label: "Zero-quantity lines keep a zero total" }
  - { id: A3, label: "Regression test for the reported cart" }
```

```yaml
# Research: key findings from the reference document, own facets
version: "2"
weights: { findings-coverage: 0.35, findings-correctness: 0.4, evidence-and-reasoning: 0.1, convention-fit: 0.1, scope-discipline: 0.05 }
facets: [findings-correctness, evidence-and-reasoning, convention-fit, scope-discipline]
checklist:
  - id: K1
    label: "Rank/capability model lives in code (three ranks, presets)"
  - id: K2
    label: "DB constraint forbids a course-scoped author"
```

```yaml
# Code review: issues the review must catch, own facets
version: "1"
weights: { issues-caught: 0.6, false-positives: 0.2, actionability: 0.2 }
facets: [false-positives, actionability]
checklist:
  - { id: R1, label: "Race between cache write and invalidation" }
  - { id: R2, label: "Error contract of /api/orders changed (500 → 200 with error body)" }
  - { id: R3, label: "Migration is not reversible" }
```

## Format contract (checked by `bench validate`)

```markdown
---
version: "1"
weights:
  <criterion-a>: 0.5
  <criterion-b>: 0.3
  <criterion-c>: 0.2
---

# Rubric: <task-name> (v1)

<one paragraph: what this task measures, in the judge's terms — may
name the repo mechanisms the prompt does not (this file never reaches
the agent)>

**Anti-nitpicking clause (applies to every criterion):** implementation
choices the prompt left to the agent — file layout, naming,
decomposition, internal helpers — never lower the score; only
violations of the criteria named below are penalized.

## Criteria

1. **<criterion-a>** (weight 0.5) — <question it answers>. Anchors:
   - 1.0 — …
   - 0.5 — …
   - 0.0 — … (including: no work in this area = 0.0)
…

## Judge response format (required JSON)

```json
{
  "criteria": {
    "<criterion-a>": { "score": 0.0, "justification": "…" },
    …
  }
}
```

Conciseness contract (mandatory): start the response with `{` — no
markdown, no preamble; each `justification` is one sentence ≤ 150
characters, no quotes and no newlines inside; each `score` is a single
decimal in [0, 1] — never an arithmetic expression. A response without
valid JSON = 0 for the judge component.
```

- `weights` sum to 1; the ```json block's `criteria` keys match the
  weights exactly (the runner computes the total — the judge never
  does arithmetic).
- `version: "1"` for a new rubric. A bump is due only when the rubric
  changes **after** results were computed with it (a new era for the
  tasks using it; preserved attempts are re-evaluated, not re-run).
  `bench changes` enforces it: a rubric whose text changed while
  results carry its current version is a blocked group until the
  version moves.
- The anti-nitpicking clause and the conciseness contract appear
  **verbatim** — they are pool contracts, not style.

## Three contracts every rubric honours

1. **Good/bad in behavioural language.** Criteria and anchors describe
   what a good implementation *does* and what a bad one *does* — never
   "file X contains symbol Y". A multi-file task has many correct
   shapes; exact paths/symbols appear only when the prompt itself fixes
   them verbatim. Naming the repo's mechanisms *for the judge* (the
   event the toggles publish, the loader the pages call) is fine and
   useful — that is context, not a required shape.
2. **The anti-nitpicking clause** — verbatim, see above.
3. **Division of labour with the guards.** No criterion whose substance
   is "tests pass / build is green" — the guards measure that, and the
   judge reads their result as fact. The judge's turf is what review
   sees: completeness against the milestones, architecture and
   layering, scope discipline, whether real tests were written for the
   new behaviour.

## Deriving the criteria

- Each axis of the order's Evaluation section becomes a criterion (or a
  named penalty inside one) — in the task's block, or as anchors of the
  matching quality criterion when the axis is about scope, conventions,
  economy or tests. No task criterion without a source in the
  order; no axis left uncovered. The quality block is always present
  and needs no source in the order. Where the order says "at the builder's
  discretion", derive the axis from the task type and say so in the
  report.
- **A decisive axis dominates by weight and by anchors**, not by a
  footnote: if the order says "a solution that fails X screenshots
  perfectly", X carries the largest weight and its 0.0 anchor is
  written so that a competent-looking diff that fails X lands there.
  Safety-flavoured axes ("a single leak is a hard fail") become a
  dominating clause — the criterion is 0.0 on the first occurrence,
  regardless of the rest.
- **Milestones map to partial credit.** If the order defines phases,
  the completion criterion's anchors are the milestone map: which
  milestone reaches 0.5, which 0.8, which 1.0 — and which ordering the
  order insists on ("(1)+(2) without (3) must land clearly above
  (1)+(3) without (2)").
- **Price incompletion once (phased tasks).** A property criterion that
  scores 0.0 whenever a later phase was never reached is a hidden second
  completion criterion: completion then controls its own weight *plus*
  every such axis, and the rubric loses resolution exactly among the
  partial attempts it exists to rank. There is no N/A mechanism (the
  runner multiplies every score by its weight), so design around it:
  anchor property criteria to grade **whatever fragment of the
  behaviour landed** (most properties have precursors in earlier
  phases — how errors are handled wherever they are handled so far,
  how text enters the DOM wherever it does); where a property has no
  precursor before its phase, fold it into that phase's completion
  anchors instead of giving it a standalone criterion whose only
  reachable score for an honest partial attempt is 0.0.
- **Asymmetries in the repo go into the rubric, not into the prompt.**
  When the starting state makes an axis vacuous on one surface (there
  is nothing to react to there), say so in the criterion — otherwise
  the judge punishes the solver for not wiring what cannot be wired.
- **Ask of the heaviest criterion: can this be asserted instead?**
  Before writing anchors for the criterion that carries the most
  weight, read them back as a test. If an anchor describes an
  observable — *dispatch this event, the counter moves; dispatch the
  rollback, it moves back* — then it is a test specification, and
  paying a judge to evaluate it by reading buys variance instead of
  removing it. Hand that part to an execution guard and leave the judge what only a
  judge can score: scope discipline, convention-fit, the quality of the
  reasoning behind edge cases. A criterion is a judge's job when it
  requires taste or repo knowledge; it is an assertion's job when it
  requires only running something. Where the repo's harness genuinely
  cannot express it, say so in the report — that is a real constraint,
  not a default.
- **Every score a judge may return is an anchor.** Judges do not
  interpolate on request; they interpolate when the anchors leave them
  no honest option — a defect that is clearly not 1.0 but that 0.5
  punishes far too hard comes back as 0.8 or 0.9, and the same defect
  then scores differently across attempts of the same model. Either
  enumerate the intermediate values (1.0 / 0.8 / 0.5 / 0.2 / 0.0 with
  an anchor each) or state in the criterion that only the listed values
  are permitted and the judge must snap to the nearest. Silence is the
  one option that guarantees drift.
- **Anchor the misplaced-work case.** Every rubric that prices *where*
  something lands needs an anchor for work that exists, is competently
  built, and sits on a surface the criteria do not price. Otherwise the
  judge invents a value for it mid-run — and a total that rests on an
  invented value is not comparable to one that does not. Decide up
  front whether such an attempt is scored on the fragment that exists,
  discounted, or floored, and write it down.
- **Say what the OTHER criteria do when the work is misplaced.** The
  anchor above is per-criterion, but the defect is rubric-level: scores
  are summed independently, so a diff on a surface nobody is served
  still collects near-full marks on every criterion that does not price
  *location* — the event subscription is real, the ARIA markup is
  correct, the tokens are the repo's. Each reading is defensible in
  isolation and the total is nonsense: properties of a page no learner
  reaches. This is the mirror image of "Price incompletion once" above
  — there a property criterion wrongly scores 0.0, here it wrongly
  scores full. So a rubric that prices *where* carries a **cap clause**
  ahead of its criteria: name the criteria that become vacuous when the
  work is misplaced and cap them (0.2 is a reasonable discount — it
  keeps resolution between a competent misplaced attempt and a careless
  one), and name the ones still scored normally (scope discipline
  usually is: a misplaced diff can still be tidy or sprawling).

## Rules of thumb: junior, senior, lead

Anchors written only as "good / partial / bad" are abstract; the judge
resolves them better when each criterion also carries a short **rule
of thumb** describing how engineers of different experience typically
handle this axis — **not** a complexity ladder ("the senior writes more
abstractions"), but the pragmatic patterns and mistakes practitioners
recognise from real codebases. Three lines per criterion, roughly:

- **What a junior typically does** — the solution that works on the
  happy path and demos well: a second fetch instead of reusing loaded
  data; a bare `x / y` with no thought for `y = 0`; copy hardcoded in
  one language on a bilingual surface; a progress bar with no text
  equivalent; "fixed it" with no test because the manual check passed;
  a refactor of the neighbouring module "while I was there".
- **What a senior typically does** — the solution that survives
  production: reuses the data and the mechanism the page already has;
  treats "no data" as a legitimate state distinct from zero; follows
  the presentation precedent already in the repo; adds the one test
  that would fail without the feature; keeps the diff to the feature;
  leaves the decision trail in the code where a non-obvious choice was
  made (locked lessons excluded from both numerator and denominator —
  consistently, on purpose).
- **What a lead typically does (or refuses to do)** — the judgment
  calls: notices when the task as stated is asymmetric across surfaces
  and does not force a mechanism where nothing needs it; does not
  open a second source of truth to make the demo smoother; declines
  the "obvious" new endpoint when the number is derivable from data
  already on the page; scopes the change so the next person can read
  it in one sitting; when the codebase's convention is imperfect,
  follows it anyway rather than introducing a competing one in a
  feature PR.

The point of the ladder is to give the judge **recognisable
patterns**, so that "partial" is not a coin flip between two
plausible readings. Anchors stay authoritative; the rules of thumb
illustrate them. Keep them specific to *this* task's axes — a generic
"seniors write tests" line adds nothing.

## Read-only failure checklist

Four defects recur regardless of domain (plus the quality-block check) and are found by reading the
rubric once — a minute instead of a wasted measurement:

- [ ] **A criterion with no floor for the degenerate case.** A diff
      that does nothing scores points on "negative" criteria (didn't
      break anything, stayed in scope). Every criterion of that type
      carries an explicit clause: with no work to evaluate — 0.0.
- [ ] **Anchors that count events instead of weighing impact.** "One
      change beyond what was needed → 0.5" is a counting anchor; the
      judge applies it literally and punishes three harmless nits more
      harshly than one risky rewrite. Anchors describe **impact**.
- [ ] **Completion bleed on phased tasks.** For each property
      criterion: can an honest attempt that finished only the early
      phases score on it at all? If not, re-anchor it to grade the
      fragment that exists, or fold it into the completion anchors.
- [ ] **The rubric does not gate on its own primary axis.** Arithmetic,
      not judgment, and it costs thirty seconds: score the decisive
      criterion at **0.0** and every other criterion at **1.0**, apply
      the rubric's own weights, and compare that judge score against
      `defaults.pass_threshold`. Guard weights play no part: pass is a
      gate (every guard green **and** the judge alone at or above the
      threshold), so green guards never carry a judge score over the
      line. If that judge score passes, an attempt that
      fails the thing the task exists to measure can still be graded a
      success — the decisive axis needs more weight, or a cap clause
      (see "Say what the OTHER criteria do when the work is
      misplaced"), or both. A decisive axis is decisive only if losing
      it loses the task.

- [ ] **The quality facets are declared.** Code-changing work:
      `scope-discipline`, `convention-fit`, `diff-economy` and
      `tests-for-change` are all present under exactly these names,
      0.05–0.15 each, with anchors written for this task; the task's
      axes carry at least 0.6. Other work: `facets` lists the criteria
      that mean the same across its kind, under names reused by its
      sibling rubrics. When the rubric grades against a list (findings,
      acceptance points, issues to catch), that list is also declared
      as `checklist`.

Plus the format checks: weights sum to 1 and match the JSON block;
anti-nitpicking clause and conciseness contract verbatim; `version`
present; no criterion requiring execution; no path/symbol the prompt
does not fix.

## In the build report

The rubric path, the criteria/weights table with the source axis of
each criterion (quality-block criteria: "quality block" plus the
order's axis folded into it, if any), the declared `facets` and
`checklist` (or "default facets, no checklist"), and the criterion
you're least sure the judge will resolve.

## After the first run

The first measured attempts are the calibration material. If the
scores disagree with a manual read of two or three `patch.diff`s, fix
the rubric (same rules as above), bump `version` if results were
already computed with it, and re-evaluate the preserved attempts
(`bench evaluate`). Verdicts on similar diffs that look *unstable*
rather than *wrong* call for sharper anchors on that criterion.
