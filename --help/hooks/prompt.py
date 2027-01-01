"""UserPromptSubmit hook: put the few records that fit a message beside it (see _omm_give)."""
import logging
import sys

import _omm_catalog as catalog
import _omm_core as core


def main():
    if core.in_worker():
        return
    from _omm_paths import DIRS, start_logging
    start_logging()
    try:
        import _omm_give as give
        data = core.hook_input()
        catalog.emit("UserPromptSubmit", give.ask(DIRS, data.get("session_id"), data.get("prompt")))
    except Exception as e:  # a message must never wait for a broken index
        logging.error("prompt: %r", e)


if __name__ == "__main__":
    main()
    sys.exit(0)
