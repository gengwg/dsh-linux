// A private keyring for tests and screenshots: seed a login keyring, unlock it
// inside dbus-run-session, run any extra setup, then exec the wrapped command.
export function keyringSeed(...setup) {
  return [
    'mkdir -p "$XDG_DATA_HOME/keyrings"',
    'printf "[keyring]\\ndisplay-name=Login\\nctime=0\\nmtime=0\\nlock-on-idle=false\\nlock-after=false\\n" > "$XDG_DATA_HOME/keyrings/login.keyring"',
    'echo login > "$XDG_DATA_HOME/keyrings/default"',
    'printf "" | gnome-keyring-daemon --unlock --components=secrets >/dev/null || { echo "gnome-keyring-daemon failed to start" >&2; exit 1; }',
    ...setup,
    'exec "$@"',
  ].join('; ')
}
