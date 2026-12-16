#!/bin/bash
# Close a worktree space opened by checkout.sh: end every terminal of the space (the Herdr app
# drops a space whose terminals are gone), remove the checkout, and optionally delete the branch.
# Usage: teardown.sh <checkout_path | space_id> [--delete-branch] [--force]
set -euo pipefail

die() { echo "teardown: $*" >&2; exit 1; }

TARGET="" DELETE_BRANCH=0 FORCE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --delete-branch) DELETE_BRANCH=1; shift ;;
    --force) FORCE=1; shift ;;
    -*) die "unknown argument: $1" ;;
    *) [ -z "$TARGET" ] || die "unexpected argument: $1"; TARGET="$1"; shift ;;
  esac
done
[ -n "$TARGET" ] || die "usage: teardown.sh <checkout_path | space_id> [--delete-branch] [--force]"
command -v hc >/dev/null 2>&1 || die "hc (herdr-core) not found in PATH"
command -v jq >/dev/null 2>&1 || die "jq not found in PATH"

# `hc ls` omits labels; `--label` filters server-side and `hc get` shows them.
space_terminals() { hc ls --all --json --label "herdr.space=$1" | jq -r '.terminals[].address'; }
if printf '%s' "$TARGET" | grep -qE '^sp[0-9a-f]{32}$'; then
  SPACES="$TARGET"
  WT_PATH=$(hc ls --all --json --label "herdr.space=$TARGET" | jq -r '[.terminals[].cwd] | first // empty')
  [ -n "$WT_PATH" ] || die "no terminal carries herdr.space=$TARGET"
  WT_PATH=$(git -C "$WT_PATH" rev-parse --show-toplevel 2>/dev/null) || die "cannot resolve the checkout of $TARGET"
else
  [ -d "$TARGET" ] || die "no such directory: $TARGET"
  # Terminals report the path they were started with, which may go through a symlink:
  # match both the logical and the physical form.
  WT_PATH=$(cd "$TARGET" && pwd -L)
  PHYS=$(cd "$TARGET" && pwd -P)
  SPACES=""
  for T in $(hc ls --all --json | jq -r --arg p "$WT_PATH" --arg q "$PHYS" '.terminals[] | select(.cwd == $p or .cwd == $q or (.cwd | startswith($p + "/")) or (.cwd | startswith($q + "/"))) | .address'); do
    SP=$(hc get "$T" --json 2>/dev/null | jq -r '.labels["herdr.space"] // empty')
    [ -z "$SP" ] || SPACES="$SPACES $SP"
  done
  SPACES=$(printf '%s\n' $SPACES | sort -u)
fi

# Refuse early if this is the main checkout; a broken worktree still gets its terminals ended below.
if git -C "$WT_PATH" rev-parse --git-dir >/dev/null 2>&1; then
  [ "$(git -C "$WT_PATH" rev-parse --git-dir)" != "$(git -C "$WT_PATH" rev-parse --git-common-dir)" ] || die "$WT_PATH is the main checkout, not a worktree"
fi

ENDED=0
for SP in $SPACES; do
  for T in $(space_terminals "$SP"); do
    STATE=$(hc get "$T" --json 2>/dev/null | jq -r .state) || continue
    if [ "$STATE" = live ]; then hc kill "$T" --json >/dev/null 2>&1 || true; fi
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      [ "$(hc get "$T" --json 2>/dev/null | jq -r .state)" = finished ] && break
      sleep 1
    done
    hc rm "$T" --json >/dev/null 2>&1 || true
    ENDED=$((ENDED + 1))
  done
done

COMMON=$(git -C "$WT_PATH" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) \
  || die "ended $ENDED terminal(s), but $WT_PATH is no longer a git worktree: delete the directory yourself, then run git worktree prune in the main checkout"
BRANCH=$(git -C "$WT_PATH" rev-parse --abbrev-ref HEAD 2>/dev/null || true)
# Removal does not wait for the files. Deleting a checkout with node_modules takes minutes
# here (250k hard links, each unlink slower the more checkouts share the file), so the folder
# is renamed aside, its entry cleared, and the files go in the background at idle priority.
if [ "$FORCE" != 1 ] && [ -n "$(git -C "$WT_PATH" --no-optional-locks -c core.fsmonitor=false status --porcelain 2>/dev/null)" ]; then
  die "$WT_PATH has uncommitted changes: rerun with --force to discard them"
fi
TRASH="$(dirname "$WT_PATH")/.$(basename "$WT_PATH").removing-$$"
mv "$WT_PATH" "$TRASH" || die "cannot rename $WT_PATH aside"
# git clears the entry of a folder that is gone; if it refuses (a locked worktree), undo.
OUT=$(git --git-dir="$COMMON" worktree remove --force "$WT_PATH" 2>&1) || { mv "$TRASH" "$WT_PATH"; die "git worktree remove failed: $OUT"; }
# In the background: end what still runs in there (hunk --watch outlives its terminal), delete,
# and sweep folders an interrupted removal left more than a day ago. The job gets a session
# of its own before this script returns, so it outlives the terminal or tool call that ran it.
BG='trash=$1
sleep 2
if [ -d /proc/self ]; then
  for p in /proc/[0-9]*; do
    case "$(readlink "$p/cwd" 2>/dev/null)" in "$trash"|"$trash"/*) kill -9 "${p#/proc/}" 2>/dev/null ;; esac
  done
fi
nice -n 19 rm -rf "$trash"
find "$(dirname "$trash")" -maxdepth 1 -name ".*.removing-*" -cmin +1440 -exec nice -n 19 rm -rf {} +'
DETACH=(perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV')
! command -v setsid >/dev/null 2>&1 || DETACH=(setsid)
"${DETACH[@]}" sh -c 'nohup sh -c "$1" sh "$2" </dev/null >/dev/null 2>&1 &' sh "$BG" "$TRASH"
BRANCH_DELETED=false
if [ "$DELETE_BRANCH" = 1 ] && [ -n "$BRANCH" ] && [ "$BRANCH" != HEAD ]; then
  git --git-dir="$COMMON" branch -D "$BRANCH" >/dev/null 2>&1 && BRANCH_DELETED=true
fi

jq -n --arg path "$WT_PATH" --arg branch "$BRANCH" --argjson ended "$ENDED" --argjson deleted "$BRANCH_DELETED" \
  --arg spaces "$(printf '%s' "$SPACES" | tr '\n' ' ')" \
  '{removed_checkout: $path, branch: $branch, branch_deleted: $deleted, terminals_ended: $ended, spaces: ($spaces | split(" ") | map(select(. != "")))}'
