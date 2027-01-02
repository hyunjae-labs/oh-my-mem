"""Stop hook: every 10th turn of this session, and at the first Stop after a compaction, start the
background worker, without a word in the conversation. It reads what is new once that is enough to be
worth a model call. Every turn also makes sure the conversation is bookmarked for the worker, in case
it is killed before a worker ran (session_start bookmarks it first).

The count is kept per session in .oh-my-mem/turns/ (see _omm_turns).
"""
import logging
import sys
from datetime import date

import _omm_core as core
import _omm_records as records
import _omm_turns as turns
import _omm_worker as worker
from _omm_paths import DIRS, PROJECT_ROOT, TURNS_DIR, start_logging

REVIEW_INTERVAL = 10


def count_turn(data):
    sid = data.get("session_id")
    label = str(sid or "?")[:8]
    try:
        worker.bookmark(PROJECT_ROOT, sid, data.get("transcript_path"))
    except Exception as e:
        logging.error("stop: session=%s bookmark failed: %s", label, e)
    try:  # what session start gave Claude to tell has been told
        records.told(PROJECT_ROOT, str(sid or ""), date.today().isoformat())
    except Exception as e:
        logging.error("stop: session=%s list of open changes failed: %s", label, e)
    try:
        state = turns.load(TURNS_DIR, sid)
        state["count"] += 1
        due = state["review_next"] or state["count"] >= REVIEW_INTERVAL
        turns.save(TURNS_DIR, sid, {"count": 0, "review_next": False} if due else state)
    except Exception as e:  # a full disk or a locked file must never break a turn
        logging.error("stop: session=%s turn count failed: %s", label, e)
        return
    if due and core.background_calls_enabled():
        logging.info("stop: session=%s turn=%d, worker started", label, state["count"])
        worker.spawn_worker(PROJECT_ROOT, sid, data.get("transcript_path"), running=True)


def main():
    if core.in_worker():
        return  # recursion guard: never run inside the worker's own claude -p session
    start_logging()
    try:
        data = core.hook_input()
    except Exception as e:
        logging.error("stop: stdin: %s", e)
        return
    if not data.get("stop_hook_active"):
        count_turn(data)


if __name__ == "__main__":
    main()
    sys.exit(0)
