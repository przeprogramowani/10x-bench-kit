<!-- Procedure of the **bench-create-task** skill — loaded from its SKILL.md when needed. -->

# Mining — finding the change

## 0. The clone

Work in `.repos/<name>` (AGENTS.md convention). `git fetch origin`
first. Mining needs history covering the scan window: on a shallow
clone run `git -C .repos/<name> fetch --shallow-since="<N> days ago"
origin` (or `--unshallow`). The scanner warns when the clone's history
ends before `--since`. Pins come from the remote's first-parent
history, so they exist on the remote.

## The scanner — `mine-prs.mjs`

```
node <skills>/bench-create-task/mine-prs.mjs --repo .repos/<name> [--ref origin/HEAD] [--since 90] [--profile quick|compare] [--limit 30] [--json]
node <skills>/bench-create-task/mine-prs.mjs --repo .repos/<name> show <sha> [--json]
node <skills>/bench-create-task/mine-prs.mjs --repo .repos/<name> emit <sha> --out <dir>
```

Local git only, no network. The scan lists first-parent changes that
touched both code and tests, within size limits, without release
commits, reverts, bots and docs- or lockfile-only changes (`--all`
shows the excluded ones with reasons). Per candidate: PR number,
size S/M/L, a class hint, **coupling**, i.e. the names the change
*introduces* that its tests *use*, and **shape**: added test lines that
pin call order or counts, error text or copy the change introduced, DOM
structure, snapshots (§3). Product work ranks above maintenance, low
coupling above high, M/S above L, recent above old. `show` prints one
candidate in full, shape lines with file:line; `emit` extracts it for
the build (BUILD.md step 1).

**Profiles** set the size limits and the ranking. Explicit
`--max-files` / `--max-lines` override them:

| `--profile` | For | Limits (code) | Ranking |
|---|---|---|---|
| `quick` (default) | the first tasks, checking that the setup works | 12 files, 800 lines | M, then S, then L |
| `compare` | telling models apart | 20 files, 1500 lines | M or L changes in 3+ files first, then as `quick` |

`excluded_by_size` in the output counts changes that would qualify but
for their size (`total`) and how many of them fit `compare`
(`fit_compare`). Always tell the user this number: in a repo with large
PRs it can be most of their work.

## 1. The user named a change

Resolve it to one merged commit on `origin/HEAD`'s first-parent line:

| The user said | Look up |
|---|---|
| a PR number | `git -C .repos/<name> log --first-parent origin/HEAD -E --grep '#412([^0-9]\|$)' --format='%H %ad %s' --date=short`, or `gh pr view 412 --json mergeCommit,title,body` |
| a SHA | `git -C .repos/<name> rev-parse <sha>^{commit}`, then check it's on the first-parent line |
| a title or description | `git log --first-parent origin/HEAD -i --grep '<words>'`, then `-S` or file paths |

Run `show <sha>` and present SHA, title, date, PR number, files (code /
tests), size, tests yes/no, coupling and the kind of work. Ask "is this
the one?". Several matches: list up to five. None: say what you
searched and offer §2. A change without tests can't become a task.

## 2. The user named nothing

Pick the profile first. Unless the user already said what the tasks are
for, ask once: **a quick check** (small tasks, cheap, good for a first
run; the default) or **a model comparison** (larger tasks, which cost
more and time out more often). Suggest `compare` when existing results
sit at the ceiling, i.e. every model passes every task.

One subagent on a cheap model (`model: sonnet` in Claude Code, a mini
or Flash model elsewhere) runs `mine-prs.mjs --repo .repos/<name>
--since 90 --profile <profile> --limit 30 --json` and returns **3–5
candidates**, at least one bugfix, one feature and one refactor when
the quarter has them. One row each: SHA, PR, title, kind, size with
code files and lines, coupling count, expected difficulty (below), one
sentence on what the developer was asked to do, one on why it makes a
good task. It also returns `excluded_by_size`. Brief it with the
classes `bench backlog` reports as thin and the existing tasks (don't
propose those again). It prefers:

- uncoupled or lightly coupled tests that assert effects rather than
  call sequences or exact strings (two correct implementations pass
  them alike);
