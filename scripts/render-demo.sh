#!/usr/bin/env bash
# Regenerate docs/demo.svg (README) and docs/demo.png (social posts) from a real run.
set -euo pipefail
cd "$(dirname "$0")/.."
FORCE_COLOR=1 bash examples/demo.sh 2>&1 | node scripts/ansi-to-svg.js "git commit · blocked by lockstep" > docs/demo.svg
size=$(grep -o 'width="[0-9]*" height="[0-9]*"' docs/demo.svg | head -1 | sed -E 's/width="([0-9]+)" height="([0-9]+)"/\1,\2/')
for chrome in google-chrome chromium chromium-browser; do
  if command -v "$chrome" >/dev/null; then
    "$chrome" --headless=new --disable-gpu --no-sandbox --hide-scrollbars --default-background-color=00000000 \
      --force-device-scale-factor=2 --window-size="$size" --screenshot="$PWD/docs/demo.png" "file://$PWD/docs/demo.svg" 2>/dev/null
    echo "wrote docs/demo.svg and docs/demo.png"
    exit 0
  fi
done
echo "wrote docs/demo.svg (install Chrome to also get docs/demo.png)"
