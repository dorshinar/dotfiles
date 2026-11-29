"""The "/" commands Claude Code offers in a folder, read from files only: the commands and skills
of the project (the folder up to its repository root), of the user, and of enabled plugins.
Prints one JSON object. Built-in commands are not in files: the composer adds those itself.

Run where the agent runs: python3 -I -c <this source> <folder>. No third-party imports, and
nothing newer than Python 3.9 (the system one on macOS).
"""
import json
import os
import re
import sys

DESCRIPTION_LIMIT = 240
KEY = re.compile(r"^([A-Za-z0-9_-]+):\s*(.*)$")


def front_matter(path):
    """A markdown file's front matter (top-level text values only) and its first body line.

    Not a YAML parser: plain, quoted and block (">" or "|") values are all these files use.
    """
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            lines = f.read(64 * 1024).splitlines()
    except OSError:
        return None
    meta, body = {}, lines
    if lines and lines[0].strip() == "---":
        end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
        if end is not None:
            body = lines[end + 1:]
            key = None
            for line in lines[1:end]:
                found = KEY.match(line)
                if found:
                    key, value = found.group(1), found.group(2).strip()
                    if value[:1] in (">", "|") and len(value) <= 2:
                        value = ""
                    elif len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                        value = value[1:-1]
                    meta[key] = value
                elif key and line.strip() and line[:1] in " \t":
                    meta[key] = (meta[key] + " " + line.strip()).strip()
    first = next((l.strip().lstrip("#").strip() for l in body if l.strip()), "")
    return meta, first


def entry(name, path, source):
    parsed = front_matter(path)
    if parsed is None:
        return None
    meta, first = parsed
    if meta.get("user-invocable", "").lower() == "false":
        return None
    description = " ".join((meta.get("description") or first).split())
    if len(description) > DESCRIPTION_LIMIT:
        description = description[: DESCRIPTION_LIMIT - 1].rstrip() + "…"
    return {
        "name": name,
        "description": description,
        "hint": meta.get("argument-hint", ""),
        "source": source,
    }


def listed(folder):
    try:
        return sorted(os.listdir(folder))
    except OSError:
        return []


def entries(root, source, prefix=""):
    """What one folder holds: commands/**/*.md and skills/<name>/SKILL.md."""
    found = []
    for base, _dirs, files in sorted(os.walk(os.path.join(root, "commands"))):
        for name in sorted(files):
            if name.endswith(".md"):
                found.append(entry(prefix + name[:-3], os.path.join(base, name), source))
    for name in listed(os.path.join(root, "skills")):
        path = os.path.join(root, "skills", name, "SKILL.md")
        if os.path.isfile(path):
            found.append(entry(prefix + name, path, source))
    return [e for e in found if e]


def read_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def project_folders(folder, home):
    """The folder and those above it, nearest first, up to the repository root (or short of home)."""
    found = []
    current = os.path.abspath(folder)
    while current != home and current != os.path.dirname(current):
        found.append(current)
        if os.path.exists(os.path.join(current, ".git")):
            break
        current = os.path.dirname(current)
    return found


def plugin_roots(home, projects):
    """(name, folder) of each plugin that is turned on here: installed ones, then --plugin-dir ones."""
    user = read_json(os.path.join(home, ".claude", "settings.json"))
    enabled = dict(user.get("enabledPlugins") or {})
    for project in reversed(projects):
        for name in ("settings.json", "settings.local.json"):
            enabled.update(read_json(os.path.join(project, ".claude", name)).get("enabledPlugins") or {})
    installed = read_json(os.path.join(home, ".claude", "plugins", "installed_plugins.json")).get("plugins") or {}
    roots = []
    for key, on in enabled.items():
        if on is not True:
            continue
        # An install made for one project counts only there.
        installs = [i for i in installed.get(key) or [] if isinstance(i, dict) and i.get("installPath")]
        here = [i for i in installs if i.get("projectPath") in projects] or [i for i in installs if not i.get("projectPath")]
        if here:
            roots.append((key.split("@")[0], here[0]["installPath"]))
    for folder in ((user.get("env") or {}).get("CLAUDE_CODE_PLUGIN_DIRS") or "").split(os.pathsep):
        if folder.strip():
            roots.append((os.path.basename(folder.strip().rstrip("/")), folder.strip()))
    named = []
    for name, folder in roots:
        manifest = read_json(os.path.join(folder, ".claude-plugin", "plugin.json"))
        named.append((manifest.get("name") or name, folder))
    return named


def commands(folder):
    home = os.path.expanduser("~")
    projects = project_folders(folder, home)
    found = []
    for project in projects:
        found += entries(os.path.join(project, ".claude"), "project")
    found += entries(os.path.join(home, ".claude"), "user")
    for name, root in plugin_roots(home, projects):
        found += entries(root, "plugin", name + ":")
    seen, unique = set(), []
    for e in found:
        if e["name"] not in seen:
            seen.add(e["name"])
            unique.append(e)
    return unique


if __name__ == "__main__":
    print(json.dumps({"commands": commands(sys.argv[1] if len(sys.argv) > 1 else os.getcwd())}))
