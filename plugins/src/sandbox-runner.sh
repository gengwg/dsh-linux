# dsh's sandbox runs every confined command as:
#   bash sandbox-runner.sh <paths to hide>... --masks-end <dsh's bwrap arguments> -- <command>
# bwrap applies mounts in order, so the masks go after dsh's own mounts: an
# empty tmpfs over each existing directory, /dev/null over each existing file.
# Symlinks are resolved first, so the target is what disappears.
set -u
if ! command -v bwrap >/dev/null; then
  echo "sandbox-runner: bwrap (package bubblewrap) is not installed; commands are blocked so they cannot read your keys" >&2
  exit 126
fi
hide=()
while [ $# -gt 0 ] && [ "$1" != "--masks-end" ]; do hide+=("$1"); shift; done
if [ $# -eq 0 ]; then echo "sandbox-runner: missing --masks-end" >&2; exit 125; fi
shift
profile=()
while [ $# -gt 0 ] && [ "$1" != "--" ]; do profile+=("$1"); shift; done
masks=()
# The session bus reaches the keyring (Secret Service) and the agent socket can
# sign as you; a read-only bind does not stop connect(), so hide both.
runtime="/run/user/$UID"
for path in "$runtime" "${XDG_RUNTIME_DIR:-}" "${SSH_AUTH_SOCK:-}"; do [ -n "$path" ] && hide+=("$path"); done
masks+=(--unsetenv DBUS_SESSION_BUS_ADDRESS --unsetenv SSH_AUTH_SOCK)
# Skip anything at or under a directory already masked: it no longer exists
# there, and binding over it would fail every command.
dirs=()
for path in "${hide[@]}"; do
  real=$(realpath -e -- "$path" 2>/dev/null) || continue
  covered=
  for d in "${dirs[@]}"; do case "$real/" in "$d"/*) covered=1 ;; esac; done
  [ -n "$covered" ] && continue
  if [ -d "$real" ]; then masks+=(--tmpfs "$real"); dirs+=("$real"); else masks+=(--ro-bind /dev/null "$real"); fi
done
exec bwrap "${profile[@]}" "${masks[@]}" "$@"
