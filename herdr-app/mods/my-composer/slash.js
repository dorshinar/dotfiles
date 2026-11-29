// The "/" list, with no Herdr calls: tested by herdr-app/test/my-composer.test.mjs.
// It follows Claude Code's own menu (code.claude.com/docs/en/commands, "How the command menu
// matches what you type"): Enter runs the highlighted command, Tab completes it, and a typo
// highlights nothing so Enter sends the text as typed.

export const ROWS = 8;

// Commands that, sent with nothing after them, open a screen in the terminal (a picker, a
// dialog, settings): the keyboard goes to the terminal with them.
const SCREENS = new Set([
  "add-dir", "artifacts", "auto-mode-setup", "bashes", "bug", "checkpoint", "chrome", "config",
  "copy", "cost", "diff", "effort", "export", "feedback", "help", "hooks", "ide", "import",
  "install-github-app", "login", "mcp", "memory", "mobile", "model", "output-style", "permissions",
  "allowed-tools", "plugin", "powerup", "privacy-settings", "release-notes", "remote-env", "resume",
  "rewind", "sandbox", "scroll-speed", "settings", "skills", "stats", "status", "tasks", "teleport",
  "theme", "tp", "undo", "usage", "workflows",
]);

// What the text's first character puts the box in: "bash" (a shell command, as in Claude
// Code), "slash" (a command name is being typed), or null.
export function modeOf(text) {
  if (text.startsWith("!")) return "bash";
  return slashQuery(text) === null ? null : "slash";
}

// The name typed so far after a leading "/", or null once there is a space (or no "/").
export function slashQuery(text) {
  const found = /^\/(\S*)$/.exec(text);
  return found ? found[1] : null;
}

// The command a "/name rest" text starts with, and whether anything follows the name.
export function commandOf(text) {
  const found = /^\/(\S+)(\s+(\S[\s\S]*)?)?$/.exec(text);
  return found ? { name: found[1], bare: !found[3] } : null;
}

export function opensScreen(text) {
  const command = commandOf(text.trim());
  return Boolean(command?.bare && SCREENS.has(command.name));
}

const fold = (s) => s.toLowerCase().replace(/[:_-]/g, "");

// How well `query` names a command: 0 the whole name, 1 from its start, 2 from the start of a
// word in it (":", "_" and "-" part the words and are not typed), 3 anywhere in it, null not at all.
export function rank(name, query) {
  const q = fold(query);
  if (!q) return 1;
  const n = fold(name);
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  const words = name.toLowerCase().split(/[:_-]+/).filter(Boolean);
  for (let i = 1; i < words.length; i++) {
    if (words.slice(i).join("").startsWith(q)) return 2;
  }
  return n.includes(q) ? 3 : null;
}

// The commands `query` names, best first, then by name.
export function matches(commands, query) {
  return commands
    .map((command) => ({ ...command, rank: rank(command.name, query) }))
    .filter((command) => command.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
}

// The row Enter runs: the first, unless it only matches somewhere inside its name (a typo, or
// a guess): then none, and Enter sends the text as typed.
export function highlighted(items) {
  return items.length && items[0].rank <= 2 ? 0 : -1;
}

// The files' commands, then Claude Code's own that no file replaces.
export function mergeCommands(listed, builtins) {
  const names = new Set(listed.map((c) => c.name));
  return [...listed, ...builtins.filter((c) => !names.has(c.name)).map((c) => ({ ...c, source: c.kind || "built-in" }))];
}

// The first shown row so that `pick` is shown, moving the window as little as it can.
export function windowTop(top, pick, count, rows = ROWS) {
  let first = Math.max(0, Math.min(top, Math.max(0, count - rows)));
  if (pick < first) first = pick;
  else if (pick >= first + rows) first = pick - rows + 1;
  return first;
}

// ↑ and ↓ go round; from no highlight, ↓ takes the first row and ↑ the last.
export function step(pick, count, by) {
  if (pick < 0) return by > 0 ? 0 : count - 1;
  return (pick + by + count) % count;
}
