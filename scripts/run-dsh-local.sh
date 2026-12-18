#!/bin/sh
# run-dsh-local.sh — Launch a local DSH binary with --no-sandbox
#
# Usage: run-dsh-local.sh [args...]
#
# Environment:
#   DSH_LOCAL_BINARY  Override the binary path. If unset, looks for a sibling
#                     dsh-linux-local directory with a dsh binary.
#
# The script passes --no-sandbox to the binary, followed by any additional
# arguments supplied on the command line.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

# Determine binary path
if [ -n "${DSH_LOCAL_BINARY:-}" ]; then
  BINARY="$DSH_LOCAL_BINARY"
else
  # Look for sibling dsh-linux-local directory
  SIBLING="$SCRIPT_DIR/../../dsh-linux-local"
  if [ -x "$SIBLING/opt/dsh-linux/dsh" ]; then
    BINARY="$SIBLING/opt/dsh-linux/dsh"
  elif [ -x "$SIBLING/dsh" ]; then
    BINARY="$SIBLING/dsh"
  else
    echo "Error: cannot find local dsh binary." >&2
    echo "Set DSH_LOCAL_BINARY or ensure dsh-linux-local exists as a sibling." >&2
    exit 1
  fi
fi

if [ ! -x "$BINARY" ]; then
  echo "Error: binary not found or not executable: $BINARY" >&2
  exit 1
fi

echo "Launching: $BINARY --no-sandbox $*"
exec "$BINARY" --no-sandbox "$@"
