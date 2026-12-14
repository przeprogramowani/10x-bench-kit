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

1. **Keep the run within budget.** The supervisor tracks known trial
   charges during execution, including the live pulse, and stops on
   overrun. In-flight usage may exceed the cap before stopping. Raising
   the cap needs explicit approval. Judge fees and unknown subscription
   charges are separate. Do not predict spend before launch.
   OpenRouter needs a positive account balance and available key limit
   for attempts and judging. Exit 3 means the check failed. Report the
   cause. Never bypass it with `--no-funds-check` on your own.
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

- `bench run` checks the selected jobs and performs `bench validate --assert`
  before confirmation. Use `bench doctor` to investigate setup failures.
  For new PR tasks the runner
  checks the pin (repo guards green, `tests/<task>-pr` red with test
  diagnostics) and the merged SHA (all deterministic guards green).
  Inspect any setup error or unexpected failure before launch. Never
  skip a test just to get green. Check the runtime and package manager
  against CI, then document and audit any necessary guard change.
  A task that fails stays out of the matrix; paste its output in the
  handover. A `-pr` guard that's green on the pin measures nothing; one
  that crashes needs a different install or test command
  (bench-create-task, BUILD.md step 2).

### 2. Check readiness

Use defaults unless the user narrows the scope. Pass profile names
unchanged. A change to the model or auth needs a fresh profile name.

```
bench run [--tasks x,y] [--models a,b] [--trials n] [--parallel n] [--max-cost <usd>] --json
```

`--json` prints one object on stdout: `status` (`ready`, `not_ready`,
`nothing_to_do`, `started`), `attempts`, `tasks`, `models`, `judge`,
`blockers` (each `{kind, message}`) and, when ready, the confirmation
`code`. Exit code 10 means READY and awaiting confirmation; 1 means
NOT READY; 3 means OpenRouter funds are among the blockers (read `blockers[].kind` from `--json` for the full list). One pass reports
every blocker (keys, logins, engine, funds, task proofs), so the user
fixes them in one round.

Show **NOT READY** with the reported blockers, or **READY** with the
tasks, missing attempt count, model IDs, CLIs, auth and judge. Existing
attempts are preserved. For subscriptions say that the run will consume
quota and provider overage settings apply. For Antigravity profiles the
checkpoint (and `bench doctor`) also shows the remaining 5-hour and weekly
quota from `agy usage` (`quota` in `--json`): pass it on, flag a nearly
empty window, but it never blocks; "quota unverified" only means it could
not be read. Use dedicated container logins
(`bench login codex`, `bench login claude-code` or `bench login antigravity`).
Only use trusted tasks because the container can read its login.
Never copy host sessions, switch to a key or silently drop a profile.
A subscription judge uses a concrete native CLI ID and `judge.mode: subscription`.

### 3. Confirm and run

Wait for the user's confirmation of this checkpoint. Then repeat the
same command with `--confirm <code>` (the `code` field). If the selection
or a CLI pin of the selected models or judge changes, the code changes:
show the new checkpoint and obtain confirmation again. Report
the run id and return control to the user. The supervisor builds the images
once (each task image, plus one image per agent CLI the run uses and
one attempt image per task and CLI), runs **one `bench attempt` process per attempt** (a crash, OOM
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
- **Subscription quota (`<account>: limit do <time>` on queued
  attempts):** a confirmed exhausted subscription quota (today:
  Antigravity, from agy's own error result or `AGY_ERROR` line) is not
  a failure. The attempt is archived as `trial-N.quota-<UUID>/` (outside
  evaluation), is not retried on the same limit, does not trip the
  breaker, and is requeued for that account after the reset. Other
  accounts and API attempts keep running. A short reset is a short wait;
  a reset hours or days away holds only that account, and the status row
  shows the time. Tell the user when that account resumes. The run stays
  open until then: offer `bench run cancel` if they'd rather top up later.
  `sprawdź limit i sesję` (unknown reset, or a third interruption of the
  same attempt) needs the user: check the account, then cancel and top up
  after the reset. A bare 429 without agy's quota notice is still a
  provider error.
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
off): guards in a container, then the configured judge on the diff, results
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
