#!/bin/bash
# Install DeepSeek's official Linux app with Chromium's sandbox on.
#
#   scripts/official-app.sh install     install, or update to the newest stable release
#   scripts/official-app.sh status      compare the installed version with the newest one
#   scripts/official-app.sh uninstall   remove the app; ~/.dsh is left alone
#
# The AppImage starts itself with --no-sandbox where unprivileged user namespaces
# are restricted, as on Ubuntu 24.04 and later (upstream discussion #16844). This
# unpacks it into /opt, where only root can change it, allows user namespaces for
# that one program with an AppArmor profile, and starts it directly. An unpacked
# app does not update itself, and its Check for updates fails; run install again.
#
# The download is checked against the checksum in DeepSeek's own update feed. That
# catches a damaged file, not a compromised feed: there is no signature to check.
set -euo pipefail

FEED=https://download.deepseek.com/dsh-desk/feeds/linux-x64/stable-linux.yml
NAME=deepseek-harness-official
ROOT=${OFFICIAL_APP_TEST_ROOT:-} # tests install under a folder of their own, without root
APP=/opt/$NAME
PROFILE=/etc/apparmor.d/$NAME
CACHE=${XDG_CACHE_HOME:-$HOME/.cache}
ENTRY=${XDG_DATA_HOME:-$HOME/.local/share}/applications/$NAME.desktop

die() { echo "official-app: $*" >&2; exit 1; }
as_root() { if [ -n "$ROOT" ]; then "$@"; else sudo "$@"; fi; }
installed() { cat "$ROOT$APP/.version" 2>/dev/null || true; }

refuse_if_running() {
  local found
  found=$(find /proc -maxdepth 2 -name exe -lname "$ROOT$APP/deepseek-harness" 2>/dev/null) || true # other users' processes cannot be read
  [ -z "$found" ] || die "quit the app first"
}

# Held until this script ends, so two runs never swap the same files.
lock() {
  mkdir -p "$CACHE"
  exec 9>"$CACHE/$NAME.lock"
  flock -n 9 || die "another run is still working"
}

