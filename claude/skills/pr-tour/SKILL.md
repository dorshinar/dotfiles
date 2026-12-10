---
name: pr-tour
description: Guided tour of a pull request for its reviewer - an index of the whole change, then stops that walk through one concept at a time the way its author would explain it, potential issues last. Use when asked for a tour or a walkthrough of a PR.
argument-hint: '[pr-number-or-url] [--out <file>]'
allowed-tools: Bash(gh *) Bash(git *) Read Grep Glob Agent Write
---

# PR tour

A **tour** puts the reviewer's attention on the parts of a PR that need a person: an **index** of the whole change, then **stops** they pull by number.

Read-only. Read the PR head through `git fetch origin pull/<n>/head:refs/tour/<n>` and `git show`; the checkout, the PR and its threads stay as they are (no comment, no verdict).

## 1. Research the whole PR

Finish this before showing anything; a stop is never researched on demand.

- The full diff, and the PRs stacked under or on it when the callers or the backend of this change live there.
- The reviewer's own review threads (reviewer = `gh api user`): what they raised, and whether each fix is in the code.
- CI checks and bot comments on the head commit.
- Whatever else judging the code takes: precedents in the repo for anything done an unusual way, git history where the age or origin of a line matters, callers outside the diff whose behavior changes.

Done when every changed file is read and every claim you will make is marked **confirmed by reading**, **run** or **not confirmed**.

## 2. Index

One screen:

- **Your threads**: fixed or not, in a line or two. What the reviewer already raised stays out of the stops.
- **Stops**: numbered, one line each. A stop is one concept of the change (a flow, a piece of new infrastructure, a behavior) across however many files it spans, ordered so each needs only the stops before it.
- **Also noted**: one-line observations too small for a stop.
- **Checked, clean**: what you verified and found fine.
- **Glance later**: run-of-the-mill changes, grouped.

Then the reviewer pulls stops by number.

## 3. A stop

Written as the author walking the reviewer through their code:

1. Open with what this part of the change does and why. Take the intent from the code, the PR description and the history, and say so when it is stated nowhere.
2. Numbered steps, each a statement proven by an excerpt with `file:lines`:
   - Changed code: a `diff` fenced block with a few lines of context, `+` and `-` on the left.
   - New file: a language-tagged block, captioned as new.
   - Existing code: cited by `file:lines`; shown only when the step cannot be followed without it, captioned as existing.
   - Excerpts are copied from git output of the PR head, skipped lines marked.
3. Close with **Potential issues**, each tied to its step and carrying its status. A change of intent or consequence outranks a change of lines; something the PR leaves out counts.

Issues live in that closing section only; everything before it is explanation.

## Without a reviewer in the chat

With `--out <file>`, or in a headless run, write the index and every stop to that file as markdown (default `~/.cache/pr-tour/<repo>-<number>.md`) and print its path.
