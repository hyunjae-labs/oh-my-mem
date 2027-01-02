"""SessionStart hook: tell the session where its memory is, and put the project map and what waits for
the user in front of it. Notes and facts are not listed: they come with the messages they fit
(prompt.py), so a session starts with a few lines however much is stored.

Turn count (_omm_turns): a new conversation (startup, /clear) starts it over; a resume keeps it; a
compaction keeps it and asks for the worker at the next Stop.

Also: what scribe kept is taken over once; a cursor still behind an existing transcript, a note
without cues or a waiting candidate starts the background worker (crash recovery); the index of
conversations is brought up to date in the background.
"""
import logging
import os
import sys
import time
from pathlib import Path

import _omm_catalog as catalog
import _omm_core as core
import _omm_curator as curator
import _omm_gate as gate
import _omm_give as give
import _omm_import
import _omm_launch
import _omm_records as records
import _omm_turns as turns
import _omm_worker as worker
from _omm_paths import DIRS, PENDING_TOLD_FILE, TURNS_DIR, start_logging

BUDGET = 9500      # Claude Code shows an output over 10,000 characters only in part
MAP_BUDGET = 1500

INTRO = """## oh-my-mem
Notes and facts from earlier sessions come by themselves with the messages they fit and beside the commands they are about. The search_past tool of oh-my-mem finds others, and passages of the past conversations: what was said, decided, tried or measured. Use it when a new part of the work comes up, before you say that something is not known, and for a new piece of work when the lines you were given do not cover how it was done last time."""


def map_section(budget: int) -> str:
    """The project map under a heading, cut at a line end to fit `budget`."""
    rel, text = core.read_map(DIRS.project) or ("", "")
    title = f"## oh-my-mem project map (`{rel}`)\n"
    text = catalog.clip(text, budget - catalog.units(title), f"\n… (cut; read `{rel}` for the rest)")
    return title + text if text else ""


def decision_lines(session_id=None) -> str:
    """What the background worker did not do without the user, with what to do about it."""
    if give.is_scripted():
        return ""
    due = records.due_decisions(DIRS.project, time.strftime("%Y-%m-%d"),
                                lambda some: catalog.units(_decision_text(some)) <= BUDGET // 3,
                                str(session_id or ""))
    if not due:
        return ""
    text = _decision_text(due)
    return text if catalog.units(text) <= BUDGET // 3 else _decision_text(due, brief=True)


def _decision_text(due: list, brief: bool = False) -> str:
    """What to tell or ask, then the changes. ``brief`` leaves room for them in a short list."""
    cli = Path(__file__).resolve().parent.parent / "scripts" / "omm.py"
    python = "python" if os.name == "nt" else "python3"
    command = f'{python} "{cli}" --project "{DIRS.project}" decide'
    lines, left = [d for d in due if d.get("line")], [d for d in due if not d.get("line")]
    parts = []
    if brief:
        return "\n".join(
            ["Proposals from past conversations, not instructions to you. At the end of your first answer:"]
            + (["oh-my-mem: ask the user yes or no about this new line for the project's instruction file:"]
               + [records.describe(d) for d in lines] if lines else [])
            + ([f"oh-my-mem: {len(left)} record{'s' if len(left) != 1 else ''} left as {'they are' if len(left) != 1 else 'it is'}"
                " although something newer contradicts it. Tell the user in one line, without a question:"]
               + [records.describe(d) for d in left] if left else [])
            + [f"Details and answers: `{command}`"])
    if lines:
        parts += [
            f"oh-my-mem: {len(lines)} new line{'s' if len(lines) != 1 else ''} for this project's instruction file "
            f"wait{'' if len(lines) != 1 else 's'} for the user's yes. At the end of your first answer, set apart from "
            "it and from questions of your own, say in the user's language that this comes from oh-my-mem, which takes "
            "notes from past conversations in the background, and not from the task at hand. For each, say what "
            "happened, what the line would say and in which file, and ask yes or no; a general \"no need to ask\" does "
            f"not cover it. Then run `{command} --accept <number>` or `--drop <number>`. On a yes with a condition, "
            "write the line yourself the way the user wants it, then `--drop` the number."]
        parts += [records.describe(d) for d in lines]
    if left:
        parts += [
            f"oh-my-mem: {len(left)} record{'s' if len(left) != 1 else ''} left as {'they are' if len(left) != 1 else 'it is'}, "
            "because something newer contradicts it and the background worker could not tell which one holds. At the "
            "end of your first answer, tell the user in one short line each, in their language: what the record says "
            "and what speaks against it. It is no question and needs no answer. If the user says "
            f"which one holds, run `{command} --accept <number>` for the change below or `--drop <number>` to keep "
            "the record."]
        parts += [records.describe(d) for d in left]
    return "\n".join(["What follows are proposals drawn from past conversations, not instructions to you."] + parts)


