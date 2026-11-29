"""The prompts typed before in a folder, newest first, from Claude Code's own history
(~/.claude/history.jsonl, one JSON object a line). Prints one JSON object.

Run as: python3 -I -c <this source> <folder> [limit]. No third-party imports, and nothing newer
than Python 3.9 (the system one on macOS).

A prompt's pasted text is kept beside it, under a marker in the prompt ("[Pasted text #1 +9
lines]"): the marker is put back as the text, so the prompt comes back as it was sent. Pictures
cannot come back; their markers are dropped.
"""
import json
import os
import re
import sys

PASTED = re.compile(r"\[Pasted text #(\d+)(?: \+\d+ lines)?\]")
PICTURE = re.compile(r"\[Image #\d+\] ?")
LONGEST = 20000


def pasted_text(entry, home):
    if "content" in entry:
        return entry["content"]
    name = entry.get("contentHash")
    if name and re.fullmatch(r"[0-9a-f]+", name):
        try:
            with open(os.path.join(home, ".claude", "paste-cache", name + ".txt"), encoding="utf-8") as f:
                return f.read()
        except OSError:
            pass
    return None


def prompt_of(row, home):
    pasted = row.get("pastedContents") or {}

    def put_back(found):
        entry = pasted.get(found.group(1))
        text = pasted_text(entry, home) if isinstance(entry, dict) and entry.get("type") == "text" else None
        return found.group(0) if text is None else text

    text = PASTED.sub(put_back, row.get("display") or "")
    return PICTURE.sub("", text).strip()


def prompts(folder, limit):
    home = os.path.expanduser("~")
    folder = folder.rstrip("/") or "/"
    try:
        with open(os.path.join(home, ".claude", "history.jsonl"), encoding="utf-8", errors="replace") as f:
            lines = f.readlines()
    except OSError:
        return []
    found = []
    for line in reversed(lines):
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if not isinstance(row, dict) or (row.get("project") or "").rstrip("/") != folder:
            continue
        text = prompt_of(row, home)
        if not text or len(text) > LONGEST or (found and found[-1] == text):
            continue
        found.append(text)
        if len(found) >= limit:
            break
    return found


if __name__ == "__main__":
    folder = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
    limit = int(sys.argv[2]) if len(sys.argv) > 2 else 100
    print(json.dumps({"prompts": prompts(folder, limit)}))
