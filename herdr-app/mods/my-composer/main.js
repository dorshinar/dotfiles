// A pane's frame, for agents on a slow link: under each terminal, a box to type in and the
// pane's header line (what the shipped `pane` mod shows: program, folder, status, split, zoom,
// close). The text is typed here, on this machine, and only Enter goes over the wire (`hc send`
// to this pane's terminal, and to no other). Shift+Enter makes a new line; Esc gives the
// keyboard back to the terminal. The layout names it as the pane header, at the bottom:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "my-composer" }, "height": 60, "position": "bottom" } } }
// Props from the app: { pane, terminal }.
//
// The frame's height is the layout's, one for every pane, so the box in it is one row: a text
// with more lines, or one that wraps, is drawn over the terminal instead, from the header line
// up, so the box looks as if it grew upward in place. That happens only while the box has the
// keyboard (what floats paints above dialogs too); without it the text is back in the frame,
// cut to its first row. The box grows by itself (set_auto_grow, set once) and set_rows is never called
// on it: on 0.1.16, set_rows(1) after set_auto_grow(2, n) leaves the minimum above the maximum,
// the next change of the text panics, and the paint after that takes the app down.
//
// For a Claude Code terminal it keeps Claude's own input habits: "!" first marks a shell command,
// and "/" opens the list of commands and skills (↑ ↓ move, Enter runs the highlighted one, Tab
// completes it, Esc closes). The folder's commands and skills are read on the terminal's machine
// by commands.py; Claude Code's own come from its documentation, read again at every start.
// ↑ in an empty box walks the prompts typed before in the folder (Claude Code's own history,
// read by history.py), ↓ walks back. Esc stops Claude while it works; Shift+Tab switches its
// mode, as in its own input.
// "@" anywhere in the text opens the folder's files the same way (Enter or Tab completes the
// path; a directory stays open for what is in it), searched on the terminal's machine by files.py.
//
// Files go with a message: Cmd+V attaches the clipboard's picture or copied files (text is
// pasted as always), a drop on the pane attaches what was dropped. They show over the text as
// Claude Code shows its own ("[Image #1]"); on a terminal of another machine each is copied beside it (`hc put`) while the message
// is still being written, and its path there is sent after the words.
//
// The box is where the person types to Claude, so the keyboard comes to it by itself: on
// arriving at a Claude pane, and back from the terminal after a dialog there is answered
// (keyboard.js has the rules). Other programs' panes are left alone.
//
// Keys: `my-composer.box` moves the keyboard between the focused pane's terminal and its box;
// `my-composer.fill:<text>` puts a text in that box, `my-composer.paste` pastes into it,
// `my-composer.attach:<path>` attaches a file to it and `my-composer.send` sends it.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Popup, TextareaState, Textarea } from "gpui-base";
import {
  appHome, checking, exec, focused, hc, home, nextCommand, panes, props, readTextFile, run, settings, spaces, theme,
  window as appWindow,
} from "herdr";
import * as fs from "fs/promises";
import { composeMessage, foldedNote, isPicture, labelsOf, parseClipboard, stampOf } from "./attach.js";
import { BUILTINS } from "./builtins.js";
import { DOCS_URL, looksWhole, parseBuiltins } from "./docs.js";
import { mergeHistory, stepHistory } from "./history.js";
import { START, cameToBox, nextKeyboard, sentToTerminal } from "./keyboard.js";
import { applyMention, mentionAt } from "./mention.js";
import {
  columnsIn, duration, enterAt, hcError, lineCount, mergeDraft, messageOnEnter, needsRoom, sendErrorText,
} from "./logic.js";
import {
  ROWS, commandOf, highlighted, matches, mergeCommands, modeOf, opensScreen, slashQuery, step, windowTop,
} from "./slash.js";

const LIST_MS = 30000; // a folder's commands are read again after this long
const SEARCH_MS = 90; // typing pauses this long before a file search goes out
const DOCS_MS = 24 * 60 * 60 * 1000; // an app that stays open reads the documentation again daily
const TEXT_PX = 13;
const BOX_PX = 31; // the one-row box; with HEAD_PX and the top line, the layout's header height
const HEAD_PX = 28;
const MAX_ROWS = 14;
const DATA = "data/my-composer"; // in the app's home: pasted pictures, the kept docs list
const KEEP_FILES_MS = 7 * 24 * 60 * 60 * 1000;
const PASTEBOARD = null; // a pasteboard's name instead of the clipboard: tests only

// Shared by every pane's copy, and kept while panes come and go (a reload of the mod starts over).
const drafts = new Map(); // terminal → unsent text
const attached = new Map(); // terminal → the files that go with it: { id, path, picture, there, error }
const listed = new Map(); // machine|folder → { at, list, all, error }: that folder's commands
const reading = new Map(); // machine|folder → the read under way
const fileLists = new Map(); // machine|folder|query → the paths files.py found
const histories = new Map(); // machine|folder → { at, prompts }: Claude Code's history there
const readingHistory = new Map(); // machine|folder → the read under way
const sent = new Map(); // machine|folder → what the boxes sent since that history was read
const own = {
  builtins: BUILTINS, // Claude Code's own commands: the shipped list until a read one replaces it
  only: null,
  docsAt: 0,
  lister: null, // commands.py's source
  searcher: null, // files.py's source
  historian: null, // history.py's source
  keyboard: null, // the terminal whose box has the keyboard
  // The pane the person was last seen in, and a count of their moves between panes: a copy
  // whose own count is behind has just been arrived at. Hidden tabs' copies are not drawn, so
  // each cannot watch the person leave: the copies that are drawn keep this for all.
  focusedPane: null,
  visit: 0,
  files: 0, // attached so far, for their ids
  pruned: false,
};

