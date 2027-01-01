"""While Claude works: a note steps in beside the tool call that it is about.

Three signs are weighed for every note, after each call: how close what Claude is doing (_omm_doing)
is in meaning to the steps of work that were noted for it, how many of its words they share, and how many of its
clues stand in the call. Clues are the literal strings that a model wrote down once for the commands at which the note
matters (_omm_cues, "do"), and the words of its name; one counts while it is rare: few notes share it,
and few of the last conversations on this computer had it in a tool call. What the search finds goes to
a model in the background (_omm_gate), which is asked whether something in a note applies now, and
that note comes with the next call, or before this one when it changes something (_omm_hold). Without a model a clear
case is shown at once. Everything else stays away.

The weights were learned on practice sessions and checked on others (docs/DESIGN.md).

stdlib only, Python 3.8+.
"""
import collections
import glob
import json
import os
import re
import time
import unicodedata

import _omm_core as core

# The odds that a note fits: MEANING for every SPREAD that it is closer in meaning than usual, ...
MEANING, USUAL, SPREAD = .309, .7707, .0269
WORDS, USUAL_WORDS, SPREAD_WORDS, SHORT = .116, .8539, 1.0628, 6
CLUE, MOST_CLUES, NONE = .689, 3, -2.346
CLEAR, UNCLEAR, LEAST = .575, -.201, -1.992   # odds of 64%, 45% and 12%
ASK_AGAIN = 40      # calls until the model may be asked about the same note again; at once when it has become a clear case
CANDIDATES = 3
RARE, FEW = .05, 3  # a rare clue stands in fewer than this share of the last conversations, or than so many
SHARED_BY = 4       # notes that may share a clue
MAX_INPUT = 12000   # characters of a call that are looked at
SHOWN = 700         # characters of a note that are shown, so that it need not be opened

TALKS = 240         # last conversations that are counted, ...
CALLS = 300         # ... each by its last calls ...
TAIL = 20 << 20     # ... in its last bytes; ...
MIN_CALLS = 5       # ... one with fewer calls says nothing
COUNT_DAYS = 1

HERE = ("## From earlier work, about what you are doing now (oh-my-mem)\n"
        "Go by this NOTE when it bears on this step or the next ones; when it does not, just go on.\n")

_NAME_WORD, _ASCII = re.compile(r"[^\W_]+"), re.compile("[a-z0-9]+")
_PAIRED = re.compile("[\u0e00-\u0eff\u1000-\u109f\u1100-\u11ff\u1780-\u17ff\u3040-\u30ff\u3130-\u318f\u3400-\u4dbf"
                     "\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]")


def plain(text):
    return " ".join(unicodedata.normalize("NFC", text).lower().split())


def clues_of(name, commands):
    """The clues of a note: {(clue, whether it is a word of the name)}. What is both counts twice."""
    out = {(clue, 0) for clue in map(plain, commands or ()) if len(clue) >= 3}
    return out | {(word, 1) for word in _NAME_WORD.findall(plain(name)) if len(word) >= (2 if _PAIRED.search(word) else 3)}


def _letter(char):
    return char.isascii() and char.isalnum()


def stands_in(clue, text):
    """Whether a clue stands in a text, and not inside a longer word."""
    at = text.find(clue)
    while at != -1:
        end = at + len(clue)
        if not (_letter(clue[0]) and at and _letter(text[at - 1])) \
                and not (_letter(clue[-1]) and end < len(text) and _letter(text[end])):
            return True
        at = text.find(clue, at + 1)
    return False


def call_text(tool, given):
    """What a tool is called with, as one text."""
    values = given.values() if isinstance(given, dict) else [given]
    return plain((str(tool) + "\n" + "\n".join(str(v) for v in values))[:MAX_INPUT])


def is_own(tool, text):
    """Whether a call reads or searches these very notes."""
    return "oh-my-mem" in str(tool) or ".oh-my-mem/" in text


def count_clues(db, text):
    """How many rare clues of each note stand in a call: {number of the note: count}. None before the
    clues were counted for the first time, when all of them would look rare."""
    counted = db.execute("SELECT talks FROM clue_talks WHERE clue = ''").fetchone()
    if not counted:
        return None
    here = [(clue, n) for clue, n in db.execute("SELECT clue, n FROM clues") if clue in text and stands_in(clue, text)]
    owners = {}
    for clue, n in here:
        owners.setdefault(clue, set()).add(n)
    limit, rare = max(FEW, RARE * counted[0]), {}
    for clue in owners:
        row = db.execute("SELECT talks FROM clue_talks WHERE clue = ?", (clue,)).fetchone()
        rare[clue] = len(owners[clue]) <= SHARED_BY and (row[0] if row else 0) < limit
    return collections.Counter(n for clue, n in here if rare[clue])


