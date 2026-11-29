// The "@" file mention being typed, with no Herdr calls: tested by
// herdr-app/test/my-composer.test.mjs.

// The mention the cursor is in: "@" at the start or after a space, then what was typed of the
// path, up to the cursor. Answers { start: where the "@" is, query } or null.
export function mentionAt(text, cursor) {
  const found = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, cursor));
  return found ? { start: cursor - found[1].length - 1, query: found[1] } : null;
}

// The text with that mention completed to `path`, and where the cursor goes. A file gets a
// space after it, to go on writing; a directory ("src/") does not, to go on naming what is in it.
export function applyMention(text, token, cursor, path) {
  const folder = path.endsWith("/");
  const insert = `@${path}${folder ? "" : " "}`;
  const after = text.slice(cursor);
  return {
    text: text.slice(0, token.start) + insert + (!folder && after.startsWith(" ") ? after.slice(1) : after),
    cursor: token.start + insert.length,
  };
}
