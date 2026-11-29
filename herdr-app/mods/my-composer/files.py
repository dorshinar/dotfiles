"""The files an "@" in the composer can name, searched where the agent runs. Prints one JSON object.

Run as: python3 -I -c <this source> <folder> <query> [limit]. No third-party imports, and nothing
newer than Python 3.9 (the system one on macOS).

The folder's files (git's, with untracked ones that are not ignored; ripgrep's or a plain walk
outside a repository) and their directories are kept in a list beside the temp files for half a
minute, so a query is one fuzzy filter over that list, not a walk of the tree. fzf does the
filtering when it is installed; a plain ranking stands in when it is not.
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

LIST_SECONDS = 30
WALK_LIMIT = 50000
SKIPPED = {".git", "node_modules", ".venv", "dist", "build", "target", ".next", ".turbo"}


def run(argv, cwd, text=None):
    try:
        done = subprocess.run(argv, cwd=cwd, input=text, capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.SubprocessError):
        return None
    return done.stdout if done.returncode in (0, 1) else None


def walk(folder):
    found = []
    for base, dirs, files in os.walk(folder):
        dirs[:] = sorted(d for d in dirs if d not in SKIPPED and not d.startswith("."))
        for name in sorted(files):
            found.append(os.path.relpath(os.path.join(base, name), folder))
            if len(found) >= WALK_LIMIT:
                return found
    return found


def listing(folder):
    """Every file under the folder, then every directory with a "/" after it."""
    out = None
    if run(["git", "rev-parse", "--is-inside-work-tree"], folder):
        out = run(["git", "ls-files", "-co", "--exclude-standard"], folder)
    if out is None and shutil.which("rg"):
        out = run(["rg", "--files"], folder)
    files = out.splitlines() if out is not None else walk(folder)
    folders = set()
    for path in files:
        at = path.rfind("/")
        while at > 0 and path[:at] not in folders:
            folders.add(path[:at])
            at = path.rfind("/", 0, at)
    return files + sorted(f + "/" for f in folders)


def kept_list(folder):
    """The path of the folder's list, written again when it is older than LIST_SECONDS."""
    name = "my-composer-files-%d-%s.txt" % (os.getuid(), hashlib.sha1(folder.encode()).hexdigest()[:12])
    path = os.path.join(tempfile.gettempdir(), name)
    try:
        fresh = time.time() - os.path.getmtime(path) < LIST_SECONDS
    except OSError:
        fresh = False
    if not fresh:
        fd, partial = tempfile.mkstemp(prefix=name, dir=tempfile.gettempdir())
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write("\n".join(listing(folder)) + "\n")
        os.replace(partial, path)
    return path


def ranked(paths, query, limit):
    """Without fzf: names that hold the query first, then paths that do, then letters in order."""
    q = query.lower()
    scored = []
    for path in paths:
        low = path.lower()
        name = low.rstrip("/").rsplit("/", 1)[-1]
        if q in name:
            score = 0 if name.startswith(q) else 1
        elif q in low:
            score = 2
        else:
            at = 0
            for letter in q:
                at = low.find(letter, at) + 1
                if not at:
                    break
            if not at:
                continue
            score = 3
        scored.append((score, len(path), path))
    scored.sort()
    return [path for _, _, path in scored[:limit]]


def entries(folder, prefix, shown, limit):
    """A folder's own entries whose name starts with `prefix`, directories first, as `shown` + name."""
    try:
        names = sorted(os.listdir(folder))
    except OSError:
        return []
    found = []
    for name in names:
        if not name.startswith(prefix) or (name.startswith(".") and not prefix.startswith(".")):
            continue
        found.append((not os.path.isdir(os.path.join(folder, name)), shown + name + ("/" if os.path.isdir(os.path.join(folder, name)) else "")))
    return [path for _, path in sorted(found)[:limit]]


def search(folder, query, limit):
    # A path being typed out ("~/Co", "/etc/ho", "../pack"): that folder's entries, completed.
    if query.startswith(("/", "~", "./", "../")):
        head, _, tail = query.rpartition("/")
        shown = head + "/" if "/" in query else ""
        base = os.path.expanduser(head + "/") if "/" in query else folder
        return entries(os.path.normpath(os.path.join(folder, base)), tail, shown, limit)
    if not query:
        return entries(folder, "", "", limit)
    path = kept_list(folder)
    if shutil.which("fzf"):
        with open(path, encoding="utf-8") as f:
            out = run(["fzf", "--scheme=path", "--filter=" + query], folder, f.read())
        if out is not None:
            return out.splitlines()[:limit]
    with open(path, encoding="utf-8") as f:
        return ranked(f.read().splitlines(), query, limit)


if __name__ == "__main__":
    folder = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
    query = sys.argv[2] if len(sys.argv) > 2 else ""
    limit = int(sys.argv[3]) if len(sys.argv) > 3 else 30
    print(json.dumps({"items": search(folder, query, limit)}))
