"""Facts, and the word index of facts and notes: memory.db. docs/DATA.md has the layout and the
formula; src/ reads the same file, so a change here needs one there.

Notes are files and stay the truth; their rows follow the files. A fact has no file: its row is
all there is of it.

stdlib only, Python 3.8+.
"""
import collections
import hashlib
import json
import math
import os
import re
import shutil
import sqlite3
import time
import unicodedata

import _omm_core as core
import _omm_watch as watch

WEIGHTS = (("title", 4), ("desc", 3), ("say", 2), ("do", 4), ("see", 2), ("body", 1))
OTHER_PROJECT = .6
SAME_FACT = .72      # share of common words above which two facts say the same
MAX_QUERY = 6000     # characters of a message that are looked up; the rest is a paste
RULE_CHARS = 230
CUE_RETRY_SECONDS, CUE_RETRY_MOST = 600, 7 * 86400

# Scripts without spaces between words, or, as Korean, with endings on them
_PAIRED = ("\u0e00-\u0eff\u1000-\u109f\u1100-\u11ff\u1780-\u17ff\u3040-\u30ff\u3130-\u318f\u3400-\u4dbf"
           "\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff")
_WORD = re.compile("([%s]+)|((?:(?![%s])[^\\W_])+)" % (_PAIRED, _PAIRED))

_SCHEMA = """
CREATE TABLE IF NOT EXISTS records (
  n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, path TEXT, title TEXT, desc TEXT NOT NULL,
  text TEXT, say TEXT, date TEXT, proj TEXT, src TEXT, hash TEXT, len INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS words (word TEXT, n INTEGER, f INTEGER, PRIMARY KEY (word, n)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS words_n ON words (n);
CREATE TABLE IF NOT EXISTS cues (hash TEXT PRIMARY KEY, id TEXT, data TEXT);
CREATE TABLE IF NOT EXISTS cue_tries (hash TEXT PRIMARY KEY, tries INTEGER, at REAL);
CREATE TABLE IF NOT EXISTS hides (folder TEXT, proj TEXT, id TEXT, PRIMARY KEY (folder, id));
CREATE TABLE IF NOT EXISTS folders (path TEXT PRIMARY KEY, state TEXT);
CREATE TABLE IF NOT EXISTS clues (clue TEXT, n INTEGER, named INTEGER, PRIMARY KEY (clue, n, named)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS clues_n ON clues (n);
CREATE TABLE IF NOT EXISTS clue_talks (clue TEXT PRIMARY KEY, talks INTEGER, at REAL);
"""


def words(text):
    """The words of a text, repeated as often as they stand there (docs/DATA.md, Words)."""
    out = []
    for paired, plain in _WORD.findall(unicodedata.normalize("NFKC", text).lower()):
        if paired:
            out += [paired[i:i + 2] for i in range(len(paired) - 1)] or [paired]
        elif len(plain) > 1:
            out.append(plain)
    return out


def is_pair(word):
    """Whether a word is a pair of characters from a script without spaces between words."""
    return bool(re.match("[%s]" % _PAIRED, word))


def path():
    return os.path.join(core.home(), "memory.db")


def rule_of(body):
    """The first sentences of a note: its rule, without the reasons under it."""
    text = " ".join(re.split(r"\*\*(?:Why|How|Source)", body)[0].split())
    return text[:RULE_CHARS] + ("…" if len(text) > RULE_CHARS else "")


def _numbers(some):
    return {w for w in some if any(c.isdigit() for c in w)}


