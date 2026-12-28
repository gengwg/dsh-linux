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
# app does not update itself: run install again.
set -euo pipefail

FEED=https://download.deepseek.com/dsh-desk/feeds/linux-x64/stable-linux.yml
NAME=deepseek-harness-official
ROOT=${OFFICIAL_APP_TEST_ROOT:-} # tests install under a folder of their own, without root
APP=/opt/$NAME
PROFILE=/etc/apparmor.d/$NAME
ENTRY=${XDG_DATA_HOME:-$HOME/.local/share}/applications/$NAME.desktop

die() { echo "official-app: $*" >&2; exit 1; }
as_root() { if [ -n "$ROOT" ]; then "$@"; else sudo "$@"; fi; }
running() { pgrep -f "^$ROOT$APP/deepseek-harness( |\$)" >/dev/null; }
installed() { cat "$ROOT$APP/.version" 2>/dev/null || true; }

# The feed the app itself updates from: version, url and sha512 on lines of their
# own, the longer ones folded onto the next line.
read_feed() {
  local feed
  feed=$(curl -fsSL --max-time 30 "$FEED" | sed -z 's/: >-\n */: /g')
  VERSION=$(sed -n 's/^version: //p' <<<"$feed")
  URL=$(sed -n 's/^path: //p' <<<"$feed")
  SHA512=$(sed -n 's/^sha512: //p' <<<"$feed")
  [[ $VERSION =~ ^[0-9][0-9A-Za-z.-]*$ ]] || die "the update feed has no usable version"
  [[ $URL == https://download.deepseek.com/* ]] || die "the update feed points somewhere else: $URL"
  [ -n "$SHA512" ] || die "the update feed has no checksum"
}

install_app() {
  [ "$(uname -m)" = x86_64 ] || die "the official app is for x86_64 only"
  [ "$(id -u)" != 0 ] || die "run this as yourself; it asks for sudo when it needs it"
  read_feed
  [ "$(installed)" != "$VERSION" ] || { echo "$VERSION is already installed."; return; }
  running && die "quit the app first"

  WORK=$(mktemp -d "${XDG_CACHE_HOME:-$HOME/.cache}/$NAME.XXXXXX")
  trap 'rm -rf "$WORK"' EXIT
  echo "Downloading $VERSION..."
  curl -fL --progress-bar -o "$WORK/app.AppImage" "$URL"
  [ "$(openssl dgst -sha512 -binary "$WORK/app.AppImage" | base64 -w0)" = "$SHA512" ] || die "the download does not match DeepSeek's checksum"
  echo "Checksum matches. Unpacking..."
  chmod +x "$WORK/app.AppImage"
  (cd "$WORK" && ./app.AppImage --appimage-extract >/dev/null)
  echo "$VERSION" >"$WORK/squashfs-root/.version"
  cat >"$WORK/profile" <<EOF
abi <abi/4.0>,
include <tunables/global>

profile "$NAME" "$APP/deepseek-harness" flags=(unconfined) {
  userns,

  include if exists <local/$NAME>
}
EOF

  [ -n "$ROOT" ] || echo "Installing to $APP and $PROFILE (needs sudo)..."
  as_root mkdir -p "$ROOT/opt" "$ROOT/etc/apparmor.d"
  as_root rm -rf "$ROOT$APP.new"
  as_root cp -r "$WORK/squashfs-root" "$ROOT$APP.new"
  # Whoever can change this program gets its AppArmor permission.
  [ -n "$ROOT" ] || as_root chown -R root:root "$APP.new"
  as_root chmod -R u=rwX,go=rX "$ROOT$APP.new"
  as_root install -m 644 "$WORK/profile" "$ROOT$PROFILE"
  [ -n "$ROOT" ] || as_root apparmor_parser -r "$PROFILE"
  as_root rm -rf "$ROOT$APP"
  as_root mv "$ROOT$APP.new" "$ROOT$APP"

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
  echo
  echo "Installed $VERSION. Start \"DeepSeek Harness (official)\" once and quit it. To add this repo's plugins:"
  echo "  $ROOT$APP/resources/runtime/cli/bin/dsh plugin --profile desktop add file:\$(scripts/pack-bundle.mjs)"
}

uninstall_app() {
  running && die "quit the app first"
  [ -n "$ROOT" ] || [ ! -e "$PROFILE" ] || as_root apparmor_parser -R "$PROFILE" || true
  as_root rm -rf "$ROOT$APP" "$ROOT$APP.new"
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

case ${1:-} in
  install) install_app ;;
  uninstall) uninstall_app ;;
  status) status ;;
  *) sed -n '2,6s/^# \{0,1\}//p' "$0"; exit 2 ;;
esac
