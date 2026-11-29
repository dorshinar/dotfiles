import { test } from "node:test";
import assert from "node:assert/strict";
import {
  composeMessage, foldedNote, isPicture, labelsOf, parseClipboard, quotePath, stampOf,
} from "../mods/my-composer/attach.js";
import { BUILTINS } from "../mods/my-composer/builtins.js";
import { mergeHistory, stepHistory } from "../mods/my-composer/history.js";
import { START, cameToBox, nextKeyboard, sentToTerminal } from "../mods/my-composer/keyboard.js";
import { looksWhole, parseBuiltins } from "../mods/my-composer/docs.js";
import {
  columnsIn, enterAt, hcError, lineCount, mergeDraft, messageOnEnter, needsRoom, sendErrorText, withoutEnter,
} from "../mods/my-composer/logic.js";
import { applyMention, mentionAt } from "../mods/my-composer/mention.js";
import {
  commandOf, highlighted, matches, mergeCommands, modeOf, opensScreen, rank, slashQuery, step, windowTop,
} from "../mods/my-composer/slash.js";

test("Enter's new line is not part of the message, wherever the cursor was", () => {
  assert.equal(withoutEnter("hello\n", "hello"), "hello");
  assert.equal(withoutEnter("hel\nlo", "hello"), "hello");
  assert.equal(withoutEnter("a\n\nb", "a\nb"), "a\nb");
  // Enter over a selection replaces it with the new line.
  assert.equal(withoutEnter("he\no", "hello"), "hello");
});

test("a text that is not the one before plus a new line is sent as it is", () => {
  assert.equal(withoutEnter("hello", "hell"), "hello");
  assert.equal(withoutEnter("hello", "hello"), "hello");
  assert.equal(withoutEnter("hello", undefined), "hello");
});

test("the message is the same whether the box reports the new line before or after the submit", () => {
  assert.equal(messageOnEnter("hi\n", ["hi", "hi\n"]), "hi");
  assert.equal(messageOnEnter("hi\n", ["h", "hi"]), "hi");
  assert.equal(messageOnEnter("hi", ["h", "hi"]), "hi");
  assert.equal(messageOnEnter("one\ntwo\n", ["one\ntwo", "one\ntwo\n"]), "one\ntwo");
  assert.equal(messageOnEnter("\n", ["", "\n"]), "");
});

test("hc failures are read from either stream, and success is null", () => {
  assert.equal(hcError({ code: 0, stdout: '{"started":true}', stderr: "" }), null);
  assert.deepEqual(
    hcError({ code: 6, stdout: '{"error":{"kind":"blocked","message":"it waits","hint":"x"}}', stderr: "" }),
    { kind: "blocked", message: "it waits" },
  );
  assert.deepEqual(hcError({ code: 1, stdout: "", stderr: "no such terminal\n" }), { kind: "", message: "no such terminal" });
});

test("a blocked agent gets its own words", () => {
  assert.match(sendErrorText({ kind: "blocked", message: "x" }), /dialog/);
  assert.equal(sendErrorText({ kind: "", message: "boom" }), "Not sent: boom");
});

test("a failed message comes back in front of what was typed since", () => {
  assert.equal(mergeDraft("first", ""), "first");
  assert.equal(mergeDraft("first", "second"), "first\nsecond");
  assert.equal(mergeDraft("", "second"), "second");
});

// The "/" list.

test("the first character decides the mode", () => {
  assert.equal(modeOf("!ls -la"), "bash");
  assert.equal(modeOf("/rev"), "slash");
  assert.equal(modeOf("/"), "slash");
  assert.equal(modeOf("/review-pr 123"), null);
  assert.equal(modeOf("see /tmp"), null);
  assert.equal(modeOf(" !ls"), null);
});

test("the list is for a name still being typed", () => {
  assert.equal(slashQuery("/"), "");
  assert.equal(slashQuery("/code-rev"), "code-rev");
  assert.equal(slashQuery("/model opus"), null);
  assert.equal(slashQuery("/rev\n"), null);
  assert.equal(slashQuery("a /b"), null);
});

test("a name matches from its start or from a word in it, separators not typed", () => {
  assert.equal(rank("add-dir", "add-dir"), 0);
  assert.equal(rank("add-dir", "adddir"), 0);
  assert.equal(rank("add-dir", "ad"), 1);
  assert.equal(rank("frontend-skills:pr-review", "pr"), 2);
  assert.equal(rank("frontend-skills:pr-review", "prrev"), 2);
  assert.equal(rank("frontend-skills:pr-review", "skills:pr"), 2);
  assert.equal(rank("compact", "pac"), 3);
  assert.equal(rank("compact", "xyz"), null);
  assert.equal(rank("compact", ""), 1);
});

