---
name: pr-tour
description: Guided tour of a pull request for its reviewer - explains the change, walks through its important parts the way its author would, and says what the reviewer needs to know at the place it matters. It collects the reviewer's comments along the walk and addresses them all at the end: drafted review comments on someone else's PR, fixes on your own. Use when asked for a tour or a walkthrough of a PR.
argument-hint: '[pr-number-or-url] [--out <file>]'
allowed-tools: Bash(gh *) Bash(git *) Read Grep Glob Agent Write Edit
---

# PR tour

A **tour** is one guided walk through a PR for its reviewer, in a guide's voice: it explains the change, walks the important parts in the order that makes them understandable, and says what the reviewer needs to know at the place it matters.

Read-only, except the fixes that close a tour of the reviewer's own PR. Read the PR head through `git fetch origin pull/<n>/head:refs/tour/<n>` and `git show`; the checkout, the PR and its threads stay as they are (no comment, no verdict).

## Scope

In wiz-sec/wiz the tour covers the frontend and the GraphQL schema: `web/**`, `gqlgen/**` and `gqlgen-backoffice/**`. Any other repo is toured whole.

Code outside the scope is read to verify a claim about code inside it, and that is all it is for: it gets no part of the walk, no mark and no line in "Your eyes"; it is never precedent or best practice; and no potential issue is dropped or softened because of how it is implemented. The opening says in a line what the PR holds outside the scope, left to its own reviewers.

The tour is about the code. What is between the author and their PR stays out of it: CI results, the draft state, whether it can merge, and bot comments, except a bot comment that contradicts or strengthens one of the reviewer's own.

## 1. Research the whole PR

Finish this before the first word of the tour.

- The full diff, and the PRs stacked under or on it when the callers or the backend of this change live there.
- The reviewer's own review threads (reviewer = `gh api user`): what they raised, and whether each fix is in the code.
- When the reviewer is the PR's author: the local branch when the checkout is on it, unpushed commits included, and the threads others opened.
- Whatever else judging the code takes: precedents in the repo for anything done an unusual way, git history where the age or origin of a line matters, callers outside the diff whose behavior changes.

Done when every changed file is read and every claim you will make is marked **confirmed by reading**, **run** or **not confirmed**.

## 2. The tour

One narrative, in this order:

1. **The change.** What it does and why, its size and its shape (what is new, what plugs into existing code), where the review stands (the reviewer's threads, fixed or open, in a line), then the route of the walk in one line and how many pieces on it need the reviewer's eyes. Take the intent from the code, the PR description and the history, and say so when it is stated nowhere.
2. **The walk.** The important parts, starting at the subject of the PR (the code it exists for) and going out to the supporting changes it needed, each told as the PR's own story and not as the answer to a review thread. Each part says what happens there and proves it with an excerpt and its `file:lines`:
   - Changed code: a `diff` fenced block with a few lines of context, `+` and `-` on the left.
   - New file: a language-tagged block, captioned as new.
   - Existing code: cited by `file:lines`; shown only when the part cannot be followed without it, captioned as existing.
   - Excerpts are copied from git output of the PR head, skipped lines marked.
3. **Asides, where they belong.** Right after the excerpt it concerns, a short callout:
   - `> [!IMPORTANT]` marks a piece that needs the reviewer's own judgment and says why: it is sensitive (permissions, gating, cache, routing, data changes), done in an uncommon way (cite the common way), new infrastructure others will build on, hard to undo, or it changes behavior outside the diff. Selective: most parts of a walk carry none.
   - `> [!WARNING]` is a potential issue, with its status. A change of intent or consequence outranks a change of lines; something the PR leaves out counts.
   - `> [!NOTE]` is context: a precedent, the history of a line, a thread the reviewer already raised.
4. **Left out.** A line or two on the run-of-the-mill changes the walk skipped.
5. **Your eyes.** The marked pieces and the potential issues once more as a short list, each pointing back to its place in the walk, without what the reviewer already raised.

In chat, give the tour in legs of about a screen, breaking where the subject changes, and go on when the reviewer says so.

## 3. The reviewer's comments

The tour is also the reviewer's review: their comments are collected along the walk and addressed together once it ends.

- **Collect.** What the reviewer says about a leg is a review comment, quoted from the tour or written freely. Work out the place it is about yourself (the excerpt quoted, else the leg just shown), confirm it in a line that names that place, and give the next leg. Nothing is fixed, answered or defended during the walk, except a question the next leg cannot be followed without.
- **Submit.** After the last leg, list the collected comments, numbered, and wait for the reviewer to add, drop or submit.
- **Address.** Read them all before touching anything, since a later comment can change or cancel an earlier one, and check each against the code. On someone else's PR each one ends as an answer, a review comment drafted for the author at its `file:lines`, or the reason it does not hold; nothing is posted. On the reviewer's own PR each one ends as a fix in the code, an answer, or the reason the code stays as it is; a fix needs a checkout on the PR's branch, and without one it is described, not made. Close with the list again, each comment with what was done.

## Without a reviewer in the chat

With `--out <file>`, or in a headless run, write the whole tour to that file as markdown (default `~/.cache/pr-tour/<repo>-<number>.md`) and print its path.
