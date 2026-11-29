// The files that go with a message, with no Herdr calls: tested by
// herdr-app/test/my-composer.test.mjs.

const PICTURES = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic", "avif"]);

export const baseName = (path) => path.split("/").pop();

export function isPicture(path) {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 && PICTURES.has(name.slice(dot + 1).toLowerCase());
}

// How each attached file shows over the text, as in Claude Code's own input: pictures are
// numbered in the order they were attached ("[Image #2]"), other files show their name.
export function labelsOf(files) {
  let pictures = 0;
  return files.map((file) => (file.picture ? `[Image #${(pictures += 1)}]` : `[${baseName(file.path)}]`));
}

// clipboard.jxa's lines: "image<TAB>path" or "file<TAB>path".
export function parseClipboard(stdout) {
  const items = [];
  for (const line of stdout.split(/\r?\n/)) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const kind = line.slice(0, tab);
    const path = line.slice(tab + 1);
    if ((kind === "image" || kind === "file") && path) items.push({ kind, path });
  }
  return items;
}

// A path as a file dropped on a terminal is typed: bare when safe, else in single quotes.
export function quotePath(path) {
  return /^[A-Za-z0-9_/.,:@%+=~-]+$/.test(path) ? path : `'${path.replace(/'/g, "'\\''")}'`;
}

// The text an agent receives: the words, a blank line, then the paths on one line. Claude Code
// turns pasted image paths into attachments and keeps the words as the message.
export function composeMessage(text, paths) {
  const words = text.replace(/\s+$/, "");
  const files = paths.map(quotePath).join(" ");
  return words && files ? `${words}\n\n${files}` : words || files;
}

// The time in a name this mod wrote ("paste-1794900000000-3.png"), or null: old ones are removed.
export function stampOf(name) {
  const found = /^paste-(\d+)-\d+\./.exec(name);
  return found ? Number(found[1]) : null;
}

// What a folded box says it holds besides its first row: "2 files · 3 lines".
export function foldedNote(files, lines) {
  const parts = [];
  if (files > 0) parts.push(files === 1 ? "1 file" : `${files} files`);
  if (lines > 1) parts.push(`${lines} lines`);
  return parts.join(" · ") || "more…";
}