def back_up(days=1):
    """Keep a copy of memory.db, as facts cannot be made again. A damaged file is put aside, and
    the copy takes its place."""
    copy = path() + ".backup"
    try:
        with Memory(wait=5) as memory:
            sound = memory.db.execute("PRAGMA quick_check(1)").fetchone()[0] == "ok"
            if sound and not (os.path.exists(copy) and time.time() - os.path.getmtime(copy) < days * 86400):
                tmp = "%s.%d.tmp" % (copy, os.getpid())
                memory.db.execute("VACUUM INTO ?", (tmp,))
                os.replace(tmp, copy)
    except sqlite3.OperationalError:  # in use, or no room: another run does it
        return
    except sqlite3.DatabaseError:
        sound = False
    if not sound:
        aside = "%s.damaged-%d" % (path(), time.time())
        os.replace(path(), aside)
        for ending in ("-wal", "-shm"):
            if os.path.exists(path() + ending):
                os.replace(path() + ending, aside + ending)
        if os.path.exists(copy):
            shutil.copy2(copy, path())


def _digest(text):
    return hashlib.sha256(text.encode("utf-8", "replace")).hexdigest()[:16]


class Memory:
    """memory.db. ``wait``: seconds to wait for another process that writes."""

    def __init__(self, wait=5.0):
        core.make_home()
        self.db = sqlite3.connect(path(), timeout=wait)
        try:
            self.db.row_factory = sqlite3.Row
            self.db.execute("PRAGMA journal_mode=WAL")
            self.db.execute("PRAGMA synchronous=NORMAL")
            if not self.db.execute("SELECT 1 FROM sqlite_master WHERE name = 'clue_talks'").fetchone():
                self.db.executescript(_SCHEMA)
                self.fill_clues()
        except sqlite3.Error:
            self.db.close()
            raise

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.db.close()

    # ------------------------------------------------------------ writing

    def _put(self, record, fields):
        """Write one record and its words. ``fields``: the texts named in WEIGHTS."""
        count = collections.Counter()
        for name, weight in WEIGHTS:
            value = fields.get(name) or ""
            for word in words(value if isinstance(value, str) else " ".join(value)):
                count[word] += weight
        row = dict.fromkeys(("path", "title", "text", "say", "date", "proj", "src", "hash"), "")
        row.update(record, len=sum(count.values()))
        self._drop([record["id"]])
        columns = sorted(row)
        cursor = self.db.execute("INSERT INTO records (%s) VALUES (%s)"
                                 % (", ".join(columns), ", ".join(":" + c for c in columns)), row)
        self.db.executemany("INSERT INTO words VALUES (?, ?, ?)",
                            [(word, cursor.lastrowid, f) for word, f in count.items()])
        if record["kind"] == "note":
            self._put_clues(cursor.lastrowid, row["title"], fields.get("do"))

    def _put_clues(self, n, name, commands):
        self.db.execute("DELETE FROM clues WHERE n = ?", (n,))  # left by an older version, which does not know them
        self.db.executemany("INSERT INTO clues VALUES (?, ?, ?)",
                            [(clue, n, named) for clue, named in watch.clues_of(name, commands)])

    def fill_clues(self):
        """Write the clues of all notes again."""
        with self.db:
            self.db.execute("DELETE FROM clues")
            for r in self.db.execute("SELECT n, id, title, hash FROM records WHERE kind = 'note'").fetchall():
                self._put_clues(r["n"], r["title"], self._cues(r["id"], r["hash"][:16]).get("do"))

    def _cues(self, note_id, content):
        """The cues of a note; those of an older text of it are better than none."""
        row = self.db.execute("SELECT data FROM cues WHERE hash = ? OR id = ? ORDER BY hash = ? DESC, rowid DESC",
                              (content, note_id, content)).fetchone()
        return json.loads(row["data"]) if row else {}

    def _drop(self, ids):
        for one in ids:
            for table in ("words", "clues"):
                self.db.execute("DELETE FROM %s WHERE n = (SELECT n FROM records WHERE id = ?)" % table, (one,))
            self.db.execute("DELETE FROM records WHERE id = ?", (one,))

    def can_write(self):
        """Raises sqlite3.Error when nothing can be stored, before somebody pays for what to store."""
        self.db.execute("BEGIN IMMEDIATE")
        self.db.execute("CREATE TABLE can_write (x)")
        self.db.rollback()

    def add_facts(self, facts, proj, src):
        """Store facts: [{"fact", "when", "date"}]. Of two that say the same about the same project,
        the later stays. Those of one call come from one reading, so they differ however alike
        they look, and so do two with other numbers (part 12 and part 13). Returns how many were
        stored."""
        stored, new = 0, set()
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            free = self.db.execute("SELECT COALESCE(MAX(CAST(substr(id, 6) AS INTEGER)), 0) FROM records "
                                   "WHERE kind = 'fact'").fetchone()[0]
            for fact in facts:
                own, older, known = set(words(fact["fact"])), [], False
                if not own:
                    continue
                for row in self.rank(fact["fact"], 8, proj, skip=new, kind="fact"):
                    other = set(words(row["desc"]))
                    if row["proj"] == proj and _numbers(own) == _numbers(other) and len(own & other) / len(own | other) > SAME_FACT:
                        known = known or (row["date"] or "") > (fact.get("date") or "") or row["desc"] == fact["fact"]
                        older.append(row["id"])
                if known:
                    continue
                self._drop(older)
                free += 1
                stored += 1
                new.add("fact:%d" % free)
                self._put({"id": "fact:%d" % free, "kind": "fact", "desc": fact["fact"],
                           "say": json.dumps(fact.get("when") or [], ensure_ascii=False), "date": fact.get("date") or "",
                           "proj": proj, "src": src, "hash": _digest(fact["fact"])},
                          {"desc": fact["fact"], "say": fact.get("when") or []})
        return stored

    def mark_facts(self, projects):
        """Give the facts without a project the one of the session they were drawn from: {session:
        project}. Returns how many got one."""
        with self.db:
            return sum(self.db.execute("UPDATE records SET proj = ? WHERE kind = 'fact' AND proj = '' AND src = ?",
                                       (proj, src)).rowcount for src, proj in projects.items() if src and proj)

    def forget(self, ids):
        """Delete facts by id. Returns the ids that were there."""
        with self.db:
            found = [i for i in ids if self.db.execute("SELECT 1 FROM records WHERE id = ? AND kind = 'fact'", (i,)).fetchone()]
            self._drop(found)
        return found

    def follow_notes(self, dirs, force=False):
        """Bring the rows of this folder's and the shared notes in line with the files. Cheap
        when no file has changed. Returns whether something had."""
        folders = {os.path.realpath(dirs.shared): "", os.path.realpath(dirs.knowledge): project_key(dirs.project)}
        state = {}
        for folder in folders:
            seen = []
            for name in core.note_files(folder):
                try:
                    st = os.stat(os.path.join(folder, name))
                except OSError:
                    continue
                seen.append("%s %d %d" % (name, st.st_mtime_ns, st.st_size))
            state[folder] = _digest("\n".join(seen))
        known = dict(self.db.execute("SELECT path, state FROM folders").fetchall())
        gone = [folder for folder in known if folder not in folders and not os.path.isdir(folder)]  # a removed worktree
        if not force and not gone and all(known.get(f) == s for f, s in state.items()):
            return False
        notes = []
        for folder, proj in folders.items():
            for name in core.note_files(folder):
                try:
                    meta, body = core.read_note(os.path.join(folder, name))
                except (OSError, UnicodeDecodeError):
                    continue
                # A shared note may be about the matter of one Claude project only
                notes.append({"stem": name[:-3], "name": str(meta.get("name") or name[:-3]), "meta": meta, "folder": folder,
                              "body": "\n".join(body).strip(), "path": os.path.join(folder, name),
                              "id": _notes_of(dirs, folder) + name[:-3],
                              "proj": proj or thread_key(str(meta.get("claude_project") or "").strip())})
        shared = [n for n in notes if n["folder"] == os.path.realpath(dirs.shared)]
        everywhere = {shared[i]["id"] for i in core.superseded(shared)}
        hidden = {notes[i]["id"] for i in core.superseded(notes)}
        # A shared note that only a note of this project replaces still holds in the others
        only_here = {n["id"] for n in shared} & hidden - everywhere
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            rows = self.db.execute("SELECT id, path, hash FROM records WHERE kind = 'note'").fetchall()
            self._drop([r["id"] for r in rows if os.path.dirname(r["path"]) in gone])
            there = {r["id"]: r["hash"] for r in rows if os.path.dirname(r["path"]) in folders}
            for note in notes:
                if note["id"] in hidden - only_here:
                    continue
                desc = " ".join(str(note["meta"].get("description") or note["meta"].get("title") or note["body"][:150]).split())
                content = _digest(desc + "\n" + note["body"])
                cue = self._cues(note["id"], content)
                stamp = "%s %s" % (content, _digest(json.dumps(cue, sort_keys=True)
                                                    + (note["proj"] if note["proj"] != folders[note["folder"]] else "")))
                if there.pop(note["id"], None) == stamp:
                    continue
                self._put({"id": note["id"], "kind": "note", "path": note["path"], "title": note["stem"], "desc": desc or note["stem"],
                           "text": rule_of(note["body"]), "say": json.dumps(cue.get("say") or [], ensure_ascii=False),
                           "date": str(note["meta"].get("updated") or note["meta"].get("date") or "")[:10], "proj": note["proj"],
                           "hash": stamp},
                          {"title": note["stem"].replace("-", " "), "desc": desc, "body": note["body"],
                           **{k: cue.get(k) or [] for k in ("say", "do", "see")}})
            self._drop(there)
            own = os.path.realpath(dirs.knowledge)
            self.db.executemany("DELETE FROM hides WHERE folder = ?", [(f,) for f in [own] + gone])
            self.db.executemany("INSERT INTO hides VALUES (?, ?, ?)", [(own, folders[own], i) for i in only_here])
            self.db.executemany("DELETE FROM folders WHERE path = ?", [(f,) for f in gone])
            self.db.executemany("INSERT OR REPLACE INTO folders VALUES (?, ?)", state.items())
        return True

    def without_cues(self, dirs, limit):
        """This folder's and the shared notes whose present text no cues were written for yet, or
        before 0.2.0, without steps: [(id, name, desc, body, hash)]. One that failed waits longer
        after every try."""
        out, folders = [], (os.path.realpath(dirs.shared), os.path.realpath(dirs.knowledge))
        done = {r["hash"] for r in self.db.execute("SELECT hash, data FROM cues") if "steps" in json.loads(r["data"])}
        done |= {r["hash"] for r in self.db.execute("SELECT hash, tries, at FROM cue_tries")
                 if time.time() - r["at"] < min(CUE_RETRY_SECONDS * 4 ** (r["tries"] - 1), CUE_RETRY_MOST)}
        for r in self.db.execute("SELECT id, path, title, desc, hash FROM records WHERE kind = 'note' ORDER BY date DESC").fetchall():
            content = r["hash"].split()[0]
            if content in done or os.path.dirname(r["path"]) not in folders:
                continue
            try:
                body = "\n".join(core.read_note(r["path"])[1]).strip()
            except (OSError, UnicodeDecodeError):
                continue
            done.add(content)
            out.append((r["id"], r["title"], r["desc"], body, content))
            if len(out) >= limit:
                break
        return out

    def save_cues(self, found):
        """found: [(id, hash, {"say", "steps", "do", "see"})]; follow_notes(force=True) puts them in the index."""
        with self.db:
            self.db.executemany("INSERT OR REPLACE INTO cues (id, hash, data) VALUES (?, ?, ?)",
                                [(i, h, json.dumps(c, ensure_ascii=False)) for i, h, c in found])
            self.db.executemany("DELETE FROM cue_tries WHERE hash = ?", [(h,) for _, h, _ in found])

    def last_messages(self, k):
        """Of each of the last k facts a message in which it is needed: in the language of its conversation."""
        rows = self.db.execute("SELECT say FROM records WHERE kind = 'fact' AND say LIKE '[\"%' ORDER BY n DESC LIMIT ?", (k,))
        return [" ".join(str(json.loads(r["say"])[0]).split())[:120] for r in rows]

    def cues_failed(self, hashes):
        with self.db:
            self.db.executemany("INSERT INTO cue_tries VALUES (?, 1, ?) ON CONFLICT (hash) DO UPDATE SET tries = tries + 1, "
                                "at = excluded.at", [(h, time.time()) for h in hashes])

    # ------------------------------------------------------------ reading

    def rank(self, text, k, here="", skip=(), kind=None):
        """The k records closest to a text, best first, as dicts with their ``score``."""
        mine = not self.db.in_transaction
        if mine:
            self.db.execute("BEGIN")  # one view of the tables, whatever another process writes meanwhile
        try:
            return self._rank(text, k, here, skip, kind)
        finally:
            if mine:
                self.db.rollback()

    def _rank(self, text, k, here, skip, kind):
        found = self.scores(text)
        if here:
            for n in self.of_others(here):
                if n in found:
                    found[n] *= OTHER_PROJECT
        return self.best(found, k, here, skip, kind)

    def scores(self, text):
        """What the words of a text give each record that has some of them: {number: score}."""
        total, mean = self.db.execute("SELECT COUNT(*), AVG(len) FROM records").fetchone()
        if not total:
            return {}
        scale = math.log(1 + 388.5 / 1.5) / math.log(1 + (max(4, total) - .5) / 1.5)
        found = collections.defaultdict(float)
        lengths = {n: .25 + .75 * length / mean for n, length in self.db.execute("SELECT n, len FROM records")}
        for word in dict.fromkeys(words(text[:MAX_QUERY])):
            rows = self.db.execute("SELECT n, f FROM words WHERE word = ?", (word,)).fetchall()
            rare = math.log(1 + (total - len(rows) + .5) / (len(rows) + .5)) * scale * 2.2
            for n, f in rows:
                found[n] += rare * f / (f + 1.2 * lengths[n])
        return found

    def of_others(self, here):
        """The numbers of the records that belong to another project than ``here``."""
        return {n for n, proj in self.db.execute("SELECT n, proj FROM records WHERE proj <> ''") if proj != here}

    def best(self, found, k, here, skip, kind=None):
        """The k records with the highest of these scores {number: score}."""
        out, notes = [], set()
        hidden = {r["id"] for r in self.db.execute("SELECT id FROM hides WHERE proj = ?", (here,))}
        for n in sorted(found, key=lambda n: (-found[n], n)):
            row = self.db.execute("SELECT * FROM records WHERE n = ?", (n,)).fetchone()
            if row["id"] in skip or row["id"] in hidden or (kind and row["kind"] != kind):
                continue
            if row["kind"] == "note":  # a worktree has the same notes as the main checkout
                if (row["proj"], row["title"], row["desc"]) in notes:
                    continue
                notes.add((row["proj"], row["title"], row["desc"]))
            out.append(dict(row, score=found[n]))
            if len(out) >= k:
                break
        return out

    def get(self, ids):
        """Records by id, in the order asked for; those that are gone are left out."""
        rows = [self.db.execute("SELECT * FROM records WHERE id = ?", (i,)).fetchone() for i in ids]
        return [dict(r) for r in rows if r]


def _notes_of(dirs, folder):
    """How the ids of a folder's notes begin."""
    return "shared/" if folder == os.path.realpath(dirs.shared) else os.path.realpath(dirs.project) + "#"


def project_key(project):
    """What stands in ``proj``: the main folder of the repository; for a thread of a Claude project,
    which gets a folder of its own, that project; "" for another session without a folder."""
    return core.repo_place(project)[0] if not core.is_throwaway(project) else thread_key(core.claude_project(project))


def thread_key(claude_project):
    return "claude:" + claude_project if claude_project else ""
