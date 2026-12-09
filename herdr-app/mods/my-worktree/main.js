// Worktree dialog: { space, action: "new" | "open" | "remove" } or
// { folder, machine } for a repo without a space; optional { branch, tab, argv }.
// Opened with no props (a key: mod.open:my-worktree) it removes the focused space's worktree.
// (Personal clone of the shipped `worktree` mod. Removal runs in a core terminal instead of
// exec(): deleting a big checkout outlasts exec's 30 s, and a kill mid-way left half-deleted
// worktrees. my-spaces watches the terminal, shows "deleting…" on the row, then closes the space.
// The terminal only renames the checkout aside and clears its git entry, so the space closes
// within seconds; the files are deleted after it, in the background: see REMOVE.)

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { run, props, closeOverlay, theme, spaces, panes, exec, home, focused, hc, shared, setShared } from "herdr";

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  if (!s) return null;
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder || null;
}

// Checkouts go to <ROOT>/<repo>/<branch, slashes as dashes>.
const ROOT = (home) => `${home}/.herdr/worktrees`;
// Home as ~ (git says C:/Users/x where Windows says C:\Users\x).
const tilde = (path, userHome) => {
  const [p, h] = [path, userHome].map((s) => s.replace(/\\/g, "/"));
  return p.startsWith(h) ? `~${p.slice(h.length)}` : path;
};
const slug = (branch) => branch.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
const ago = (s) => {
  const d = Date.now() / 1000 - s;
  return d < 3600 ? `${Math.max(1, Math.round(d / 60))}m` : d < 86400 ? `${Math.round(d / 3600)}h` : d < 86400 * 60 ? `${Math.round(d / 86400)}d` : `${Math.round(d / 86400 / 30)}mo`;
};

// Every checkout of a repo (`git worktree list`), the main one first, then
// the most recently committed: { path, branch, main, at }.
async function checkouts(repo, on) {
  const list = await git(repo.main, ["worktree", "list", "--porcelain"], on);
  if (!list.ok) return [];
  const refs = await git(repo.main, ["for-each-ref", "--format=%(refname:short)%09%(committerdate:unix)", "refs/heads"], on);
  const when = new Map(refs.out.split("\n").map((l) => l.split("\t")).map(([b, at]) => [b, Number(at) || 0]));
  const out = [];
  for (const block of list.out.split(/\n\n+/)) {
    const lines = block.split("\n");
    const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    if (!path || lines.some((l) => l === "bare" || l.startsWith("prunable"))) continue;
    const branch = lines.find((l) => l.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, "") ?? null;
    out.push({ path, branch, main: out.length === 0, at: branch ? (when.get(branch) ?? 0) : 0 });
  }
  return out.sort((a, b) => b.main - a.main || b.at - a.at);
}

// The space showing a checkout: its first terminal is in it (the deepest checkout wins).
function spaceOf(path, all, on) {
  const inside = (p, dir) => p === dir || p.startsWith(dir + "/");
  return spaces().find((s) => (s.machine ?? null) === (on ?? null) && (() => {
    const at = place(s)?.replace(/\\/g, "/");
    if (!at || !inside(at, path)) return false;
    return !all.some((c) => c.path !== path && c.path.length > path.length && inside(at, c.path));
  })());
}

async function git(cwd, args, on) {
  const r = await exec("git", args, { cwd, on });
  return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? r.stdout ?? "").trim() };
}

// The submodule repos git keeps for a checkout (nested ones too, checked out
// or not): { name, dir, pinned }. `config` is the args that read its
// .gitmodules; `pinned` is the commit its parent records ("" if none).
async function modules(gitDir, config, on, out = [], parent = "") {
  const keys = await git(gitDir, ["--git-dir", gitDir, "config", ...config, "-z", "--get-regexp", "^submodule\\..*\\.path$"], on);
  if (!keys.ok) return out; // no .gitmodules, or no submodules in it
  // -z: "key\nvalue" records ended by NUL, so names and paths may hold spaces.
  for (const record of keys.out.split("\0").filter(Boolean)) {
    const at = record.indexOf("\n");
    const name = record.slice("submodule.".length, at - ".path".length);
    const dir = `${gitDir}/modules/${name}`;
    if (!(await git(gitDir, ["--git-dir", dir, "rev-parse", "--git-dir"], on)).ok) continue; // never checked out
    const pinned = await git(gitDir, ["--git-dir", gitDir, "rev-parse", `HEAD:${record.slice(at + 1)}`], on);
    // Names are only unique within their parent: nested ones carry its name.
    out.push({ name: parent + name, dir, pinned: pinned.ok ? pinned.out : "" });
    if ((await git(gitDir, ["--git-dir", dir, "cat-file", "-e", "HEAD:.gitmodules"], on)).ok) await modules(dir, ["--blob", "HEAD:.gitmodules"], on, out, `${parent + name}/`);
  }
  return out;
}

