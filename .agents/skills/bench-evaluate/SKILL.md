---
name: bench-evaluate
description: >-
  Measures models on the benchmark's tasks on this machine: proves new
  tasks on their pin, starts the matrix (models × tasks × trials) as a
  supervised background run with `bench run` (one process per attempt,
  each attempt evaluated by `bench evaluate` right after it, the budget
  enforced live), reports its progress without blocking, and hands
  over the results with the `bench changes` commit plan. Use when the user says
  "run the benchmark / measure model X / evaluate the models / a new
  model came out / re-evaluate", or after bench-create-task when tasks
  are ready. Instance readiness is bench-status; what the numbers mean
  is bench-analysis.
---

# bench-evaluate — run and evaluate

The second of three skills: create task (bench-create-task) →
**evaluate** (this one) → analysis (bench-analysis).

Everything here is a runner command; you run them yourself, never hand
them to the user. `bench <command>` means `node --experimental-strip-types
.bench-kit/runner/src/index.ts <command>` from the instance root
(one-time: `npm ci --prefix .bench-kit/runner`).

```
preflight → scope + cost → bench run (background; status on demand) → hand over
```

## Hard rules

1. **Keep the run within budget.** `defaults.max_cost_usd` (or
   `--max-cost`) caps incremental trial spend (`paid_usd`). Judge charges
   and fixed subscription fees are separate. Exit 3 means the projection
   exceeds the cap or a paid estimate is missing. For missing prices,
   check the profile and concrete model in `pricing`. For an overrun,
   offer a smaller scope. Raising the cap needs explicit approval.
   The supervisor counts finished and live spend and stops dispatch and
   running attempts on overrun.
   On a first run the projection is an estimate from a fixed token
   prior, deliberately cautious (a small repo can cost many times
   less). When the refusal says so, offer the path it names before
   asking for a bigger budget: the same command with `--trials 1`,
   then again with the target `--trials` — the top-up is then projected
   from the recorded spend of the first attempts.
   For OpenRouter, the runner compares projected spend on that route
   with the smaller of the remaining key limit and account credits.
   A judge on OpenRouter also needs available funds. Insufficient funds
   also return exit 3. Report the cause and let the user adjust the key
   limit or balance. Never bypass it with `--no-funds-check` on your own.
2. **Preserved attempts are sacred.** Never delete anything under
   `attempts/`. Top-up is the default: existing trials count toward
   `--trials`. `--force` needs a stated reason.
3. **Fix the cause, don't buy the failure again.** An attempt flagged
   `infra_failure` / `resource_kill` / `provider_error` gets a look at
   its `agent.log` and `container.log` before any re-run.
4. **No scoring edits mid-run.** Tasks, rubrics, weights and
   `bench.config.yaml` change before or after a run, never between its
   trials. A rubric edit bumps its `version`, then `bench evaluate`
   re-judges the preserved attempts; it never re-runs them.
5. **Zero git.** Results land in `results/`; the user commits them.

## Procedure

### 1. Preflight

- Run `bench doctor` and `bench validate`. Route readiness issues to
  bench-status. A subscription blocker in doctor still permits a
  requested dry run. For projection only, go to step 2 and stop after
  reporting the plan. A projection never replaces proof on the pin.
- **New tasks** (`ready` in `bench backlog`, no attempts yet):
  `bench validate --assert --tasks <new tasks>`. No model calls. For PR tasks the runner
  checks the pin (repo guards green, `tests/<task>-pr` red with test
  diagnostics) and the merged SHA (all deterministic guards green).
  Inspect any setup error or unexpected failure before launch. Never
  skip a test just to get green. Check the runtime and package manager
  against CI, then document and audit any necessary guard change.
  A task that fails stays out of the matrix; paste its output in the
  handover. A `-pr` guard that's green on the pin measures nothing; one
  that crashes needs a different install or test command
  (bench-create-task, BUILD.md step 2).

### 2. Scope and cost

Use `defaults.models` unless the user selects other IDs. Pass names
unchanged to `--models`. Resolve each through `model_profiles` for display
and show the concrete model, CLI and `auth`. Direct IDs use API keys.
Use the same profile ID for top-ups and a fresh name for a change of
model or auth. Keep `judge.model` a separate concrete API ID.

Use all tasks and `defaults.trials` unless narrowed. Read `bench status`
for preserved, running and missing trials. Use the runner's projection
for missing trials. It draws on paid history and token prices. Label
estimates. For example, with the README profiles, a mixed simulation is:

```
bench run --dry-run --models sonnet-api,sonnet-sub,codex-sub
```

A dry run starts no supervisor and spends nothing. With a cap, exit 0
means the projection fits the configured budget. Pending `auth: subscription`
trials assume full coverage in this simulation and block the **entire**
live plan. Report the limitation. Never switch to a key, drop profiles
or copy operator login state to make it run. When the user selects an
API-only subset, project that exact selection before dispatch. Preserve
the preflight and new-task proof above for every live run.

