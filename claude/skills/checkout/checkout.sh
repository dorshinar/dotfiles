#!/bin/bash
# Create a git worktree and open it as a Herdr app space through herdr-core (hc).
# Terminals carrying herdr.space/herdr.tab labels are adopted by the app; terminals that
# share a tab label sit side by side. Layout: one tab, Claude (web/) on the left and a shell
# on the right that runs `task install codegen`, prints SETUP-DONE, then starts hunk.
set -euo pipefail

die() { echo "checkout: $*" >&2; exit 1; }

BRANCH="" LABEL="" KIND="" BASE="origin/develop" AGENT_NAME="" WT_PATH="" TASK="" NO_HUNK=0
# Extra arguments for the claude launch. By default bypass mode is offered in the Shift+Tab
# cycle without being on, as the shell alias does (the alias does not reach hc run). Set
# CHECKOUT_CLAUDE_ARGS in your shell profile (empty: none) or pass --claude-args to change it.
CLAUDE_ARGS="${CHECKOUT_CLAUDE_ARGS---allow-dangerously-skip-permissions}"
WORKTREES_DIR="${WORKTREES_DIR:-$HOME/Code/wiz/wiz-worktrees}"
while [ $# -gt 0 ]; do
  case "$1" in
    --branch) BRANCH="$2"; shift 2 ;;
    --label) LABEL="$2"; shift 2 ;;        # the space's name in the app; without it, see LABEL below
    --kind) KIND="$2"; shift 2 ;;          # the group the app's sidebar lists the space in under its repo: Review, Scratch, any other
    --base) BASE="$2"; shift 2 ;;
    --agent-name) AGENT_NAME="$2"; shift 2 ;;
    --path) WT_PATH="$2"; shift 2 ;;
    --task) TASK="$2"; shift 2 ;;          # Claude's first message, sent via hc once idle; "{setup}" expands to the setup terminal
    --claude-args) CLAUDE_ARGS="$2"; shift 2 ;;
    --no-hunk) NO_HUNK=1; shift ;;         # the right pane stays a shell after setup
    --no-focus) shift ;;                    # focusing a space is app-only; kept so old callers work
    -*) die "unknown argument: $1" ;;
    *) [ -z "$BRANCH" ] || die "unexpected argument: $1"; BRANCH="$1"; shift ;;
  esac
done

[ -n "$BRANCH" ] || die "usage: checkout.sh <branch> [--label TEXT] [--kind GROUP] [--base REF] [--agent-name NAME] [--path PATH] [--task TEXT] [--claude-args ARGS] [--no-hunk]"
# "{now}" in the branch becomes MMDD-HHMM. The caller cannot write $(date ...) itself: a
# call with a command substitution stays in Claude Code's sandbox, where git worktree add fails.
BRANCH="${BRANCH//\{now\}/$(date +%m%d-%H%M)}"
# Without --label, a ticket branch names its space by the first words after the ticket ID
# (WZ-123-fix-login-redirect: "Fix login redirect"); any other branch keeps the app's own name,
# the checkout folder.
if [ -z "$LABEL" ]; then
  LABEL=$(printf '%s' "$BRANCH" | sed -nE 's/^[A-Z]+-[0-9]+-//p' | tr '-' ' ' | cut -d' ' -f1-4)
  [ -z "$LABEL" ] || LABEL="$(printf %s "${LABEL:0:1}" | tr '[:lower:]' '[:upper:]')${LABEL:1}"
fi
command -v hc >/dev/null 2>&1 || die "hc (herdr-core) not found in PATH"
command -v jq >/dev/null 2>&1 || die "jq not found in PATH"
# hc resolves a bare program name on the core's PATH, which can lack ~/.local/bin when the
# core was started by systemd; resolve claude here, on the caller's PATH.
CLAUDE_BIN=$(command -v claude) || die "claude not found in PATH"
hc server status --json >/dev/null 2>&1 || die "herdr-core is not running"

