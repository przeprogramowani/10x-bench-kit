#!/bin/bash
set -euo pipefail
source /bench/subscription.sh "$1"
case "$1" in
  claude-code)
    exec claude -p --model "$2" --tools "" --no-session-persistence --output-format text ;;
  codex)
    exec codex exec --disable shell_tool --ephemeral --sandbox read-only --skip-git-repo-check -m "$2" - ;;
  antigravity)
    node -e 'const content=require("fs").readFileSync(0,"utf8"); console.log(JSON.stringify({event:"user",message:{content}}))' |
      agy --input-format stream-json --model "$2" --disable-slash-commands --settings '{"permissions":{"deny":["command(*)","read_file(*)","write_file(*)","read_url(*)"]}}' --output-format stream-json |
      node -e '
        const lines = require("fs").readFileSync(0,"utf8").trim().split("\n");
        const result = lines.map(line => JSON.parse(line)).findLast(e => e.event === "result")?.result;
        if (result?.status !== "SUCCESS" || typeof result.response !== "string") process.exit(1);
        process.stdout.write(result.response);
      ' ;;
esac
