#!/bin/bash

# Read JSON input from stdin
input=$(cat)

# ANSI color codes
RESET="\033[0m"
BOLD="\033[1m"
DIM="\033[2m"
ITALIC="\033[3m"

# Vibrant colors
PURPLE="\033[38;5;141m"
MAGENTA="\033[38;5;205m"
PINK="\033[38;5;218m"
BLUE="\033[38;5;75m"
CYAN="\033[38;5;87m"
TEAL="\033[38;5;43m"
GREEN="\033[38;5;114m"
LIME="\033[38;5;155m"
YELLOW="\033[38;5;221m"
ORANGE="\033[38;5;208m"
RED="\033[38;5;203m"
GRAY="\033[38;5;245m"
WHITE="\033[38;5;255m"
DOLLAR_GREEN="\033[38;5;35m"

# Icons
FOLDER="📁"
BRANCH="󰊢"
BRAIN="🧠"
SPARKLE="✨"
BOLT="⚡"
FIRE="🔥"
MONEY="$"
ROBOT="🤖"

# Get current working directory
cwd=$(echo "$input" | jq -r '.workspace.current_dir')
home_dir="$HOME"

# Get git branch and repo-relative path
branch=""
if git -C "$cwd" rev-parse --git-dir > /dev/null 2>&1; then
    # Get path relative to git repo root
    repo_root=$(git -C "$cwd" --no-optional-locks rev-parse --show-toplevel 2>/dev/null)
    repo_name=$(basename "$repo_root")
    relative_path=$(git -C "$cwd" --no-optional-locks rev-parse --show-prefix 2>/dev/null)
    relative_path="${relative_path%/}"  # Remove trailing slash

    if [ -n "$relative_path" ]; then
        pwd_display="${repo_name}/${relative_path}"
    else
        pwd_display="${repo_name}"
    fi

    branch=$(git -C "$cwd" --no-optional-locks branch --show-current 2>/dev/null)
    if [ -z "$branch" ]; then
        branch=$(git -C "$cwd" --no-optional-locks rev-parse --short HEAD 2>/dev/null)
    fi

    # Get PR URL for this branch (cached per branch to avoid ~550ms gh API call)
    cache_file="/tmp/claude-statusline-pr-cache-$(echo "${repo_name}/${branch}" | tr '/' '_')"
    if [ -f "$cache_file" ]; then
        pr_url=$(cat "$cache_file")
    else
        pr_url=$(gh pr view --json url -q .url 2>/dev/null || true)
        echo "$pr_url" > "$cache_file"
    fi
else
    # Not in a git repo, show full path with ~
    if [[ "$cwd" == "$home_dir"* ]]; then
        pwd_display="~${cwd#$home_dir}"
    else
        pwd_display="$cwd"
    fi
fi

# Get model name and thinking/reasoning level
model_name=$(echo "$input" | jq -r '.model.display_name // empty')
effort_level=$(echo "$input" | jq -r '.effort.level // empty')
thinking_enabled=$(echo "$input" | jq -r '.thinking.enabled // false')

model_display="$model_name"
if [ -n "$effort_level" ]; then
    model_display="${model_display} (${effort_level})"
elif [ "$thinking_enabled" = "true" ]; then
    model_display="${model_display} (thinking)"
fi

# Get cost
cost_raw=$(echo "$input" | jq -r '.cost.total_cost_usd // 0')
if command -v awk > /dev/null 2>&1; then
    cost_display=$(awk "BEGIN { printf \"%.2f\", $cost_raw }")
else
    cost_display="${cost_raw}"
fi

# Get context window usage directly from Claude
# The percentage is of the model's full window. Claude's own used_percentage counts against
# autoCompactWindow (settings.json) when that is set, so it reads higher than the window is.
pct=0
usage=$(echo "$input" | jq '.context_window.current_usage')
if [ "$usage" != "null" ]; then
    current=$(echo "$usage" | jq '.input_tokens + .cache_creation_input_tokens + .cache_read_input_tokens')
    window=$(echo "$input" | jq '.context_window.context_window_size // 0')
    [ "$window" -le 0 ] || pct=$(((current * 100 + window / 2) / window))

    # Format tokens
    if [ "$current" -ge 1000000 ]; then
        tokens_display="$((current / 1000000)).$((current % 1000000 / 100000))M"
    elif [ "$current" -ge 1000 ]; then
        tokens_display="$((current / 1000))K"
    else
        tokens_display="${current}"
    fi
else
    tokens_display="0"
fi

# Create fancy usage bar
bar_width=12
filled=$((pct * bar_width / 100))
empty=$((bar_width - filled))

# Dynamic bar color and icon based on usage
if [ $pct -lt 30 ]; then
    bar_color="$TEAL"
    status_icon="$SPARKLE"
elif [ $pct -lt 50 ]; then
    bar_color="$GREEN"
    status_icon="$SPARKLE"
elif [ $pct -lt 70 ]; then
    bar_color="$YELLOW"
    status_icon="$BOLT"
elif [ $pct -lt 85 ]; then
    bar_color="$ORANGE"
    status_icon="$BOLT"
else
    bar_color="$RED"
    status_icon="$FIRE"
fi

# Build gradient bar with block characters
bar=""
for ((i=0; i<filled; i++)); do
    bar+="${bar_color}█"
done
for ((i=0; i<empty; i++)); do
    bar+="${GRAY}░"
done
bar+="${RESET}"

# Build output with icons and flair
output=""

# Directory with folder icon
output+="${PURPLE}${FOLDER} ${BOLD}${BLUE}${pwd_display}${RESET}"

# Git branch with icon (truncate long branch names)
if [ -n "$branch" ]; then
    max_branch_len=50
    if [ ${#branch} -gt $max_branch_len ]; then
        branch="${branch:0:$max_branch_len}…"
    fi
    if [ -n "$pr_url" ]; then
        output+=" ${DIM}${GRAY}│${RESET} ${MAGENTA}${BRANCH} \033]8;;${pr_url}\007${CYAN}${branch}${RESET}\033]8;;\007"
    else
        output+=" ${DIM}${GRAY}│${RESET} ${MAGENTA}${BRANCH} ${CYAN}${branch}${RESET}"
    fi
fi

# Second line
output+="\n"

# Tokens with brain icon
output+="${PINK}${BRAIN} ${WHITE}${tokens_display}${RESET}"

# Progress bar with status icon
output+=" ${DIM}${GRAY}│${RESET} ${bar} ${bar_color}${BOLD}${pct}%${RESET} ${status_icon}"

# Cost
output+=" ${DIM}${GRAY}│${RESET} ${DOLLAR_GREEN}${MONEY}${cost_display}${RESET}"

# Model name with reasoning/effort level
if [ -n "$model_display" ]; then
    output+=" ${DIM}${GRAY}│${RESET} ${YELLOW}${ROBOT} ${WHITE}${model_display}${RESET}"
fi

printf "%b" "$output"