test("matches are ordered best first, then by name, and a typo highlights nothing", () => {
  const commands = ["review-pr", "frontend-skills:pr-review", "pr", "compare-ui", "prototype"].map((name) => ({ name }));
  const found = matches(commands, "pr");
  assert.deepEqual(found.map((c) => c.name), ["pr", "prototype", "frontend-skills:pr-review", "review-pr"]);
  assert.equal(highlighted(found), 0);
  assert.equal(highlighted(matches(commands, "mpar")), -1);
  assert.equal(highlighted([]), -1);
});

test("a file's command hides the built-in of the same name", () => {
  const merged = mergeCommands(
    [{ name: "review", description: "mine", source: "project" }],
    [{ name: "review", description: "theirs" }, { name: "clear", description: "c" }, { name: "loop", description: "l", kind: "skill" }],
  );
  assert.deepEqual(merged.map((c) => [c.name, c.source]), [["review", "project"], ["clear", "built-in"], ["loop", "skill"]]);
});

test("a bare screen command is known, one with a value is not", () => {
  assert.deepEqual(commandOf("/model opus"), { name: "model", bare: false });
  assert.deepEqual(commandOf("/model "), { name: "model", bare: true });
  assert.equal(commandOf("model"), null);
  assert.equal(opensScreen("/model"), true);
  assert.equal(opensScreen("/model opus"), false);
  assert.equal(opensScreen("/compact"), false);
  assert.equal(opensScreen("fix /model"), false);
});

test("the window follows the pick and the pick goes round", () => {
  assert.equal(windowTop(0, 3, 20), 0);
  assert.equal(windowTop(0, 8, 20), 1);
  assert.equal(windowTop(5, 2, 20), 2);
  assert.equal(windowTop(15, 19, 20), 12);
  assert.equal(windowTop(0, 2, 3), 0);
  assert.equal(step(-1, 5, 1), 0);
  assert.equal(step(-1, 5, -1), 4);
  assert.equal(step(4, 5, 1), 0);
  assert.equal(step(0, 5, -1), 4);
});

// Claude Code's own commands, from its documentation.
const TABLE = [
  "| Command | Purpose |",
  "| :-- | :-- |",
  "| `/clear [name]` | Start a new conversation with empty context. Pass a name to label it. Aliases: `/reset`, `/new` |",
  "| `/effort [level\\|auto]` | Set the [effort level](https://example.com/effort): `low` to `max`. More text |",
  "| `/loop [interval] [prompt]` | **[Skill](https://example.com/skills).** Run a prompt repeatedly while the session stays open. Omit the interval |",
  "| `/tasks` | View and manage background work. Also available as `/bashes` |",
  "| `/vim` | Removed in v2.1.92. Use `/config` instead |",
  "| `/setup-bedrock` | Configure Bedrock. [Hidden from the command menu](#x) until set |",
  "| `/heapdump` | Write a heap snapshot |",
  "| `/design consent`, `/design revoke` | Grant Claude access to Claude Design, or withdraw it |",
].join("\n");

test("the documentation's table gives names, hints, kinds and aliases", () => {
  assert.deepEqual(parseBuiltins(TABLE), [
    { name: "bashes", description: "Alias of /tasks" },
    { name: "clear", description: "Start a new conversation with empty context", hint: "[name]" },
    { name: "design", description: "Grant Claude access to Claude Design, or withdraw it", hint: "consent" },
    { name: "effort", description: "Set the effort level: low to max", hint: "[level|auto]" },
    { name: "loop", description: "Run a prompt repeatedly while the session stays open", hint: "[interval] [prompt]", kind: "skill" },
    { name: "new", description: "Alias of /clear", hint: "[name]" },
    { name: "reset", description: "Alias of /clear", hint: "[name]" },
    { name: "tasks", description: "View and manage background work" },
  ]);
});

test("a page that no longer parses is not used, and the shipped list is whole", () => {
  assert.equal(looksWhole(parseBuiltins("# Commands\n\nMoved.")), false);
  assert.equal(looksWhole(parseBuiltins(TABLE)), false);
  assert.equal(looksWhole(null), false);
  assert.equal(looksWhole(BUILTINS), true);
});

test("a text's lines are counted for the header line", () => {
  assert.equal(lineCount(""), 1);
  assert.equal(lineCount("a\nb\n"), 3);
});

