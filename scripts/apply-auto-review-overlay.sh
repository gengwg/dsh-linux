#!/bin/sh
# apply-auto-review-overlay.sh — Apply the Auto review user-interaction overlay
# to an installed DSH runtime's node_modules.
#
# Usage: apply-auto-review-overlay.sh <target-node_modules> [backup-dir]
#
# Arguments:
#   target-node_modules  Path to the runtime's node_modules directory
#   backup-dir           Optional. Directory to store backup of original packages.
#                        Defaults to <target-node_modules>/.auto-review-backup-<timestamp>
#
# The script refuses to overwrite an existing backup directory.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
OVERLAY_DIR="$SCRIPT_DIR/../patches/auto-review-0.3.0-rc.3"

if [ $# -lt 1 ]; then
  echo "Usage: $0 <target-node_modules> [backup-dir]" >&2
  echo "Example: $0 /opt/dsh-linux/resources/runtime/node_modules" >&2
  exit 1
fi

TARGET="$1"
BACKUP_DIR="${2:-$TARGET/.auto-review-backup-$(date +%Y%m%d-%H%M%S)}"

if [ ! -d "$TARGET" ]; then
  echo "Error: target directory does not exist: $TARGET" >&2
  exit 1
fi

if [ -d "$BACKUP_DIR" ]; then
  echo "Error: backup directory already exists: $BACKUP_DIR" >&2
  echo "Remove it first or specify a different backup directory." >&2
  exit 1
fi

# The 4 affected packages
PACKAGES="dsh-tools dsh-tool-ask-user dsh-plan-mode dsh-experimental-auto-review"

# Verify all overlay files exist
for pkg in $PACKAGES; do
  if [ ! -d "$OVERLAY_DIR/$pkg" ]; then
    echo "Error: overlay package not found: $OVERLAY_DIR/$pkg" >&2
    exit 1
  fi
done

# Create backup
echo "Creating backup in $BACKUP_DIR"
mkdir -p "$BACKUP_DIR"

for pkg in $PACKAGES; do
  if [ -d "$TARGET/@deepseek-ai/$pkg" ]; then
    echo "  Backing up @deepseek-ai/$pkg"
    cp -a "$TARGET/@deepseek-ai/$pkg" "$BACKUP_DIR/"
  fi
done

# Apply overlay
echo "Applying overlay to $TARGET"
for pkg in $PACKAGES; do
  echo "  Applying @deepseek-ai/$pkg"
  cp -a "$OVERLAY_DIR/$pkg/." "$TARGET/@deepseek-ai/$pkg/"
done

echo "Done. Original packages backed up to: $BACKUP_DIR"
echo "To restore: cp -a $BACKUP_DIR/* $TARGET/@deepseek-ai/"
