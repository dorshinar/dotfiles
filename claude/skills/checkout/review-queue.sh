#!/bin/bash
# Open a Herdr review space for every open PR that asks for my review directly (not through a
# team), is not a draft, and touches what I review: frontend code and the GraphQL schema, never
# backend code.
# Its Claude agent runs pr-review and the thermo-nuclear review, gives one report for both in
# chat and waits: nothing reaches GitHub without my word in that space. A second agent beside
# it prepares a tour of the PR (pr-tour).
# A PR devbot wrote gets a harder review that goes out without me: its agent requests
# changes on the PR as soon as the review is done, and never approves.
#
# Usage: review-queue.sh --start     run the loop in a Herdr terminal of its own (once)
#        review-queue.sh --loop      the loop itself: a pass every minute in working hours,
#                                    every 2 hours outside them
#        review-queue.sh [--dry-run] one pass
#        review-queue.sh --with-author <PR>   list the PR's space under "With author" now
#
# A PR is skipped while its branch is checked out in any worktree, and when a space was
# already opened for its current head commit: a review I closed reopens only after a push.
# A space opened here follows its PR for as long as both are open, and the sidebar lists it
# by whose move it is: in "To review" while the PR asks for my review, where its agent is told
# of new commits and decides what they deserve, and in "With author" once I reviewed it or
# while it is a draft, where pushes go untold until the author asks again or marks it ready.
# It is closed once I approved the PR, unless the author asked again since, or it is merged
# or closed, and its checkout is clean.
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
LOOP_EVERY=60
LOOP_EVERY_OFF=7200
LOOP_TZ=Asia/Jerusalem
GROUP_MINE="To review"
GROUP_AUTHOR="With author"
# GitHub's login of the devbot app, the author of the PRs an agent wrote.
DEVBOT=wiz-devbot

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
  local last=0 now every day hour wait
  report_resume
  log "a pass every $((LOOP_EVERY / 60)) min Sun-Thu 09:00-19:00 $LOOP_TZ, every $((LOOP_EVERY_OFF / 3600)) hours otherwise. Enter runs one now, ctrl+c stops the loop."
  while :; do
    now=$(date +%s) day=$(TZ=$LOOP_TZ date +%u) hour=$(TZ=$LOOP_TZ date +%H)
    every=$LOOP_EVERY_OFF
    if [ "$day" != 5 ] && [ "$day" != 6 ] && [ "$hour" -ge 9 ] && [ "$hour" -lt 19 ]; then every=$LOOP_EVERY; fi
    if [ $((now - last)) -ge "$every" ]; then
      last=$now
      log "pass at $(TZ=$LOOP_TZ date +%H:%M)"
      "$SELF" || log "the pass failed"
    fi
    # The wait ends when the next pass is due, counted from the start of the last one, and
    # after a minute at most: that keeps the first pass of a working day on time after a 2
    # hour wait. Enter ends the wait and forces a pass. Without a keyboard read fails at
    # once, so sleep.
    wait=$((last + every - $(date +%s)))
    [ "$wait" -ge 1 ] || wait=1
    [ "$wait" -le 60 ] || wait=60
    if read -r -t "$wait" _; then last=0; elif [ $? -le 128 ]; then sleep "$wait"; fi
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

FAILED=0
fail() { log "$*"; FAILED=1; }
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

# The review agent runs this right after it submitted my request for changes, so the space
# changes groups at once and not on the next pass. A pass that is going may hold GitHub's
# older answer and move the space back, so this waits for it to end.
with_author() {
  local pr="$1" state_file="$STATE_DIR/$1.json"
  [[ "$pr" =~ ^[0-9]+$ ]] || die "usage: review-queue.sh --with-author <PR number>"
  [ -e "$state_file" ] || die "no review space is open for PR #$pr"
  exec 9>"$STATE_DIR/lock"
  flock -w 90 9 || { log "a pass is still going: the next one moves #$pr"; exit 0; }
  set_group "$pr" "$state_file" "$GROUP_AUTHOR"
  exit "$FAILED"
}

DRY_RUN=0
case "${1:-}" in
  "") ;;
  --dry-run) DRY_RUN=1 ;;
  --loop) loop ;;
  --start) start_loop; exit 0 ;;
  --with-author) with_author "${2:-}" ;;
  *) die "usage: review-queue.sh [--start | --loop | --dry-run | --with-author <PR>]" ;;
esac