test("the one-row box asks for room when the text has a new line or wraps", () => {
  assert.equal(columnsIn(804, 13), 96);
  assert.equal(columnsIn(0, 13), 20);
  assert.equal(needsRoom("short", 96), false);
  assert.equal(needsRoom("a\nb", 96), true);
  assert.equal(needsRoom("x".repeat(97), 96), true);
  assert.equal(needsRoom("x".repeat(96), 96), false);
  assert.equal(needsRoom("x".repeat(5000), Infinity), false);
});

// The files that go with a message.
test("the clipboard reader's lines become files and pictures", () => {
  assert.deepEqual(parseClipboard("file\t/tmp/a b.png\nfile\t/tmp/c.txt\n"), [
    { kind: "file", path: "/tmp/a b.png" },
    { kind: "file", path: "/tmp/c.txt" },
  ]);
  assert.deepEqual(parseClipboard("image\t/home/data/paste-1-0.png"), [{ kind: "image", path: "/home/data/paste-1-0.png" }]);
  assert.deepEqual(parseClipboard(""), []);
  assert.deepEqual(parseClipboard("text\t/x\nnonsense"), []);
});

test("paths go after the words, quoted as a terminal drop types them", () => {
  assert.equal(quotePath("/tmp/shot.png"), "/tmp/shot.png");
  assert.equal(quotePath("/tmp/Screenshot 2026-11-17 at 11.00.png"), "'/tmp/Screenshot 2026-11-17 at 11.00.png'");
  assert.equal(quotePath("/tmp/it's.png"), "'/tmp/it'\\''s.png'");
  assert.equal(composeMessage("look at this\n", ["/a.png", "/b c.png"]), "look at this\n\n/a.png '/b c.png'");
  assert.equal(composeMessage("", ["/a.png"]), "/a.png");
  assert.equal(composeMessage("just words", []), "just words");
});

test("pictures are numbered as in Claude Code, other files show their name", () => {
  assert.equal(isPicture("/x/Shot.PNG"), true);
  assert.equal(isPicture("/x/notes.md"), false);
  assert.equal(isPicture("/x/.png"), false);
  assert.deepEqual(
    labelsOf([{ path: "/d/paste-1-1.png", picture: true }, { path: "/x/notes.md", picture: false }, { path: "/x/b.jpg", picture: true }]),
    ["[Image #1]", "[notes.md]", "[Image #2]"],
  );
  assert.equal(stampOf("paste-1794900000000-3.png"), 1794900000000);
  assert.equal(stampOf("builtins.json"), null);
});

test("a folded box says what it holds besides its first row", () => {
  assert.equal(foldedNote(2, 3), "2 files · 3 lines");
  assert.equal(foldedNote(1, 1), "1 file");
  assert.equal(foldedNote(0, 4), "4 lines");
  assert.equal(foldedNote(0, 1), "more…");
});

// Where the keyboard goes by itself.
const look = (now) => ({ mine: true, arriving: false, claude: true, blocked: false, hasFocus: false, empty: true, ...now });

test("arriving at a Claude pane puts the keyboard in its box; a shell pane is left alone", () => {
  assert.equal(nextKeyboard(START, look({ arriving: true })).action, "take");
  assert.equal(nextKeyboard(START, look({ arriving: true, claude: false })).action, null);
  assert.equal(nextKeyboard(START, look({ arriving: true, hasFocus: true })).action, null);
  assert.equal(nextKeyboard(START, look({ mine: false })).action, null);
});

test("staying in a pane moves nothing: a click on its terminal keeps the keyboard there", () => {
  const here = nextKeyboard(START, look({ arriving: true })).state;
  assert.equal(nextKeyboard(here, look({ hasFocus: false })).action, null);
  assert.equal(nextKeyboard(here, look({ hasFocus: true })).action, null);
});

test("the person's own choice of the terminal holds until they leave and come back", () => {
  let state = nextKeyboard(START, look({ arriving: true })).state;
  state = sentToTerminal(state, false);
  assert.equal(state.stay, true);
  assert.equal(nextKeyboard(state, look({})).action, null);
  // A dialog comes and goes while they are in the terminal by choice: still theirs.
  state = nextKeyboard(state, look({ blocked: true })).state;
  assert.equal(nextKeyboard(state, look({})).action, null);
  // Elsewhere and back.
  state = nextKeyboard(state, look({ mine: false })).state;
  const back = nextKeyboard(state, look({ arriving: true }));
  assert.equal(back.action, "take");
  assert.equal(back.state.stay, false);
});

