// A private keyring for tests and screenshots: seed a login keyring, unlock it
// inside dbus-run-session, run any extra setup, then exec the wrapped command.
// keyringSeed(...setup) builds the shell wrapper; keyringProbe is the setup
// command scripts/screenshots.mjs passes to verify store/lookup before launch.
export const keyringProbe = 'printf probe | secret-tool store --label=dsh-screenshot-probe app dsh-linux-screenshot kind probe >/dev/null && [ "$(secret-tool lookup app dsh-linux-screenshot kind probe)" = probe ] || { echo "keyring probe failed" >&2; exit 1; }'

export function keyringSeed(...setup) {
  return [
    'mkdir -p "$XDG_DATA_HOME/keyrings"',
    'printf "[keyring]\\ndisplay-name=Login\\nctime=0\\nmtime=0\\nlock-on-idle=false\\nlock-after=false\\n" > "$XDG_DATA_HOME/keyrings/login.keyring"',
    'echo login > "$XDG_DATA_HOME/keyrings/default"',
    // Fail fast: a silent daemon failure used to surface as a downstream keyring timeout.
    'printf "" | gnome-keyring-daemon --unlock --components=secrets >/dev/null || { echo "gnome-keyring-daemon failed to start" >&2; exit 1; }',
    ...setup,
    'exec "$@"',
  ].join('; ')
}
