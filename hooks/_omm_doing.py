"""What Claude is doing now, as a short text that a search can use: the end of what it just said, the
description that it gives with a command, and the programs, sites and files in it. A raw command says
little about its meaning, and the report before it is about work that is over; both brought notes
about something else (docs/DESIGN.md).

stdlib only, Python 3.8+.
"""
import json
import os
import re

TAIL = 1 << 18      # last bytes of the transcript that are read
LENGTH = 420        # characters of the text that is searched with

# Words around a command, and programs that every kind of work uses
_AROUND = set("cd echo export sleep date true do done then fi for if in while else set timeout sudo env nohup time exit xargs tee".split())
_COMMON = set("ls cat head tail grep rg sed awk wc find cut sort uniq tr python3 python uv node bash sh mkdir cp mv rm printf test jq diff "
              "chmod touch ps kill pgrep sleep stat du df which basename dirname seq read wait git".split())
_HEREDOC = re.compile(r"<<-?\s*(['\"]?)(\w+)\1.*?(\n\2(?=\s|$)|$)", re.S)
_HOST = re.compile(r"https?://([\w.-]+\.[a-z]{2,})(/[\w./-]{0,40})?")
_ENDINGS = ("py ipynb js mjs cjs jsx ts mts cts tsx vue svelte html css scss sass less php rb java kt kts scala groovy gradle go rs cc cpp cxx "
            "hpp cs fs swift dart lua pl jl hs ml ex exs erl clj zig sol sh bash zsh ps1 bat sql graphql proto tf json jsonl toml ya?ml xml "
            "ini cfg conf plist lock md mdx rst tex csv tsv parquet xlsx docx pptx pdf png jpe?g gif webp svg psd mp3 wav mp4 mov blend glb "
            "stl").split()
# "c" and "h" only at the end of a word: x.c.y and x.h() are code
_FILE = re.compile(r"[\w./~-]*[\w-]+\.(?:(?:%s)\b|[ch](?![\w.(\[]))" % "|".join(_ENDINGS))
_TEXT_KEYS = ("query", "url", "pattern", "skill", "title", "prompt", "text", "app", "action", "task", "message", "code")


def last_sentences(text):
    """The last two sentences of the last paragraph."""
    text = re.sub(r"```.*?```", " ", text or "", flags=re.S)
    paragraphs = [p.strip() for p in text.split("\n") if p.strip()]
    if not paragraphs:
        return ""
    sentences = [s for s in re.split(r"(?<=[.!?。])\s+", re.sub(r"[*_`#>|]+", " ", paragraphs[-1])) if s.strip()]
    return " ".join(sentences[-2:])[-220:].strip()


def names(command):
    """The programs with their first words, the sites and the files of a command."""
    command = _HEREDOC.sub(" ", command)
    programs = []
    for part in re.split(r"[;&|\n(]+|\$\(", re.sub(r"'[^']*'|\"[^\"]*\"", " ", command)):
        words = [w for w in part.split() if "=" not in w[:20]]
        while words and (words[0] in _AROUND or words[0].startswith("-")):
            words = words[1:]
        program = os.path.basename(words[0].strip("\\'\"")) if words else ""
        if program:
            programs.append(" ".join([program] + [w for w in words[1:4] if re.fullmatch(r"[a-z][\w:-]{1,24}|--[\w-]{2,24}", w)][:2]))
    programs = [p for p in dict.fromkeys(programs) if p.split()[0] not in _COMMON or p.startswith("git ")]
    return programs, [host + path for host, path in _HOST.findall(command)], [os.path.basename(f) for f in _FILE.findall(command)]


