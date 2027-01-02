"""Core shared by the hooks and scripts/omm.py: where things live, and reading
notes."""
import functools
import json
import os
import re
import subprocess
import sys

SKIP = {"INDEX.MD", "LOG.MD", "MAP.MD"}
FOLDED = (">", ">-", ">+", "|", "|-", "|+")
MAP_FILES = (".oh-my-mem/knowledge/MAP.md", ".oh-my-mem/MAP.md")


class Dirs:
    """Where oh-my-mem keeps things: the project from CLAUDE_PROJECT_DIR (else the
    current directory), shared notes from OMM_SHARED_DIR (else
    ~/.oh-my-mem/shared)."""

    def __init__(self, project=None, shared=None):
        self.project = project or os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd()
        self.root = os.path.join(self.project, ".oh-my-mem")
        self.knowledge = os.path.join(self.root, "knowledge")
        self.cursors = os.path.join(self.root, "cursors")    # extraction worker cursor per session
        self.pending = os.path.join(self.root, "pending")    # verified candidate notes to review
        self.shared = os.path.expanduser(shared or os.environ.get("OMM_SHARED_DIR")
                                         or os.path.join(home(), "shared"))

    def folder(self, scope):
        return self.shared if scope == "shared" else self.knowledge

    def label(self, path):
        """A short way to show a path: project-relative, ~/..., or as is."""
        for base, prefix in ((self.project, ""), (os.path.expanduser("~"), "~/")):
            rel = os.path.relpath(path, base) if _under(path, base) else None
            if rel:
                return prefix + rel.replace(os.sep, "/")
        return path


def is_throwaway(project):
    """Whether the Claude app made this folder for a single session that was started without one,
    such as a thread of a Claude project. It is deleted with the session, and no other session
    reads the notes or the memory of it."""
    parts = os.path.realpath(str(project)).replace("\\", "/").split("/")
    return ("Claude", "scratch-workspaces") in zip(parts, parts[1:])


_THREAD = re.compile(r'<project\s[^>]*?\bid="(chan_\w{10,60})"|\bcmsg_(\w{24})\w{24}\b')


def claude_project_in(text):
    """The id of the Claude project that a message of one of its threads names, or "". The ids of
    messages begin with that of their project."""
    found = _THREAD.search(str(text or ""))
    return "" if not found else found.group(1) or "chan_" + found.group(2)


def claude_project(project, text=""):
    """The id of the Claude project whose thread this folder was made for, or "". Claude Code keeps it
    nowhere, so it is taken once from a message of the thread (``text``) and kept in the folder,
    where src/utils/repo.ts reads it too."""
    if not is_throwaway(project):
        return ""
    path = os.path.join(str(project), ".oh-my-mem", "claude_project")
    try:
        with open(path, encoding="utf-8") as f:
            known = f.read(100).strip()
    except (OSError, ValueError):
        known = ""
    if re.fullmatch(r"chan_\w{10,60}", known):
        return known
    known = claude_project_in(text)
    if known:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(own_file(path), "w", encoding="utf-8") as f:
            f.write(known + "\n")
    return known


@functools.lru_cache(maxsize=None)
def repo_place(project):
    """(the main checkout of the project's repository, the project's path in it): worktrees of a
    repository are the same project, and Claude Code keeps one memory for them and for the
    subfolders. Outside git: (the folder itself, "")."""
    project = os.path.realpath(project)
    try:
        proc = subprocess.run(["git", "-C", project, "rev-parse", "--git-common-dir", "--show-toplevel"],
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              encoding="utf-8", errors="replace", timeout=10,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, subprocess.SubprocessError):
        return project, ""
    lines = proc.stdout.splitlines()
    if proc.returncode or len(lines) != 2:
        return project, ""
    common, top = os.path.realpath(os.path.join(project, lines[0])), os.path.realpath(lines[1])
    inside = os.path.relpath(project, top)
    return (os.path.dirname(common) if os.path.basename(common) == ".git" else top), "" if inside == "." else inside


def config_dir():
    """Claude Code's own folder."""
    return os.path.expanduser(os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join("~", ".claude"))


def home():
    """Where everything that belongs to no project is kept (docs/DATA.md)."""
    return os.path.expanduser(os.environ.get("OMM_HOME") or os.path.join("~", ".oh-my-mem"))


