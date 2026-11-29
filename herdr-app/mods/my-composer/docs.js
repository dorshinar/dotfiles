// Claude Code's own commands, read from its documentation's table: one row a command,
// "| `/name args` | what it does |". With no Herdr calls: tested by
// herdr-app/test/my-composer.test.mjs.

export const DOCS_URL = "https://code.claude.com/docs/en/commands.md";

const BAR = "\u0000"; // stands in for an escaped "\|" while a row is cut into cells

// A row's purpose as one plain sentence: no "**[Skill](…).**" mark, no links, no backticks.
function sentence(purpose) {
  const text = purpose
    .replace(/\*\*\[(Skill|Workflow)\]\([^)]*\)\.\*\*\s*/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`/g, "")
    .trim();
  const end = /[.!?]\s/.exec(text);
  const first = (end ? text.slice(0, end.index + 1) : text).replace(/\.+$/, "");
  return first.length <= 150 ? first : `${first.slice(0, 149).trimEnd()}…`;
}

// The table's commands as { name, description, hint?, kind? }, by name, with their aliases.
// Removed commands, and those Claude Code keeps out of its own menu, are left out.
export function parseBuiltins(markdown) {
  const found = new Map();
  const add = (name, hint, description, kind) => {
    if (found.has(name)) return;
    found.set(name, { name, description, ...(hint ? { hint } : {}), ...(kind ? { kind } : {}) });
  };
  for (const row of markdown.split("\n")) {
    if (!row.startsWith("| `/")) continue;
    const cells = row.split("\\|").join(BAR).split("|").slice(1, -1).map((cell) => cell.split(BAR).join("|").trim());
    const head = cells[0];
    const purpose = cells[1] ?? "";
    if (purpose.startsWith("Removed") || purpose.includes("Hidden from the command menu")) continue;
    const kind = purpose.startsWith("**[Skill]") ? "skill" : purpose.startsWith("**[Workflow]") ? "workflow" : "";
    const first = /`(\/[^`]+)`/.exec(head)?.[1];
    if (!first) continue;
    const space = first.indexOf(" ");
    const name = space < 0 ? first.slice(1) : first.slice(1, space);
    if (name === "heapdump") continue;
    const hint = space < 0 ? "" : first.slice(space + 1);
    add(name, hint, sentence(purpose), kind);
    const aliases = purpose.match(/(?:Alias(?:es)?:|Also available as)\s*(?:`\/[a-z-]+`(?:,\s*|\s+and\s+)?)+/g) ?? [];
    for (const group of aliases) {
      for (const alias of group.match(/`\/[a-z-]+`/g)) add(alias.slice(2, -1), hint, `Alias of /${name}`, kind);
    }
  }
  return [...found.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// A page that moved or changed its table parses to little or nothing: such a list is not used.
export function looksWhole(commands) {
  if (!Array.isArray(commands) || commands.length < 60) return false;
  const names = new Set(commands.map((c) => c?.name));
  return ["clear", "compact", "model", "resume"].every((name) => names.has(name));
}
