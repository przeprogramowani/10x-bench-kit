#!/usr/bin/env bash
# No host credentials, state or external network. OAuth here means a fake bearer.
set -euo pipefail
cd "$(dirname "$0")/../../.."
# Each route runs on the image of its own CLI (built by the runner when missing).
cli_image() { node --input-type=module -e 'import {detectEngine, ensureCliImage} from "./.bench-kit/runner/src/lib/containers.ts"; console.log(ensureCliImage(detectEngine(null), process.cwd(), process.argv[1]))' "$1"; }
claude_image=$(cli_image claude-code)
codex_image=$(cli_image codex)
for route in claude-key claude-oauth codex-key; do
  cases=(0 30000)
  if [[ $route == claude-oauth ]]; then cases+=(401 429); fi
  image=$claude_image
  if [[ $route == codex-key ]]; then image=$codex_image; fi
  for delay in "${cases[@]}"; do
    echo "$route delay=$delay"
    docker run --rm --network none --entrypoint bash \
      -v "$PWD/.github/tests/harness/mock-llm.mjs:/mock.mjs:ro" "$image" -ec '
      cd /workspace
      git init -q
      git -c user.email=test@example.com -c user.name=test commit -qm start --allow-empty
      git rev-parse HEAD >/bench/start-sha
      echo "Create HELLO.md using the shell." >/bench/prompt.md
      export MOCK_EXPECT_AUTH=bearer
      if [ "$1" = claude-key ]; then export MOCK_EXPECT_AUTH=x-api-key; fi
      if [ "$2" = 401 ] || [ "$2" = 429 ]; then export MOCK_STATUS="$2"; fi
      node /mock.mjs 8787 /tmp/requests "$2" &
      sleep 0.3
      export ANTHROPIC_BASE_URL=http://127.0.0.1:8787 OPENAI_BASE_URL=http://127.0.0.1:8787/v1
      harness=claude-code model=claude-sonnet-4-5
      case "$1" in
        claude-key) export ANTHROPIC_API_KEY=fixture-claude-secret ;;
        claude-oauth) export CLAUDE_CODE_OAUTH_TOKEN=fixture-oauth-secret ;;
        codex-key) export OPENAI_API_KEY=fixture-openai-secret; harness=codex model=gpt-5.1-codex
          echo "openai_base_url = \"$OPENAI_BASE_URL\"" >/bench/codex-home/config.toml ;;
      esac
      timeout=6
      if [ "$1" = codex-key ]; then timeout=18; fi
      /bench/trial.sh "$timeout" "$harness" native "$model"
      cd /bench/out
      cat execution.json metrics.json /tmp/requests
      if grep -rqE "fixture-[a-z]+-secret" .; then exit 1; fi
      if grep -q "AUTH MISMATCH" /tmp/requests; then exit 1; fi
      if [ -n "${MOCK_STATUS:-}" ]; then
        grep -q "mock status $2" /tmp/requests
        test ! -s patch.diff
        if grep -q "\"agent_exit\": 0" execution.json; then exit 1; fi
        exit 0
      fi
      if [ "$2" = 0 ]; then
        grep -q HELLO.md patch.diff
        grep -q "\"agent_exit\": 0" execution.json
      else
        grep -q "\"timed_out\": true" execution.json
      fi
      node - "$harness" "$2" <<\JS
const assert = require("node:assert/strict");
const metrics = require("./metrics.json");
const execution = require("./execution.json");
const codex = process.argv[2] === "codex";
const timedOut = process.argv[3] !== "0";
const turns = timedOut ? 1 : 2;
assert.equal(execution.timed_out, timedOut);
assert.equal(metrics.tokens.input, turns * (codex ? 1500 : 1000));
assert.equal(metrics.tokens.output, turns * (codex ? 80 : 50));
assert.equal(metrics.tokens.cache_read, turns * (codex ? 500 : 300));
assert.equal(metrics.tokens.cache_write, turns * (codex ? 0 : 200));
if (codex || timedOut) {
  assert.equal(metrics.duration_s, execution.wall_duration_s);
  assert.equal(metrics.tokens_source, codex ? (timedOut ? "rollout" : "exec-json") : "transcript");
  assert.equal(metrics.cost_usd, null);
} else {
  assert.equal(metrics.cost_source, "harness");
  assert.ok(Math.abs(metrics.cost_usd - 0.00918) < 1e-9);
  const events = require("node:fs").readFileSync("agent.log", "utf8").trim().split("\n").map(JSON.parse);
  const result = events.find(e => e.type === "result");
  assert.equal(metrics.duration_s, Math.round(result.duration_ms / 100) / 10);
}
JS
    ' -- "$route" "$delay"
  done
done
