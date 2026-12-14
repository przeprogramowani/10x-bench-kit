# Plan: subscription CLIs, launch checkpoint and per-CLI images

**Status** — In progress, as of 2026-12-13. Steps 1, 3 and 4 are implemented on branch `feat/antigravity-subscription` (all committed). Step 2 and the auth-failure handling during a run are open. Replaces `DOCKER_IMAGE_PLAN.md`, which covered only the images.

## What we are shipping

1. **Auth** — Claude Code, Codex and Google Antigravity (`agy`) run attempts and the judge on a subscription login, inside containers.
2. **Workflow** — `bench run` is one checkpoint: READY or NOT READY, then the user's confirmation. No dry run, no cost forecast.
3. **Images** — a shared base plus one image per agent CLI, so one CLI's install or version bump never affects another.

All three go out as one release (0.46.0). Antigravity has no users yet, so fixing where its binary lives before release costs nobody a re-login.

## Where we are

Goals 1, 2 and 3 are implemented on the branch:

- **Step 1** — committed, including both cleanups (the run fixture without `projection`, and one Antigravity pin file `antigravity.pin.json` with version, build and both checksums).
- **Step 3** — committed, except the part that depends on step 2. `bench run --json` reports the checkpoint as one object and exits 10 for "ready, awaiting confirmation"; every blocker (keys, logins, engine, funds, task proofs) is reported in one pass; planning is a library function and `--plan-out` is gone; the release script requires a green paid end-to-end run on the commit being tagged, while pull requests stay offline.
- **Step 4** — committed. Checked offline: the six subscription checks on the CLI-free base image, real Claude Code and Codex against the mock provider from their own images, and a mocked `bench run` with two CLIs on one task (same start commit, guards on the CLI-free task image, attempt image = task image plus one CLI layer). `bench-base:<hash>` holds OS, Node, Git and the trial and evaluation scripts, no CLI. Each CLI is `bench-cli-<name>:<version>-<hash>`, installed into `/opt/bench/cli/<name>` with `shim/<bin>` on `PATH`. Task images have no CLI and guards run on them; attempts run on `bench-attempt-<task>-<cli>` (task image plus one `COPY --from`). Only the CLIs a run needs are built. Login and the subscription judge run on the CLI image. The Antigravity archive is downloaded and checksum-verified on the host and copied into its CLI image, so the login volume holds credentials only. `attempt.json` gains `harness.image_id`, and the confirmation code covers the CLI pins of the selected models and judge. Docs are updated for the new layout.

The spike for step 4 confirmed the one assumption the layout depends on: every CLI runs from its own prefix after being copied into another image. OpenCode and Claude Code are native binaries; Codex is a Node launcher, hence the shim that starts it on the base image's Node by absolute path.

The open DNS question is answered. On the development machine the Colima VM's built-in resolver (192.168.5.3) timed out for every hostname while a public resolver worked, so it was never specific to Google's host. It is a machine issue, not a kit issue; the kit no longer downloads anything inside a container for Antigravity anyway.

Checked without any account, on the real pinned binaries in their own images (2026-12-13):

- **Every flag the runner passes exists**: `agy` (`--model`, `--dangerously-skip-permissions`, `--disable-slash-commands`, `--input-format`, `--output-format`, `--settings`, `-p`), `claude` (`-p`, `--model`, `--tools`, `--no-session-persistence`, `--permission-mode`, `--output-format`, `--verbose`), `codex exec` (`--json`, `--disable`, `--ephemeral`, `--sandbox`, `--skip-git-repo-check`, `--dangerously-bypass-approvals-and-sandbox`, `-m`, `-C`).
- **`agy` output has the fields the metrics adapter reads**: a final `{"event":"result","result":{"status":…,"usage":{"input_tokens","output_tokens","thinking_tokens","cache_read_tokens",…}}}` line. Seen on an error result only; a successful result was not observed.
- **What a missing login looks like**: Claude Code ends with a result `is_error` "Not logged in · Please run /login" (exit 1); Codex ends with `turn.failed` "401 Unauthorized: Missing bearer or basic authentication" (exit 1); `agy` waits for an authorization code until the time limit, then writes a result with `"error":"authentication failed or timed out"`.
- **Auth failure during a run is handled** (the open part of step 3): an attempt whose CLI reports a rejected login is an environment failure, not a model result. It is not retried, it trips the breaker, and the reason names the fix (`bench login <cli>`, then `bench run resume <id>`; for an API key: check the key). The patterns come from the outputs above; the message of a token that expires mid-run was not observed and is matched by common wording only.

