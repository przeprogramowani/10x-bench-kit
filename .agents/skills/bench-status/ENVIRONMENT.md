# Environment: the toolchain the base repo needs

Trials and evaluation run in containers built from the kit's base image
(`node:26-bookworm-slim` + git + the trial and evaluation scripts; no
agent CLI — each CLI is its own image, copied into the attempt image
only, so guards never see it). A JS/TS repo needs
nothing more. A repo in Go, Python, Java, Rust… needs its toolchain
**in the image**, never on this machine: host installs drift between
machines and between pins, and results stop being comparable.

The place for it is the instance's optional `environment/Dockerfile`
(company zone, committed by the user). The runner builds it on top of
the kit's image and starts every task image from the result. Without
the folder the instance behaves exactly as before.

## When

Step 2 of bench-status, for each base repo, from its clone in
`.repos/<name>/`. You need an environment when the repo's build or tests
need anything besides Node and git: `go.mod`, `pyproject.toml` /
`requirements*.txt` / `uv.lock`, `pom.xml` / `build.gradle*`,
`Cargo.toml`, `Gemfile`, a `Makefile` calling such tools, e2e tests
needing a browser. A JS/TS-only repo: skip this file.

## Versions: from the repo, not from memory

In this order, first hit wins:

1. The repo's CI (`.github/workflows/*.yml`): `actions/setup-go`
   `go-version`, `actions/setup-python` `python-version`,
   `actions/setup-java`, a `container:` / `image:` the job runs in.
   CI is what the merged changes were proven on.
2. Version files: `go.mod` (`go` / `toolchain` line),
   `.python-version`, `.tool-versions`, `rust-toolchain.toml`,
   `.java-version`.
3. Ask the user. Do not guess a major version.

## The Dockerfile

It must start from the kit's image, which the runner passes in:

```dockerfile
# Instance environment: toolchains of <repo> (versions from its CI).
ARG BENCH_BASE
FROM ${BENCH_BASE}

# Go — copy the official distribution, no apt.
COPY --from=golang:1.23-bookworm /usr/local/go /usr/local/go
ENV PATH=/usr/local/go/bin:/root/go/bin:$PATH

# Python — uv brings the interpreter in the exact version.
COPY --from=ghcr.io/astral-sh/uv:0.5 /uv /uvx /usr/local/bin/
RUN uv python install 3.12 && ln -s "$(uv python find 3.12)" /usr/local/bin/python3
```

- Keep only what the repo needs; one Dockerfile serves all base repos
  of the instance.
- Do not install agent CLIs here. The runner adds the selected CLI
  from `/opt/bench/cli/<name>` to the attempt image and starts it on
  the base image's Node by absolute path, so a project Node put first
  in `PATH` does not affect the agent.
- Prefer `COPY --from=<official image>` over `apt-get`: pinned, small,
  fast. The kit's image is Debian bookworm (glibc), so bookworm builds
  fit; Alpine (musl) ones do not.
- Toolchain only. Dependencies depend on the pin, so they belong in the
  task's `prepare` (`go mod download`, `uv sync --frozen`), not here.
- Pin versions (image tags, interpreter versions). `latest` changes the
  environment under existing results without anyone noticing.

## Services the tests need

A container has no sidecars. When the repo's tests need a service
(typically a database: a `TestMain` that creates a database, a
`docker-compose` service the README tells developers to start), install
it in the environment, initialised to match the repo's own compose file
(user, password, database name, port), and ship a small idempotent start
script on PATH, e.g. `bench-postgres-start`, that starts it and waits
until it is ready. Nothing runs when a container starts: the hidden
guard calls the script before its tests, and the task prompt says in one
neutral sentence that the agent can call it too. Find what the tests
expect in the repo's compose file and test helpers, not from memory.

## Workspace setup is not the environment

Steps the repo's own build runs inside the checkout (a generated
`go.work`, codegen, `make setup-*` targets) depend on the pin, so they
belong in the task's `prepare`, not here. Symptom of a missing one:
the toolchain is there, but the build fails on names that exist in the
repo (`undefined: …`).

## Memory

A large repo compiles and tests in GBs. The engine's memory is shared
with every other container on the machine, so check what is already
running (`docker stats --no-stream`) before blaming the task: an
OOM-killed compiler or test binary shows up as `signal: killed`. Guards
run only the tests they need (`go test -run '^(…)$'`, one Jest file),
never a whole package with memory-heavy cases.

## Proof

Start the build in the background, as in step 1:

```
nohup node --experimental-strip-types .bench-kit/runner/src/index.ts doctor --warm --offline > .bench-warm.log 2>&1 &
```

`obraz bazowy OK bench-env:…` in `.bench-warm.log` means the
environment built. That the toolchain is *enough* is proven later, on
the first real task: `bench validate --assert` runs the repo's guards
on the pin inside this image, and they must be green.

## Changing it later

The image tag carries a hash of `environment/`, so a change builds a new
image instead of silently replacing the old one. Like a harness version
bump, it does not close an era. Attempts made before it ran on the
previous image, though. When results exist, say so in the commit
message (`bench changes` groups the folder as "środowisko prób").
