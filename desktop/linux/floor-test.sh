#!/usr/bin/env bash
# The glibc floor, tested where it matters: installs the packaged .deb in an Ubuntu 20.04 container (glibc 2.31,
# the oldest Ubuntu the app supports) and starts its server headless as the app starts it (Electron as Node,
# the packed better-sqlite3), then checks /api/health answers. Then it reproduces the failure this floor
# prevents: the same app with the Node build of better-sqlite3 (GLIBC_2.34), which must stop with the
# a `GLIBC_2.x' not found` error (Node 26's build: the loader names GLIBC_2.33 first, its newest need is GLIBC_2.34; a Node 24 build needs GLIBC_2.29 and loads on Ubuntu 20.04), and must not start.
#
#   desktop/linux/floor-test.sh <agent-board_<version>_amd64.deb> <better_sqlite3.node built for Node>
#
# The second file is a better_sqlite3.node built for Node 26 (ABI 147, GLIBC_2.34): a build for Node 24 needs
# GLIBC_2.29 and loads on Ubuntu 20.04, so it reproduces nothing. The repo's own build is for the Node in use.
# Docker is needed. The container runs as root and is removed at the end.
set -euo pipefail

deb=$(realpath "${1:?the .deb package}")
node_driver=$(realpath "${2:?a better_sqlite3.node built for Node}")
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
cp "$node_driver" "$fixture/better_sqlite3.node"

# Git Bash would rewrite the container paths as Windows paths.
export MSYS_NO_PATHCONV=1
docker run --rm --name "ab-floor-$$" \
  -v "$deb:/pkg/agent-board.deb:ro" \
  -v "$fixture:/fixture:ro" \
  -v "$here/floor-container.sh:/floor.sh:ro" \
  ubuntu:20.04 bash /floor.sh
