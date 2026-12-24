#!/bin/sh
# Install the built .deb on a fresh Ubuntu and run the end-to-end suites
# against the installed files, as an unprivileged user.
#   [DEB=path/to.deb] test/container/run-in-ubuntu.sh [image]   (default ubuntu:26.04)
# Chromium's sandbox needs namespaces inside the container, hence the extra
# capability; that is a property of running a browser in Docker, not of the app.
# systempaths=unconfined lets bwrap mount a fresh /proc, as it can on a desktop;
# Docker's masked /proc otherwise makes every sandboxed command fail.
# Chromium keeps shared memory in /dev/shm, which Docker caps at 64 MiB. The
# app tests use about 60 MiB, and a renderer that cannot get more aborts.
set -eu
cd "$(dirname "$0")/../.."
image="${1:-ubuntu:26.04}"
deb="${DEB:-$(ls dist/dsh-linux_*_amd64.deb | tail -1)}"
deb="${deb#$PWD/}"
set --
if [ -n "${DSH_LINUX_TEST_CIDFILE:-}" ]; then set -- --cidfile "$DSH_LINUX_TEST_CIDFILE"; fi
exec docker run "$@" --rm --label dsh-linux.package-test=true --label "dsh-linux.worktree=$PWD" \
  --shm-size=1g --cap-add SYS_ADMIN --security-opt seccomp=unconfined --security-opt apparmor=unconfined --security-opt systempaths=unconfined \
  --env DSH_LINUX_REAL_PLUGIN_INSTALL="${DSH_LINUX_REAL_PLUGIN_INSTALL:-}" \
  -v "$PWD/$deb:/pkg/$(basename "$deb"):ro" -v "$PWD/test:/src/test:ro" -v "$PWD/shell/src:/src/shell/src:ro" \
  -v "$PWD/shell/ui:/src/shell/ui:ro" \
  -v "$PWD/shell/package.json:/src/shell/package.json:ro" \
  -v "$PWD/shell/node_modules:/src/shell/node_modules:ro" \
  -v "$PWD/plugins/src:/src/plugins/src:ro" "$image" sh -euc '
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq >/dev/null
    apt-get install -y -qq "/pkg/$(ls /pkg)" xvfb xauth dbus-x11 gnome-keyring xdotool >/dev/null
    echo "installed: $(dpkg-query -W -f "\${Package} \${Version}" dsh-linux)"
    useradd -m tester
    R="/opt/dsh-linux/resources"
    # The bundle-change test sets and restores timestamps as the unprivileged user.
    chown tester "$R/runtime/node_modules/@deepseek-ai/dsh-api-gateway/lib/client.browser.js"
    su tester -c "cd /src && DSH_LINUX_APP=/usr/bin/dsh-linux DSH_LINUX_RUNTIME=\"$R/runtime\" DSH_LINUX_NODE=\"$R/node/bin/node\" DSH_LINUX_ENGRAM_BIN=\"$R/engram/engram\" DSH_LINUX_MCP_GRAFANA_BIN=\"$R/mcp-grafana/mcp-grafana\" DSH_LINUX_BIN=\"$R/bin\" DSH_LINUX_SCRATCH=/home/tester/scratch DSH_LINUX_REAL_PLUGIN_INSTALL=\"$DSH_LINUX_REAL_PLUGIN_INSTALL\" \"$R/node/bin/node\" --test --test-concurrency=1 --test-timeout=300000 test/e2e/headless.test.mjs test/e2e/app.test.mjs test/e2e/plugin-install.test.mjs test/e2e/plugin-upgrade.test.mjs"
  '