- in `quick`, S/M size; in `compare`, M/L changes in 3+ files;
- one intent per change. L changes are often several intents in one PR:
  read the title, description and file list, and drop a change whose
  request needs an "and also";
- tests that run without external services (databases, APIs) the
  container can't provide.

**Expected difficulty** is a judgement with a reason, not a size label:
`low`, `medium` or `high`. Size alone doesn't make a task hard; a long
mechanical rename is `low`. It goes up when the change

- spans modules that must agree with each other;
- needs existing code or conventions found first, with no file named in
  the request;
- has edge cases the request implies but doesn't list.

It goes down with every name the prompt must give away (coupling). This
is a guess before the first run; the pass rates are the measurement.

Fewer than three usable candidates: widen to `--since 180` and say so.
Show the table, and under it how many changes were left out for size
only. Ask: all, a subset, or something else?

## 3. Coupling and shape

Read each accepted candidate's test diff yourself; the scanner's lists
are a heuristic. One question decides every new assertion: **would a
different correct implementation of the same request pass it?** If
not, the assertion becomes a stated requirement or leaves the guard.

**Names** (`coupled` in `show`):

| The tests assert on | Decision |
|---|---|
| only interfaces that exist at the pin | as-is |
| a few **contract** names the change introduced (a request field, CLI flag, config key, route) | keep; the prompt states each verbatim |
| internal structure the change introduced (module paths, helper names) | drop those tests or cases; if nothing is left, drop the candidate |

**Shape** (`shape` in `show`: added test lines by kind, with
file:line). A name can exist at the pin and the assertion can still
pin the reference's implementation:

| Kind | Typical form | Contract when… | Otherwise (incidental) |
|---|---|---|---|
| `call-order` | `toHaveBeenNthCalledWith`, `expect(x.mock.calls).toEqual([…])`, a recorded builder chain, `assert_has_calls` | the order is observable or required (write A before B so a failure strands B) | assert the effect or the set of calls |
| `call-count` | `toHaveBeenCalledTimes(n)`, `call_count ==` | the count is the behaviour ("one request", "no query for an empty list") | `toHaveBeenCalled()`, or drop |
| `exact-error` | `toThrow('<literal>')`, `pytest.raises(match=)`, `.message).toBe(` | the text reaches a caller or user (API error code, CLI message) | the error type or a stable fragment |
| `exact-copy` | `getByText('…')`, `toHaveTextContent('…')`, `ByRole(…, { name: '…' })` | the copy or accessible name is part of the request | role or test id, or a fragment |
| `dom-structure` | `querySelector`, `.closest`, `.children`, `toHaveClass`, `innerHTML` | the structure is required (a button outside the link) | role queries and visible behaviour |
| `snapshot` | `toMatchSnapshot`, `.snap` files | almost never | drop the case: a snapshot is the reference's output |

A contract shape costs a prompt sentence, like a coupled name. A
candidate whose core cases pin many incidental shapes is a poor task.
Record the decisions in **Coupled names** and **Hidden tests**; the
full audit, edge cases included, runs at build time (BUILD.md step 5).

## 4. Write the orders

One entry per candidate, per BACKLOG_TEMPLATE.md.

- **From history:** Source, Pin, Reference, Hidden tests, Coupled
  names.
- **Proposed by you:** Guidance level (a symptom-only issue reads as
  product-level, a PR naming the module as directional), Time limit
  (scale it with the size; an L task needs more than an S one),
  Evaluation axis (what reviewers asked for or pushed back on),
  Description (intent only).
- **Confirmed by the user, once per batch:** Class (from the class
  hint) and Decision. Use the selected IDs from `defaults.models`,
  including profile names. When comparable prices are known, the default
  decision asks whether the cheapest model can replace the strongest on
  this class. Never infer price from a simulated subscription payment.
  Keep profile and billing details out of the task prompt and guards.

Show the batch as one table and write it after the user accepts.

## Public repositories

Mining works on public repos too, but models may have seen the change
and trial containers have network access. Such tasks are **anchors**
(`Class: anchor`): they check the harness against published numbers
and never settle a routing decision.