AGENT_NAME="${AGENT_NAME:-$(printf '%s' "$BRANCH" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9_-' '-' | cut -c1-32)}"
printf '%s' "$AGENT_NAME" | grep -qE '^[a-z0-9][a-z0-9_-]{0,31}$' || die "agent name must be 1-32 of a-z 0-9 - _: $AGENT_NAME"
REPO_ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || die "not inside a git repository"

if [ -z "$WT_PATH" ]; then
  SHORT=$(printf '%s' "$BRANCH" | grep -oE '^[A-Z]+-[0-9]+' | tr '[:upper:]' '[:lower:]' || true)
  WT_PATH="$WORKTREES_DIR/$(basename "$REPO_ROOT")/${SHORT:-$(printf '%s' "$BRANCH" | tr '[:upper:]' '[:lower:]')}"
  CANDIDATE="$WT_PATH" N=2
  while [ -e "$WT_PATH" ]; do WT_PATH="$CANDIDATE-$N"; N=$((N + 1)); done
fi
[ ! -e "$WT_PATH" ] || die "path exists: $WT_PATH"

# An existing branch (local or on origin) is reused as-is; anything else branches off BASE.
ADD=(git -C "$REPO_ROOT" worktree add)
if git -C "$REPO_ROOT" show-ref --verify --quiet "refs/heads/$BRANCH"; then
  ADD+=("$WT_PATH" "$BRANCH")
elif git -C "$REPO_ROOT" show-ref --verify --quiet "refs/remotes/origin/$BRANCH"; then
  ADD+=(--track -b "$BRANCH" "$WT_PATH" "origin/$BRANCH")
