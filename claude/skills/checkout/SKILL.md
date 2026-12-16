---
name: checkout
description: Check out a branch in a new Herdr worktree space (Claude agent on the left, a shell that runs `task install codegen` on the right, via herdr-core). Use when the user asks to check out a branch, or for a new space, workspace or worktree for a task.
allowed-tools: Bash(~/.claude/skills/checkout/checkout.sh:*)
---

Run exactly this, once, with no other tool calls before it:

```bash
~/.claude/skills/checkout/checkout.sh $ARGUMENTS
```

The first argument is the branch; an existing branch (local or on origin) is reused, otherwise it is created from `origin/develop` or `--base {REF}`. An optional second argument is the kind, same as `--kind`: `{BRANCH} review` equals `{BRANCH} --kind review`. Other flags: `--task {TEXT}` (Claude's first message, delivered with `hc send` once Claude is idle; `{setup}` inside it expands to the setup terminal's address), `--side-agent {NAME}` with `--side-task {TEXT}` (a second Claude in the right pane with its own first message; the setup shell then opens in a second tab), `--agent-name {NAME}`, `--path {PATH}`, `--label {TEXT}` (the space's name in the sidebar, 2 to 4 words; without it a ticket branch is named by the first words after its ticket ID, and any other branch after its checkout folder), `--kind {GROUP}` (the sidebar lists the space in that group under its repo instead of among the worktrees being worked on, e.g. `--kind Review`, `--kind Scratch`; in a Review space the setup shell exits once setup is through, and the wait command below still works on it), `--claude-args {ARGS}`. The script cannot focus the new space; it appears in the app's sidebar nested under the repo.

On success it prints JSON: `space_id`, `space_name` (null: the app did not take the name, the space shows its folder), `checkout_path`, `branch`, `agent_name`, `terminals` (`claude`, `setup`, and `side` with a side agent), `task_sent`, `side_task_sent`, `wait_for_setup`, `teardown`. Reply with a 4-row table (space, checkout path, branch, agent) and these two commands, nothing else:

```bash
hc read {setup} | grep -q SETUP-DONE || hc wait {setup} --output SETUP-DONE   # before anything needing deps/codegen
~/.claude/skills/checkout/teardown.sh {checkout_path} --delete-branch          # teardown
```

If `task_sent` is `false`, add one line: the first message was not on screen within 30 s, `hc read {claude}` shows why (usually the folder-trust prompt); it often lands by itself once that is answered, so re-send only if it is still missing.

On nonzero exit, report the stderr message; never perform the steps by hand.
