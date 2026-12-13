# Plan: subscription CLIs, launch checkpoint and per-CLI images

**Status** — Proposal, 2026-12-13. Replaces `DOCKER_IMAGE_PLAN.md`, which covered only the images.
Branch `feat/antigravity-subscription`, 44 files changed, nothing committed.

## What we are shipping

1. **Auth** — Claude Code, Codex and Google Antigravity (`agy`) run attempts and the judge on a subscription login, inside containers.
2. **Workflow** — `bench run` is one checkpoint: READY or NOT READY, then the user's confirmation. No dry run, no cost forecast.
3. **Images** — a shared base plus one image per agent CLI, so one CLI's install or version bump never affects another.

All three go out as one release (0.46.0). Antigravity has no users yet, so fixing where its binary lives before release costs nobody a re-login.

## Where we are

Goals 1 and 2 are implemented in the working tree. Goal 3 is not started.

Checked today on the working tree: typecheck is clean and all 88 unit tests pass.
Reported by the Codex session and not re-run: six offline container checks (attempt and judge for each CLI) and one mocked end-to-end run.

**Nothing has touched a real provider.** Every subscription test uses a mock binary that accepts any command line containing the model name. That means these are still unproven:

- that each CLI can complete its login inside a container;
- that the `agy` flags in `trial.sh` and `judge.sh` exist in the pinned 1.5.30 binary;
- that `agy` output has the `result` and `usage` fields the metrics adapter reads;
- that the judge flags (`claude --tools ""`, `codex --disable shell_tool`) really leave the judge without tools;
- how each provider signals an exhausted quota.

## The order, and why

The old plan left real-provider testing to the end, as an optional smoke test. This plan puts it second, because its findings can change the design of the login volumes, and the image work builds on those.

1. Commit what exists.
2. Prove auth against real providers.
3. Fix what that finds, and tighten the checkpoint.
4. Split the images.
5. Release.

## Step 1 — Commit the current work

Commit the working tree on the feature branch, unpushed. It passes its tests, and 44 uncommitted files is the largest risk in the project right now.

Two small cleanups go in the same commit:

- `units.test.mjs:458` still builds a run fixture with the removed `projection` field.
- The Antigravity version is written in two places (`antigravity.version` and a constant in `lib/antigravity.ts`), and the download URL has a hardcoded build number. Move version, build number and both checksums into one pin file.

## Step 2 — Prove auth with real providers

No task, no `bench run` and no judge rubric: a one-sentence prompt per CLI, sent through the same command lines the runner uses. This costs a few tokens of quota on each account and needs you at the keyboard for the three logins.

For each of Claude Code, Codex and Antigravity:

1. `bench login <cli>` — does sign-in complete in a container with no browser?
2. Judge command line: pipe "Reply with the word OK" into `judge.sh <cli> <model>` in a container with the login mounted. An answer proves the login works without a terminal and that the judge flags exist.
3. Attempt command line: run the CLI with the flags from `trial.sh` and the prompt "Create hello.txt containing the word hi" in an empty git directory. The file proves the agent can edit; the output shows whether the usage fields match what the metrics adapter reads.

**Expired logins are handled by asking the user to sign in again.** A trial mounts the login volume read-only and copies the credentials, so a refreshed token is not saved and a stored login can stop working. We do not build a token write-back. Instead:

- Before a run, the checkpoint reports NOT READY with `Run bench login <cli>` when the login is missing or incomplete (already implemented).
- During a run (to build in step 3; the runner does not recognise a rejected login today), an authentication failure counts as an environment failure: the breaker pauses the run, the status names the CLI and says `bench login <cli>`, then `bench run resume <id>`. No attempt is lost and no failed attempt is scored against the model.

While running checks 2 and 3, record what each CLI prints for a rejected login and for an exhausted quota, so the runner can tell the two apart. Quota handling in `lib/quota.ts` exists for Codex and Claude Code; Antigravity's signal is a guess.

**Exit:** a short findings note per CLI, including the exact auth-failure and quota messages.

## Step 3 — Fix findings and tighten the checkpoint

Apply whatever step 2 found, including the re-login message for a rejected login during a run. Independently of that, four changes to the checkpoint:

