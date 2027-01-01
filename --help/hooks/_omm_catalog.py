"""Text for the hooks' output: its length as Claude Code counts it, cut at a line end."""
import json
import sys


def units(text):
    """The length of a text as Claude Code counts it, in UTF-16 units: an emoji has two."""
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def clip(text, limit, more="\n…"):
    """A text of at most ``limit`` units, cut at a line end if that keeps most of the room;
    ``more`` stands for the rest."""
    if units(text) <= limit:
        return text
    room = limit - units(more)
    if room <= 0:
        return ""
    raw = text.encode("utf-16-le", "surrogatepass")
    start, line_end, _ = raw[:2 * room + 2].decode("utf-16-le", "ignore").rpartition("\n")
    if not line_end or 2 * units(start) < room:
        start = raw[:2 * room].decode("utf-16-le", "ignore")
    return start.rstrip() + more


def join(parts):
    return "\n\n".join(p for p in parts if p)


def emit(event, text, limit=9500):
    """Print a hook's output, never more than Claude Code shows whole; nothing when it is empty."""
    text = clip(text.encode("utf-8", "replace").decode("utf-8"), limit)  # half an emoji would not print
    if text:
        write({"hookSpecificOutput": {"hookEventName": event, "additionalContext": text}})


def write(data):
    try:
        sys.stdout.reconfigure(encoding="utf-8")  # Windows pipes default to the local code page
    except Exception:
        pass
    print(json.dumps(data, ensure_ascii=False))