else
  case "$BASE" in origin/*) git -C "$REPO_ROOT" fetch --quiet origin "${BASE#origin/}" || die "failed to fetch $BASE" ;; esac
  ADD+=(--no-track -b "$BRANCH" "$WT_PATH" "$BASE")
fi
OUT=$("${ADD[@]}" 2>&1) || die "git worktree add failed: $OUT"
ROOT="$WT_PATH"
WEB="$ROOT/web"
[ -d "$WEB" ] || die "no web/ directory in $ROOT"

SPACE="sp$(openssl rand -hex 16)"
TAB="tb$(openssl rand -hex 16)"
# Every terminal of the space carries the kind, so the sidebar can put the worktree in its group.
KIND_LABEL=()
# The group name is case-sensitive in the sidebar, so "review" and "Review" would be two groups.
# tr, not ${KIND^}: /bin/bash on macOS is 3.2.
[ -z "$KIND" ] || KIND="$(printf %s "${KIND:0:1}" | tr '[:lower:]' '[:upper:]')${KIND:1}"
[ -z "$KIND" ] || KIND_LABEL=(--label "kind=$KIND")

# A shell pane: hc starts the machine's shell; the command is typed into it like the TUI did,
# so the pane stays a shell afterwards (hc --keep only covers lost programs, not exits).
shell_pane() { local tab="$1"; shift; hc run --bg --no-parent --json --cwd "$WEB" --label "herdr.space=$SPACE" --label "herdr.tab=$tab" "${KIND_LABEL[@]}" "$@" | jq -r .address; }
type_into() { local t="$1" cmd="$2" n; for n in 1 2 3 4 5; do hc send "$t" "$cmd" >/dev/null 2>&1 && return 0; sleep 1; done; return 1; }

# The setup shell gets a name so Claude's task can refer to it before it exists; Claude is
# started first so it is the tab's left pane.
SETUP_NAME="setup-$(printf '%s' "$AGENT_NAME" | cut -c1-26)"
TASK="${TASK//\{setup\}/$SETUP_NAME}"
RUN=(hc run --bg --no-parent --json --name "$AGENT_NAME" --cwd "$WEB" --label "herdr.space=$SPACE" --label "herdr.tab=$TAB" "${KIND_LABEL[@]}" -- "$CLAUDE_BIN")
read -ra CA <<<"$CLAUDE_ARGS"
[ "${#CA[@]}" -eq 0 ] || RUN+=("${CA[@]}")
LAUNCH=$("${RUN[@]}" 2>&1) || die "failed to start claude agent: $LAUNCH"
CLAUDE=$(jq -r .address <<<"$LAUNCH")

# The app places adopted terminals in the order it discovers them. Wait until Claude's pane
# exists (the app stamps a `where` label on adoption) so the next terminal lands to its right.
for _ in 1 2 3 4 5 6 7 8 9 10; do
  [ -n "$(hc get "$CLAUDE" --json 2>/dev/null | jq -r '.labels.where // empty')" ] && break
  sleep 0.5
done

SETUP=$(shell_pane "$TAB" --name "$SETUP_NAME") || die "cannot open setup shell"
# trailing read drains OSC/CPR query replies that tools emit but exit before consuming
SETUP_CMD="task install codegen && echo SETUP-DONE; sleep 1; while read -rs -t 0.2 -k 1 _; do :; done"
[ "$NO_HUNK" = 1 ] || SETUP_CMD="$SETUP_CMD; hunk diff --watch"
type_into "$SETUP" "$SETUP_CMD" || die "setup shell did not accept input"

# Naming a space is the app's command, not a label. The app runs here or on a machine this
# core reaches; there the space's id has this machine's name in front, so look the id up.
# Best effort: a space the app has not adopted keeps the folder name.
app() { local m="$1"; shift; if [ -n "$m" ]; then hc exec --on "$m" herdr-app "$@"; else herdr-app "$@"; fi; }
SPACE_NAME=""
if [ -n "$LABEL" ]; then
  for M in "" $(hc machine ls --json 2>/dev/null | jq -r '.machines[] | select(.state == "connected") | .name'); do
    ID=$(app "$M" ls 2>/dev/null | jq -r --arg sp "$SPACE" '[.spaces[].id | select(. == $sp or endswith("/" + $sp))][0] // empty' 2>/dev/null) || continue
    [ -n "$ID" ] || continue
    app "$M" do space.rename --id "$ID" --name "$LABEL" >/dev/null 2>&1 && SPACE_NAME="$LABEL"
    break
  done
fi

# The task goes in through hc once Claude reports idle (its SessionStart hook sets the state),
# never as a command-line prompt: hc then confirms delivery in its JSON, refuses to type into a
# blocked Claude (folder-trust prompt), and can never produce a second copy. Claude's boot
# overlapped with the setup pane above, so the wait is usually already over.
TASK_SENT="n/a"
if [ -n "$TASK" ]; then
  TASK_SENT=false
  for _ in $(seq 1 60); do
    [ "$(hc get "$CLAUDE" --json 2>/dev/null | jq -r '.status.state // empty')" = idle ] && break
    sleep 0.5
  done
  # A slash-command task goes in without hc's sender identity: hc would open the message with
  # an <hc from=...> tag, and Claude Code runs a slash command only when it opens the message
  # (the one way to start a skill that has disable-model-invocation).
  SEND=(hc send)
  case "$TASK" in /*) SEND=(env -u HC_TERMINAL_ID -u HC_SCOPE hc send) ;; esac
  SENT=$("${SEND[@]}" "$CLAUDE" "$TASK" --if idle --json 2>/dev/null) && [ "$(jq -r '.started // false' <<<"$SENT")" = true ] && TASK_SENT=true
fi

HUNK=""
[ "$NO_HUNK" = 1 ] || HUNK="$SETUP"

jq -n --arg sp "$SPACE" --arg root "$ROOT" --arg branch "$BRANCH" --arg agent "$AGENT_NAME" \
  --arg claude "$CLAUDE" --arg hunk "$HUNK" --arg setup "$SETUP" --arg sent "$TASK_SENT" --arg name "$SPACE_NAME" \
  '{space_id: $sp, space_name: (if $name == "" then null else $name end), checkout_path: $root, branch: $branch, agent_name: $agent,
    terminals: {claude: $claude, hunk: (if $hunk == "" then null else $hunk end), setup: $setup},
    task_sent: (if $sent == "true" then true elif $sent == "false" then false else null end),
    setup_done_marker: "SETUP-DONE",
    wait_for_setup: ("hc read " + $setup + " | grep -q SETUP-DONE || hc wait " + $setup + " --output SETUP-DONE"),
    teardown: ("~/.claude/skills/checkout/teardown.sh " + $root + " --delete-branch")}'