def about(tool, given):
    """(the description of a tool call, the names in it)"""
    tool, given = str(tool or ""), given if isinstance(given, dict) else {}
    told = str(given.get("description") or "")
    if tool == "Bash":
        programs, hosts, files = names(str(given.get("command") or ""))
        return told, " ".join(dict.fromkeys(programs[:8] + hosts[:3] + files[:5]))[:300]
    if given.get("file_path"):
        return "", "%s %s" % (tool, "/".join(str(given["file_path"]).replace("\\", "/").split("/")[-2:]))
    text = " ".join(str(given[k]) for k in _TEXT_KEYS if given.get(k))
    _, hosts, files = names(text[:2000])
    short = re.sub(r"[_-]+", " ", re.sub(r"^mcp__(plugin_|claude_ai_)?", "", tool))
    return told or " ".join(text.split())[:160], (short + " " + " ".join(dict.fromkeys(hosts[:3] + files[:4]))).strip()[:300]


def query(tool, given, said, error=""):
    told, named = about(tool, given)
    parts = (last_sentences(said), told[:200] or named, named if told else "", "error: " + error[:160] if error else "")
    return " | ".join(p for p in parts if p)[:LENGTH]


def recent(transcript):
    """The last entries of a transcript, oldest first; [] when it cannot be read."""
    try:
        with open(transcript, "rb") as f:
            f.seek(max(0, os.path.getsize(transcript) - TAIL))
            lines = f.read().decode("utf-8", "replace").splitlines()
    except (OSError, TypeError):
        return []
    out = []
    for line in lines:
        try:
            entry = json.loads(line)
        except ValueError:  # the first one is cut
            continue
        if isinstance(entry, dict) and entry.get("type") in ("user", "assistant") and not entry.get("isSidechain"):
            out.append(entry)
    return out


def up_to(entries, data):
    """The entries with the call that a hook is told about: before it runs, the transcript may not have it yet."""
    call = data.get("tool_use_id")
    if not call or any(b.get("id") == call for e in reversed(entries) for b in blocks(e)):
        return entries
    return entries + [{"type": "assistant", "message": {"content": [
        {"type": "tool_use", "id": call, "name": data.get("tool_name"), "input": data.get("tool_input")}]}}]


def blocks(entry):
    content = (entry.get("message") or {}).get("content")
    if isinstance(content, str):
        return [{"type": "text", "text": content}]
    return [b for b in content if isinstance(b, dict)] if isinstance(content, list) else []


def said_before(entries, call_id):
    """What Claude said right before a tool call."""
    said = ""
    for entry in entries:
        for block in blocks(entry):
            if entry["type"] == "assistant" and block.get("type") == "text":
                said = block.get("text") or ""
            elif block.get("type") == "tool_use":
                if block.get("id") == call_id:
                    return said
                said = ""
    return ""


def story(entries, call_id, steps=7):
    """The work up to a tool call for the model that decides: what the user asked, the last steps, the call."""
    from _omm_give import message_of
    asked, done, said, failed = "", [], "", {}
    for entry in entries:
        for block in blocks(entry):
            kind = block.get("type")
            if kind == "text" and entry["type"] == "user" and not entry.get("isMeta"):
                asked = message_of(block.get("text")) or asked
            elif kind == "text":
                said = block.get("text") or ""
            elif kind == "tool_result" and block.get("is_error"):
                content = block.get("content")
                failed[block.get("tool_use_id")] = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)
            elif kind == "tool_use":
                told, named = about(block.get("name"), block.get("input"))
                line = " | ".join(p for p in (last_sentences(said), told[:200] or named or str(block.get("name"))) if p)
                done.append((block.get("id"), line, block))
                said = ""
        if done and done[-1][0] == call_id:
            break
    lines = []
    for one, line, block in done[-steps:]:
        if one == call_id:
            given = block.get("input") or {}
            lines.append(">>> %s\n    %s %s" % (line, block.get("name"), " ".join(" ".join(str(v) for v in given.values()).split())[:600]))
        else:
            lines.append("- " + line + (" (failed: %s)" % " ".join(failed[one].split())[:120] if one in failed else ""))
    return "USER ASKED: %s\n\nLAST STEPS:\n%s" % (" ".join(asked.split())[:600] or "(not in reach)", "\n".join(lines))
