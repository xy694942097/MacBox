#!/usr/bin/env bash
# Runs the real-source XCUITest suite. The app auto-loads
# MacBox/DefaultSources.json (or MACBOX_AUTO_CONFIG_PATH / MACBOX_AUTO_CONFIG_URLS)
# on launch; no mock server is started and no UI test opens import/config
# dialogs. Core flow: browse/search/detail/episodes/real playback/controls;
# plus 饭太硬 config auto-load and honest 玩偶哥哥 blocker check.
#
# Usage:
#   ./scripts/run_ui_tests.sh [extra xcodebuild test arguments...]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PYTHON_BIN="${MACBOX_PYTHON:-/usr/bin/python3}"
RESULT_BUNDLE="$ROOT/TestEvidence/MacBoxUITests.xcresult"
LOG_DIR="$ROOT/TestEvidence/logs"
mkdir -p "$LOG_DIR" "$ROOT/TestEvidence/screenshots"
rm -rf "$RESULT_BUNDLE" "$ROOT/TestEvidence/xcresult-attachments" "$ROOT/TestEvidence/screenshots"
mkdir -p "$ROOT/TestEvidence/screenshots"
rm -f "$ROOT/TestEvidence/logs"/*.log "$ROOT/TestEvidence/logs"/*.txt

set +e
xcodebuild \
  -project MacBox.xcodeproj \
  -scheme MacBox \
  -configuration Debug \
  -destination 'platform=macOS' \
  -derivedDataPath build/DerivedData \
  -resultBundlePath "$RESULT_BUNDLE" \
  test \
  "$@"
STATUS=$?
set -e

if [ -d "$RESULT_BUNDLE" ]; then
  xcrun xcresulttool export attachments --path "$RESULT_BUNDLE" --output-path "$ROOT/TestEvidence/xcresult-attachments" >/dev/null 2>&1 || true
  if [ -f "$ROOT/scripts/export_ui_evidence.py" ]; then
    "$PYTHON_BIN" "$ROOT/scripts/export_ui_evidence.py" || true
  fi
fi

if [ "$STATUS" -eq 0 ]; then
  echo "UI tests passed. Evidence exported under TestEvidence/."
else
  echo "UI tests failed (exit $STATUS). See TestEvidence/ and xcodebuild output above." >&2
fi
exit "$STATUS"