// ↑ ↓ Tab and Esc belong to the text box, so the list takes them through key bindings under a
// context the box's wrapper has only while the list shows. The keymap is the app's: bound once.
const SLASH_CONTEXT = "MyComposerSlash";
const SLASH_KEYS = { up: "my_composer_slash_up", down: "my_composer_slash_down", tab: "my_composer_slash_complete", escape: "my_composer_slash_close" };
// Cmd+V too: the box's own paste types a copied file's name, and never sees a picture that
// comes with a file (a screenshot's thumbnail). macOS only: the clipboard is read by clipboard.jxa.
const PASTE_CONTEXT = "MyComposer";
const PASTE_ACTION = "my_composer_paste";
const MODE_ACTION = "my_composer_mode"; // Shift+Tab: Claude Code's own key for its permission mode
let keysBound = false;
function bindKeys(cx) {
  if (keysBound) return;
  const keys = Object.entries(SLASH_KEYS).map(([keystroke, action]) => ({ keystroke, action, context: `${SLASH_CONTEXT} > Input` }));
  if (appWindow()?.platform === "macos") keys.push({ keystroke: "cmd-v", action: PASTE_ACTION, context: `${PASTE_CONTEXT} > Input` });
  keys.push({ keystroke: "shift-tab", action: MODE_ACTION, context: `${PASTE_CONTEXT} > Input` });
  cx.bind_keys(keys);
  keysBound = true;
}

const shownTab = () => spaces().find((s) => s.active)?.tabs.find((tab) => tab.active)?.id ?? null;
const machineOf = (terminal) => (terminal.includes("/") ? terminal.slice(0, terminal.indexOf("/")) : null);
const isClaude = (pane) => pane?.app === "claude-code" || pane?.program?.key === "claude";
const listKey = (pane) => `${machineOf(pane.terminal) ?? ""}|${pane.cwd}`;
const docsFile = () => `${appHome()}/${DATA}/builtins.json`;

// Pasted pictures older than a week go, once per start.
async function pruneFiles() {
  if (own.pruned) return;
  own.pruned = true;
  try {
    const oldest = Date.now() - KEEP_FILES_MS;
    for (const name of await fs.readdir(`${appHome()}/${DATA}`)) {
      const stamp = stampOf(name);
      if (stamp !== null && stamp < oldest) await fs.unlink(`${appHome()}/${DATA}/${name}`).catch(() => {});
    }
  } catch {
    // No folder yet.
  }
}

// A file's path on the terminal's machine: itself here, else where `hc put` copied it.
async function copyBeside(terminal, path) {
  if (!machineOf(terminal)) return path;
  const result = await hc(["put", "--json", terminal, path]);
  const failure = hcError(result);
  if (failure) throw new Error(failure.message);
  return JSON.parse(result.stdout).path;
}

function useBuiltins(commands) {
  if (!looksWhole(commands)) return false;
  own.builtins = commands;
  own.only = null;
  for (const known of listed.values()) known.all = null;
  return true;
}

// A pane's commands: its folder's, then Claude Code's own.
function commandsOf(pane) {
  const known = listed.get(listKey(pane));
  if (!known) return (own.only ??= mergeCommands([], own.builtins));
  return (known.all ??= mergeCommands(known.list, own.builtins));
}

// Claude Code's own commands, from its documentation: once per start, whichever pane is first.
// Offline, or a page that no longer parses: the list last kept, else the shipped one.
async function readDocs() {
  if (Date.now() - own.docsAt < DOCS_MS) return false;
  const first = own.docsAt === 0;
  own.docsAt = Date.now();
  let changed = false;
  if (first) {
    try {
      changed = useBuiltins(JSON.parse((await readTextFile(docsFile())) ?? "null"));
    } catch {
      // Nothing kept, or not a list.
    }
  }
  try {
    const response = await fetch(DOCS_URL);
    if (!response.ok) return changed;
    const commands = parseBuiltins(await response.text());
    if (!useBuiltins(commands)) return changed;
    await fs.mkdir(`${appHome()}/${DATA}`, { recursive: true });
    await fs.writeFile(docsFile(), JSON.stringify(commands));
    return true;
  } catch {
    return changed; // no network
  }
}

// Reads the prompts typed before in a folder, where the agent runs; panes on the same folder
// share one read. Resolves when they are in `histories`.
function readHistory(pane) {
  const key = listKey(pane);
  const had = histories.get(key);
  if (readingHistory.has(key)) return readingHistory.get(key);
  if (had && Date.now() - had.at < LIST_MS) return null;
  const read = (async () => {
    let prompts = had?.prompts ?? [];
    try {
      own.historian ??= await readTextFile(`${appHome()}/mods/my-composer/history.py`);
      if (!own.historian) throw new Error("history.py is missing");
      const result = await exec("python3", ["-I", "-c", own.historian, pane.cwd, "100"], { on: machineOf(pane.terminal), timeout: 15000 });
      if (result.code === 0) {
        prompts = JSON.parse(result.stdout).prompts;
        sent.delete(key); // Claude Code has written them to its history by now
      }
    } catch {
      // No answer: the prompts read before stay.
    }
    histories.set(key, { at: Date.now(), prompts });
    readingHistory.delete(key);
  })();
  readingHistory.set(key, read);
  return read;
}

