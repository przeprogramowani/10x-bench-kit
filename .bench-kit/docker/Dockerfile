# Bazowy obraz pojedynczej próby benchmarku.
#
# W obraz zapieka się (w przygotowaniu runu, nie w próbie):
# - pinowany commit repo bazowego — próby nie zależą od sieci,
# - overlay zadania.
# Materiałów oceny (evaluation-pool) w obrazie NIE ma; asercje montowane są
# dopiero na etapie `bench evaluate`, już bez agenta.
#
# Customizacja pod stack firmy (dodatkowe toolchainy, przeglądarki do e2e)
# odbywa się w instancji — opcjonalnym environment/Dockerfile
# (`ARG BENCH_BASE` + `FROM ${BENCH_BASE}`), który runner buduje na tym
# obrazie (lib/containers.ts, procedura: skill bench-status, ENVIRONMENT.md),
# nie przez edycję tego pliku.

FROM node:26-bookworm-slim

# Agent CLIs are NOT in this image. Each one is its own image built on
# this one (cli.Dockerfile, cli-antigravity.Dockerfile) and installs into
# /opt/bench/cli/<name>; an attempt image is a task image plus that one
# directory (lib/containers.ts). Guards and task images therefore do not
# change when a CLI pin is bumped.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Izolacja historyczna: świeże, puste katalogi stanu per próba — każdy
# harness startuje bez śladu jakiejkolwiek wcześniejszej sesji, a adapter
# metryk czyta wyłącznie stan tej jednej (OpenCode: XDG_DATA_HOME;
# Claude Code: CLAUDE_CONFIG_DIR; Codex: CODEX_HOME — trial.sh).
ENV XDG_DATA_HOME=/bench/xdg-data
RUN mkdir -p /bench/xdg-data /bench/claude-home /bench/codex-home /bench/out /workspace

# Cykl próby + adaptery metryk (szew harness ↔ kit) + ocena nie-LLM.
COPY trial.sh subscription.sh judge.sh /bench/
COPY heartbeat.mjs session-end.mjs /bench/
COPY metrics-adapter/ /bench/metrics-adapter/
COPY evaluate.mjs /bench/evaluate.mjs
RUN chmod +x /bench/trial.sh

WORKDIR /workspace
