"""What the PreCompact, SessionEnd and SessionStart hooks start in the background."""
import os
import shutil
import sqlite3
import sys

import _omm_core as core
import _omm_index as index
import _omm_watch as watch
import _omm_worker as worker

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def index_talks():
    """Bring the index of past conversations up to date once the user opted into the model download."""
    if not core.model_download_enabled():
        return
    node, script = shutil.which("node"), os.path.join(ROOT, "dist", "index.js")
    if node and os.path.isfile(script) and os.environ.get("OMM_INDEX", "1") != "0":
        core.start_detached([node, script, "index"], cwd=os.path.expanduser("~"))


def count_clues():
    """Count what is common in the commands on this computer, when that was not done today."""
    try:
        with index.Memory(wait=1) as memory:
            if not watch.due(memory):
                return
    except sqlite3.Error:  # in use, or damaged: the worker puts the backup in its place
        return
    core.start_detached([sys.executable, watch.__file__])


def launch_from_hook(event_name):
    """Read the hook's input, start the worker and the index detached (when opted in) and return at
    once: Claude Code gives the SessionEnd hooks 1.5 seconds."""
    if core.in_worker():
        return
    project = core.Dirs().project
    try:
        data = core.hook_input()
        session_id, transcript_path = data.get("session_id"), data.get("transcript_path")
        if session_id and transcript_path:
            if core.background_calls_enabled():
                if worker.spawn_worker(project, session_id, transcript_path) is None:
                    worker.log_event(project, "%s: worker not started (session=%s)" % (event_name, str(session_id)[:8]))
            elif worker.is_own_transcript(transcript_path):
                worker.bookmark(project, session_id, transcript_path)
        index_talks()
    except Exception as e:  # logged where the user can find it; a hook never breaks a session
        worker.log_event(project, "%s: %r" % (event_name, e))