// Reads a folder's commands and skills where the agent runs; panes on the same folder share
// one read. Resolves when the list is in `listed`.
function readCommands(pane) {
  const key = listKey(pane);
  const had = listed.get(key);
  if (reading.has(key)) return reading.get(key);
  if (had && Date.now() - had.at < LIST_MS) return null;
  const read = (async () => {
    let list = had?.list ?? [];
    let error = null;
    try {
      own.lister ??= await readTextFile(`${appHome()}/mods/my-composer/commands.py`);
      if (!own.lister) throw new Error("commands.py is missing");
      const result = await exec("python3", ["-I", "-c", own.lister, pane.cwd], { on: machineOf(pane.terminal), timeout: 20000 });
      if (result.code === 0) list = JSON.parse(result.stdout).commands;
      else error = result.stderr.trim().split("\n").pop() || `python3 exited with ${result.code}`;
    } catch (e) {
      error = String(e?.message ?? e);
    }
    listed.set(key, { at: Date.now(), list, all: null, error });
    reading.delete(key);
  })();
  reading.set(key, read);
  return read;
}

function programIcon(program, size, color) {
  if (!program?.icon) return null;
  return program.tint ? svg(program.icon).size(size).flex_none().text_color(color) : image(program.icon).w(size).h(size).flex_none();
}

function folderOf(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(`${h}/`) ? `~${cwd.slice(h.length)}` : cwd;
}

