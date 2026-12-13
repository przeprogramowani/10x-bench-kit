# Only the dedicated login volume is mounted. Each invocation gets a private
# writable home. Nothing written by a trial is reused by a later judge.
unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_OAUTH_TOKEN OPENAI_API_KEY CODEX_API_KEY OPENROUTER_API_KEY GEMINI_API_KEY GOOGLE_API_KEY AGY_ADC_AUTH GOOGLE_APPLICATION_CREDENTIALS
export HOME=/root
case "$1" in
  codex)
    export CODEX_HOME=/bench/codex-home
    cp /bench/login/.codex/auth.json "$CODEX_HOME/auth.json" || exit 1
    node -e 'if (require("/bench/codex-home/auth.json").auth_mode !== "chatgpt") process.exit(1)' || exit 1
    ;;
  claude-code)
    export CLAUDE_CONFIG_DIR=/bench/claude-home
    if [ -f /bench/login/.claude.json ]; then cp /bench/login/.claude.json "$CLAUDE_CONFIG_DIR/.claude.json" || exit 1; fi
    [ -s /bench/login/.claude/.credentials.json ] || exit 1
    cp /bench/login/.claude/.credentials.json "$CLAUDE_CONFIG_DIR/.credentials.json" || exit 1
    ;;
  antigravity)
    export XDG_DATA_HOME=/root/.local/share
    binary="/bench/login/bin/agy-$(node -p 'require("/bench/antigravity.pin.json").version')"
    [ -x "$binary" ] && ln -s "$binary" /usr/local/bin/agy || exit 1
    cp -a /bench/login/.gemini /root/ || exit 1
    for dir in .config .local; do
      if [ -d "/bench/login/$dir" ]; then cp -a "/bench/login/$dir" /root/ || exit 1; fi
    done
    ;;
  *) exit 1 ;;
esac