test("a dialog under an empty box gets the keyboard, and the box gets it back after", () => {
  let state = nextKeyboard(START, look({ arriving: true })).state;
  const opened = nextKeyboard(state, look({ blocked: true, hasFocus: true }));
  assert.equal(opened.action, "give");
  state = opened.state;
  assert.equal(nextKeyboard(state, look({ blocked: true })).action, null);
  assert.equal(nextKeyboard(nextKeyboard(state, look({ blocked: true })).state, look({})).action, "take");
});

test("a dialog does not take the keyboard from a box that is being typed in", () => {
  const state = nextKeyboard(START, look({ arriving: true })).state;
  const opened = nextKeyboard(state, look({ blocked: true, hasFocus: true, empty: false }));
  assert.equal(opened.action, null);
  // Esc then goes to answer it, and the box gets the keyboard back after.
  const answering = sentToTerminal(opened.state, true);
  const after = nextKeyboard(nextKeyboard(answering, look({ blocked: true })).state, look({}));
  assert.equal(after.action, "take");
});

test("arriving at a pane that waits: the dialog first, then the box", () => {
  const arrived = nextKeyboard(START, look({ arriving: true, blocked: true }));
  assert.equal(arrived.action, null);
  assert.equal(nextKeyboard(arrived.state, look({})).action, "take");
  // Taking the box by hand meanwhile ends the loan.
  const typed = cameToBox(arrived.state);
  assert.equal(nextKeyboard(typed, look({ hasFocus: true })).action, null);
});

test("Claude starting in the pane the person is in takes the keyboard, unless they chose the terminal", () => {
  let state = nextKeyboard(START, look({ arriving: true, claude: false })).state;
  assert.equal(nextKeyboard(state, look({ claude: true })).action, "take");
  state = sentToTerminal(state, false);
  assert.equal(nextKeyboard(state, look({ claude: true })).action, null);
  // A pane that was never looked at while the person was elsewhere remembers it is Claude's.
  const away = nextKeyboard(START, look({ mine: false })).state;
  assert.equal(away.claude, true);
});

// "@" file mentions.
test("a mention is an @ at the start or after a space, up to the cursor", () => {
  assert.deepEqual(mentionAt("@src/in", 7), { start: 0, query: "src/in" });
  assert.deepEqual(mentionAt("look at @pack and", 13), { start: 8, query: "pack" });
  assert.deepEqual(mentionAt("look at @pack and", 11), { start: 8, query: "pa" });
  assert.deepEqual(mentionAt("fix\n@", 5), { start: 4, query: "" });
  assert.equal(mentionAt("look at @pack and", 17), null);
  assert.equal(mentionAt("mail me@example.com", 19), null);
  assert.equal(mentionAt("plain text", 10), null);
});

test("accepting a file completes the mention and leaves one space; a directory stays open", () => {
  const text = "look at @pack and";
  const token = mentionAt(text, 13);
  assert.deepEqual(applyMention(text, token, 13, "package.json"), { text: "look at @package.json and", cursor: 22 });
  assert.deepEqual(applyMention("@sr", { start: 0, query: "sr" }, 3, "src/"), { text: "@src/", cursor: 5 });
  assert.deepEqual(applyMention("see @a", { start: 4, query: "a" }, 6, "a b.txt"), { text: "see @a b.txt ", cursor: 13 });
});

test("where Enter landed is known, so a mention under it can be completed", () => {
  assert.equal(enterAt("see @pa\n", "see @pa"), 7);
  assert.equal(enterAt("see @pa\n and more", "see @pa and more"), 7);
  assert.equal(enterAt("see @pa", "see @pa"), -1);
  assert.equal(enterAt("see @pac", "see @pa"), -1);
  assert.equal(enterAt("x", undefined), -1);
});

// Prompt history.
test("history is what the box sent, then Claude's own, with no prompt twice in a row", () => {
  assert.deepEqual(mergeHistory(["c", "b"], ["b", "a", "a", "z"]), ["c", "b", "a", "z"]);
  assert.deepEqual(mergeHistory([], ["x"]), ["x"]);
  assert.deepEqual(mergeHistory([], []), []);
});

test("up walks to older prompts and stops at the oldest; down walks back and out", () => {
  assert.equal(stepHistory(null, 3, 1), 0);
  assert.equal(stepHistory(0, 3, 1), 1);
  assert.equal(stepHistory(2, 3, 1), 2);
  assert.equal(stepHistory(1, 3, -1), 0);
  assert.equal(stepHistory(0, 3, -1), null);
  assert.equal(stepHistory(null, 3, -1), null);
  assert.equal(stepHistory(null, 0, 1), null);
});
