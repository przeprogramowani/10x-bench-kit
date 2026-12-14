# Editorial file — the prose of the executive page

`summarize.mjs --exec <page.html> --editorial <file.json> [--lang en|pl]`
renders the executive page from two inputs:

- **the computed JSON.** Every number, every name and every comparison comes
  from it. You cannot change a figure from the editorial file.
- **this file.** It holds prose only: the headline, the lede, plain task
  titles and questions, plain failure wording, certainty lines, the
  recommendation and the footer.

Every key is optional. Without the file, the page is complete, with neutral
computed wording. The editorial file makes the page read like a decision memo
for this team instead of a generic one.

## Where the prose comes from

You write it from the computed JSON (`--out summary.json`), never from
memory, and never with a claim the JSON does not support.

- **A number in prose** is either a `{placeholder}` (below) or a figure you
  read from the JSON, rounded the way the page rounds it: scores ×100 as
  whole numbers, percentages whole, dollars with two decimals.
- **The headline and lede** say what `verdict.answer` says. A provisional
  pick reads as provisional ("matches", "for now", "as a provisional
  choice"), never as a settled winner. A tie on reliability or quality
  (`reliability.resolved: false`, `quality.within_noise: true`) is a tie,
  not "slightly better" (hard rule 3).
- **Failure wording** paraphrases `failures.list[].reason`: the guard's own
  line or the judge's lowest criterion with its justification. Read the
  justification and say what went wrong in a sentence. Do not add a cause
  the record does not state.
- **Certainty lines** restate `verdict.comparisons`, `verdict.confidence`
  and `verdict.overturn`. Scope limits, such as "this covers research
  only", follow from the classes in `classes[]`.
- **The recommendation** follows `verdict.answer`. Provisional stays
  provisional. When a model is kept for a niche, say what in the data
  supports that (its quality score, a checklist item it alone covers).

Some lines on the page are always computed and cannot be overridden: the
provisional or confirmed line under the lede (with the task and run
counts), the warnings that hold the verdict, the note on excluded anchor
tasks, and the expiry line ("This holds for these model versions and these
tasks"). Together they carry hard rules 1, 5 and 6, whatever the prose says.

## Placeholders

Any editorial string can use these. All of them are computed:

- `{tasks}`: the tasks the verdict rests on.
- `{trials}` and `{runs}`: the runs it rests on.
- `{pick}`: the display name of the pick.
- `{rival}`: the display name of the first rival.
- `{bar}`: the pass threshold ×100.
- `{need}`: the shared tasks the observed gap needs (`overturn.gap.tasks_needed`).
- `{now}`: the shared tasks there are now.
- `{more}`: how many more are needed.

`failure_text` entries also get:

- `{judge}`: the judge's score ×100, or a range across a grouped failure.
- `{check}`: the guard check's name.

An unknown placeholder stays as written, so a typo is visible on the page.

## Fields

```json
{
  "page_title": "Browser-tab title",
  "kicker": "One line above the headline: who, what, when",
  "headline": "The finding as a sentence",
  "lede": "Two or three sentences: what was asked, what came out",
  "models": {
    "<profile id>": "Display name",
    "<profile id>": { "name": "Display name", "access": "Claude Code, team plan" }
  },
  "tasks": {
    "<task slug>": { "title": "Plain name", "ask": "The question, in one sentence" }
  },
  "labels": {
    "<string key>": "Replacement text, same {placeholders}"
  },
  "failure_text": {
    "<task slug>/<check or category>": "Wording for one task's failure",
    "<check name>": "Wording for every failure of this guard check",
    "<category>": "Wording for a category: substance | requirement | both | other"
  },
  "certainty": ["Sentence", "Sentence"],
  "recommendation": ["Paragraph", "Paragraph"],
  "footer": "One line of method and source"
}
```

**`page_title`, `kicker`, `headline`, `lede`, `footer`.** Each replaces the
computed default. An empty string `""` drops the kicker, lede or footer.

The defaults:

- **kicker:** "Model evaluation · <class> · <month>".
- **headline:** "<pick> is the (provisional) pick for this work over <rivals>",
  or a single-model or no-pick variant.
- **lede:** who ran how many tasks, how often.
- **footer:** the method, the judge's display name and the date.

**`models`.** A display-name override per profile id. Without it, the name
comes from the attempt's recorded identity (`identity.underlying`, e.g.
`anthropic/claude-opus-5.5` → "Claude Opus 5.5"). The CLI and access come
from the `identity.model` prefix and `auth` (Claude Code / Codex /
Antigravity / OpenCode / API; subscription or API key). Two profiles of one
model get their access added in brackets. Override only when the prettified
name is wrong or the team uses a different name.

**`tasks`.** A plain title and the question per task slug. Without it, the
title is the backlog's `Title` (BACKLOG_TEMPLATE.md) and the question is the
first sentence of `Description`. Failing both, the title is the humanized
slug. Write the question the way the reader would ask it, without file paths
or code names unless the reader knows them.

**`labels`.** Replaces any fixed string of the page, in the language
rendered. The keys and defaults are the `STRINGS` table in `executive.mjs`.
Common ones:

- `fig.checklist` and `fig.checklist.note`: the checklist figure, e.g.
  "Key findings found" for research, "Expected fixes covered" for a review.
- `bar.checklist`: the per-task coverage, e.g. "{pct} of key findings".
- `tasks.intro`: the line under "Task by task".
- `fig.quality.note` and `fig.cost.note.sub`: the notes under the figures.

The checklist figure appears only when a rubric declares a checklist. A label
for it does nothing otherwise.

**`failure_text`.** Plain wording for a rejected result. The lookup runs from
the most specific key to the least: `<task>/<check or category>`, then the
guard's check name (e.g. `anchors`), then the category (`substance`,
`requirement`, `both`, `other`). The computed default already says it
plainly: "missed a stated requirement (the automatic “anchors” check
failed), although the judge scored the work 90–98". Write an override when
the reader needs to know *what* the requirement was. The page never prints
the raw `[bench] FAIL …` line, file paths or 3-decimal scores. Keep them out
of your wording too.