### 3. Run — `bench run`, never block the turn

```
bench run [--tasks x,y] [--models a,b] [--trials n] [--parallel n] [--max-cost <usd>] [--dry-run]
```

It plans the missing attempts (top-up: preserved trials are skipped),
checks the budget (rule 1), starts a detached supervisor and returns a
run id within a second. Report the id, the attempt count and the
projection, then hand the turn back. The supervisor builds the images
once, runs **one `bench attempt` process per attempt** (a crash, OOM
or hang ends that attempt, never the matrix), admits attempts by free
engine memory, and evaluates each preserved attempt right after it.

When the user asks how it's going, read `bench run status --json`
(or the table without `--json`). Per attempt it shows the phase
(`queued` → `starting` → `running` → `eval-queued` → `evaluating` →
`done` / `failed` / `cancelled`), the agent's last activity, live
`~$` cost, why a queued attempt is waiting, and a "BRAK PULSU" warning
when an attempt has been silent for over 2 minutes. `--watch` is for a
human at a terminal; never use it, or `bench status --wait`, to hold
your own turn open.

- **Control:** `bench run pause|resume|cancel [<id>]`. A cancel or a
  budget stop interrupts running attempts with SIGINT. They're
  preserved with `attempt.json.stopped` (the money is spent and the
  artifacts stay), but they're excluded from evaluation and still count
  toward `--trials`. Re-run one only on purpose, with
  `bench attempt --trial-index n --force` and a stated reason.
- **Supervisor died** (`SUPERVISOR NIE ODPOWIADA` in status, e.g. after
  a reboot or a killed shell): `bench run resume <id>`. The new
  supervisor rebuilds the state from disk, adopts attempts that are
  still running, evaluates preserved ones, and requeues the rest.
- **Failed attempt:** its reason is in the status row, the full log
  in `attempts/.runs/<id>/jobs/`. An infra failure isn't retried
  automatically. Look at it first (rule 3).
- **Breaker (`BEZPIECZNIK` in status, run `paused`):** the first
  failure that isn't the model's (infra failure, a kill by signal or
  OOM, a provider error that survived the retry such as a key limit or
  no credits, an attempt process that died without a preserved attempt,
  an evaluation error) stops the run from starting attempts and
  evaluations. The next ones would fail on the same machine and key,
  and each costs money. Attempts already running finish normally. Find
  the cause (rule 3: container limit, engine VM, open files, key limit),
  fix it, re-run the broken attempts with `bench attempt … --force`
  and the reason, then `bench run resume <id>`. Never resume without
  a fix: that buys the same failure again. `--no-breaker` turns it
  off, only on the user's say-so.
- `bench status` stays the source of truth for the matrix as a whole.
  It lists running attempts with their activity and cost, evaluations
  in progress, and active `bench run`s.

### 4. Evaluate

The supervisor waits for each task’s first round before scheduling its
repeats. This uses the planned trials. Read `health` in JSON status.
Investigate repeated timeouts using wall time, session duration and the
last command or subagent event. A timeout alone does not establish a
harness failure. Cross-model guard alerts require reading the specific
failed assertions before changing the pool.

Evaluation is automatic under `bench run` (`--no-evaluate` turns it
off): guards in a container, then the API judge on the diff, results
in `results/<task>/<model>/trial-N/`. An evaluation error stays with
that attempt. Once the cause is fixed, run
`bench evaluate --attempt <dir>` for it. A bare `bench evaluate` is
for re-evaluation: it re-judges every preserved attempt, e.g. after a
rubric bump (rule 4). Pass is a gate: every guard with weight > 0
green **and** the judge ≥ `pass_threshold`.

On a task's first run, read 2–3 `patch.diff`s against their verdicts.
A rubric that ranks them wrong is a rubric fix (rule 4). A guard no
model ever turns green is flagged as a possible task fault, not
reported as a model result. So are failures that cluster on one hidden
case across models in attempts the judge scores high: check the case
against `prompt.md` and the build report's Guard audit, then fix it per
bench-create-task BUILD.md, "After the first run" (a pool fix plus
re-evaluation; a prompt fix needs new attempts).

### 5. Hand over

- `bench status`: per task × model, passes `k/n` and cost.
- Report run spend against budget from `bench run status --json`.
  Distinguish settled `spent_usd` and current `live_usd`. Label estimated
  charges and surface unknowns. Keep API-equivalent `cost_usd`, session
  `duration_s` and judge charges separate.
- Attempts skipped for infra reasons or stopped (cancel / budget), with
  the reason.
- Tasks kept out by the preflight, with the pasted output.
- `bench changes`: paste its commit plan.
- Next step: **bench-analysis** for what the numbers mean.