// The worktree's submodules, and the names of those with commits that exist
// nowhere else: not on a remote, and not the commit the parent pins (git
// fetches that by hash, so it is often on no remote branch here).
async function submodules(top, on) {
  const gitDir = await git(top, ["rev-parse", "--absolute-git-dir"], on);
  if (!gitDir.ok) throw new Error(gitDir.err || "git rev-parse failed.");
  const mods = await modules(gitDir.out, ["--file", `${top}/.gitmodules`], on);
  const unpushed = [];
  for (const m of mods) {
    const local = await git(gitDir.out, ["--git-dir", m.dir, "rev-list", "-n1", "--all", "--not", "--remotes", ...(m.pinned ? [m.pinned] : [])], on);
    if (!local.ok) throw new Error(local.err || `Couldn't check submodule ${m.name}.`);
    if (local.out) unpushed.push(m.name);
  }
  return { mods, unpushed };
}

// The repo a folder belongs to: its main checkout and name, and whether
// the folder is itself a linked worktree. null outside git.
async function repoOf(folder, on) {
  const top = await git(folder, ["rev-parse", "--show-toplevel"], on);
  const common = await git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"], on);
  if (!top.ok || !common.ok) return null;
  const main = common.out.endsWith("/.git") ? common.out.slice(0, -5) : common.out;
  return { top: top.out, main, name: main.split("/").pop(), linked: main !== top.out };
}

const STATUS = ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain"];
// Everything the remove dialog asks about a folder, in one trip to its machine: each exec
// is a trip, and six of them in a row were the dialog's wait. Exits 3 or 4 outside git.
const CHECK = `cd "$1" 2>/dev/null || exit 3
printf 'home\\t%s\\n' "$HOME"
top=$(git rev-parse --show-toplevel 2>/dev/null) || exit 4
common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || exit 4
printf 'top\\t%s\\ncommon\\t%s\\n' "$top" "$common"
[ -f "$top/.gitmodules" ] && printf 'modules\\t1\\n'
st=$(git ${STATUS.join(" ")}) || exit 5
[ -n "$st" ] && printf 'dirty\\t1\\n'
exit 0`;
// A check this recent is not made again at Enter.
const FRESH = 2000;

// What removal runs on the checkout's machine: sh -c REMOVE sh <main> <top> <1 to force>.
// Deleting the files is the slow part: minutes for a checkout with node_modules, where every
// file is a hard link shared with the other checkouts and each unlink costs more the more of
// them there are. So the folder is renamed aside and git clears the entry of a folder that is
// gone, which is the whole wait; the files go in the background at idle priority. Before
// deleting, that job ends what still runs in the folder (hunk --watch outlives its terminal),
// and after it sweeps folders an interrupted removal left more than a day ago. The job gets a
// session of its own before this script returns: what is left in the terminal's ends with it.
// Unforced, a checkout with changes is refused, as git worktree remove would.
const REMOVE = `main=$1 top=$2 force=$3
if [ "$force" != 1 ] && [ -n "$(git -C "$top" ${STATUS.join(" ")} 2>/dev/null)" ]; then
  echo "$top contains modified or untracked files" >&2
  exit 1
fi
trash="$(dirname "$top")/.$(basename "$top").removing-$$"
mv "$top" "$trash" || exit 1
if ! git -C "$main" worktree remove --force "$top"; then
  mv "$trash" "$top"
  exit 1
fi
bg='trash=$1
sleep 10
if [ -d /proc/self ]; then
  for p in /proc/[0-9]*; do
    case "$(readlink "$p/cwd" 2>/dev/null)" in "$trash"|"$trash"/*) kill -9 "$(basename "$p")" 2>/dev/null ;; esac
  done
fi
nice -n 19 rm -rf "$trash"
find "$(dirname "$trash")" -maxdepth 1 -name ".*.removing-*" -cmin +1440 -exec nice -n 19 rm -rf {} +'
detach() {
  if command -v setsid >/dev/null 2>&1; then setsid "$@"; else perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' "$@"; fi
}
detach sh -c 'nohup sh -c "$1" sh "$2" </dev/null >/dev/null 2>&1 &' sh "$bg" "$trash"
exit 0`;