def make_home():
    """Create home() so that only this user can read it: it holds what was said in conversations."""
    if not os.path.isdir(home()):
        os.makedirs(home(), exist_ok=True)
        os.chmod(home(), 0o700)


def talks_db():
    """The past conversations of this computer."""
    return os.path.expanduser(os.environ.get("OMM_TALKS_DB") or os.path.join(home(), "talks.db"))


def user_config_path():
    """Shared settings file in ~/.oh-my-mem/config.json (also read by src/config.ts)."""
    return os.path.join(home(), "config.json")


def read_user_config():
    """Dict from ~/.oh-my-mem/config.json, or {} when missing or unreadable."""
    try:
        with open(user_config_path(), encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def write_user_config(updates):
    """Atomically update keys in ~/.oh-my-mem/config.json while keeping existing settings."""
    make_home()
    path = user_config_path()
    data = {}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            parsed = json.load(f)
        if not isinstance(parsed, dict):
            raise ValueError("config.json is not a JSON object")
        data.update(parsed)
    if not isinstance(data.get("excluded_projects"), list):
        data["excluded_projects"] = []
    data.update(updates)
    real = os.path.realpath(path) if os.path.exists(path) else path
    tmp = "%s.%d.tmp" % (real, os.getpid())
    fd = os.open(tmp, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, real)
    return data


def _bool_text(value):
    text = str(value or "").strip().lower()
    if text in ("1", "true", "yes", "on"):
        return True
    if text in ("0", "false", "no", "off"):
        return False
    return None


def _opt_in_choice(env_names, config_key):
    """True, False, or None when the user has neither opted in nor declined yet."""
    for name in env_names:
        choice = _bool_text(os.environ.get(name))
        if choice is not None:
            return choice
    stored = read_user_config().get(config_key)
    return stored if isinstance(stored, bool) else None


def model_download_choice():
    """User choice for downloading the ~400 MB Hugging Face embedding model."""
    return _opt_in_choice(("OMM_MODEL_DOWNLOAD", "CLAUDE_PLUGIN_OPTION_MODEL_DOWNLOAD"), "model_download")


def background_calls_choice():
    """User choice for detached background model calls (and external gate_model requests)."""
    return _opt_in_choice(("OMM_BACKGROUND_CALLS", "CLAUDE_PLUGIN_OPTION_BACKGROUND_CALLS"), "background_calls")


def model_download_enabled():
    """False until the user explicitly opts in."""
    return model_download_choice() is True


def background_calls_enabled():
    """False until the user explicitly opts in."""
    return background_calls_choice() is True


def needs_setup():
    """True while at least one opt-in choice has not been answered yet."""
    return model_download_choice() is None or background_calls_choice() is None


def in_worker():
    """Whether this runs inside the worker's own ``claude -p`` session, or in one of scribe's:
    hooks must do nothing there."""
    return "1" in (os.environ.get("OMM_WORKER"), os.environ.get("SCRIBE_WORKER"))


def start_detached(cmd, cwd=None):
    """Start a program that goes on by itself; returns Popen, or None when it cannot start."""
    kwargs = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL, "cwd": cwd}
    if os.name == "nt":
        kwargs["creationflags"] = (getattr(subprocess, "DETACHED_PROCESS", 0)
                                   | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0))
    else:
        kwargs["start_new_session"] = True
    try:
        return subprocess.Popen(cmd, **kwargs)
    except OSError:
        return None


def _under(path, base):
    try:
        return os.path.commonpath([os.path.abspath(path), os.path.abspath(base)]) \
            == os.path.abspath(base)
    except ValueError:  # different drives on Windows
        return False


def own_file(path):
    """A path in .oh-my-mem/ that is about to be appended to. A link there may have come with a
    repository and can point at any file of the user, so it goes, and its target stays."""
    if os.path.islink(path):
        os.remove(path)
    return path


def hook_input():
    """The JSON object Claude Code hands a hook, UTF-8 on every platform. Raises
    ValueError on broken JSON."""
    raw = sys.stdin.buffer.read().decode("utf-8-sig", "replace")
    data = json.loads(raw) if raw.strip() else {}
    return data if isinstance(data, dict) else {}


# ---------------------------------------------------------------- notes

