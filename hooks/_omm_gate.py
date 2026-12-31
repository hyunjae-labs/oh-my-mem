"""A search finds up to three notes that may fit what Claude is doing, and a model decides whether something
in one of them applies now. The search alone cannot tell that from the same topic (docs/DESIGN.md). Run as a script in the background; its choice comes with the next tool call.
It gets text only and has no tools, and answers with a number.

Which model is the plugin's option gate_model: a Claude model on the user's plan, or one at OpenRouter.
"""
import json
import os
import re
import sys
import tempfile
import time

import _omm_core as core

CLAUDE = "sonnet"   # the default; also stands in when a model at OpenRouter fails
SECONDS = 60
OPENROUTER = "https://openrouter.ai/api/v1/chat/completions"
OPENROUTER_SECONDS = 20
REST = 600          # seconds without a new try after a failure, as each one may cost the full wait
RULE = """You watch a coding assistant at work. A search found up to three notes from earlier work that may be about what the assistant is doing. Decide for each whether it should be shown now. You get what its user asked, its last steps, the step that it is about to take (>>>), and the numbered notes ("when it matters → text").
2 = something that the note says applies to this step or to the ones that this work leads to next: a trap that they can run into, a limit, setting, command or way of working that they need, or a wish of the user about exactly this.
1 = the same tool or topic, but what the note says is about another part of it or another situation; these steps would be done the same way without it.
0 = another matter.
Name to yourself the sentence of the note that applies, and the step it changes. When you find none, it is not a 2. Often no note is a 2.
Answer with JSON only, one number for each note in their order: {"fit": [1, 2, 0]}"""
EFFORT = "medium"   # finds a little more than low, at about the same price


def option(name):
    """An option of this plugin (userConfig in plugin.json), as Claude Code passes it to hooks."""
    return (os.environ.get("CLAUDE_PLUGIN_OPTION_" + name.upper()) or "").strip()


def model():
    """Who decides: a Claude model, "maker/model" at OpenRouter, or 0 for nobody."""
    return (os.environ.get("OMM_GATE") or "").strip() or option("gate_model") or CLAUDE


def wanted():
    """Not in a headless run: a script that calls Claude a hundred times must not pay for a hundred more."""
    import _omm_give as give
    return model().lower() not in ("0", "off", "none") and not give.is_scripted()


def start(session, story, notes, sure=False):
    """Ask about these notes [(id, text)] in the background. ``sure``: the search is sure of the first one,
    so it is shown when nobody answers."""
    folder = os.path.dirname(session.file)
    os.makedirs(folder, exist_ok=True)
    fd, path = tempfile.mkstemp(dir=folder, suffix=".ask")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump({"to": session.picked_file(os.path.basename(path)[:-4]), "story": story, "notes": notes, "sure": sure}, f, ensure_ascii=False)
    core.start_detached([sys.executable, os.path.abspath(__file__), path])


def main(path):
    with open(path, encoding="utf-8") as f:
        q = json.load(f)
    os.remove(path)
    notes = "\n".join("%d. %s" % (n + 1, text) for n, (_, text) in enumerate(q["notes"]))
    try:
        fits = _fits(decide("%s\n\nNOTES:\n%s" % (q["story"], notes)))
    except Exception:  # the command is missing, offline, or the plan is used up
        fits = None
    if fits is None:
        fits = [2] if q["sure"] else []
    if 2 in fits[:len(q["notes"])]:
        _write(q["to"], q["notes"][fits.index(2)][0])


def decide(text):
    """The model's answer."""
    name = model()
    if "/" in name:
        if time.time() - trouble().get("at", 0) >= REST:
            try:
                answer = ask_openrouter(name, text)
                _forget_trouble()
                return answer
            except Exception as e:
                _write(_trouble_file(), dict(trouble(), at=time.time(), model=name, why=_why(e)))
        name = CLAUDE
    import _omm_worker as worker  # large, and only needed here
    return worker.default_runner(text, name, timeout=SECONDS, system=RULE, effort=EFFORT)


def ask_openrouter(name, text):
    """Every request asks for a place that stores nothing and does not train on it. Where a model
    has none, OpenRouter answers 404: never send it without the two."""
    import urllib.request

    import _omm_outgoing as outgoing
    body = {"model": name, "provider": {"zdr": True, "data_collection": "deny"}, "reasoning": {"effort": "low"}, "max_tokens": 2000,
            "messages": [{"role": "system", "content": RULE}, {"role": "user", "content": outgoing.clean(text)}]}
    request = urllib.request.Request(OPENROUTER, json.dumps(body).encode("utf-8"),
                                     {"Authorization": "Bearer " + _key(), "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=OPENROUTER_SECONDS) as response:
        answer = json.loads(response.read().decode("utf-8"))["choices"][0]["message"]["content"]
    if _fits(answer) is None:
        raise NoAnswer("no numbers in its answer")
    return answer


def _key():
    """OPENROUTER_API_KEY from the environment, or from the file that the option openrouter_key_file names."""
    value, path = (os.environ.get("OPENROUTER_API_KEY") or "").strip(), option("openrouter_key_file")
    if not value and path:
        with open(os.path.expanduser(path), encoding="utf-8") as f:
            found = re.search(r"(?m)^\s*(?:export\s+)?OPENROUTER_API_KEY\s*=\s*[\"']?([^\"'\s]+)", f.read())
        value = found and found.group(1)
    if not value:
        raise NoAnswer("no OPENROUTER_API_KEY")
    return value


class NoAnswer(Exception):
    """With a text of our own, so it can be shown."""


def _why(error):
    """What to keep and show of a failure. Never the text of an error from elsewhere: that of a bad header holds the key."""
    if isinstance(error, NoAnswer):
        return str(error)
    code = getattr(error, "code", None)
    return "HTTP %d" % code if isinstance(code, int) else type(error).__name__


def _fits(answer):
    """The numbers of an answer, or None."""
    found = re.search(r'"fit"\s*:\s*\[([\d\s,]*)\]', answer or "")
    return [int(n) for n in re.findall(r"\d+", found.group(1))] if found else None


# ---------------------------------------------------------------- a model that does not answer

def _trouble_file():
    return os.path.join(core.home(), "run", "gate.failed")


def trouble():
    """The last failure at OpenRouter, unless it has answered since: {"at", "model", "why", "told"}."""
    try:
        with open(_trouble_file(), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def _forget_trouble():
    try:
        os.remove(_trouble_file())
    except OSError:  # there was none, or another process was faster
        pass


def trouble_line():
    """For the start of a session, once a day: the user chose this model to spare their plan."""
    failed, today = trouble(), time.strftime("%Y-%m-%d")
    if time.time() - failed.get("at", 0) > 86400 or failed.get("told") == today or "/" not in model():
        return ""
    _write(_trouble_file(), dict(failed, told=today))
    return ("oh-my-mem: %s, which decides about unclear notes, did not answer (%s). Sonnet does it instead, on the user's plan. At the "
            "end of your first answer, say so in one short line in the user's language." % (failed["model"], failed["why"]))


def _write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, new = tempfile.mkstemp(dir=os.path.dirname(path), suffix=".tmp")  # several of these can run at once
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f)
    os.replace(new, path)


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except Exception:  # detached: nobody would see it, and the session does not wait for it
        pass
