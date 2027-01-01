"""Take over what the scribe plugin kept: its notes, what still waits in them, and how far it had read
each conversation. Everything is copied and nothing of scribe's is changed, so scribe still works
where it is on. Conversations come over from lore on the Node side (`import-lore`).
"""
import logging
import os
import shutil

import _omm_core as core


def _scribe_shared():
    return os.path.expanduser(os.environ.get("SCRIBE_SHARED_DIR") or os.path.join(core.config_dir(), "scribe", "shared"))


def _copy_missing(source, target, ending):
    """Copy the files that ``target`` lacks. Links are left out: they can point anywhere."""
    copied = 0
    try:
        names = sorted(os.listdir(source))
    except OSError:
        return 0
    for name in names:
        old, new = os.path.join(source, name), os.path.join(target, name)
        if name.endswith(ending):
            copied += _copy_file(old, new)
    return copied


def _copy_file(old, new):
    """1 when it was copied. One file that cannot be read must not keep back the others."""
    if not os.path.isfile(old) or os.path.islink(old) or os.path.lexists(new):
        return 0
    tmp = "%s.%d.tmp" % (new, os.getpid())
    try:
        os.makedirs(os.path.dirname(new), exist_ok=True)
        shutil.copy2(old, tmp)
        os.replace(tmp, new)
        return 1
    except OSError as e:
        logging.warning("not copied from scribe: %s", e)
        return 0


def shared():
    """Notes for all projects. Returns how many were copied."""
    own = os.path.join(core.config_dir(), "scribe")
    for name in ("transcripts.txt", "project_messages.txt"):
        _copy_file(os.path.join(own, name), os.path.join(core.home(), name))
    return _copy_missing(_scribe_shared(), core.Dirs().shared, ".md")


def project(dirs):
    """Notes of one project, its waiting candidates and cursors. Returns how many notes were copied.
    Not in a further worktree: it gets the notes with git, also those that were deleted since."""
    if os.path.join(*core.repo_place(dirs.project)).rstrip("/\\") != os.path.realpath(dirs.project):
        return 0
    old = os.path.join(dirs.project, ".scribe")
    notes = _copy_missing(os.path.join(old, "knowledge"), dirs.knowledge, ".md")
    for name in ("pending", "cursors"):
        _copy_missing(os.path.join(old, name), os.path.join(dirs.root, name), ".json")
    _copy_file(os.path.join(old, "decisions.json"), os.path.join(dirs.root, "decisions.json"))
    return notes


def once(dirs):
    """At a session start: import what was never imported. Returns the number of notes copied."""
    copied = 0
    for mark, take in ((os.path.join(core.home(), "from-scribe"), shared),
                       (os.path.join(dirs.root, "from-scribe"), lambda: project(dirs))):
        if not os.path.exists(mark):
            copied += take()
            os.makedirs(os.path.dirname(mark), exist_ok=True)
            open(mark, "w").close()
    return copied
