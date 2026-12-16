#!/bin/bash
# Open a Herdr review space for every open PR that asks for my review directly (not through a
# team) and touches what I review: frontend code and the GraphQL schema, never backend code.
# Its Claude agent runs pr-review and the thermo-nuclear review, gives one report for both in
# chat and waits: nothing reaches GitHub without my word in that space. A second agent beside
# it prepares a tour of the PR (pr-tour).
#
# Usage: review-queue.sh --start     run the loop in a Herdr terminal of its own (once)
#        review-queue.sh --loop      the loop itself: a pass every 15 minutes in working hours,
#                                    every 2 hours outside them
#        review-queue.sh [--dry-run] one pass
#
# A PR is skipped while its branch is checked out in any worktree, and when a space was
# already opened for its current head commit: a review I closed reopens only after a push.
# A space opened here follows its PR for as long as both are open, and the sidebar lists it
# by whose move it is: in "To review" while the PR asks for my review, where its agent is told
# of new commits and decides what they deserve, and in "With author" once I reviewed it, where
# pushes go untold until the author asks again. It is closed once I approved the PR, unless
# the author asked again since, or it is merged or closed, and its checkout is clean.
set -euo pipefail

log() { echo "review-queue: $*"; }
die() { echo "review-queue: $*" >&2; exit 1; }

# The core's PATH can lack ~/.local/bin (hc, claude) when systemd started it.
PATH="$HOME/.local/bin:$PATH"
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SELF="$HERE/$(basename "${BASH_SOURCE[0]}")"
REPO_DIR="${REVIEW_QUEUE_REPO:-$HOME/wiz-sec/wiz}"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/review-queue"
LOOP_TERMINAL=review-queue
LOOP_EVERY=900
LOOP_EVERY_OFF=7200
LOOP_TZ=Asia/Jerusalem
GROUP_MINE="To review"
GROUP_AUTHOR="With author"

# Program resume (OSC 7577, https://www.superlogical.com/rex/docs/build/program-resume): the
# terminal remembers this command line, so hc brings the loop back in a kept terminal it lost.
report_resume() {
  [ -n "${OSC7577_TOKEN:-}" ] || return 0
  local body mac
  b64() { printf %s "$1" | base64 | tr -d '\n'; }
  body="pid=$$:time=$(date +%s):argv=$(b64 "$SELF"),$(b64 --loop):cwd=$(b64 "$REPO_DIR")"
  mac=$(printf %s "$body:$OSC7577_TOKEN" | sha256sum | cut -d' ' -f1)
  printf '\033]7577;%s:mac=%s\033\\' "$body" "$mac" >/dev/tty
  # the passes below are children, and the token is this program's alone
  unset OSC7577_TOKEN
}

loop() {
  local last=0 now every day hour
  report_resume
  log "a pass every $((LOOP_EVERY / 60)) minutes Sun-Thu 09:00-19:00 $LOOP_TZ, every $((LOOP_EVERY_OFF / 3600)) hours otherwise. Enter runs one now, ctrl+c stops the loop."
  while :; do
    now=$(date +%s) day=$(TZ=$LOOP_TZ date +%u) hour=$(TZ=$LOOP_TZ date +%H)
    every=$LOOP_EVERY_OFF
    if [ "$day" != 5 ] && [ "$day" != 6 ] && [ "$hour" -ge 9 ] && [ "$hour" -lt 19 ]; then every=$LOOP_EVERY; fi
    if [ $((now - last)) -ge "$every" ]; then
      last=$now
      log "pass at $(TZ=$LOOP_TZ date +%H:%M)"
      "$SELF" || log "the pass failed"
    fi
    # Waking every minute keeps the first pass of a working day on time after a 2 hour wait.
    # Enter ends the wait and forces a pass. Without a keyboard read fails at once, so sleep.
    if read -r -t 60 _; then last=0; elif [ $? -le 128 ]; then sleep 60; fi
  done
}