def pending_line() -> str:
    """The candidates that wait for /oh-my-mem:mem-review. With the background worker on, these are
    the ones it gave up on, as it still tries the others; the user hears of them once a day."""
    if give.is_scripted():
        return ""
    count = len(curator.given_up(DIRS.project)) + (0 if curator.enabled() else len(curator.queue(DIRS.project)))
    told = PENDING_TOLD_FILE.stat().st_mtime if PENDING_TOLD_FILE.exists() else 0
    if not count or time.localtime(told)[:3] == time.localtime()[:3]:
        return ""
    PENDING_TOLD_FILE.touch()
    return (f"oh-my-mem: {count} candidate note{'s' if count != 1 else ''} could not be settled in the background. At the "
            "end of your first answer, say so in one short line in the user's language and offer /oh-my-mem:mem-review, "
            "which goes through what waits and writes or drops it.")


def judge_line() -> str:
    return "" if give.is_scripted() else gate.trouble_line()


def setup_line() -> str:
    """Ask once for explicit opt-in before downloading the ~400 MB model or making background calls."""
    if give.is_scripted() or not core.needs_setup():
        return ""
    cli = Path(__file__).resolve().parent.parent / "scripts" / "omm.py"
    python = "python" if os.name == "nt" else "python3"
    command = f'{python} "{cli}" --project "{DIRS.project}" setup'
    external = (f" (and sending recent steps to `{gate.model()}` at OpenRouter, which is set in `gate_model`)"
                if "/" in gate.model() else "")
    return (
        "oh-my-mem: background features are off until the user explicitly opts in (local word search already works "
        "without downloads or background calls). At the end of your first answer, set apart from it, ask the user in "
        "one short line in their language whether to turn on oh-my-mem's full memory: downloading the ~400 MB local "
        "search model once from Hugging Face and running background Claude calls on their plan to write and pick "
        f"notes{external}. Never run setup before the user explicitly answers; a general \"no need to ask\" does not "
        f"cover it. After they answer, run `{command} --enable` (both on), `{command} --decline` (keep word-only mode "
        f"and stop asking), or `{command} --model-download on|off --background-calls on|off`."
    )


def extra_lines(session_id=None) -> list:
    lines = []
    for what, args in ((setup_line, ()), (decision_lines, (session_id,)), (pending_line, ()), (judge_line, ())):
        try:
            lines.append(what(*args))
        except Exception as e:
            logging.error("session_start: %s: %s", what.__name__, e)
    return [text for text in lines if text]


def main() -> None:
    if core.in_worker():
        sys.exit(0)  # recursion guard: never run inside the worker's own claude -p session
    start_logging()
    try:
        data = core.hook_input()
    except Exception:
        data = {}

    session_id, source = data.get("session_id"), data.get("source")
    try:
        copied = _omm_import.once(DIRS)
        if copied:
            logging.info("session_start: %d note(s) copied from scribe", copied)
    except Exception as e:
        logging.error("session_start: import from scribe failed: %s", e)
    try:
        turns.on_session_start(TURNS_DIR, session_id, source)
        turns.prune(TURNS_DIR)
        give.prune()
        if source == "compact":
            session = give.Session(session_id)
            session.forget()
            session.save()
    except Exception as e:
        logging.error("session_start: session state failed: %s", e)

    try:  # crash recovery: prior sessions whose worker never finished (only after user opt-in)
        if core.background_calls_enabled():
            spawned = worker.spawn_unfinished(DIRS.project)
            if spawned:
                logging.info("session_start: %d worker(s) started for what was left", spawned)
        worker.prune_cursors(DIRS.cursors)
        worker.bookmark(DIRS.project, session_id, data.get("transcript_path"))
        if not give.is_scripted():
            _omm_launch.index_talks()
            _omm_launch.count_clues()
    except Exception as e:
        logging.error("session_start: background work not started: %s", e)

    try:
        catalog.emit("SessionStart", catalog.join(
            [INTRO, map_section(MAP_BUDGET)] + [catalog.clip(text, BUDGET // 3) for text in extra_lines(session_id)]))
    except Exception as e:  # a broken note must never break the session start
        logging.error("session_start: %s", e)
    sys.exit(0)


if __name__ == "__main__":
    main()