def weigh(memory, query, clues, near):
    """The notes with their odds, best first: [(odds, id)]. ``near``: {id: how close its steps are}."""
    import _omm_index as index
    words, size = memory.scores(query), max(SHORT, len(set(index.words(query)))) ** .5
    out = []
    for n, note_id in memory.db.execute("SELECT n, id FROM records WHERE kind = 'note'"):
        if note_id in near:
            out.append((NONE + MEANING * (near[note_id] - USUAL) / SPREAD + WORDS * (words.get(n, 0) / size - USUAL_WORDS) / SPREAD_WORDS
                        + CLUE * min(MOST_CLUES, clues.get(n, 0)), note_id))
    return sorted(out, reverse=True)


def beginning(note):
    """The beginning of the text of a note."""
    try:
        text = " ".join("\n".join(core.read_note(note["path"])[1]).split())
    except (OSError, UnicodeDecodeError):
        text = note["text"]
    return text if len(text) <= SHOWN else text[:SHOWN].rsplit(" ", 1)[0] + "…"


def show(note, dirs, here=HERE):
    return here + "- NOTE %s: %s → %s%s" % (dirs.label(note["path"]), note["desc"][:200], beginning(note), " (%s)" % note["date"] if note["date"] else "")


def _opened(session, text):
    """Claude reads notes itself: what it has seen need not be shown again."""
    import _omm_index as index
    if ".md" not in text:
        return
    with index.Memory(wait=.5) as memory:
        seen = {r["id"]: r["hash"] for r in memory.db.execute("SELECT id, hash, path FROM records WHERE kind = 'note'")
                if r["path"] and plain(os.path.basename(r["path"])) in text}
    if seen:
        session.data.setdefault("shown", {}).update(seen)
        session.save()


def _may_ask(last, now, clear):
    """``last``: [call, whether it was a clear case] of the last question about a note, a number before 0.2.2. A note
    that was refused a little early is often the right one some steps later."""
    at, was_clear = last if isinstance(last, list) else (last, False)
    return at is None or now - at >= ASK_AGAIN or clear and not was_clear


Found = collections.namedtuple("Found", "call entries hashes open odds")


def find(memory, dirs, session, data, call):
    """The notes that may fit a tool call. ``data``: what Claude Code tells a hook about it; ``call``: its number.
    hashes: {id: hash} of all notes that count here; open: those not shown yet; odds: [(odds, id)] of these, best first."""
    import _omm_doing as doing
    import _omm_near as near_
    tool, given = data.get("tool_name"), data.get("tool_input")
    entries = doing.up_to(doing.recent(data.get("agent_transcript_path") or data.get("transcript_path")), data)
    query = doing.query(tool, given, doing.said_before(entries, data.get("tool_use_id")), str(data.get("error") or ""))
    near, shown = near_.ask("step", query) or {}, session.data.get("shown", {})
    hidden = {r[0] for r in memory.db.execute("SELECT id FROM hides WHERE folder = ?", (os.path.realpath(dirs.knowledge),))}
    hashes = {r["id"]: r["hash"] for r in memory.db.execute("SELECT id, hash FROM records WHERE kind = 'note'") if r["id"] not in hidden}
    open_ = {i for i, h in hashes.items() if shown.get(i) != h}
    clues = count_clues(memory.db, plain(call_text(tool, given) + "\n" + query)) if near else None
    return Found(call, entries, hashes, open_, [(o, i) for o, i in weigh(memory, query, clues, near) if i in open_] if clues is not None else [])


def ask(memory, session, data, found, but=None, call=""):
    """Have the model look at the best notes in the background. The path of the question, or None when there is none.
    ``call``: see _omm_gate.start; a note that waits to be shown is asked about once more then, beside this very call."""
    import _omm_doing as doing
    import _omm_gate as gate
    asked, waiting = session.data.setdefault("asked", {}), session.waiting() if call else ()
    some = [(o, i) for o, i in found.odds if i != but and (_may_ask(asked.get(i), found.call, o >= CLEAR) or call and i in waiting)][:CANDIDATES]
    if not some or some[0][0] < UNCLEAR:
        return None
    some = [(o, i) for o, i in some if o >= LEAST]
    notes = memory.get([i for _, i in some])
    asked.update((i, [found.call, o >= CLEAR]) for o, i in some)
    path = gate.start(session, doing.story(found.entries, data.get("tool_use_id")),
                      [(r["id"], "%s → %s" % (r["desc"][:260], beginning(r))) for r in notes], some[0][0] >= CLEAR, call)
    session.data["asking"] = (session.data.get("asking", []) + [[path, [i for _, i in some]]])[-5:]
    return path


