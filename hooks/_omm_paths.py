"""Paths for oh-my-mem runtime data.

Resolves project root from CLAUDE_PROJECT_DIR (Claude Code hook env),
falling back to current working directory. Per-project artifacts live
under <project_root>/.oh-my-mem/. Shared notes, read in every project, live
in OMM_SHARED_DIR (default ~/.oh-my-mem/shared). The rules themselves
are in _omm_core.Dirs, which scripts/omm.py uses too.
"""
import logging
import os
from pathlib import Path

from _omm_core import Dirs, make_home, own_file

DIRS = Dirs()
PROJECT_ROOT = Path(DIRS.project)
ROOT = Path(DIRS.root)
KNOWLEDGE_DIR = Path(DIRS.knowledge)
LOG_FILE = ROOT / "hook.log"
TURNS_DIR = ROOT / "turns"              # one turn-count file per session
PENDING_TOLD_FILE = ROOT / "pending_told"  # empty; changed when the user last heard of unsettled candidates

SHARED_DIR = Path(DIRS.shared)


# What git sees of .oh-my-mem/: the notes, which a team shares; not the logs and cursors, nor this file
GITIGNORE = "/*\n!/knowledge/\n"


def start_logging() -> bool:
    """Create the folders and log to hook.log. False in a project that cannot be
    written: a hook must not show an error at every turn there."""
    try:
        KNOWLEDGE_DIR.mkdir(parents=True, exist_ok=True)
        if not os.path.lexists(str(ROOT / ".gitignore")):
            (ROOT / ".gitignore").write_text(GITIGNORE, encoding="utf-8")
        logging.basicConfig(handlers=[logging.FileHandler(own_file(str(LOG_FILE)), encoding="utf-8")],
                            level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    except OSError:
        logging.disable(logging.CRITICAL)
        return False
    try:
        make_home()
        SHARED_DIR.mkdir(parents=True, exist_ok=True)
    except OSError as e:  # this project's part still works
        logging.warning("no folder for shared notes: %s", e)
    return True
