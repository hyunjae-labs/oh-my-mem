"""PreToolUse hook: hold a call that changes something once, when a note applies to it (see _omm_hold)."""
import sys

import _omm_core as core


def main():
    if core.in_worker():
        return
    try:
        import _omm_catalog as catalog
        import _omm_hold as hold
        data = core.hook_input()
        who = ".".join(str(data[k]) for k in ("session_id", "agent_id") if data.get(k))
        text = hold.before(core.Dirs(), who, data)
        if text:
            catalog.write({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": text}})
    except Exception as e:  # the call must run
        import logging
        from _omm_paths import start_logging
        start_logging()
        logging.error("hold: %r", e)


if __name__ == "__main__":
    main()
    sys.exit(0)
