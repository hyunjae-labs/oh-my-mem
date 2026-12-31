"""PostToolUse and PostToolUseFailure hook: put the note that a tool call is about beside it (see
_omm_watch). It runs after every tool, so it loads little."""
import sys

import _omm_core as core


def main():
    if core.in_worker():
        return
    try:
        import _omm_catalog as catalog
        import _omm_watch as watch
        data = core.hook_input()
        # A subagent has a conversation of its own, and was told nothing yet
        who = ".".join(str(data[k]) for k in ("session_id", "agent_id") if data.get(k))
        catalog.emit(data.get("hook_event_name") or "PostToolUse", watch.step(core.Dirs(), who, data))
    except Exception as e:  # a tool must never wait for a broken index
        import logging
        from _omm_paths import start_logging
        start_logging()
        logging.error("step: %r", e)


if __name__ == "__main__":
    main()
    sys.exit(0)