**`certainty`.** It replaces the computed comparison lines: wins, ties and
losses per rival, quality within noise or not, the tasks a gap needs, and a
class with fewer than 5 tasks as a hypothesis. The always-computed lines
(warnings, anchors, expiry) follow it. Keep the substance of each computed
line you replace: a confidence statement may get plainer, never stronger.

**`recommendation`.** The dark block at the end, one paragraph per entry. The
computed default names the pick, the axis that decided it, and "revisit"
when provisional. With one model, it says to measure an alternative. With no
pick, it says that none was accepted.

Keys starting with `_` are ignored, so you can use them for notes. Any other
unknown key prints a warning, because a misspelt `headlin` would otherwise
drop silently.

## Example

The executive page of a three-task research comparison:

```json
{
  "kicker": "Model evaluation · codebase research · December 2026",
  "headline": "Gemini 4 Neon matches Claude Opus 5.5 on codebase research, at about a fourteenth of the cost",
  "lede": "We asked both models to research our own codebase for three real product changes, three times each, and checked their write-ups against what our engineers found.",
  "tasks": {
    "research-cms-chroma-sync": {
      "title": "Keeping semantic search in sync with the CMS",
      "ask": "Where is lesson content changed, and how could the search index stay up to date?"
    }
  },
  "labels": {
    "fig.checklist": "Key findings found",
    "bar.checklist": "{pct} of key findings"
  },
  "failure_text": {
    "anchors": "did not follow the instruction to cite full file paths, so most references point to files that don't exist. The research itself scored {judge}"
  },
  "certainty": [
    "Three tasks show a direction but don't prove it. A gap this size needs about {need} tasks to confirm, so {more} more."
  ],
  "recommendation": [
    "Use {pick} as the default model for codebase research, as a provisional choice."
  ]
}
```
