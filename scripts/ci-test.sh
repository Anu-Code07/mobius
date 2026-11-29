#!/usr/bin/env bash
# Runs inside the emulator step of action.yml: install the app, then `mobius test`.
set -euo pipefail
if [ -n "${MOBIUS_APK:-}" ]; then adb install -r "$MOBIUS_APK"; fi
args=("$MOBIUS_TESTS" --out mobius-results --device emulator-5554)
[ -n "${MOBIUS_APP_ID:-}" ] && args+=(--app "$MOBIUS_APP_ID")
[ -n "${MOBIUS_MODEL:-}" ] && args+=(--model "$MOBIUS_MODEL")
[ "${MOBIUS_APPROVE:-false}" = "true" ] && args+=(--approve-on-emulator)
mobius test "${args[@]}"
