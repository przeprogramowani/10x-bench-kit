# Image of the Google Antigravity CLI (agy).
#
# The build context holds cli.tar.gz, downloaded and checksum-verified on
# the host (lib/antigravity.ts), so this build needs no network. Same
# layout as cli.Dockerfile: one directory, shim/<bin> on PATH.
ARG BENCH_BASE
FROM ${BENCH_BASE}

ARG CLI_VERSION
RUN test -n "$CLI_VERSION" || (echo "CLI_VERSION build-arg is required" && exit 1)

ADD cli.tar.gz /opt/bench/cli/antigravity/dist/
RUN dir=/opt/bench/cli/antigravity \
    && test -x "$dir/dist/antigravity" \
    && mkdir "$dir/shim" \
    && ln -s "$dir/dist/antigravity" "$dir/shim/agy" \
    && echo "${CLI_VERSION}" > "$dir/version"

ENV PATH="/opt/bench/cli/antigravity/shim:${PATH}"
