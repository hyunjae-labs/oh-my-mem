"""Before a call that changes something: when a model says that a note applies to it, the call is held once,
so that Claude reads the note first. What a hook adds to a call without holding it is read only with its
result, when the mistake has been made.

Nothing is held without the model's yes, no note holds twice, and a call that is sent again runs. When the
answer takes longer than WAIT, or anything fails, the call runs, and the note comes with a later result as
before (_omm_watch.step).

stdlib only, Python 3.8+.
"""
import hashlib
import json
import os
import re
import shlex
import time

import _omm_core as core

WAIT = 8            # seconds for the model; the hook has more than that (hooks.json)
LONGEST = 12000     # characters of a call: Claude has to write a held one again
TOOLS = ("Bash", "PowerShell", "Edit", "MultiEdit", "Write", "NotebookEdit")

HERE = ("## From earlier work, about the call you are about to make (oh-my-mem)\n"
        "It has not run yet, so that you can read this NOTE first. When the note changes what to do, do that instead. When it "
        "does not, send the same call again: it runs, as no note holds a call twice.\n")

# Programs that only look, and words after any program that make it look ("git status", "gh pr view")
_LOOKS = set("ls cat head tail grep egrep fgrep rg find fd which type file less more tree pwd wc stat du df echo printf date ps whoami id uname printenv "
             "sort uniq cut tr diff cmp comm jq yq awk sed basename dirname realpath readlink test [ [[ true false : cd pushd popd export set unset "
             "sleep lsof pgrep man command column nl od xxd strings shasum sha256sum md5 md5sum wait read seq sw_vers hostname curl Get-ChildItem "
             "Get-Content Select-String Get-Location Get-Process".split())
_LOOKING = set("status list ls show view get describe logs log info version help search diff blame rev-parse ls-files ls-remote checks outdated "
               "inspect ps whoami fetch cat-file shortlog reflog --version --help -h -V".split())
_AROUND = set("do then else elif if while until ! { } done fi esac time nohup env sudo exec xargs".split())
_ENDS = re.compile(r"[;|&()\n]+$")
_WRITES = {"sed": r"-i|--in-place", "yq": r"-i|--inplace", "find": r"-delete$|-exec|-ok", "fd": r"-x$|-X$|--exec",
           "curl": r"-[dFToO]|--data|--form|--json|--upload-file|--output|--remote-name|-X|--request"}
_SCRATCH = re.compile(r"/dev/(null|stderr|stdout)$|(/private)?/tmp/|/var/folders/|\$\{?TMPDIR")


def _parts(command):
    """The simple commands of a shell command as lists of words, and the files it redirects to."""
    import _omm_doing as doing
    command = doing._HEREDOC.sub(lambda m: "\n" if m.group(3) else " ", command.replace("\\\n", " "))
    lexer = shlex.shlex(re.sub(r"(?m)^\s*#.*$", "", command), posix=True, punctuation_chars=";|&()<>\n")
    lexer.whitespace, lexer.whitespace_split, lexer.commenters = " \t\r", True, ""
    parts, files, to, comment = [[]], [], False, False
    for word in lexer:
        comment = (comment or word.startswith("#")) and "\n" not in word
        if comment:
            continue
        if to:
            files.append(word)
            to = False
        elif re.fullmatch(r"[<>&|]*[<>][<>&|]*", word):
            to = ">" in word
            if parts[-1] and parts[-1][-1].isdigit():  # 2>
                parts[-1].pop()
        elif _ENDS.match(word):
            parts.append([])
        else:
            parts[-1].append(word)
    return [p for p in parts if p], files


def _only_looks(words):
    while words and (words[0] in _AROUND or re.match(r"\w+=", words[0]) or words[0] == "$"):
        words = words[1:]
    if words and words[0] == "timeout":
        words = words[2:]
    if not words or words[0] in ("for", "case"):
        return True
    name = os.path.basename(words[0])
    if name in _WRITES and any(re.match(_WRITES[name], w) for w in words[1:]):
        return False
    if name == "git" and words[1:2] == ["-C"]:
        words = words[2:]
    return name in _LOOKS or any(w in _LOOKING for w in words[1:3]) or words[-1] in ("--help", "--version")


def changes(tool, given):
    """Whether a call may change something. A command that is not known to only look may."""
    if tool not in TOOLS or not isinstance(given, dict):
        return False
    if tool not in ("Bash", "PowerShell"):
        return True
    command = str(given.get("command") or "")
    try:
        parts, files = _parts(command)
    except ValueError:  # a quote that is not closed
        return bool(command.strip())
    return any(not _only_looks(p) for p in parts) or any(not _SCRATCH.match(f) and not f.isdigit() and f != "-" for f in files)


def before(dirs, session_id, data):
    """The text to hold a call with, or "". ``data``: what Claude Code tells a PreToolUse hook."""
    import _omm_index as index
    import _omm_watch as watch
    tool, given = data.get("tool_name"), data.get("tool_input")
    if os.environ.get("OMM_HOLD") == "0" or not changes(tool, given):
        return ""
    sent = json.dumps(given, ensure_ascii=False, sort_keys=True)
    if len(sent) > LONGEST or watch.is_own(tool, watch.call_text(tool, given)) or not os.path.exists(index.path()):
        return ""
    import _omm_gate as gate
    import _omm_give as give
    if not gate.wanted():
        return ""
    call = hashlib.sha256((str(tool) + sent).encode("utf-8", "replace")).hexdigest()[:16]
    session = give.Session(session_id)
    if call in session.data.get("held_calls", ()):
        return ""
    with index.Memory(wait=.5) as memory:
        found = watch.find(memory, dirs, session, data, session.data.get("calls", 0) + 1)
        fits = {i for o, i in found.odds if o >= watch.UNCLEAR and i not in session.data.get("held_by", ())}
        chosen = session.picked(fits)
        if not chosen and fits:
            asking = watch.ask(memory, session, data, found)
            if asking:  # a yes to a note further down the list counts too: the model saw it beside this very call
                fits.update(session.data["asking"][-1][1])
                fits.difference_update(session.data.get("held_by", ()))
            else:
                asking = _asked_before(session, found.odds[0][1])
            session.save()  # a call at the same time must not ask again
            if asking and _answered(asking):
                chosen = session.picked(fits)
        if not chosen:
            return ""
        note = memory.get([chosen])[0]
    session = give.Session(session_id)  # another hook may have written while this one waited
    session.data.setdefault("shown", {})[note["id"]] = note["hash"]
    session.data.setdefault("held_by", []).append(note["id"])
    session.data["held_calls"] = (session.data.get("held_calls", []) + [call])[-20:]
    session.tell([note])
    session.save()  # first: a call that is held without being remembered could be held for ever
    return watch.show(note, dirs, HERE)


def _asked_before(session, note_id):
    """The question about a note that an earlier call started, while it has no answer yet."""
    return next((path for path, ids in reversed(session.data.get("asking", [])) if note_id in ids and os.path.exists(path)), None)


def _answered(path):
    """Wait until a question is settled (its file goes then); False when that takes too long."""
    end = time.monotonic() + WAIT
    while os.path.exists(path):
        if time.monotonic() > end:
            return False
        time.sleep(.05)
    return True
