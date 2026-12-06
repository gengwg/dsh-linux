#!/bin/sh
# Create the unprivileged user that runs the upgrade pipeline. Each new dsh
# release runs unreviewed in the pipeline's tests; as its own user it cannot
# read your home (kubeconfigs, SSH keys, cloud CLIs) or reach your session bus
# and keyring. Run once, as root:
#   sudo sh pipeline/systemd/setup-build-user.sh [user] [authorized_keys]
# authorized_keys (optional) lets you ssh in as that user to set it up.
set -eu
user="${1:-dshbuild}"
keys="${2:-}"
id "$user" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$user"
home=$(getent passwd "$user" | cut -d: -f6)
chmod 750 "$home"
if [ -n "$keys" ]; then
  install -d -m 700 -o "$user" -g "$user" "$home/.ssh"
  install -m 600 -o "$user" -g "$user" "$keys" "$home/.ssh/authorized_keys"
fi
# Lets its timers run without a login session.
loginctl enable-linger "$user"
echo "$user ready: home $home, groups: $(id -nG "$user")"
