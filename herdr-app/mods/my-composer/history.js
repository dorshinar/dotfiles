// Walking the prompts typed before, with no Herdr calls: tested by
// herdr-app/test/my-composer.test.mjs.

// The prompts ↑ walks: what this box sent since the list was read, then Claude Code's own
// history, newest first, with no prompt twice in a row.
export function mergeHistory(sent, read) {
  const merged = [];
  for (const prompt of [...sent, ...read]) {
    if (prompt && merged[merged.length - 1] !== prompt) merged.push(prompt);
  }
  return merged;
}

// Where ↑ (`by` 1, older) or ↓ (`by` -1, newer) lands from `index` (null: not walking, the
// box's own text). Answers the new index; null leaves the history (↓ past the newest); the
// oldest is where ↑ stops.
export function stepHistory(index, count, by) {
  if (!count) return null;
  if (index === null) return by > 0 ? 0 : null;
  const next = index + by;
  if (next < 0) return null;
  return Math.min(next, count - 1);
}
