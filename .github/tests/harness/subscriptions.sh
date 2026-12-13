#!/usr/bin/env bash
# No network, named volumes, host sessions or provider calls.
set -euo pipefail
image=${1:?pass the built kit image}
for cli in claude-code codex antigravity; do
  for role in attempt judge; do
    docker run --rm --network none -i -e BENCH_SUBSCRIPTION=1 -e OPENAI_API_KEY=unused "$image" bash -se -- "$cli" "$role" <<'INNER'
cli=$1
role=$2
mkdir -p /bench/login/{.claude,.codex,.gemini,bin}
echo '{"auth_mode":"chatgpt"}' >/bench/login/.codex/auth.json
echo '{"claudeAiOauth":{}}' >/bench/login/.claude/.credentials.json
case "$cli" in
  codex) bin=/usr/local/bin/codex ;;
  claude-code) bin=/usr/local/bin/claude ;;
  antigravity) bin=/bench/login/bin/agy-$(node -p 'require("/bench/antigravity.pin.json").version') ;;
esac
cat >/tmp/mock <<'MOCK'
#!/bin/bash
set -eu
test -z "${OPENAI_API_KEY:-}"
[[ "$*" == *test-model* ]]
case "$*" in
  *--input-format*)
    grep -q '"content":"task' || exit 1
    echo '{"event":"result","result":{"status":"SUCCESS","response":"{\"total\":0.8}"}}'
    exit 0 ;;
  *stream-json*|*"exec --json"*) echo changed > HELLO.md ;;
  *) echo '{"total":0.8}'; exit 0 ;;
esac
case "$0" in
  *codex) echo '{"type":"turn.completed","usage":{"input_tokens":42,"output_tokens":5}}' ;;
  *claude) echo '{"type":"result","modelUsage":{"test":{"inputTokens":42,"outputTokens":5}},"total_cost_usd":0}' ;;
  *agy) echo '{"event":"result","result":{"status":"SUCCESS","usage":{"input_tokens":42,"output_tokens":5}}}' ;;
esac
MOCK
install -m 755 /tmp/mock "$bin"
if [ "$role" = judge ]; then
  cd /tmp
  test "$(echo task | bash /bench/judge.sh "$cli" test-model)" = '{"total":0.8}'
else
  git init -q
  git -c user.name=bench -c user.email=bench@example.org commit --allow-empty -qm start
  git rev-parse HEAD >/bench/start-sha
  echo task >/bench/prompt.md
  /bench/trial.sh 15 "$cli" native test-model
  grep -q HELLO.md /bench/out/patch.diff
  node -e 'if (require("/bench/out/metrics.json").tokens.input !== 42 || require("/bench/out/execution.json").agent_exit) process.exit(1)'
fi
echo "ok $cli $role"
INNER
  done
done