Still open, and only checkable with a real subscription account:

- that each CLI completes its login inside a container (`bench login <cli>`) and that an attempt and a judge call then succeed;
- that the judge flags (`claude --tools ""`, `codex --disable shell_tool`) really leave the judge without tools;
- what an expired token and an exhausted quota look like for Codex and Claude Code. Antigravity's quota is detected since 0.46.2 (`lib/antigravity-quota.ts`, from agy 1.5.30's own `result` error and `AGY_ERROR` stderr line, observed in a real run); Codex and Claude Code still write no `quota` record.

This check does not need the maintainer's accounts in particular. Any one person with each subscription runs it once, on their own machine; the login stays in a Docker volume there and nothing from it enters the repo. Until someone has, subscription support should be labelled experimental in the release notes.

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

While running checks 2 and 3, record what each CLI prints for a rejected login and for an exhausted quota, so the runner can tell the two apart. The queue in `lib/quota.ts` accepts all three accounts; only Antigravity has an adapter that writes the `quota` record (0.46.2).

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
- **Guards run on `bench-task`.** Saved guard output (`checks.json`) is stamped with the image ID and is reused only while that ID is unchanged. Before the split a CLI bump changed the shared image, so guards had to run again on the next verdict fold. After the split it does not. This stamp is not part of the evaluation era: `bench status` never showed results as stale because of an image.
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

One open question for the spike: Docker could not resolve Google's download host during the Codex session, while the host machine could, and npm installs inside Docker worked. Find the cause before relying on any in-container download. *Answered: the Colima VM's built-in resolver on the dev machine; see "Where we are".*

**Acceptance:**

- A clean Codex-only run builds no other CLI image, and an unreachable Google host blocks only Antigravity runs.
- One task with four agents installs dependencies once, and all four start from the same commit and workspace.
- Bumping one CLI pin rebuilds that CLI and its attempt images only, and leaves guard results fresh.
- Guards see no CLI and no login. Attempts see no hidden tests or rubrics.
- No credential appears in any image layer or saved attempt.
- The six offline checks and the step 2 real-provider checks pass again on the new images.

## Step 5 — Release

- Version 0.46.0, through `.github/scripts/release.mjs`. Skills, `AGENTS.md` and `README.md` are updated for the checkpoint and for the image layout.
- The scoring gate and the era stamps do not change. Changelog notes for existing instances:
  - `--dry-run` is removed;
  - `judge.mode: subscription` is a new evaluation path, so switching to it starts a new era;
  - existing results stay fresh: an image change is not part of the evaluation era. Checked on 2026-12-13 with this branch's runner on a real instance (27 results, kit 0.42.0): `bench status` reported every evaluated attempt as fresh. The only effect is that guards run again, once, the next time a verdict is folded into an attempt whose task image was rebuilt;
  - anyone who already ran `bench login antigravity` does not need to log in again: credentials are untouched, and an old `bin/agy-*` file in the volume is simply unused.
- Rollback is a revert of the release commit. Saved attempts, results and login volumes are not touched by any step here.

## Not in this plan

- Cost forecasting in any form.
- Antigravity with an API key, or OpenCode with a subscription.
- Verifying that a subscription run incurred no overage. The CLIs do not report it, so charges stay recorded as unknown.

## What I need from you

- A decision: run the account checks above once before 0.46.0 (three sign-ins, a few tokens of quota each), or release with subscription support labelled experimental and let the first real user confirm it.
