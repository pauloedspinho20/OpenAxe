# Local-CI Linux runner — ubuntu-24.04, matching the `ubuntu-24.04` legs in
# .github/workflows/{ci,desktop,plugin}.yml.
#
# Build:  docker build -t openaxe-ci-linux:nonroot docker/ci-linux
#         (run-linux-ci.sh builds automatically when the image is missing)
# Run:    pnpm ci:local:linux [--stage=...] [any ci-local.mjs flag]
#
# Notes:
# - Node 22 + pnpm 10.16.1 mirror .github/actions/setup-js + packageManager.
# - The apt list mirrors the "Install system dependencies (Linux)" steps in
#   desktop.yml / plugin.yml plus the cmake/ninja/ccache/pkg-config from
#   ci.yml core-tests, plus rclone + zip for the release legs.
# - Playwright browsers are installed at container-run time into a named
#   volume (see run-linux-ci.sh), not baked into the image, so browser
#   versions keep following pnpm-lock.yaml instead of the image build date.
# - On Apple Silicon, run with --platform linux/amd64 for runner fidelity
#   (CI is x86_64); it is slower under emulation than native arm64.
# - The base is pinned to the digest of the multi-arch ubuntu:24.04 index, so
#   the tag can't change under us. Dependabot (docker) proposes updates.
# - Containers run as the image's own `ubuntu` user (UID 1000), not root. On a
#   Linux host whose user has another UID, the /work mount is not writable.
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    ca-certificates \
    curl \
    git \
    ccache \
    cmake \
    ninja-build \
    pkg-config \
    rclone \
    zip \
    unzip \
    libwebkit2gtk-4.1-dev \
    libgtk-3-dev \
    libasound2-dev \
    libpulse-dev \
    libcurl4-openssl-dev \
  && rm -rf /var/lib/apt/lists/*

# Node 22 LTS (matches actions/setup-node `node-version: 22`) via signed apt repo (no curl | bash).
RUN apt-get update && apt-get install -y --no-install-recommends gnupg \
  && install -d -m 0755 /etc/apt/keyrings \
  && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
     | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
  && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" \
     > /etc/apt/sources.list.d/nodesource.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends nodejs \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

# Playwright's chromium system libraries need root, so they are installed here;
# the browsers themselves land in a cache volume at run time. The variable tells
# ci-local.mjs not to ask for them again. Keep the version near pnpm-lock.yaml's.
ARG PLAYWRIGHT_VERSION=1.62.1
RUN npx --yes "playwright@${PLAYWRIGHT_VERSION}" install-deps chromium \
  && rm -rf /var/lib/apt/lists/* /root/.npm
ENV OPENAXE_CI_BROWSER_DEPS_INSTALLED=1

# A new named volume takes the owner of the folder it is mounted on, so every
# mount point in run-linux-ci.sh has to exist here and belong to the user.
RUN install -d -o ubuntu -g ubuntu \
    /home/ubuntu/.cache /home/ubuntu/.cache/ccache /home/ubuntu/.cache/ms-playwright \
    /work /work/node_modules \
    /work/apps /work/apps/web /work/apps/web/node_modules \
    /work/apps/desktop /work/apps/desktop/node_modules \
    /work/apps/landing /work/apps/landing/node_modules \
    /work/packages /work/packages/ui /work/packages/ui/node_modules

USER ubuntu
ENV HOME=/home/ubuntu
RUN corepack prepare pnpm@10.16.1 --activate

WORKDIR /work

CMD ["node", "scripts/ci-local.mjs"]
