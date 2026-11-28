#!/usr/bin/env bash
# Build the app, generate test data and run every test suite. Exits non-zero on any failure.
set -euo pipefail
cd "$(dirname "$0")/.."
python3 build.py
python3 test/gen_data.py
node test/run.js
for t in maint_test ui ui_new ui_day ui_extras focuser_test mount_test; do
  echo "=== $t"; python3 "test/$t.py"
done
echo "ALL TESTS PASSED"
