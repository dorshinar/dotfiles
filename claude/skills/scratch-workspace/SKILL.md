---
name: scratch-workspace
description: Create a throwaway Herdr worktree space for one-offs or experiments not tied to a Jira ticket. Auto-names the branch `scratch-MMDD-HHMM` off origin/develop, lists it in the sidebar's Scratch group, and uses the standard layout (Claude + a setup-then-hunk pane). Use when the user asks for a scratch, throwaway, experiment, or playground space/workspace/worktree.
---

# Scratch Worktree Space

Do not ask for a branch name. Run the `/checkout` script directly:

```bash
~/.claude/skills/checkout/checkout.sh scratch-{now} --kind Scratch
```

Type `{now}` as is: the script turns it into `MMDD-HHMM`. A `$(date ...)` in the command keeps the call in the sandbox, where it fails.

If the user gave a hint ("scratch for testing preload"), append it kebab-cased, `scratch-{now}-testing-preload`, and name the space after it with `--label "Testing preload"`; with no hint the space shows its folder name. Pass `--base {REF}` only if the user names a different base.

Report the JSON result like `/checkout` does. Teardown: `~/.claude/skills/checkout/teardown.sh {checkout_path} --delete-branch`.
