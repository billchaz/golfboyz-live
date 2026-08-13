#!/usr/bin/env bash
set -euo pipefail

SOURCE="${SOURCE:-$HOME/.openclaw/workspace-golf/golf-dashboard}"
TARGET="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

rsync -a --delete \
  --exclude node_modules \
  --exclude memory \
  "$SOURCE/data/" "$TARGET/data/"

rsync -a "$SOURCE/src/" "$TARGET/src/"
rsync -a "$SOURCE/public/" "$TARGET/public/"

echo "Synced dashboard source and contest data into $TARGET"
