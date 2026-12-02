#!/bin/bash
# Rename a Herdr space in the app's sidebar: the space of the terminal this runs in, or --space.
# Usage: rename-space.sh [--space <space id>] <name>
set -euo pipefail

die() { echo "rename-space: $*" >&2; exit 1; }

SPACE="" NAME=""
while [ $# -gt 0 ]; do
  case "$1" in
    --space) SPACE="$2"; shift 2 ;;
    -*) die "unknown argument: $1" ;;
    *) [ -z "$NAME" ] || die "unexpected argument: $1"; NAME="$1"; shift ;;
  esac
done
[ -n "$NAME" ] || die "usage: rename-space.sh [--space <space id>] <name>"
command -v hc >/dev/null 2>&1 || die "hc (herdr-core) not found in PATH"
command -v jq >/dev/null 2>&1 || die "jq not found in PATH"

if [ -z "$SPACE" ]; then
  [ -n "${HC_TERMINAL_ID:-}" ] || die "not inside an hc terminal: pass --space"
  SPACE=$(hc get "$HC_TERMINAL_ID" --json | jq -r '.labels["herdr.space"] // empty')
  [ -n "$SPACE" ] || die "terminal $HC_TERMINAL_ID carries no herdr.space label"
fi

# Naming a space is the app's command, not a label. The app runs here or on a machine this
# core reaches; there the space's id has this machine's name in front, so look the id up.
app() { local m="$1"; shift; if [ -n "$m" ]; then hc exec --on "$m" herdr-app "$@"; else herdr-app "$@"; fi; }
for M in "" $(hc machine ls --json 2>/dev/null | jq -r '.machines[] | select(.state == "connected") | .name'); do
  ID=$(app "$M" ls 2>/dev/null | jq -r --arg sp "$SPACE" '[.spaces[].id | select(. == $sp or endswith("/" + $sp))][0] // empty' 2>/dev/null) || continue
  [ -n "$ID" ] || continue
  app "$M" do space.rename --id "$ID" --name "$NAME" >/dev/null || die "the app refused to rename $ID"
  exit 0
done
die "no Herdr app shows space $SPACE"