- **Machine-readable result.** Without a terminal, `bench run` prints "Awaiting user confirmation" and exits 0, the same code as a started run or "nothing to do". CI reads the confirmation code with `sed` from that sentence. Add a dedicated exit code for "ready, awaiting confirmation" and a `--json` output carrying the code and the blockers.
- **All blockers at once.** Key and login blockers are collected, but funds, a missing login volume and a failed `validate --assert` each stop at the first failure. Report every blocker in one pass, so the user fixes them in one round.
- **Planning as a function.** `bench run` still starts `bench attempt --plan-out` as a subprocess to list missing attempts. With forecasting gone the plan is only a list, so move it to a library function and drop the flag.
- **CI coverage.** The paid end-to-end test now runs only when someone starts it by hand, so `master` has lost its only real-provider signal. Recommendation: keep pull requests offline, and make the release script require a green paid run on the commit being tagged.

What stays as it is: the confirmation code that changes when the matrix, config or task changes; the OpenRouter funds check; the one-line subscription notice; the runtime budget and the breaker. Task proofs are cached, so the second pass with `--confirm` is cheap.

## Step 4 — Split the images

```text
bench-base             OS, Node, Git, trial and evaluation scripts
  |
  +-- bench-cli-opencode
  +-- bench-cli-claude-code
  +-- bench-cli-codex
  +-- bench-cli-antigravity
  |
  +-- bench-env        optional company toolchain (existing ARG BENCH_BASE contract)
        |
        +-- bench-task       pinned repo, overlay, installed dependencies; no CLI
              |
              +-- bench-attempt    bench-task + one CLI directory copied in
```

Design decisions:

- **A CLI is one directory.** Each CLI image installs into `/opt/bench/cli/<name>`. The attempt image is the task image plus one `COPY --from` layer, so dependencies install once per task, not once per task and CLI.
- **CLIs use the base Node by absolute path.** A task can put its own toolchain first in `PATH` (`prepare.ts` does this), and an agent CLI must not start on the project's Node version.
- **Guards run on `bench-task`.** Guard results are stamped with the image ID and go stale when it changes. Today a CLI bump rebuilds the shared image and makes every guard result stale. After the split it will not.
- **Login and judge use the CLI image directly.** The judge gets the prompt on stdin and an empty working directory, with no repository and no attempt workspace.
- **The Antigravity binary moves out of the login volume.** The host downloads the archive and verifies its checksum, as it does now, and the CLI image copies it in. The login volume then holds credentials only, and a version bump no longer breaks the login check.
- **Same image for API key and subscription.** Credentials arrive only at run time.
- **Build only what the run needs.** A Codex-only run builds no other CLI. A run with only guards builds none.

Work, in order:

1. Split `Dockerfile` into base and four CLI targets, with a spike first: confirm that each CLI runs from its own prefix after being copied into a different image. This is the one assumption the layout depends on.
2. `lib/containers.ts`: resolve base, env, task and CLI images separately, each tagged by its own inputs.
3. `lib/prepare.ts`: build the CLI-free task image, then compose attempt images from it.
4. Wire `attempt`, `run`, `evaluate`, `assert`, `validate`, `shell`, `doctor` and `login` to the new resolver (all eight call `ensureBaseImage` or `ensureKitImage` today).
5. Record the CLI version and image ID in each attempt, and include the CLI pins in the confirmation code.

One open question for the spike: Docker could not resolve Google's download host during the Codex session, while the host machine could, and npm installs inside Docker worked. Find the cause before relying on any in-container download.

**Acceptance:**

- A clean Codex-only run builds no other CLI image, and an unreachable Google host blocks only Antigravity runs.
- One task with four agents installs dependencies once, and all four start from the same commit and workspace.
- Bumping one CLI pin rebuilds that CLI and its attempt images only, and leaves guard results fresh.
- Guards see no CLI and no login. Attempts see no hidden tests or rubrics.
- No credential appears in any image layer or saved attempt.
- The six offline checks and the step 2 real-provider checks pass again on the new images.

## Step 5 — Release

- Version 0.46.0, through `.github/scripts/release.mjs`. Skills, `AGENTS.md` and `README.md` are already updated for the checkpoint, and need one more pass for the image layout.
- The scoring gate and the era stamps do not change. Changelog notes for existing instances:
  - `--dry-run` is removed;
  - `judge.mode: subscription` is a new evaluation path, so switching to it starts a new era;
  - the base image ID changes, so existing guard results show as stale once and need a re-evaluation (no new attempts).
- Rollback is a revert of the release commit. Saved attempts, results and login volumes are not touched by any step here.

## Not in this plan

- Cost forecasting in any form.
- Antigravity with an API key, or OpenCode with a subscription.
- Verifying that a subscription run incurred no overage. The CLIs do not report it, so charges stay recorded as unknown.

## What I need from you

- Go-ahead to commit step 1 on the branch.
- A time for the three logins in step 2, and consent to spend a small amount of quota on each account.
- A decision on the CI recommendation in step 3.