start_loop() {
  local space tab
  command -v hc >/dev/null 2>&1 || die "hc (herdr-core) not found in PATH"
  if [ "$(hc get "$LOOP_TERMINAL" --json 2>/dev/null | jq -r .state)" = live ]; then log "the loop already runs in terminal $LOOP_TERMINAL"; return; fi
  space="sp$(openssl rand -hex 16)" tab="tb$(openssl rand -hex 16)"
  hc run --bg --no-parent --keep --json --name "$LOOP_TERMINAL" --cwd "$REPO_DIR" \
    --label "herdr.space=$space" --label "herdr.tab=$tab" --label kind=Review -- "$SELF" --loop >/dev/null \
    || die "cannot start terminal $LOOP_TERMINAL"
  # the app names a space only once it has adopted it, which it marks with a `where` label
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    [ -z "$(hc get "$LOOP_TERMINAL" --json 2>/dev/null | jq -r '.labels.where // empty')" ] || break
    sleep 0.5
  done
  "$HERE/rename-space.sh" --space "$space" "Review queue" >/dev/null 2>&1 || log "the app did not take the space's name"
  log "the loop runs in terminal $LOOP_TERMINAL"
}

DRY_RUN=0
case "${1:-}" in
  "") ;;
  --dry-run) DRY_RUN=1 ;;
  --loop) loop ;;
  --start) start_loop; exit 0 ;;
  *) die "usage: review-queue.sh [--start | --loop | --dry-run]" ;;
esac

mkdir -p "$STATE_DIR"
exec 9>"$STATE_DIR/lock"
flock -n 9 || { log "the previous pass is still going"; exit 0; }
cd "$REPO_DIR" || die "no such directory: $REPO_DIR"
REPO=$(gh repo view --json nameWithOwner --jq .nameWithOwner) || die "cannot resolve the GitHub repository of $REPO_DIR"

# What I review is pr-review's own scope for the repo, so the queue and the skill cannot disagree.
PLUGIN_DIR=$(jq -er '.plugins["frontend-skills@frontend-shared-knowledge"][0].installPath' ~/.claude/plugins/installed_plugins.json) \
  || die "the frontend-skills plugin is not installed"
SCOPE_GLOBS=$(jq -er --arg repo "$REPO" '.[$repo].review[]' "$PLUGIN_DIR/skills/pr-review/knowledge/scope.json") \
  || die "pr-review has no review scope for $REPO"
SCOPE_DIRS=()
while IFS= read -r GLOB; do
  case "$GLOB" in
    */\*\*) SCOPE_DIRS+=("${GLOB%\*\*}") ;;
    *) die "review scope $GLOB is not a <folder>/** glob" ;;
  esac
done <<<"$SCOPE_GLOBS"
in_scope() {
  local files file dir
  files=$(gh api --paginate "repos/$REPO/pulls/$1/files" --jq '.[].filename') || die "cannot list the files of PR #$1"
  while IFS= read -r file; do
    for dir in "${SCOPE_DIRS[@]}"; do [ "${file#"$dir"}" = "$file" ] || return 0; done
  done <<<"$files"
  return 1
}

RULES="Your review covers the frontend and the GraphQL schema only: files under ${SCOPE_DIRS[*]}. You may read backend code to verify a frontend or schema claim, as pr-review allows, and that is all it is for: no finding, comment or report line about any other path, do not take backend code as precedent or as best practice, and never drop or soften a finding because of how the backend is implemented. Post nothing to GitHub, and leave files and commits untouched, until I say in this chat what to post. Keep Bash calls plain, with no heredocs or inline scripts, write files with the Write tool, and tell every subagent the same. These rules belong to this review: save none of them to memory."
# One report for the reviews together, so I read a verdict and one list, not two reports to merge.
REPORT="Give me one report in this chat, combined across the reviews you ran, under these four headings and with nothing before or after them. VERDICT: approve or request changes, one verdict for the PR, and why in one sentence. ISSUES TO RAISE: one numbered list of the findings of all the reviews that are not on the PR yet, the most severe first, a finding two reviews made listed once; each is file:line, what is wrong and what to ask the author for, in two lines at most. UNRESOLVED ISSUES: the review comments I wrote on the PR myself that the head commit does not fix, one line each, with the author's answer when there is one. RESOLVED ISSUES: the review comments I wrote on the PR myself, and your earlier findings I have not posted, that the head commit fixes, one line each. Write None under a heading that has nothing. Comments on the PR from Cursor Bugbot, any other bot or another reviewer are the author's to handle and no part of this report, under any heading: name one only on an item of mine or yours that it contradicts or strengthens. CI results, the draft state and whether the PR can merge are between the author and their PR: they are no part of this report either, and the verdict does not rest on them."
ME=$(gh api user --jq .login) || die "cannot read my GitHub login"
# The PR asks for my review by name: it takes a `gh pr view --json reviewRequests`. GitHub
# drops the request when I submit a review, and puts it back when the author asks again.
requested_of_me() { jq -e --arg me "$ME" 'any(.reviewRequests[]; .login == $me)' <<<"$1" >/dev/null; }
# My latest review of the PR is an approval: it takes a `gh pr view --json latestReviews`.
approved_by_me() { jq -e --arg me "$ME" 'any(.latestReviews[]; .author.login == $me and .state == "APPROVED")' <<<"$1" >/dev/null; }
FAILED=0
fail() { log "$*"; FAILED=1; }
# Git reaches GitHub through the ssh agent my laptop forwards, and hangs while it sleeps: a
# fetch that gets no answer ends this pass's fetching, and a later pass tries again.
GIT_DOWN=0
fetch_branch() {
  [ "$GIT_DOWN" = 0 ] || return 1
  timeout 120 git fetch --quiet origin "+refs/heads/$1:refs/remotes/origin/$1" && return
  [ $? != 124 ] || { GIT_DOWN=1; log "git does not answer, so nothing is fetched on this pass"; }
  return 1
}
# update_state <state file> <jq arguments and filter>
update_state() { local file="$1"; shift; jq "$@" "$file" >"$file.new" && mv "$file.new" "$file"; }