def step(dirs, session_id, data):
    """The text to put beside a tool call, or "". ``data``: what Claude Code tells a PostToolUse hook."""
    import _omm_index as index
    tool, given = data.get("tool_name"), data.get("tool_input")
    text = call_text(tool, given)
    if not os.path.exists(index.path()):
        return ""
    import _omm_gate as gate
    import _omm_give as give
    session = give.Session(session_id)
    if is_own(tool, text):
        _opened(session, text)
        return ""
    session.data["calls"] = session.data.get("calls", 0) + 1
    with index.Memory(wait=.5) as memory:
        found = find(memory, dirs, session, data, session.data["calls"])
        pick = session.picked()
        chosen = pick if pick in found.open else None
        if gate.wanted():
            ask(memory, session, data, found, chosen)
        elif found.odds and found.odds[0][0] >= CLEAR:
            chosen = found.odds[0][1]
        note = memory.get([chosen])[0] if chosen else None
    if note:
        session.data.setdefault("shown", {})[note["id"]] = note["hash"]
        session.tell([note])
    session.save()
    return show(note, dirs) if note else ""


# ---------------------------------------------------------------- counting, in the background

def last_talks(folder=None):
    """The last tool calls of each of the last conversations on this computer, as texts."""
    files = []
    for path in glob.glob(os.path.join(folder or os.path.join(core.config_dir(), "projects"), "*", "*.jsonl")):
        try:
            files.append((os.path.getmtime(path), path))
        except OSError:
            continue
    talks = 0
    for _, path in sorted(files, reverse=True):
        calls = collections.deque(maxlen=CALLS)
        try:
            with open(path, "rb") as f:
                f.seek(max(0, os.path.getsize(path) - TAIL))
                for line in f:  # the first one may be cut: it is skipped as broken
                    if b'"tool_use"' in line:
                        calls.extend(_calls_in(line))
        except OSError:
            continue
        if len(calls) >= MIN_CALLS:
            yield calls
            talks += 1
            if talks == TALKS:
                return


def _calls_in(line):
    try:
        data = json.loads(line)
        blocks = data["message"]["content"]
    except (ValueError, KeyError, TypeError):
        return
    for block in blocks if data.get("type") == "assistant" and isinstance(blocks, list) else ():
        if isinstance(block, dict) and block.get("type") == "tool_use":
            text = call_text(block.get("name"), block.get("input"))
            if not is_own(block.get("name"), text):
                yield text


def _by_word(clues):
    """{word: clues}: a clue can only stand in a text that has its longest word. Under "" those
    without one, as of a script that is not split into words here."""
    out = collections.defaultdict(list)
    for clue in clues:
        out[max(_ASCII.findall(clue), key=len, default="")].append(clue)
    return out


def clues_in(calls, by_word):
    """The clues that stand in some of these calls."""
    found = set()
    for text in calls:
        for word in {""}.union(_ASCII.findall(text)):
            for clue in by_word.get(word, ()):
                if clue not in found and clue in text and stands_in(clue, text):
                    found.add(clue)
    return found


def due(memory):
    """Whether the count is missing, or older than a day."""
    row = memory.db.execute("SELECT at FROM clue_talks WHERE clue = ''").fetchone()
    return not row or time.time() - row[0] > COUNT_DAYS * 86400


def count(force=False):
    """Count in how many of the last conversations each clue stands: once a day, or when notes got
    new clues (``force``). It takes some seconds, so it runs in the background."""
    import _omm_index as index
    with index.Memory(wait=30) as memory:
        if not force and not due(memory):
            return False
        memory.fill_clues()  # an older version that is still open writes notes without them
        by_word = _by_word(r[0] for r in memory.db.execute("SELECT DISTINCT clue FROM clues"))
    talks, found = 0, collections.Counter()
    for calls in last_talks():
        talks += 1
        found.update(clues_in(calls, by_word))
    now = time.time()
    with index.Memory(wait=30) as memory, memory.db:
        memory.db.execute("DELETE FROM clue_talks")
        memory.db.executemany("INSERT INTO clue_talks VALUES (?, ?, ?)", [("", talks, now)] + [(c, k, now) for c, k in found.items()])
    return True


if __name__ == "__main__":  # started by session_start.py; when the index is in use, the next session does it
    count()
