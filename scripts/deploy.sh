#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
unset DEBUG
export CI=1 WRANGLER_LOG=warn
exec node --experimental-strip-types scripts/deploy.mjs