# The sidebar lists a space in the group its terminals' kind label names, so every terminal
# of the space gets it, the finished ones too. A group I moved the space to by hand in the
# app wins over the label.
set_group() {
  local pr="$1" state_file="$2" group="$3" space terminals terminal
  [ "$(jq -r .group "$state_file")" != "$group" ] || return 0
  space=$(jq -r '.space_id // empty' "$state_file")
  [ -n "$space" ] || return 0
  if [ "$DRY_RUN" = 1 ]; then log "#$pr would move to $group"; return; fi
  terminals=$(hc ls --all --json --label "herdr.space=$space" | jq -r '.terminals[].address') || { fail "#$pr failed: cannot list the terminals of its space"; return; }
  for terminal in $terminals; do
    hc label "$terminal" "kind=$group" >/dev/null || { fail "#$pr failed: cannot label terminal $terminal"; return; }
  done
  update_state "$state_file" --arg group "$group" '.group = $group'
  log "#$pr moved to $group"
}

# The PR of an open space has new commits: tell its agent, which owns what happens next.
notify_push() {
  local pr="$1" state_file="$2" branch old new agent agent_state task
  branch=$(jq -r .branch "$state_file")
  old=$(jq -r .head_sha "$state_file")
  # A space I opened by hand and gave to the queue names its own agent in its state file.
  agent=$(jq -r --arg pr "$pr" '.agent // "review-\($pr)"' "$state_file")
  if [ "$DRY_RUN" = 1 ]; then log "#$pr has new commits: would tell its agent"; return; fi
  # A message typed into a working agent would cut into its review, so this waits for it.
  agent_state=$(hc get "$agent" --json 2>/dev/null | jq -r 'select(.state == "live") | .status.state // empty') || agent_state=""
  case "$agent_state" in
    idle | done) ;;
    *) log "#$pr has new commits, its agent is ${agent_state:-gone}: telling it waits"; return ;;
  esac
  fetch_branch "$branch" || { fail "#$pr failed: cannot fetch $branch"; return; }
  new=$(git rev-parse "origin/$branch")
  if in_scope "$pr"; then
    task="PR #$pr has new commits: origin/$branch moved from ${old:0:12} to ${new:0:12}, already fetched. What happens next is yours. Move this checkout to the new head: git merge --ff-only origin/$branch, or git reset --hard origin/$branch when the author rewrote the branch and the checkout holds nothing of its own. Reinstall dependencies when the lockfile changed. Then decide what the push deserves: nothing when it touches no file in your scope or only merges the base branch, a review of what changed since ${old:0:12} when it is a small fix, the full cycle of pr-review and the thermo review otherwise. Check your findings I have not posted against the new head before you carry them over. $REPORT When the push deserves nothing, say so in one line instead. Then stop and wait for me. $RULES"
    hc send "$agent" "$task" --json >/dev/null || { fail "#$pr failed: cannot reach its agent $agent"; return; }
    log "#$pr has new commits: told $agent about ${new:0:12}"
  else
    log "#$pr has new commits, with nothing I review: $agent is not told"
  fi
  update_state "$state_file" --arg sha "$new" '.head_sha = $sha'
}

