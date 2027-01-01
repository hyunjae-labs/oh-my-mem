"""Asks the process that keeps the embedding model loaded while somebody works (src/tools/near.ts)."""
import json
import os
import shutil
import socket
import time

import _omm_core as core

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
START_AGAIN = 60   # seconds: it takes one or two to be ready, longer when many notes are new


def ready():
    """Whether it can run at all: nothing is installed or indexed while somebody waits."""
    return bool(hasattr(socket, "AF_UNIX") and shutil.which("node") and os.path.exists(core.talks_db())
                and os.path.exists(os.path.join(ROOT, "node_modules", ".package-lock.json")))


def ask(kind, text, wait=.6):
    """How close each record is to a message, or each note to a step of work: {id: cosine}. None when
    it does not run; it is started then, for the next one."""
    if not ready():
        return None
    try:
        with socket.socket(socket.AF_UNIX) as s:
            s.settimeout(wait)
            s.connect(os.path.join(core.home(), "near.sock"))
            s.sendall((json.dumps({"kind": kind, "text": text}, ensure_ascii=False) + "\n").encode("utf-8", "replace"))
            parts = iter(lambda: s.recv(1 << 16), b"")
            found = json.loads(b"".join(parts))
            return found if isinstance(found, dict) and found else None
    except (OSError, ValueError):
        start()
        return None


def start():
    mark = os.path.join(core.home(), "run", "near.started")
    try:
        if time.time() - os.path.getmtime(mark) < START_AGAIN:
            return
    except OSError:
        os.makedirs(os.path.dirname(mark), exist_ok=True)
    with open(mark, "w"):
        pass
    core.start_detached([shutil.which("node"), os.path.join(ROOT, "dist", "index.js"), "serve-near"], cwd=os.path.expanduser("~"))