// What removing a folder's checkout would lose: { home, repo, dirty, mods, unpushed }
// (repo null outside git; home absent where there is no sh).
async function risk(folder, on) {
  let r = null;
  try { r = await exec("sh", ["-c", CHECK, "sh", folder], { on }); } catch {}
  if (!r || ![0, 3, 4, 5].includes(r.code)) {
    // No sh there (Windows): the same answers, one call each.
    const repo = await repoOf(folder, on);
    if (!repo) return { repo: null };
    const status = await git(repo.top, STATUS, on);
    if (!status.ok) throw new Error(status.err || "git status failed.");
    return { repo, dirty: status.out !== "", ...(await submodules(repo.top, on)) };
  }
  if (r.code === 5) throw new Error((r.stderr ?? "").trim() || "git status failed.");
  const got = Object.fromEntries((r.stdout ?? "").split("\n").filter(Boolean).map((l) => l.split("\t")));
  if (r.code !== 0) return { home: got.home, repo: null };
  const main = got.common.endsWith("/.git") ? got.common.slice(0, -5) : got.common;
  const repo = { top: got.top, main, name: main.split("/").pop(), linked: main !== got.top };
  // Without a .gitmodules there is nothing to walk.
  const { mods, unpushed } = got.modules ? await submodules(repo.top, on) : { mods: [], unpushed: [] };
  return { home: got.home, repo, dirty: Boolean(got.dirty), mods, unpushed };
}