# The PR of an open space is done: delete the space. Removing a checkout takes minutes, so
# it goes on in the background past the end of the pass, and reports when it is over. The
# state file goes on a later pass, once the checkout is gone.
delete_space() {
  local pr="$1" state_file="$2" why="$3" wt started out
  wt=$(jq -r .checkout_path "$state_file")
  if [ "$DRY_RUN" = 1 ]; then log "#$pr is $why: would delete $wt"; return; fi
  (
    # The pass's lock is not this job's to hold. Its own lock, on the state file, is held to
    # the end of the removal, so a later pass does not start a second one.
    exec 9>&- 8<"$state_file"
    flock -n 8 || exit 0
    log "#$pr is $why: deleting $wt"
    started=$(date +%s)
    # teardown refuses a checkout with uncommitted changes; the space then stays until I close it
    if ! out=$("$HERE/teardown.sh" "$wt" --delete-branch 2>&1 >/dev/null); then
      log "#$pr is not deleted: ${out#teardown: }"; exit 0
    fi
    # teardown renames the checkout aside and leaves its files to a job of its own
    while compgen -G "$(dirname "$wt")/.$(basename "$wt").removing-*" >/dev/null; do sleep 5; done
    log "#$pr is deleted: $wt, after $(( ($(date +%s) - started) / 60 )) min"
  ) &
}