def unquote(value):
    """A one-line YAML scalar: 'single' ('' is a quote), "double" (only \\" and
    \\\\ unescape), or plain, kept whole (notes' descriptions keep their " #").
    A quoted scalar may end in a # comment. Text after a closing quote that is
    not a comment means the value was never quoted, and it is kept whole."""
    v = value.strip()
    q = v[:1]
    if q in ("'", '"') and len(v) >= 2:
        i = 1
        while i < len(v):
            if q == '"' and v[i] == "\\":
                i += 2
                continue
            if v[i] == q:
                if q == "'" and v[i + 1:i + 2] == "'":
                    i += 2
                    continue
                rest = v[i + 1:].strip()
                if rest and not rest.startswith("#"):
                    return v
                inner = v[1:i]
                return inner.replace("''", "'") if q == "'" else re.sub(r'\\(["\\])', r"\1", inner)
            i += 1
    return v


def parse(text):
    """(meta, body lines). meta maps top-level front matter keys to strings;
    an indented line only continues a folded value (> or |) and is skipped
    otherwise. So a note from before 0.5 still reads: its `triggers:` block is
    skipped, and its `enforce:` and `fix:` keys are kept but nothing uses them."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}, lines
    meta, folded = {}, None
    for i, line in enumerate(lines[1:], 1):
        if line.strip() == "---":
            break
        if not line.strip():
            continue
        if line[:1] in (" ", "\t"):
            if folded:
                meta[folded] = (meta[folded] + " " + line.strip()).strip()
            continue
        folded = None
        if line.startswith("#"):
            continue
        key, sep, value = line.partition(":")
        if not sep:
            continue
        key, value = key.strip(), value.strip()
        if value in FOLDED:
            meta[key], folded = "", key
        else:
            meta[key] = unquote(value)
    else:
        return {}, lines
    return meta, lines[i + 1:]


def read_note(path):
    with open(path, encoding="utf-8-sig") as f:  # some Windows editors put a byte order mark first
        return parse(f.read())


def note_files(folder):
    """File names of the notes in a folder (not INDEX, LOG or MAP)."""
    try:
        with os.scandir(folder) as entries:
            return sorted(e.name for e in entries if e.name.endswith(".md")
                          and e.name.upper() not in SKIP and e.is_file())
    except OSError:
        return []


def read_map(project):
    """(relative path, text without front matter) of the project map, or None."""
    for rel in MAP_FILES:
        path = os.path.join(project, *rel.split("/"))
        if os.path.isfile(path):
            try:
                _, body = read_note(path)
            except (OSError, UnicodeDecodeError):
                return None
            return rel, "\n".join(body).strip()
    return None


def supersedes_targets(meta):
    """The note slugs a note's `supersedes:` field names: one slug, a
    comma-separated list, or [a, b]. Blank entries, quotes and backticks are dropped."""
    raw = str(meta.get("supersedes") or "").strip()
    if raw.startswith("[") and raw.endswith("]"):
        raw = raw[1:-1]
    targets = [t.strip().strip("`\"'").strip() for t in raw.split(",")]
    return [t for t in targets if t]


def superseded(notes):
    """The indexes of the notes that another note supersedes, so callers can hide them.
    Not their stems: a note of the other scope may have the same one.

    Each note is a dict with `stem`, `name` and `meta`. A target is hidden when
    it is reachable through `supersedes:` from a note that nothing supersedes,
    so a chain (a supersedes b, b supersedes c) hides b and c. A cycle (a ↔ b),
    a self-reference or an unknown target hides nothing, so bad input never
    silently removes a note from view.
    """
    by_key = {}
    for i, n in enumerate(notes):
        keys = {n["stem"], str(n.get("name") or "").strip()} - {""}
        for key in keys:
            if key not in by_key:
                by_key[key] = i
            elif by_key[key] != i:
                by_key[key] = None  # two notes answer to this slug: do not guess
    edges = [set() for _ in notes]
    indegree = [0] * len(notes)
    for i, n in enumerate(notes):
        for target in supersedes_targets(n.get("meta") or {}):
            j = by_key.get(target)
            if j is None or j == i or j in edges[i]:
                continue
            edges[i].add(j)
            indegree[j] += 1
    hidden = set()
    stack = [i for i in range(len(notes)) if indegree[i] == 0]
    while stack:
        i = stack.pop()
        for j in edges[i]:
            if j not in hidden:
                hidden.add(j)
                stack.append(j)
    return hidden
