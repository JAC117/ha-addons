#!/usr/bin/env bash
# Starts Garden Manager. Used by the container and works on a desktop too.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

# exec hands signals straight to Python, so stopping the app turns off open valves first.
exec python3 -m app