for STATE_FILE in "$STATE_DIR"/*.json; do
  [ -e "$STATE_FILE" ] || continue
  PR=$(jq -r .pr "$STATE_FILE")
  WT=$(jq -r .checkout_path "$STATE_FILE")
  LIVE=$(gh pr view "$PR" --repo "$REPO" --json state,headRefOid,reviewRequests,latestReviews,title) || die "cannot read PR #$PR"
  DONE=$(jq -r .state <<<"$LIVE")
  if [ "$DONE" = OPEN ] && approved_by_me "$LIVE" && ! requested_of_me "$LIVE"; then DONE="approved by me"; fi
  if [ "$DONE" = OPEN ]; then
    # Naming a space takes the Herdr app, which is out of reach while my laptop sleeps: a
    # space opened then shows its folder until a later pass gets the name through.
    if [ "$DRY_RUN" != 1 ] && [ "$(jq -r .title_set "$STATE_FILE")" = false ] \
      && "$HERE/rename-space.sh" --space "$(jq -r .space_id "$STATE_FILE")" "$(jq -r .title <<<"$LIVE")" >/dev/null 2>&1; then
      update_state "$STATE_FILE" '.title_set = true'
      log "#$PR: its space has its title now"
    fi
    # Without its checkout the space is one I closed: the queue below reopens it after a push.
    [ -d "$WT" ] || continue
    # A push to a PR that is with its author goes untold, and head_sha stays at the commit
    # last reviewed: once the author asks for my review again, the agent hears of all of it.
    if ! requested_of_me "$LIVE"; then set_group "$PR" "$STATE_FILE" "$GROUP_AUTHOR"; continue; fi
    set_group "$PR" "$STATE_FILE" "$GROUP_MINE"
    [ "$(jq -r .headRefOid <<<"$LIVE")" = "$(jq -r .head_sha "$STATE_FILE")" ] || notify_push "$PR" "$STATE_FILE"
    continue
  fi
  if [ -d "$WT" ]; then
    delete_space "$PR" "$STATE_FILE" "$DONE"
  elif [ "$DRY_RUN" != 1 ]; then
    rm "$STATE_FILE"
  fi
done

QUEUE=$(gh search prs "user-review-requested:@me" --repo "$REPO" --state open --limit 100 --json number --jq '.[].number') \
  || die "cannot list the PRs that wait on my review"
CHECKED_OUT=$(git worktree list --porcelain | sed -n 's#^branch refs/heads/##p')

for PR in $QUEUE; do
  INFO=$(gh pr view "$PR" --repo "$REPO" --json title,url,headRefName,headRefOid,baseRefName,isCrossRepository) || die "cannot read PR #$PR"
  BRANCH=$(jq -r .headRefName <<<"$INFO")
  SHA=$(jq -r .headRefOid <<<"$INFO")
  TITLE=$(jq -r .title <<<"$INFO")
  URL=$(jq -r .url <<<"$INFO")
  BASE=$(jq -r .baseRefName <<<"$INFO")
  STATE_FILE="$STATE_DIR/$PR.json"

  if grep -qxF "$BRANCH" <<<"$CHECKED_OUT"; then log "#$PR skipped: $BRANCH is checked out"; continue; fi
  if [ -e "$STATE_FILE" ] && [ "$(jq -r .head_sha "$STATE_FILE")" = "$SHA" ]; then log "#$PR skipped: already opened at ${SHA:0:12}"; continue; fi
  if [ "$(jq -r .isCrossRepository <<<"$INFO")" = true ]; then log "#$PR skipped: its branch lives in a fork"; continue; fi
  if ! in_scope "$PR"; then log "#$PR skipped: it touches nothing I review"; continue; fi
  if [ "$DRY_RUN" = 1 ]; then log "#$PR would open: $BRANCH"; continue; fi

  fetch_branch "$BRANCH" || { fail "#$PR failed: cannot fetch $BRANCH"; continue; }
  # checkout.sh reuses a local branch as it is. One left from an earlier checkout moves up to
  # origin; one with commits origin lacks is my work, so it stays.
  if git show-ref --verify --quiet "refs/heads/$BRANCH"; then
    if ! git merge-base --is-ancestor "$BRANCH" "origin/$BRANCH"; then log "#$PR skipped: local $BRANCH has commits origin lacks"; continue; fi
    git branch --quiet -f "$BRANCH" "origin/$BRANCH"
  fi

  TASK="Review PR #$PR \"$TITLE\" ($URL) for me. This worktree is the PR's branch at its head commit; the change under review is git diff origin/$BASE...HEAD -- ${SCOPE_DIRS[*]} and nothing else. Run two reviews: the frontend-skills:pr-review skill on PR #$PR, up to its confirmation step, and the frontend-skills:thermo-nuclear-code-quality-review skill on the same change, in a subagent while pr-review runs. $REPORT Then stop and wait for me. $RULES Before anything that needs dependencies or generated code, run: hc read {setup} | grep -q SETUP-DONE || hc wait {setup} --output SETUP-DONE"
  # The tour agent sits right of the review agent; setup then runs in the space's second tab.
  WS=$("$HERE/checkout.sh" "$BRANCH" --kind Review --label "$TITLE" --agent-name "review-$PR" \
    --claude-args "--dangerously-skip-permissions" --task "$TASK" \
    --side-agent "tour-$PR" --side-task "/pr-tour $PR") || { fail "#$PR failed: checkout.sh did not open a space"; continue; }
  WT=$(jq -r .checkout_path <<<"$WS")
  # checkout.sh names the space seconds after creating it, which can be before the app has
  # it. By now Claude has started and taken its task, so a second try usually lands.
  TITLE_SET=$(jq -r '.space_name != null' <<<"$WS")
  [ "$TITLE_SET" = true ] || ! "$HERE/rename-space.sh" --space "$(jq -r .space_id <<<"$WS")" "$TITLE" >/dev/null 2>&1 || TITLE_SET=true
  # The commit the checkout landed on, which a push since the PR was read makes newer than SHA.
  jq -n --argjson pr "$PR" --arg sha "$(git -C "$WT" rev-parse HEAD)" --arg branch "$BRANCH" --arg wt "$WT" --argjson ws "$WS" --argjson title_set "$TITLE_SET" \
    '{pr: $pr, head_sha: $sha, branch: $branch, checkout_path: $wt, space_id: $ws.space_id, title_set: $title_set}' >"$STATE_FILE"
  # checkout.sh opens it as a Review space, which is what lets its setup shell exit.
  set_group "$PR" "$STATE_FILE" "$GROUP_MINE"
  log "#$PR opened: $BRANCH in $WT (task sent: $(jq -r .task_sent <<<"$WS"), tour sent: $(jq -r .side_task_sent <<<"$WS"))"
done

exit "$FAILED"
