![](./benchkit.png)

# 10x-bench-kit

A template for your company's AI agent benchmark. Create an instance
with [10xCLI](https://github.com/przeprogramowani/10x-cli), then work
through **skills in your AI coding tool**: define representative tasks,
build them, measure models, and decide which model to use for each
class of work.

**The benchmark is local-first.** Attempts and evaluations run on your
machine or a VPS with a container engine. GitHub Actions handles
readiness checks and optional leaderboard publication. Paid execution
stays on the measurement host.

Trials run in one of four agent CLIs ("harnesses"), each at a pinned
version in its own image: **OpenCode**, **Claude Code**,
**OpenAI Codex CLI** and **Google Antigravity** (subscription only). The harness is part of the model id, so the same
model in two CLIs shows up as two contestants:

| Model id in `defaults.models` | Runs in | Key |
|---|---|---|
| `openrouter/anthropic/claude-sonnet-5` | OpenCode (no prefix, as before) | `OPENROUTER_API_KEY` |
| `claude-code:claude-sonnet-5` | Claude Code, Anthropic API | `ANTHROPIC_API_KEY` |
| `claude-code:openrouter/anthropic/claude-sonnet-5` | Claude Code via OpenRouter | `OPENROUTER_API_KEY` |
| `codex:gpt-5.1-codex` | Codex CLI, OpenAI API | `OPENAI_API_KEY` |
| `codex:openrouter/openai/gpt-5.1-codex` | Codex CLI via OpenRouter | `OPENROUTER_API_KEY` |

The benchmark measures quality, cost, and execution time. Where a CLI
does not report a trustworthy cost (Codex, or Claude Code routed through
OpenRouter), the runner prices the trial's tokens. Prices come from the
`pricing` map in `bench.config.yaml` or from OpenRouter's public model
catalog, and the source is recorded with the cost. A model that cannot
be priced is refused before any money is spent. OpenCode computes its
own cost. The runner declares the selected model and its price in the
trial container. Existing direct OpenCode IDs can still use operator
overrides through `OPENCODE_CONFIG_CONTENT`. Named OpenCode profiles
reject this override to keep routing explicit.

### Choose authentication per model

Existing model IDs use API keys. To name a route, add an optional
`model_profiles` map to `bench.config.yaml`. The concrete `model` selects
the CLI and provider. The required `auth` field selects `api_key` or
`subscription`. No subscription tier or account name is needed.

Merge this example into the existing config. Keep the other fields in
`defaults`. The example keeps the default run executable with API keys.

```yaml
model_profiles:
  sonnet-api: { model: "claude-code:claude-sonnet-5", auth: api_key }
  sonnet-sub: { model: "claude-code:claude-sonnet-5", auth: subscription }
  codex-sub: { model: "codex:gpt-5.1-codex", auth: subscription }
  gemini-sub: { model: "antigravity:gemini-4-neon-high", auth: subscription }

defaults:
  models: [sonnet-api, "codex:gpt-5.1-codex"]
```

Both `defaults.models` and `--models` accept a mix of profile names and
direct IDs. Antigravity accepts native Gemini IDs from `agy models` with
`auth: subscription`. Use a different underlying model for judging.

### Run and confirm

Run `bench login codex`, `bench login claude-code` or `bench login antigravity`
for each subscription CLI you use. Choose a subscription login (personal
Google OAuth for Antigravity), then exit the CLI before starting any work.
The runner stores the login in a dedicated engine volume named
`bench-subscription-<cli>`. The volume holds credentials only: the CLI
comes from its own image, and the runner downloads the pinned Antigravity
binary on the host and verifies its checksum before building that image.
Repeat login after expiry.

Use trusted tasks and repositories only. Processes inside the container can
read its dedicated login. The volume is mounted read-only. Each trial and
judge gets a disposable copy, so refreshed credentials do not persist.
No host login is mounted and the runner never falls back to an API key.

To use a subscription judge, replace the existing judge model and mode.

```yaml
judge:
  mode: subscription
  model: "antigravity:gemini-4-neon-high"
```

The same mode accepts native `codex:` and `claude-code:` IDs. The judge
runs in a separate container with the prompt, diff and rubric on stdin.
CLI judges have a five-minute timeout. API-only `max_tokens` does not apply.
Changing the judge or its mode starts a new comparison era.

Run `bench run --models sonnet-sub,codex-sub` to check the selected jobs.
The checkpoint verifies configuration, task evidence, engine, required keys,
login volumes and positive OpenRouter funds when used, including the judge.
It reports **NOT READY** with every blocker found in one pass or **READY**
with the missing attempts and any subscription usage. Check provider
settings for overages.
A volume alone cannot establish that the login is current or quota remains.

Confirm at the terminal to start. In chat, the agent waits for approval
and repeats the command with the displayed `--confirm <code>`. For scripts,
`bench run --json` prints one JSON object (`status`, `code`, `blockers`,
attempts and tasks) and exits with 10 when READY and awaiting
confirmation, 1 when NOT READY, or 3 when OpenRouter funds are among the blockers. Changes to
the selected work invalidate the code. `bench attempt` and `bench evaluate`
are direct execution commands and do not prompt.

Keep API keys in the host environment. Each API trial receives the selected
provider key. Codex prefers `CODEX_API_KEY` over `OPENAI_API_KEY`. For a
custom OpenCode provider such as `acme/model`, use `ACME_API_KEY`.
Choose a name starting with a lowercase letter, followed by lowercase
letters, digits, underscores or hyphens. Each name has its own history.
Reuse it for top-ups. Changing the model or auth requires a new name.
Pricing entries can use either the profile name or the concrete model ID,
with the profile taking precedence.

The supervisor tracks known trial charges during execution. Unconfirmed
subscription charges stay unknown. Judge fees and subscription overages
are outside the limit. In-flight usage can exceed the limit before a stop.
Comparable API-equivalent `cost_usd` drives cost per pass.

If an infrastructure or provider failure pauses the queue, ask the agent
to inspect the cause before resuming.

## Get started

You need [10xCLI](https://github.com/przeprogramowani/10x-cli), an AI coding
tool that supports the installed skills, Docker or Podman, Node.js 26 or newer, and
provider keys or dedicated subscription logins.

From your product repository, create a benchmark instance next to it:

```bash
cd my-product
10x bench-kit init      # creates ../my-product-bench; add --tool claude-code --yes in a non-interactive shell
```

Init registers the product repository as the first base repo and leaves
a full-history working clone in `.repos/` (PR mining reads that history).
It checks your machine on the spot (container engine, memory, API keys:
fix anything it flags *before* opening the agent, which inherits your
shell's environment) and ends by printing the exact first prompt. Open
`../my-product-bench` in the AI coding tool you selected and ask:

> Use bench-status to check this instance, then bench-create-task to create our first tasks.

bench-status confirms machine, keys, base repo, models and judge (a
couple of minutes, no paid calls), warms the base image in the
background and, when everything is green, prints a brief of the
instance: what it tests, on which models, how it judges, budget and
results so far. There is no demo task: bench-create-task proposes 3–5
candidates from your last quarter of merged PRs (or takes the one you
name), and building the first one is the first end-to-end proof that
execution and evaluation work. Publication is optional.

**Init and update are the user-facing CLI operations.** All benchmark
work goes through skills. The agent invokes the internal runner and
checks its output as part of each skill's procedure.

## Three concepts: create task → evaluate → analysis

The whole workflow is three skills, plus **bench-status** as the entry
point ("is this instance ready, and what's next?"). Name one in your
message to the agent; each loads its detailed procedures only when it
needs them.

| Concept | Skill | Example prompts | What you get |
|---|---|---|---|
| **Create task** — what we measure | [bench-create-task](.agents/skills/bench-create-task/SKILL.md) | “Use bench-create-task.” · “Use bench-create-task to turn PR #412 into a task.” · “Use bench-create-task to build the pending backlog.” | Tasks taken from your real work, in a short conversation. Name a PR or commit and the agent finds it and confirms it with you; name nothing and a cheap subagent reviews the last quarter and proposes 3–5 candidates (a bugfix, a feature, a refactor) for you to pick from. A merged change with tests becomes a task, with its tests as the hidden grader. Orders tied to a decision land in `tasks/backlog.md`. Building is static (task files, rubric, `reports/<task>-build.md`, a green `bench validate`); the first run checks both the pin and merged commit before paying for attempts. |
| **Evaluate** — run models and judge them | [bench-evaluate](.agents/skills/bench-evaluate/SKILL.md) | “Use bench-evaluate to compare our configured models within the budget.” · “A new model came out — measure it against what we use.” | Preflight (setup, keys, engine), preserved attempts, PR tasks verified against the pin and merged commit, evaluation with guards plus the configured judge on the diff, recorded spend, pass counts per task × model. |
| **Analysis** — what it means | [bench-analysis](.agents/skills/bench-analysis/SKILL.md) | “Use bench-analysis to show which model and tool we should use for bugfixes.” · “Why did model X fail here?” | An agent-supported analysis in conversation, ending in a one-page HTML verdict. It covers pass rate with uncertainty, cost per acceptable result and review burden; class × model comparisons that count tasks, not trials; whether a difference is actually resolved; and what your task set can resolve and how many tasks a closer call needs. |

**Why mining matters:** comparing two models on the same tasks resolves
small differences only with many tasks. 10 tasks tell apart a ~70-point
gap, 40 tasks a ~26-point one. `bench backlog` shows this per class of
work, and mining is how you get to dozens of real tasks without
authoring each by hand.

**You review and commit the files.** Skills leave task files, reports, and
results in the working tree; they do not commit or push them. Each skill
ends its handover with a **commit plan**: changes grouped by intent (new
task with its grader and report, new evaluations, a rubric bump with its
re-evaluations, backlog). Each group is marked neutral, data, or
era-closing (needs a PR) and comes with ready `git add` / `git commit`
lines. You review what each group does to comparability rather than a
flat list of paths. If you configure leaderboard publication, pushing
committed results triggers its rebuild.

The configured `defaults.max_cost_usd` limits the measurement run.
The runner checks access before launch and tracks spend during execution.
A charge marked `estimate` uses model prices. Check the provider invoice
for the amount billed.
Raising the budget requires your approval.

Skill links point to this template's `.agents/skills/` directory. Init
installs them in the directory appropriate for your selected tool; the
selection is recorded in `.bench-kit/instance.json`.

## What happens before a paid attempt

`bench validate --assert` runs each PR task on the pin and the merged
SHA from the backlog or build report. The pin must pass repository
checks and produce evidence of the expected test failure. The merged
change must pass every deterministic guard. A diagnostic can establish
that a test ran, but only reviewing it against the prompt can establish
that it asks for the right thing. Static validation flags some literal
comparisons for that review.

`bench run` reuses PR evidence in `.bench-tmp/proofs/` at both the
readiness check and confirmation. Direct `bench attempt` uses the same
cache. The task, guards, commits, environment image, context policy and
resource settings must still match, including file permissions and symlink
targets in the task and guards. Run `bench validate --assert` to refresh
the evidence, or add `--reuse-proofs` for the same checks as `bench run`.
A missing SHA blocks PR tasks. For tasks without a PR reference, each
validation still checks the pin.

For Node projects, verification checks numeric Node majors and exact
npm, pnpm or Yarn versions declared in `packageManager`. The project
tools must already work offline. Install shared tools in
`environment/Dockerfile`. When pins use different Node majors,
`.nvmrc` or `.node-version` selects `/opt/bench/node-<major>/bin`
ahead of the normal PATH. For example, an instance with a Node 22 pin
and pnpm 11.20.0 can add the following image layers. Match the actual
versions to the repo and verify their compatibility.

```dockerfile
ARG BENCH_BASE
FROM ${BENCH_BASE}
RUN npm install -g pnpm@11.20.0
COPY --from=node:22.14.0-bookworm-slim /usr/local/bin/node /opt/bench/node-22/bin/node
```

Use the existing task `prepare` for pin-specific dependencies. Keep
setup failures visible by printing `[bench] SETUP_FAILED` and exiting
nonzero. For test frameworks without recognizable failure diagnostics,
emit `[bench] TEST_FAILED` only after identifying a failed test.

The first round of each task completes before repeats start. It uses
the requested trial count. Check `health` in `bench run status --json`
and analysis before acting on rankings. Repeated timeouts or a PR guard
failing in a majority of trials across models warrant investigation.
Timeouts keep their partial patches and normal evaluation. Excluded
attempts can still incur charges. Historical aggregates can change when
a previously scored attempt carries a provider error flag. Standalone
results without attempt metadata cannot be checked for that flag.

## What an instance keeps

| Location | Contents |
|---|---|
| `tasks/` | Backlog and tasks: pinned starting points and prompts. |
| `evaluation-pool/` | Rubrics and execution guards, isolated from the agent solving the task. |
| `bench.config.yaml` | Base repositories, optional model profiles, judge, budgets and run defaults. |
| `attempts/` | Preserved trials: workspace, patch, agent log, and execution metrics. |
| `results/` | Evaluated results and verdicts, versioned by you in git. |
| `reports/` | Task-build evidence for review. |
| `.repos/` | Local base-repository clones, excluded from git. |
| `.bench-kit/` | Internal runner and contracts, maintained by the kit. |

## Attempts, evaluation, and comparability

Execution and evaluation are independent. Each trial runs a model against
a task in an isolated container, with no evaluation materials in its
workspace. The attempt preserves the resulting workspace, patch, logs,
and cost metrics on the measurement host.

Evaluation uses a disposable copy of that workspace in a container.
Repository-native execution guards supply facts; the judge assesses the
diff against the task rubric. Results are written separately to `results/`.

**Preserved attempts can be evaluated again.** A rubric or judge change
uses the existing attempts, avoiding another model execution. Changing
the task itself requires new attempts. Results carry task, rubric, and
judge version information and are comparable only within the same era.
Scoring changes require evidence and a PR that explains their impact on
comparability.

A result keeps its profile name in `model` and its resolved model and auth
in `identity`. Results from before profiles use the original API model ID.
Compare reliability first, then the quality of passing work, then
API-equivalent cost per pass. Session time
excludes queue waits and judging. Unknown cost stays unknown even when a
legacy result stores a zero placeholder with `cost_source: null`.

For artifact details, see the [attempt format](.bench-kit/ATTEMPT_FORMAT.md).

## Update an instance

From the benchmark instance directory:

```bash
10x bench-kit update
```

| Zone | Owner | Update behavior |
|---|---|---|
| `.bench-kit/` | Kit | Replaced atomically. |
| Installed skills and `AGENTS.md` | Shared | Proposed diff for your review. |
| Tasks, evaluation materials, configuration, attempts, and results | You | Left untouched. |

Review the proposed shared-file changes and the [changelog](CHANGELOG.md).
Use **bench-evaluate** when a
scoring change calls for re-evaluation of
preserved attempts.