export default class Composer extends View {
  init(_props, cx) {
    this.paneId = props()?.pane ?? null;
    this.terminal = props()?.terminal ?? null;
    this.sending = 0;
    this.error = null;
    this.sentMs = null;
    this.hasFocus = false;
    this.hovered = false;
    this.width = 0;
    this.pick = null; // the row chosen with ↑ ↓ for `pickText`; null: the list's own highlight
    this.top = 0;
    this.pickText = null;
    this.closedAt = null; // the text Esc closed the list at
    this.mention = null; // the "@" being typed at the cursor: { start, query }
    this.fileKey = null; // machine|folder|query of that mention
    this.fileItems = []; // the paths shown for it (the last answer, until the next arrives)
    this.fileSeq = 0;
    this.filePick = 0;
    this.fileTop = 0;
    this.fileClosed = null; // the fileKey Esc closed the list at
    this.past = null; // walking the history: its index, and the prompt shown, { at, text }
    this.walks = true; // ↑ ↓ walk the history: the box is empty, or shows a prompt of it untouched
    this.stopping = false;
    this.roomy = false; // the text needs more than the frame's one row
    this.kb = START; // what keyboard.js remembers for this pane
    this.visit = -1; // own.visit when the person was last seen here
    this.movedAt = 0;
    this.lookedAgain = null;

    const draft = (this.terminal && drafts.get(this.terminal)) || "";
    this.typed = [draft, draft]; // the last two texts the box reported
    this.input = TextareaState.new({ placeholder: "Type here: Enter sends", value: draft });
    this.input.set_auto_grow(1, MAX_ROWS);
    this.measure(draft);
    this.input.on("change", (_e, cx) => this.changed(cx));
    // Shift+Enter: the box puts the new line in itself and only reports it.
    this.input.on("submit", (e, cx) => { if (!e?.shift) cx.spawn(async (cx) => this.submit(cx)); });
    this.input.on("focus", (_e, cx) => {
      this.hasFocus = true;
      own.keyboard = this.terminal;
      this.noteHere();
      this.kb = cameToBox(this.kb);
      cx.notify();
    });
    this.input.on("blur", (_e, cx) => {
      this.hasFocus = false;
      if (own.keyboard === this.terminal) own.keyboard = null;
      cx.notify();
    });
    this.input.on("paste_other", (_e, cx) => cx.spawn(async (cx) => this.paste(cx, undefined)));
    bindKeys(cx);

    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") this.input.focus();
        else if (command === "box") this.toggle();
        else if (command.startsWith("fill:") && this.isMine()) {
          this.setText(command.slice("fill:".length), cx);
          this.input.focus();
        } else if (command === "paste" && this.isMine()) {
          await this.paste(cx, cx.read_from_clipboard?.());
          this.input.focus();
        } else if (command.startsWith("attach:") && this.isMine()) {
          this.attach(command.slice("attach:".length), cx);
          this.input.focus();
        } else if (command === "send" && this.isMine()) await this.submit(cx);
        cx.notify();
      }
    });
    if (checking()) return;
    const docs = (cx) => cx.spawn(async (cx) => { if (await readDocs()) cx.notify(); });
    docs(cx);
    cx.timer.every(DOCS_MS, docs);
    cx.spawn(async () => pruneFiles());
    this.loadCommands(cx); // ready before the first "/"
    this.loadHistory(cx); // and before the first ↑
  }

  pane() {
    return panes().find((p) => p.pane === this.paneId) ?? null;
  }

  files() {
    return (this.terminal && attached.get(this.terminal)) || [];
  }

  // Attaches a file to this pane's draft. For a terminal on another machine its copy there is
  // started at once, so Enter does not wait for it.
  attach(path, cx) {
    const terminal = this.terminal;
    if (!terminal || !path || this.files().some((f) => f.path === path)) return;
    const file = { id: (own.files += 1), path, picture: isPicture(path), there: null, error: null };
    file.there = copyBeside(terminal, path).catch((e) => {
      file.error = String(e?.message ?? e);
      return null;
    });
    attached.set(terminal, [...this.files(), file]);
    cx.spawn(async (cx) => {
      await file.there;
      cx.notify(); // shows a copy that failed
    });
    this.reflect(this.input.value(), cx);
    cx.notify();
  }

  detach(id, cx) {
    if (!this.terminal) return;
    attached.set(this.terminal, this.files().filter((f) => f.id !== id));
    this.input.focus();
    this.reflect(this.input.value(), cx);
    cx.notify();
  }

  // Cmd+V: copied files and pictures are attached; anything else is pasted as text, as always.
  // `text`: the clipboard's text when the key was pressed.
  async paste(cx, text) {
    let items = [];
    if (appWindow()?.platform === "macos" && !checking()) {
      const picture = `${DATA}/paste-${Date.now()}-${own.files + 1}.png`;
      try {
        await fs.mkdir(`${appHome()}/${DATA}`, { recursive: true });
        const args = ["-l", "JavaScript", `${appHome()}/mods/my-composer/clipboard.jxa`, `${appHome()}/${picture}`];
        const result = await exec("osascript", PASTEBOARD ? [...args, PASTEBOARD] : args, { timeout: 10000 });
        items = parseClipboard(result.stdout);
      } catch {
        // The reader did not run: the text is still pasted.
      }
    }
    if (items.length) {
      for (const item of items) this.attach(item.path, cx);
    } else if (text) {
      this.input.replace(text);
      this.changed(cx);
    }
  }

  // This pane is the one a key or a command means: the focused one; with the keyboard in a box,
  // that box's; with it nowhere in the tab, the tab's first terminal.
  isMine() {
    const shown = focused();
    if (shown?.pane) return shown.pane === this.paneId;
    if (shown?.terminal) return shown.terminal === this.terminal;
    if (own.keyboard) return own.keyboard === this.terminal;
    const tab = shown?.tab ?? shownTab();
    return panes().find((p) => p.terminal && p.tab === tab)?.pane === this.paneId;
  }

  // The key goes to every shown pane's copy: the box that has the keyboard gives it back to its
  // terminal, else the focused pane's box takes it.
  toggle() {
    if (this.hasFocus) this.toTerminal();
    else if (!own.keyboard && this.terminal && this.isMine()) this.input.focus();
  }

  noteHere() {
    if (own.focusedPane !== this.paneId) {
      own.focusedPane = this.paneId;
      own.visit += 1;
    }
    this.visit = own.visit;
  }

  // The person sends the keyboard to this pane's terminal.
  toTerminal() {
    this.noteHere();
    this.kb = sentToTerminal(this.kb, this.pane()?.status === "blocked");
    run("pane.focus", { pane: this.paneId });
  }

  // Moves the keyboard by keyboard.js's rules. Called while drawing, which is when focus and
  // the agent's status are seen to change; the move itself waits for the drawing to end.
  autoKeyboard(cx, p, shown) {
    const mine = this.hasFocus || (!own.keyboard && shown?.pane === this.paneId);
    // The app says this pane is focused while another pane's box still holds the keyboard:
    // that box may not have been told yet that it lost it. One more look, a moment later.
    if (!mine && own.keyboard && shown?.pane === this.paneId) {
      const moment = `${own.keyboard}|${own.visit}`;
      if (this.lookedAgain !== moment) {
        this.lookedAgain = moment;
        cx.timer.after(60, (cx) => cx.notify());
      }
    }
    const arriving = mine && this.visit !== own.visit;
    if (mine) this.visit = own.visit;
    const { state, action } = nextKeyboard(this.kb, {
      mine,
      arriving,
      claude: isClaude(p),
      blocked: p.status === "blocked",
      hasFocus: this.hasFocus,
      empty: !this.input.value().trim() && this.files().length === 0,
    });
    this.kb = state;
    // Not a flag cleared by the timer: a timer that never ran would end all moves.
    if (!action || checking() || Date.now() - this.movedAt < 150) return;
    this.movedAt = Date.now();
    cx.timer.after(0, (cx) => {
      if (action === "take") this.input.focus();
      else run("pane.focus", { pane: this.paneId });
      cx.notify();
    });
  }

  changed(cx) {
    const text = this.input.value();
    if (text !== this.typed[1]) this.typed = [this.typed[1], text];
    if (this.terminal) drafts.set(this.terminal, text);
    this.reflect(text, cx);
  }

  // What is drawn around the text follows it; true when that changed. Redraws are kept to those
  // changes: a redraw repaints the whole window, and this runs on every key.
  measure(text) {
    const pane = this.pane();
    const claude = isClaude(pane);
    const mode = claude ? modeOf(text) : null;
    const hinted = mode ? null : commandOf(text)?.name ?? null;
    const roomy = this.wantsRoom(text) || this.files().length > 0;
    const lines = lineCount(text);
    const cursor = Math.min(this.input.selected_range()?.start ?? text.length, text.length);
    const mention = claude && pane.cwd ? mentionAt(text, cursor) : null;
    // An edit of a prompt from the history makes it the box's own text.
    if (this.past && text !== this.past.text) this.past = null;
    const walks = !text || Boolean(this.past);
    const redraw = mode === "slash" || mode !== this.mode || hinted !== this.hinted || roomy !== this.roomy
      || (roomy && lines !== this.lines) || Boolean(this.error) || Boolean(mention) || Boolean(this.mention)
      || walks !== this.walks;
    this.walks = walks;
    // Enter's new line ends the mention before the submit is reported: its list and pick stay.
    if (mention) {
      const key = `${listKey(pane)}|${mention.query}`;
      if (key !== this.fileKey) {
        this.fileKey = key;
        this.filePick = 0;
        this.fileTop = 0;
      }
    }
    this.mention = mention;
    // Enter's new line ends the "slash" mode before the submit is reported: the pick stays.
    if (mode === "slash" && text !== this.pickText) {
      this.pick = null;
      this.top = 0;
      this.pickText = text;
    }
    this.mode = mode; // "bash", "slash" or null: what the text's first character asks for
    this.hinted = hinted; // the command whose arguments are being typed
    this.roomy = roomy;
    this.lines = lines;
    this.error = null;
    return redraw;
  }

  reflect(text, cx) {
    const redraw = this.measure(text);
    if (this.mode === "slash") this.loadCommands(cx);
    if (this.mention) this.searchFiles(cx);
    if (redraw) cx.notify();
  }

  // The cursor goes after the text: a draft that comes back, or a completed command, is typed on.
  setText(text, cx) {
    this.setTextAt(text, text.length, cx);
  }

  setTextAt(text, cursor, cx) {
    this.typed = [text, text];
    this.input.set_value(text);
    this.input.set_selected_range({ start: cursor, end: cursor });
    if (this.terminal) drafts.set(this.terminal, text);
    this.reflect(text, cx);
  }

  // Asks the terminal's machine for the files the mention names, once typing pauses. An answer
  // is kept, so going back over a query costs nothing.
  searchFiles(cx) {
    const pane = this.pane();
    const key = this.fileKey;
    const query = this.mention.query;
    const had = fileLists.get(key);
    if (had) {
      this.fileItems = had;
      return;
    }
    if (checking()) return;
    const seq = (this.fileSeq += 1);
    cx.timer.after(SEARCH_MS, (cx) => {
      if (seq !== this.fileSeq) return; // more was typed since
      cx.spawn(async (cx) => {
        let items = null;
        try {
          own.searcher ??= await readTextFile(`${appHome()}/mods/my-composer/files.py`);
          if (!own.searcher) throw new Error("files.py is missing");
          const result = await exec("python3", ["-I", "-c", own.searcher, pane.cwd, query, "40"], { on: machineOf(pane.terminal), timeout: 15000 });
          if (result.code === 0) items = JSON.parse(result.stdout).items;
        } catch {
          // No answer: no list for this query, and it is asked again next time.
        }
        if (!items) return;
        if (fileLists.size > 300) fileLists.clear();
        fileLists.set(key, items);
        if (this.fileKey !== key) return;
        this.fileItems = items;
        cx.notify();
      });
    });
  }

  loadHistory(cx) {
    const pane = this.pane();
    if (checking() || !pane?.terminal || !pane.cwd || !isClaude(pane)) return;
    const read = readHistory(pane);
    if (read) cx.spawn(async (cx) => { await read; cx.notify(); });
  }

  // ↑ (`by` 1) shows the prompt before, ↓ the one after; ↓ past the newest empties the box.
  walkHistory(by, cx) {
    const pane = this.pane();
    if (!isClaude(pane) || !pane.cwd) return;
    const key = listKey(pane);
    if (!histories.has(key)) {
      // The first ↑ in a folder: the press is kept until its history is here.
      const read = readHistory(pane);
      if (read) {
        cx.spawn(async (cx) => {
          await read;
          if (this.walks && histories.has(key)) this.walkHistory(by, cx);
        });
      }
      return;
    }
    this.loadHistory(cx); // a list read a while ago is read again, for the next ↑
    const prompts = mergeHistory(sent.get(key) ?? [], histories.get(key)?.prompts ?? []);
    const at = stepHistory(this.past?.at ?? null, prompts.length, by);
    if (at === (this.past?.at ?? null)) return;
    const text = at === null ? "" : prompts[at];
    this.past = at === null ? null : { at, text };
    this.setText(text, cx);
    cx.notify();
  }

  // Esc: Claude at work is stopped, as its own input does, and the keyboard stays here.
  // Otherwise the keyboard goes to the terminal.
  escape(cx) {
    const pane = this.pane();
    if (!isClaude(pane) || pane.status !== "working" || this.stopping) return this.toTerminal();
    this.stopping = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await hc(["interrupt", "--json", this.terminal]);
      } catch {
        // It keeps working: Esc again, or the key to the terminal.
      }
      this.stopping = false;
      cx.notify();
    });
  }

  // Shift+Tab: Claude Code's own key, pressed in its terminal for it.
  switchMode(cx) {
    if (!isClaude(this.pane())) return;
    cx.spawn(async () => hc(["keys", "--json", this.terminal, "shift+tab"]).catch(() => {}));
  }

  // What floats over the box now: the "@" files or the "/" commands, as
  // { kind, items, pick, top, note }, or null.
  menu(text) {
    if (this.mention && this.fileItems.length && this.fileClosed !== this.fileKey) {
      const count = this.fileItems.length;
      const pick = Math.min(this.filePick, count - 1);
      return { kind: "file", items: this.fileItems, pick, top: windowTop(this.fileTop, pick, count), note: null };
    }
    const s = this.mode === "slash" && !this.roomy ? this.slash(text) : null;
    return s ? { kind: "slash", ...s } : null;
  }

  menuKey(key, cx) {
    const text = this.input.value();
    const m = this.menu(text);
    if (!m) {
      // No list: the keys are bound for the history then (measure's `walks`).
      if (key === "escape") return this.escape(cx);
      if (key !== "tab" && this.walks) this.walkHistory(key === "up" ? 1 : -1, cx);
      return;
    }
    if (m.kind === "slash") return this.slashKey(key, cx);
    if (key === "escape") this.fileClosed = this.fileKey;
    else if (key === "tab") return this.acceptFile(m.items[m.pick], cx);
    else {
      this.filePick = step(m.pick, m.items.length, key === "down" ? 1 : -1);
      this.fileTop = windowTop(m.top, this.filePick, m.items.length);
    }
    cx.notify();
  }

  // Completes the mention at the cursor to `path`.
  acceptFile(path, cx) {
    const text = this.input.value();
    const cursor = Math.min(this.input.selected_range()?.start ?? text.length, text.length);
    const token = mentionAt(text, cursor);
    if (!token) return;
    const next = applyMention(text, token, cursor, path);
    this.setTextAt(next.text, next.cursor, cx);
    this.input.focus();
    cx.notify();
  }

  loadCommands(cx) {
    const pane = this.pane();
    if (checking() || !pane?.terminal || !pane.cwd || !isClaude(pane)) return;
    const read = readCommands(pane);
    if (read) cx.spawn(async (cx) => { await read; cx.notify(); });
  }

  // The list for a text: { items, pick, top, note }, or null when none shows. `pick` is -1 when
  // nothing is highlighted.
  slash(text) {
    const query = slashQuery(text);
    const pane = this.pane();
    if (query === null || text === this.closedAt || !isClaude(pane)) return null;
    const items = matches(commandsOf(pane), query);
    if (!items.length) return null;
    const known = listed.get(listKey(pane));
    const mine = this.pickText === text;
    const pick = mine && this.pick !== null ? Math.min(this.pick, items.length - 1) : highlighted(items);
    const note = known?.error ? `skills not read: ${known.error}` : known ? null : "reading skills…";
    return { items, pick, top: windowTop(mine ? this.top : 0, Math.max(pick, 0), items.length), note };
  }

  slashKey(key, cx) {
    const text = this.input.value();
    const s = this.slash(text);
    if (!s) return;
    if (key === "escape") this.closedAt = text;
    else if (key === "tab") return this.complete(s.items[Math.max(s.pick, 0)], cx);
    else {
      this.pick = step(s.pick, s.items.length, key === "down" ? 1 : -1);
      this.pickText = text;
      this.top = windowTop(s.top, this.pick, s.items.length);
    }
    cx.notify();
  }

  // "/name " in the box, the cursor after it, for its arguments.
  complete(command, cx) {
    this.setText(`/${command.name} `, cx);
    this.input.focus();
    cx.notify();
  }

  async submit(cx) {
    const terminal = this.terminal;
    // Enter on an open "@" list completes the path, as in Claude Code, and sends nothing. While
    // the list for what was typed is still on its way, Enter waits for it: sending "@pa" as
    // typed, because the answer was a moment late, would be a surprise.
    const now = this.input.value();
    const before = now === this.typed[1] ? this.typed[0] : this.typed[1];
    const at = enterAt(now, before);
    const pane = this.pane();
    const token = at >= 0 && isClaude(pane) && pane.cwd ? mentionAt(before, at) : null;
    if (token) {
      const key = `${listKey(pane)}|${token.query}`;
      const items = fileLists.get(key);
      if (key !== this.fileClosed && (!items || items.length)) {
        if (items) {
          const next = applyMention(before, token, at, items[Math.min(key === this.fileKey ? this.filePick : 0, items.length - 1)]);
          this.setTextAt(next.text, next.cursor, cx);
        } else this.setTextAt(before, at, cx);
        cx.notify();
        return;
      }
    }
    let text = messageOnEnter(this.input.value(), this.typed);
    const s = this.slash(text);
    if (s && s.pick >= 0) text = `/${s.items[s.pick].name}`;
    const files = this.files();
    if (!terminal || (!text.trim() && !files.length)) {
      this.setText(text, cx); // takes back the new line Enter put in
      cx.notify();
      return;
    }
    // Cleared at once, so a slow send never holds up the next message.
    this.closedAt = null;
    attached.delete(terminal);
    this.setText("", cx);
    drafts.delete(terminal);
    this.sending += 1;
    cx.notify();
    const started = Date.now();
    let failure;
    try {
      const paths = [];
      for (const file of files) {
        const there = await file.there;
        if (!there) throw new Error(`a file was not copied to the terminal's machine (${file.error})`);
        paths.push(there);
      }
      failure = hcError(await hc(["send", "--json", terminal, "--", composeMessage(text, paths)]));
    } catch (e) {
      failure = { kind: "", message: String(e?.message ?? e) };
    }
    this.sending -= 1;
    if (!failure) {
      const key = pane?.cwd ? listKey(pane) : null;
      if (key && text.trim()) sent.set(key, [text, ...(sent.get(key) ?? [])].slice(0, 50));
    }
    if (failure) {
      attached.set(terminal, [...files, ...this.files()]);
      this.setText(mergeDraft(text, this.input.value()), cx);
      this.error = sendErrorText(failure);
    } else {
      this.sentMs = Date.now() - started;
      // The command opened a picker or a dialog there: its keys are the terminal's.
      if (opensScreen(text) && this.hasFocus) this.toTerminal();
    }
    cx.notify();
  }

  dropped(paths, cx) {
    for (const path of paths ?? []) this.attach(path, cx);
    this.input.focus();
  }

  key(e, cx) {
    if (e.key !== "escape") return;
    this.escape(cx);
    cx.stop_propagation();
  }

  // Before the first layout the width is not known: only a new line asks for room then.
  wantsRoom(text) {
    return needsRoom(text, this.width ? columnsIn(this.width, TEXT_PX) : Infinity);
  }

  resized(size, cx) {
    const width = size.width / (settings().zoom ?? 1);
    if (width === this.width) return;
    this.width = width;
    const roomy = this.wantsRoom(this.input.value()) || this.files().length > 0;
    // What floats is as wide as the pane: it is drawn again at the new width.
    if (roomy === this.roomy && !roomy && this.mode !== "slash") return;
    this.roomy = roomy;
    cx.notify();
  }

  // The prompt mark before the text, as in Claude Code's own input: lit while the box has the
  // keyboard, in the shell color for a "!" command.
  mark(t, font, bashColor) {
    return div().flex_none().w(16).text_size(TEXT_PX).font_semibold()
      .text_color(this.mode === "bash" ? bashColor : this.hasFocus ? t.accent : t.dim)
      .when(Boolean(font), (el) => el.font_family(font))
      .child("❯");
  }

  // The text box, wherever it is drawn: in the frame, or grown over the terminal.
  field(t, font, listShown) {
    return div().id(`my-composer-paste-${this.paneId}`).w_full().flex_1().min_w(0)
      .key_context(PASTE_CONTEXT)
      .on_action(PASTE_ACTION, (_e, cx) => {
        const text = cx.read_from_clipboard?.();
        cx.spawn(async (cx) => this.paste(cx, text));
      })
      .on_action(MODE_ACTION, (_e, cx) => this.switchMode(cx))
      .child(div().id(`my-composer-field-${this.paneId}`).w_full()
        .when(listShown, (el) => el.key_context(SLASH_CONTEXT))
        .on_action(SLASH_KEYS.up, (_e, cx) => this.menuKey("up", cx))
        .on_action(SLASH_KEYS.down, (_e, cx) => this.menuKey("down", cx))
        .on_action(SLASH_KEYS.tab, (_e, cx) => this.menuKey("tab", cx))
        .on_action(SLASH_KEYS.escape, (_e, cx) => this.menuKey("escape", cx))
        .on_key_down((e, cx) => this.key(e, cx))
        .child(Textarea.new(this.input).w_full().text_size(TEXT_PX).text_color(t.foreground)
          .when(Boolean(font), (el) => el.font_family(font))));
  }

  // The attached files, over the text: "[Image #1] ×", red when its copy to the terminal's
  // machine failed.
  chips(t, font) {
    const files = this.files();
    const labels = labelsOf(files);
    return h_flex().id(`my-composer-files-${this.paneId}`).w_full().gap(6).flex_wrap().pb(4).text_size(12)
      .children(files.map((file, index) => h_flex().id(`my-composer-file-${file.id}`).h(22).flex_none().pl(6).pr(2).gap(4).items_center()
        .rounded(4).bg(t.selected).text_color(file.error ? t.blocked : t.muted)
        .child(div().max_w(320).truncate().when(Boolean(font), (el) => el.font_family(font))
          .child(file.error ? `${labels[index]} not copied: ${file.error}` : labels[index]))
        .child(div().id(`my-composer-file-x-${file.id}`).size(18).flex().items_center().justify_center().rounded(4)
          .text_color(t.dim).cursor_pointer().hover((style) => style.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.detach(file.id, cx)).child("×"))));
  }

  // The list that floats over the box: commands with what they do, or files by their path.
  menuList(t, s, font) {
    const row = (item, offset) => {
      const index = s.top + offset;
      const line = h_flex().id(`my-composer-menu-${this.paneId}-${index}`).w_full().h(26).px(8).gap(10).items_center().rounded(6).cursor_pointer()
        .when(index === s.pick, (el) => el.bg(t.selected))
        .hover((style) => style.bg(t.hover));
      if (s.kind === "file") {
        return line.on_click((_e, cx) => this.acceptFile(item, cx))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).when(Boolean(font), (el) => el.font_family(font)).child(item))
          .when(item.endsWith("/"), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("folder")));
      }
      const command = item;
      return line.on_click((_e, cx) => this.complete(command, cx))
        .child(div().flex_none().text_color(t.foreground).when(Boolean(font), (el) => el.font_family(font)).child(`/${command.name}`))
        .when(Boolean(command.hint), (el) => el.child(div().flex_none().max_w(240).truncate().text_color(t.dim).child(command.hint)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(command.description ?? ""))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(command.source));
    };
    const shown = s.items.slice(s.top, s.top + ROWS);
    const count = s.items.length > ROWS ? `${s.top + 1}–${s.top + shown.length} of ${s.items.length}` : null;
    const foot = [count, s.note].filter(Boolean).join(" · ");
    return v_flex().id(`my-composer-menu-${this.paneId}`).w_full().p(4).rounded(10)
      .bg(t.popover).border_1().border_color(t.border).shadow_md().text_size(12.5)
      .children(shown.map(row))
      .when(Boolean(foot), (el) => el.child(div().px(8).pt(3).pb(1).text_size(11).text_color(t.dim).child(foot)));
  }

  button(t, name, command, args) {
    return div().id(`my-composer-${name}-${this.paneId}`).p(3).rounded(4).text_color(t.dim)
      .hover((style) => style.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/my-composer/${name}.svg`).size(14));
  }

  // The pane's header line, as the shipped `pane` mod draws it, with the box's own notes: what
  // went wrong with a send, the mode, the arguments a command takes.
  head(t, p, mark) {
    const pane = p.pane;
    const name = ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = programIcon(p.program, 14, t.dim);
    const command = this.hinted && isClaude(p) ? commandsOf(p).find((c) => c.name === this.hinted) : null;
    const middle = this.error
      ? div().flex_1().truncate().text_color(t.blocked).child(this.error)
      : command?.hint
        ? div().flex_1().truncate().text_color(t.muted).child(`/${command.name} ${command.hint}`)
        : div().flex_1().truncate().text_color(t.dim).child(folderOf(p.cwd));
    const note = this.stopping ? "Stopping…"
      : this.sending > 0 ? "Sending…"
        : this.sentMs !== null ? `Delivered in ${duration(this.sentMs)}` : null;
    return h_flex().id(`my-composer-head-${pane}`).w_full().h(HEAD_PX).flex_none().px(10).gap(8).items_center().text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .child(middle)
      .when(this.mode === "bash", (el) => el.child(div().flex_none().font_semibold().text_color(mark).child("! bash mode")))
      .when(Boolean(note), (el) => el.child(div().flex_none().text_color(t.dim).child(note)))
      .when(p.status === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(p.status === "blocked", (el) => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(`${t.blocked}26`).text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(p.status === "done", (el) => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, (el) => el
        .child(this.button(t, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, "close", "pane.close", { pane })));
  }

  render(cx) {
    const t = theme();
    const p = this.pane();
    if (!p) return div();
    const shown = focused();
    // With the keyboard in a box the app's focused pane may be a stale one: not followed then.
    if (shown?.pane && !own.keyboard && shown.pane !== own.focusedPane) {
      own.focusedPane = shown.pane;
      own.visit += 1;
    }
    if (p.terminal) this.autoKeyboard(cx, p, shown);
    const mark = t.ansi5 ?? t.accent;
    const edge = this.mode === "bash" ? mark : this.hasFocus ? t.accent : t.border;
    const frame = v_flex().id(`my-composer-${p.pane}`).size_full().justify_end().bg(t.background).border_t(1).border_color(edge);
    // A mod pane has no terminal to type to: the header line alone.
    if (!p.terminal) return frame.child(this.head(t, p, mark));

    const font = settings().font_family ?? settings().font;
    const files = this.files();
    const typing = this.roomy && this.hasFocus; // drawn over the terminal, grown upward
    const folded = this.roomy && !this.hasFocus; // in the frame, cut to its first row
    const s = folded ? null : this.menu(this.input.value());
    const list = s ? div().w(Math.max(240, Math.min(this.width - 8, 960))).child(this.menuList(t, s, font)) : null;
    const keys = Boolean(s) || this.walks; // ↑ ↓ Tab Esc are the list's, or the history's
    // The grown box: the frame's own look (its top line, its padding), as wide as the pane, and
    // it ends where the header line starts, so it covers the frame's empty row.
    // The list goes on top of it: what floats is one column, the list over the grown box.
    const grown = typing
      ? v_flex().w(this.width)
        .when(Boolean(list), (el) => el.child(div().pb(4).child(list)))
        .child(v_flex().id(`my-composer-grown-${p.pane}`).w_full().px(10).pt(5).pb(5)
          .bg(t.raised).border_t(1).border_color(edge)
          .on_drop((e, cx) => this.dropped(e.paths, cx))
          .when(files.length > 0, (el) => el.child(this.chips(t, font)))
          .child(h_flex().w_full().items_start().child(this.mark(t, font, mark)).child(this.field(t, font, keys))))
      : null;
    // The box stands out from the terminal above and the header line below: a lighter ground,
    // and the frame's top line in the accent color while it has the keyboard.
    const box = h_flex().id(`my-composer-box-${p.pane}`).w_full().h(BOX_PX).flex_none().px(10).pt(5).items_start()
      .bg(t.raised)
      .child(this.mark(t, font, mark))
      .when(folded, (el) => el
        .child(div().flex_1().min_w(0).h(BOX_PX - 9).overflow_hidden().child(this.field(t, font, false)))
        .child(div().flex_none().pl(10).pt(2).text_size(12).text_color(t.dim).child(foldedNote(files.length, this.lines))))
      .when(!this.roomy, (el) => el.child(this.field(t, font, keys)));
    // What floats sits right above what it is anchored to: the list above the box, the grown
    // box above the header line.
    return frame
      .on_size_change((size, cx) => this.resized(size, cx))
      .on_drop((e, cx) => this.dropped(e.paths, cx))
      .child(Popup.new(`my-composer-pop-${p.pane}`, box).w_full().anchor("bottom_left")
        .when(Boolean(list) && !typing, (el) => el.content(list)))
      .child(Popup.new(`my-composer-grow-${p.pane}`, this.head(t, p, mark)).w_full().anchor("bottom_left")
        .when(Boolean(grown), (el) => el.content(grown)));
  }
}
