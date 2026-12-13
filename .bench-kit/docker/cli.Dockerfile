# Image of one agent CLI installed from npm (OpenCode, Claude Code, Codex).
#
# The whole CLI is one directory, /opt/bench/cli/<name>, so an attempt
# image can take it with a single COPY --from. Login and the subscription
# judge run on this image directly.
#
# shim/<bin> is what PATH points at. A CLI whose entry point is a Node
# script gets a wrapper that starts the base image's Node by absolute
# path: a task may put its own Node first in PATH, and an agent CLI must
# not start on the project's Node version. A native binary is linked as is.
ARG BENCH_BASE
FROM ${BENCH_BASE}

ARG CLI_NAME
ARG CLI_PACKAGE
ARG CLI_VERSION
ARG CLI_BIN
RUN test -n "$CLI_NAME" && test -n "$CLI_PACKAGE" && test -n "$CLI_VERSION" && test -n "$CLI_BIN" \
    || (echo "CLI_NAME, CLI_PACKAGE, CLI_VERSION and CLI_BIN build-args are required" && exit 1)

RUN dir=/opt/bench/cli/${CLI_NAME} \
    && npm install -g --prefix "$dir" "${CLI_PACKAGE}@${CLI_VERSION}" \
    && npm cache clean --force \
    && target=$(readlink -f "$dir/bin/${CLI_BIN}") \
    && mkdir "$dir/shim" \
    && if head -n 1 "$target" | grep -qa '^#!.*node'; then \
         printf '#!/bin/sh\nexec /usr/local/bin/node "%s" "$@"\n' "$target" > "$dir/shim/${CLI_BIN}" \
         && chmod +x "$dir/shim/${CLI_BIN}"; \
       else ln -s "$target" "$dir/shim/${CLI_BIN}"; fi \
    && echo "${CLI_VERSION}" > "$dir/version"

ENV PATH="/opt/bench/cli/${CLI_NAME}/shim:${PATH}"
