#!/bin/bash
set -euo pipefail
[[ $# == 2 && -f "$1" && ! -e "$2" ]] || { echo "Expected one DMG and a new .app destination" >&2; exit 1; }
mount=$(mktemp -d)
hdiutil attach "$1" -readonly -nobrowse -mountpoint "$mount"
trap 'hdiutil detach "$mount"' EXIT
ditto "$mount/thesia.app" "$2"
test -x "$2/Contents/MacOS/thesia"