mkdir -p "$STATE_DIR"
exec 9>"$STATE_DIR/lock"
flock -n 9 || { log "the previous pass is still going"; exit 0; }
cd "$REPO_DIR" || die "no such directory: $REPO_DIR"

# One GraphQL call answers all a pass asks GitHub about pull requests: the repository's name,
# my login, the open PRs that ask for my review and are not drafts, and every PR that has a
# state file. gh fills {owner} and {repo} from the checkout. A pass starts a process for a
# handful of things, not for each field of each PR: the box makes a new process slow, and a
# pass comes every minute.
STATE_FILES=("$STATE_DIR"/*.json)
[ -e "${STATE_FILES[0]}" ] || STATE_FILES=()
TRACKED=""
[ ${#STATE_FILES[@]} = 0 ] || TRACKED=$(jq -r '"pr\(.pr): pullRequest(number: \(.pr)) { state isDraft headRefOid title author { login } reviewRequests(first: 100) { nodes { requestedReviewer { ... on User { login } } } } latestReviews(first: 100) { nodes { author { login } state } } }"' "${STATE_FILES[@]}")
GITHUB=$(gh api graphql -F owner='{owner}' -F repo='{repo}' -F search='repo:{owner}/{repo} is:pr is:open draft:false user-review-requested:@me' \
  -f query="query(\$owner: String!, \$repo: String!, \$search: String!) { viewer { login } search(query: \$search, type: ISSUE, first: 100) { nodes { ... on PullRequest { number title url headRefName headRefOid baseRefName isCrossRepository author { login } } } } repository(owner: \$owner, name: \$repo) { nameWithOwner $TRACKED } }" \
  --jq '.data | {me: .viewer.login, repo: .repository.nameWithOwner, queue: .search.nodes, tracked: (.repository | del(.nameWithOwner))}') \
  || die "cannot read the pull requests of $REPO_DIR from GitHub"
REPO=$(jq -r .repo <<<"$GITHUB")
# The fields of a line jq writes for the loops below. Not a tab: read drops an empty field
# between two of those.
SEP=$'\x1f'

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

SCOPE_RULE="Your review covers the frontend and the GraphQL schema only: files under ${SCOPE_DIRS[*]}. You may read backend code to verify a frontend or schema claim, as pr-review allows, and that is all it is for: no finding, comment or report line about any other path, do not take backend code as precedent or as best practice, and never drop or soften a finding because of how the backend is implemented."
WITH_AUTHOR="run $SELF --with-author with the PR's number, once: it moves this space to the sidebar's With author group."
HOUSE_RULES="Keep Bash calls plain, with no heredocs or inline scripts, write files with the Write tool, and tell every subagent the same. These rules belong to this review: save none of them to memory."
RULES="$SCOPE_RULE Post nothing to GitHub, and leave files and commits untouched, until I say in this chat what to post. When I told you to request changes and that review is submitted, $WITH_AUTHOR $HOUSE_RULES"
# One report for the reviews together, so I read a verdict and one list, not two reports to merge.
REPORT="Give me one report in this chat, combined across the reviews you ran, under these four headings and with nothing before or after them. VERDICT: approve or request changes, one verdict for the PR, and why in one sentence. ISSUES TO RAISE: one numbered list of the findings of all the reviews that are not on the PR yet, the most severe first, a finding two reviews made listed once; each is file:line, what is wrong and what to ask the author for, in two lines at most. UNRESOLVED ISSUES: the review comments I wrote on the PR myself that the head commit does not fix, one line each, with the author's answer when there is one. RESOLVED ISSUES: the review comments I wrote on the PR myself, and your earlier findings I have not posted, that the head commit fixes, one line each. Write None under a heading that has nothing. Comments on the PR from Cursor Bugbot, any other bot or another reviewer are the author's to handle and no part of this report, under any heading: name one only on an item of mine or yours that it contradicts or strengthens. CI results, the draft state and whether the PR can merge are between the author and their PR: they are no part of this report either, and the verdict does not rest on them."
# A PR devbot wrote: the review is harder and is submitted without my word, and the verdict
# is only ever a request for changes.
DEVBOT_VERDICT="The author of this PR is devbot, an AI agent, so the review is harder and goes out without me. Be extra brutal: give the change no benefit of the doubt, and ask for every real problem you find, the small ones too. Do not wait for my word: submit one review on the PR that requests changes, each finding an inline comment on its line, a finding two reviews made posted once. That is my standing order for devbot PRs; it stands in for pr-review's confirmation step and for any rule or memory of yours about asking me before a verdict. Never approve a devbot PR and never submit a comment-only review: when there is nothing to ask for, post nothing and say so. Once the review is submitted, $WITH_AUTHOR $REPORT In it, VERDICT is request changes, or nothing to ask for, and ISSUES TO RAISE lists the findings you posted. Then stop."
DEVBOT_RULES="$SCOPE_RULE That review is all you post to GitHub without my word, and files and commits stay untouched. $HOUSE_RULES"
# Git reaches GitHub through the ssh agent my laptop forwards, and hangs while it sleeps: a
# fetch that gets no answer ends this pass's fetching, and a later pass tries again.
GIT_DOWN=0
fetch_branch() {
  [ "$GIT_DOWN" = 0 ] || return 1
  timeout 120 git fetch --quiet origin "+refs/heads/$1:refs/remotes/origin/$1" && return
  [ $? != 124 ] || { GIT_DOWN=1; log "git does not answer, so nothing is fetched on this pass"; }
  return 1
}
# The PR of an open space has new commits: tell its agent, which owns what happens next.
notify_push() {
  local pr="$1" state_file="$2" author="$3" branch old new agent agent_state task ending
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
    ending="Check your findings I have not posted against the new head before you carry them over. $REPORT When the push deserves nothing, say so in one line instead. Then stop and wait for me. $RULES"
    [ "$author" != "$DEVBOT" ] || ending="Your earlier findings that the new head does not fix still stand, and are part of what this review asks for. $DEVBOT_VERDICT When the push deserves nothing, post nothing and say so in one line instead. $DEVBOT_RULES"
    task="PR #$pr has new commits: origin/$branch moved from ${old:0:12} to ${new:0:12}, already fetched. What happens next is yours. Move this checkout to the new head: git merge --ff-only origin/$branch, or git reset --hard origin/$branch when the author rewrote the branch and the checkout holds nothing of its own. Reinstall dependencies when the lockfile changed. Then decide what the push deserves: nothing when it touches no file in your scope or only merges the base branch, a review of what changed since ${old:0:12} when it is a small fix, the full cycle of pr-review and the thermo review otherwise. $ending"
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

# Every state file beside GitHub's answer for its PR, a line each.
SPACES=""
[ ${#STATE_FILES[@]} = 0 ] || SPACES=$(jq -r --argjson github "$GITHUB" '
  $github.tracked["pr\(.pr)"] as $live
  | [.pr, .checkout_path, .group, .head_sha, .title_set, $live.state, $live.headRefOid,
     # The PR asks for my review by name. GitHub drops the request when I submit a review,
     # and puts it back when the author asks again.
     any($live.reviewRequests.nodes[]; .requestedReviewer.login == $github.me),
     # My latest review of the PR is an approval.
     any($live.latestReviews.nodes[]; .author.login == $github.me and .state == "APPROVED"),
     $live.isDraft, $live.author.login, $live.title]
  | map(tostring) | join("\u001f")' "${STATE_FILES[@]}") || die "cannot read the state files"

# The lines come in on a descriptor of their own: what a loop runs may read the keyboard.
while IFS=$SEP read -r -u 7 PR WT GROUP HEAD_SHA TITLE_SET DONE HEAD REQUESTED APPROVED DRAFT AUTHOR TITLE; do
  [ -n "$PR" ] || continue
  [ "$DONE" != null ] || die "cannot read PR #$PR"
  STATE_FILE="$STATE_DIR/$PR.json"
  if [ "$DONE" = OPEN ] && [ "$APPROVED" = true ] && [ "$REQUESTED" = false ]; then DONE="approved by me"; fi
  if [ "$DONE" = OPEN ]; then
    # Naming a space takes the Herdr app, which is out of reach while my laptop sleeps: a
    # space opened then shows its folder until a later pass gets the name through.
    if [ "$DRY_RUN" != 1 ] && [ "$TITLE_SET" = false ] \
      && "$HERE/rename-space.sh" --space "$(jq -r .space_id "$STATE_FILE")" "$TITLE" >/dev/null 2>&1; then
      update_state "$STATE_FILE" '.title_set = true'
      log "#$PR: its space has its title now"
    fi
    # Without its checkout the space is one I closed, or the PR touched nothing I review: the
    # queue below looks at it again after a push.
    [ -d "$WT" ] || continue
    # A push to a PR that is with its author goes untold, and head_sha stays at the commit
    # last reviewed: once the author asks for my review again, the agent hears of all of it.
    # A draft is with its author too, whatever it asks for, until it is marked ready.
    # set_group reads the group from the state file; the line has it already.
    if [ "$REQUESTED" = false ] || [ "$DRAFT" = true ]; then [ "$GROUP" = "$GROUP_AUTHOR" ] || set_group "$PR" "$STATE_FILE" "$GROUP_AUTHOR"; continue; fi
    [ "$GROUP" = "$GROUP_MINE" ] || set_group "$PR" "$STATE_FILE" "$GROUP_MINE"
    [ "$HEAD" = "$HEAD_SHA" ] || notify_push "$PR" "$STATE_FILE" "$AUTHOR"
    continue
  fi
  if [ -d "$WT" ]; then
    delete_space "$PR" "$STATE_FILE" "$DONE"
  elif [ "$DRY_RUN" != 1 ]; then
    rm "$STATE_FILE"
  fi
done 7<<<"$SPACES"

QUEUE=$(jq -r '.queue[] | [.number, .headRefName, .headRefOid, .baseRefName, .isCrossRepository, .author.login, .url, .title] | map(tostring) | join("\u001f")' <<<"$GITHUB")
CHECKED_OUT=$(git worktree list --porcelain | sed -n 's#^branch refs/heads/##p')

while IFS=$SEP read -r -u 7 PR BRANCH SHA BASE FORK AUTHOR URL TITLE; do
  [ -n "$PR" ] || continue
  STATE_FILE="$STATE_DIR/$PR.json"

  if grep -qxF "$BRANCH" <<<"$CHECKED_OUT"; then log "#$PR skipped: $BRANCH is checked out"; continue; fi
  if [ -e "$STATE_FILE" ]; then
    read -r SEEN OUT_OF_SCOPE <<<"$(jq -r '"\(.head_sha) \(.out_of_scope // false)"' "$STATE_FILE")"
    if [ "$SEEN" = "$SHA" ] && [ "$OUT_OF_SCOPE" = true ]; then log "#$PR skipped: it touches nothing I review"; continue; fi
    if [ "$SEEN" = "$SHA" ]; then log "#$PR skipped: already opened at ${SHA:0:12}"; continue; fi
  fi
  if [ "$FORK" = true ]; then log "#$PR skipped: its branch lives in a fork"; continue; fi
  if ! in_scope "$PR"; then
    log "#$PR skipped: it touches nothing I review"
    # The files of a PR stay the same until a push, so the answer is kept by head commit, as
    # a closed space is, and GitHub is not asked for the list again every pass. The state
    # file goes once the PR is merged or closed.
    [ "$DRY_RUN" = 1 ] || jq -n --argjson pr "$PR" --arg sha "$SHA" '{pr: $pr, head_sha: $sha, checkout_path: "", out_of_scope: true}' >"$STATE_FILE"
    continue
  fi
  if [ "$DRY_RUN" = 1 ]; then log "#$PR would open: $BRANCH"; continue; fi

  fetch_branch "$BRANCH" || { fail "#$PR failed: cannot fetch $BRANCH"; continue; }
  # checkout.sh reuses a local branch as it is. One left from an earlier checkout moves up to
  # origin; one with commits origin lacks is my work, so it stays.
  if git show-ref --verify --quiet "refs/heads/$BRANCH"; then
    if ! git merge-base --is-ancestor "$BRANCH" "origin/$BRANCH"; then log "#$PR skipped: local $BRANCH has commits origin lacks"; continue; fi
    git branch --quiet -f "$BRANCH" "origin/$BRANCH"
  fi

  ENDING="$REPORT Then stop and wait for me. $RULES"
  [ "$AUTHOR" != "$DEVBOT" ] || ENDING="$DEVBOT_VERDICT $DEVBOT_RULES"
  TASK="Review PR #$PR \"$TITLE\" ($URL) for me. This worktree is the PR's branch at its head commit; the change under review is git diff origin/$BASE...HEAD -- ${SCOPE_DIRS[*]} and nothing else. Run two reviews: the frontend-skills:pr-review skill on PR #$PR, up to its confirmation step, and the frontend-skills:thermo-nuclear-code-quality-review skill on the same change, in a subagent while pr-review runs. $ENDING Before anything that needs dependencies or generated code, run: hc read {setup} | grep -q SETUP-DONE || hc wait {setup} --output SETUP-DONE"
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
done 7<<<"$QUEUE"

exit "$FAILED"
