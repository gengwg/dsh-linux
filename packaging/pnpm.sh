#!/bin/sh
# pnpm for dsh's plugin manager, on the bundled Node: the system may have
# neither. Installed as bin/pnpm beside node/ and pnpm/, in vendor/<arch>/ and
# in the package's resources/; the app adds bin/ to the end of the host's PATH.
here=$(dirname "$(readlink -f "$0")")
exec "$here/../node/bin/node" "$here/../pnpm/bin/pnpm.mjs" "$@"