# The feed the app itself updates from: version, url and sha512 on lines of their
# own, the longer ones folded onto the next line.
read_feed() {
  local feed
  feed=$(curl -fsS --proto '=https' --max-time 30 "$FEED" | sed -z 's/: >-\n */: /g')
  VERSION=$(sed -n 's/^version: //p' <<<"$feed")
  URL=$(sed -n 's/^path: //p' <<<"$feed")
  SHA512=$(sed -n 's/^sha512: //p' <<<"$feed")
  [[ $VERSION =~ ^[0-9][0-9A-Za-z.-]*$ ]] || die "the update feed has no usable version"
  [[ $URL =~ ^https://download\.deepseek\.com/[A-Za-z0-9._/-]+$ ]] || die "the update feed points somewhere else: $URL"
  [ -n "$SHA512" ] || die "the update feed has no checksum"
}

write_entry() {
  mkdir -p "$(dirname "$ENTRY")"
  cat >"$ENTRY" <<EOF
[Desktop Entry]
Type=Application
Name=DeepSeek Harness (official)
Comment=DeepSeek's own desktop app, with Chromium's sandbox on
Exec=$ROOT$APP/deepseek-harness
Icon=$ROOT$APP/deepseek-harness.png
StartupWMClass=deepseek-harness
Terminal=false
Categories=Development;
EOF
}

install_app() {
  [ "$(uname -m)" = x86_64 ] || die "the official app is for x86_64 only"
  [ "$(id -u)" != 0 ] || die "run this as yourself; it asks for sudo when it needs it"
  lock
  read_feed
  if [ "$(installed)" = "$VERSION" ]; then write_entry; echo "$VERSION is already installed."; return; fi
  refuse_if_running

  WORK=$(mktemp -d "$CACHE/$NAME.XXXXXX")
  trap 'rm -rf "$WORK"' EXIT
  echo "Downloading $VERSION..."
  curl -f --proto '=https' --progress-bar -o "$WORK/app.AppImage" "$URL"
  [ "$(openssl dgst -sha512 -binary "$WORK/app.AppImage" | base64 -w0)" = "$SHA512" ] || die "the download does not match DeepSeek's checksum"
  echo "Checksum matches. Unpacking..."
  chmod +x "$WORK/app.AppImage"
  (cd "$WORK" && ./app.AppImage --appimage-extract >/dev/null)
  echo "$VERSION" >"$WORK/version"
  cat >"$WORK/profile" <<EOF
abi <abi/4.0>,
include <tunables/global>

profile "$NAME" "$APP/deepseek-harness" flags=(unconfined) {
  userns,

  include if exists <local/$NAME>
}
EOF
  [ -n "$ROOT" ] || /usr/sbin/apparmor_parser -Q -K "$WORK/profile" || die "this system's AppArmor does not accept the profile"

  [ -n "$ROOT" ] || echo "Installing to $APP and $PROFILE (needs sudo)..."
  as_root mkdir -p "$ROOT/opt" "$ROOT/etc/apparmor.d"
  as_root rm -rf "$ROOT$APP.new"
  as_root cp -r "$WORK/squashfs-root" "$ROOT$APP.new"
  # Whoever can change this program gets its AppArmor permission.
  [ -n "$ROOT" ] || as_root chown -R root:root "$APP.new"
  as_root chmod -R u=rwX,go=rX "$ROOT$APP.new"

  refuse_if_running # it had time to start since the first look
  if [ -e "$ROOT$APP" ]; then
    as_root rm -rf "$ROOT$APP.old"
    as_root mv "$ROOT$APP" "$ROOT$APP.old"
  fi
  if ! as_root mv "$ROOT$APP.new" "$ROOT$APP"; then
    [ ! -e "$ROOT$APP.old" ] || as_root mv "$ROOT$APP.old" "$ROOT$APP"
    die "could not put the new version in place; the old one is back"
  fi
  # Without the profile the app refuses to start, so nothing runs unprotected.
  as_root install -m 644 "$WORK/profile" "$ROOT$PROFILE" || die "could not write the AppArmor profile; run install again"
  [ -n "$ROOT" ] || as_root apparmor_parser -r "$PROFILE" || die "could not load the AppArmor profile; run install again"
  write_entry
  # Last, so a run that stopped halfway is done again instead of called installed.
  as_root install -m 644 "$WORK/version" "$ROOT$APP/.version"
  as_root rm -rf "$ROOT$APP.old"
  echo
  echo "Installed $VERSION. Start \"DeepSeek Harness (official)\" once and quit it. To add this repo's plugins:"
  echo "  $ROOT$APP/resources/runtime/cli/bin/dsh plugin --profile desktop add file:\$(scripts/pack-bundle.mjs)"
}

uninstall_app() {
  lock
  refuse_if_running
  if [ -z "$ROOT" ] && [ -e "$PROFILE" ] && ! as_root apparmor_parser -R "$PROFILE"; then
    # It also fails for a profile that was never loaded, which is fine.
    ! as_root grep -q "^$NAME " /sys/kernel/security/apparmor/profiles || die "could not unload the AppArmor profile; nothing was removed"
  fi
  as_root rm -rf "$ROOT$APP" "$ROOT$APP.new" "$ROOT$APP.old"
  as_root rm -f "$ROOT$PROFILE"
  rm -f "$ENTRY"
  echo "Removed. Your sessions stay in ~/.dsh, and the app's profile in ~/.dsh/profiles/desktop."
}

status() {
  local now
  read_feed
  now=$(installed)
  echo "installed: ${now:-none}"
  echo "newest:    $VERSION"
}

[ -z "$ROOT" ] || [ -d "$ROOT" ] || die "OFFICIAL_APP_TEST_ROOT is not a folder"
case ${1:-} in
  install) install_app ;;
  uninstall) uninstall_app ;;
  status) status ;;
  *) sed -n '2,6s/^# \{0,1\}//p' "$0"; exit 2 ;;
esac