export default class Worktree extends View {
  init(_props, cx) {
    this.action = this.action ?? "remove";
    this.on = this.space()?.machine;
    this.userHome = this.on ? null : home();
    this.opening = this.action === "open";
    this.text = props()?.branch ?? "";
    this.list = undefined; // open: the checkouts, once read
    this.at = 0;
    this.input = InputState.new({ value: this.text, placeholder: this.opening ? "filter worktrees" : "branch name" });
    this.input.on("change", (_e, cx) => { this.text = this.input.value(); this.error = ""; this.at = 0; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.go(cx));
    this.inputFocused = true;
    this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    if (this.action !== "remove") {
      this.input.focus();
      cx.timer.after(600, () => this.input.focus());
    }
    this.busy = false;
    this.error = "";
    this.repo = undefined; // undefined: looking, null: not in git
    this.dirty = false;
    this.unpushed = [];
    this.handle = cx.focus_handle();
    if (this.action === "remove") this.handle.focus();
    cx.spawn(async (cx) => {
      try {
        if (this.action === "remove") {
          if (!this.space()) throw new Error("No space to remove: open this from a space's menu or with a space focused.");
          this.folder = props()?.folder || place(this.space()) || this.userHome;
          this.show(await this.check());
          return cx.notify();
        }
        if (this.on) {
          let result;
          try { result = await exec("sh", ["-c", 'printf %s "$HOME"'], { on: this.on }); } catch {}
          if (!result || result.code !== 0 || !result.stdout.trim()) result = await exec("powershell.exe", ["-NoProfile", "-Command", "[Console]::Write($HOME)"], { on: this.on });
          if (result.code !== 0 || !result.stdout.trim()) throw new Error("Could not find the remote home folder.");
          this.userHome = result.stdout.trim().replace(/\\/g, "/");
        }
        this.folder = props()?.folder || place(this.space()) || this.userHome;
        const repo = await repoOf(this.folder, this.on);
        if (repo && this.opening) this.list = await checkouts(repo, this.on);
        this.repo = repo;
        cx.notify();
        if (props()?.branch) await this.work(cx);
      } catch (error) { this.repo = null; this.error = String(error); cx.notify(); }
    });
  }

  space() {
    const p = props() ?? {};
    const id = p.space ?? (p.folder ? null : focused()?.space);
    return spaces().find((s) => s.id === id) ?? (p.folder ? { folder: p.folder, machine: p.machine ?? null, name: "" } : undefined);
  }

  close() {
    const o = props()?.overlay;
    if (o) closeOverlay(o);
    else run("overlay.close");
  }

  // Starts the check of what removal loses. Enter waits for a running one.
  check() {
    this.until = Infinity;
    this.checking = risk(this.folder || ".", this.on);
    const done = () => { this.until = Date.now() + FRESH; };
    this.checking.then(done, done);
    return this.checking;
  }

  // Puts a check's answer on screen.
  show(r) {
    this.userHome ??= r.home ?? null;
    this.repo = r.repo;
    this.dirty = Boolean(r.dirty);
    this.unpushed = r.unpushed ?? [];
  }

  go(cx) {
    const remove = this.action === "remove";
    if (this.busy || (remove ? this.repo === null : !this.repo)) return;
    // Enter consents to the warnings on screen now, not to those a check brings later.
    const seen = { checked: this.repo !== undefined, dirty: this.dirty, unpushed: this.unpushed };
    cx.spawn(async (cx) => this.work(cx, seen));
  }

  async work(cx, seen) {
    if (this.busy) return;
    this.busy = true;
    this.error = "";
    cx.notify();
    let stay = false;
    try {
      // null: nothing went wrong and the dialog stays (it says why).
      const error = this.action === "remove" ? await this.remove(seen) : await this.create();
      stay = error === null;
      this.error = error ?? "";
    } catch (error) { this.error = String(error); }
    this.busy = false;
    if (!this.error && !stay) this.close();
    cx.notify();
  }

  async create() {
    const branch = this.text.trim();
    if (!branch) return "Type a branch name.";
    const path = `${ROOT(this.userHome)}/${this.repo.name}/${slug(branch)}`;
    const exists = (await git(this.repo.main, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], this.on)).ok;
    const add = exists ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, "HEAD"];
    const r = await git(this.repo.top, add, this.on);
    if (!r.ok) return r.err || "git worktree add failed.";
    const p = props();
    // Leave spaces unnamed so they follow the checkout folder and nest under the repo.
    run("space.new", { folder: path, machine: this.on, tab: p.tab, argv: p.argv });
    return "";
  }

  shown() {
    const f = this.text.trim().toLowerCase();
    return (this.list ?? []).filter((c) => !f || `${c.branch ?? ""} ${c.path}`.toLowerCase().includes(f));
  }

  open(c) {
    if (!c) return;
    this.close();
    const s = spaceOf(c.path, this.list, this.on);
    if (s) run("space.select", { id: s.id });
    else run("space.new", { folder: c.path, machine: this.on });
  }

  async remove(seen) {
    const s = this.space();
    if (Date.now() > this.until) this.check();
    const r = await this.checking;
    this.show(r);
    if (!r.repo?.linked) return null;
    // The dialog showed what's at risk; risk it had not shown yet (Enter came before the
    // check ended, or it appeared since) gets one more warning.
    const unseen = (r.dirty && !seen.dirty) || r.unpushed.some((name) => !seen.unpushed.includes(name));
    if (unseen) return seen.checked ? "It changed since this opened. Enter again removes it anyway." : "Enter again removes it anyway.";
    if ((shared("worktree.removing") ?? {})[s.id]) return "Already being deleted.";
    // git refuses a worktree with submodules unless forced, because their history goes with it.
    const force = r.dirty || r.mods.length > 0;
    // Where there is no sh (r.home absent: Windows), git removes it itself and the space waits.
    const command = r.home ? ["sh", "-c", REMOVE, "sh", this.repo.main, this.repo.top, force ? "1" : "0"] : ["git", "-C", this.repo.main, "worktree", "remove", ...(force ? ["--force"] : []), this.repo.top];
    const started = await hc(["run", "--bg", "--no-parent", "--json", ...(this.on ? ["--on", this.on] : []), "--", ...command]);
    if (started.code !== 0) return (started.stderr || started.stdout || "hc run failed.").trim();
    let address;
    try { address = JSON.parse(started.stdout).address; } catch { return "hc run returned no terminal address."; }
    // my-spaces takes it from here: it watches the terminal, then closes the space and toasts.
    setShared("worktree.removing", { ...(shared("worktree.removing") ?? {}), [s.id]: { address, top: this.repo.top, name: s.name, started: Date.now() } });
    return "";
  }

  key(e, cx) {
    if (e.key === "escape") return this.close();
    if (this.opening) {
      const n = this.shown().length;
      if (e.key === "enter") this.open(this.shown()[this.at]);
      else if ((e.key === "down" || e.key === "up") && n) this.at = (this.at + (e.key === "down" ? 1 : n - 1)) % n;
      else return;
      cx.stop_propagation();
      return cx.notify();
    }
    if (e.key === "enter" && this.action === "remove") return this.go(cx);
  }

  renderOpen(t) {
    const r = this.repo;
    const rows = this.shown();
    const all = this.list ?? [];
    const row = (c, i) => {
      const on = i === this.at;
      const there = spaceOf(c.path, all, this.on);
      return v_flex()
        .id(`wt-${i}`)
        .flex_none()
        .h(44)
        .px(10)
        .justify_center()
        .rounded(7)
        .cursor_pointer()
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click(() => this.open(c))
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(c.branch ?? "detached"))
            .when(c.main, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("main checkout")))
            .when(Boolean(there), (el) => el.child(div().flex_none().text_size(11).text_color(t.accent).child("open")))
            .when(!there && c.at > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(ago(c.at)))),
        )
        .child(div().truncate().text_size(11.5).text_color(t.dim).child(tilde(c.path, this.userHome ?? "")));
    };
    const count = rows.length === all.length ? `${all.length} checkouts` : `${rows.length}/${all.length} checkouts`;
    return v_flex()
      .id("worktree")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().child(div().flex_1().font_semibold().text_color(t.foreground).child(`Open worktree${r ? ` of ${r.name}` : ""}`)).child(div().text_size(11).text_color(t.dim).child(r ? count : "")))
      .when(r === undefined || (r && this.list === undefined), (el) => el.child(div().text_color(t.muted).child("\u2026")))
      .when(r === null, (el) => el.child(div().text_color(t.muted).child(`${this.folder ? tilde(this.folder, this.userHome ?? "") : "This folder"} is not in a git repository.`)))
      .when(Boolean(r && this.list), (el) =>
        el
          .child(Input.new(this.input).h(32).px(10).items_center().rounded(6).border(1).border_color(this.inputFocused ? t.accent : t.input).bg(t.background).text_color(t.foreground))
          .child(
            div()
              .relative()
              .flex_1()
              .min_h(0)
              .child(
                v_flex()
                  .id("wt-list")
                  .size_full()
                  .overflow_y_scroll()
                  .children(rows.map(row))
                  .when(rows.length === 0, (el) => el.child(div().p(10).text_color(t.dim).child("No matching worktrees."))),
              )
              .child(Scrollbar.vertical("wt-list").absolute().inset_0()),
          ),
      )
      .child(h_flex().justify_end().text_size(11).text_color(t.dim).child("\u2191\u2193 choose \u00b7 \u21b5 open \u00b7 esc close"));
  }

  render(cx) {
    const t = theme();
    if (this.opening) return this.renderOpen(t);
    const remove = this.action === "remove";
    const s = this.space();
    const r = this.repo;
    const title = remove ? `Remove worktree ${s?.name ?? ""}?` : `New worktree${r ? ` of ${r.name}` : ""}`;
    // A remote home is known only once the check is back.
    const short = (p) => (this.userHome ? tilde(p, this.userHome) : p);
    const detail =
      r === null
        ? `${this.folder ? short(this.folder) : "This folder"} is not in a git repository.`
        : remove
          ? r && !r.linked
            ? "This is the repository's main checkout, not a worktree."
            : `Closes the space and deletes ${r ? short(r.top) : "its checkout"} in the background. The branch stays.`
          : r === undefined
            ? "…"
            : `A new space on a checkout in ${tilde(ROOT(this.userHome), this.userHome)}/${r.name}/. A branch that exists is checked out; a new one starts from here.`;
    const blocked = remove ? r === null || (r && !r.linked) : !r;
    // Herdr's own buttons (the `confirm` mod's).
    const button = (id, label, bg, fg, onClick) =>
      h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1().border_color(id === "no" ? t.input : bg).bg(bg).text_color(fg).cursor_pointer().hover((s) => s.opacity(0.88)).on_click(onClick).child(label);
    const primary = this.busy ? "Working…" : !remove ? "Create" : this.dirty || this.unpushed.length > 0 ? "Remove anyway" : "Remove";
    return v_flex()
      .id("worktree")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(18)
      .gap(12)
      .rounded(8)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().items_center().child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().text_color(t.foreground).child(title)).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_color(t.muted).child(detail))
      .when(remove && this.dirty, (el) => el.child(div().text_color(t.blocked).child("It has uncommitted changes: they will be lost.")))
      .when(remove && this.unpushed.length > 0, (el) => el.child(div().text_color(t.blocked).child(`Submodule ${this.unpushed.join(", ")} has commits that aren't pushed anywhere: they will be lost.`)))
      .when(!remove && !blocked, (el) =>
        el.child(
          Input.new(this.input)
            .h(32)
            .px(10)
            .items_center()
            .rounded(6)
            .border(1)
            .border_color(this.inputFocused ? t.accent : t.input)
            .bg(t.background)
            .text_color(t.foreground),
        ),
      )
      .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
      .child(div().flex_1())
      .child(
        h_flex()
          .justify_end()
          .gap(8)
          .text_size(12)
          .child(button("no", blocked ? "Close" : "Cancel", t.raised, t.foreground, () => this.close()))
          .when(!blocked, (el) => el.child(button("yes", primary, t.solid, t.solid_foreground, (_e, cx) => this.go(cx)))),
      );
  }
}
