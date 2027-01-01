"""Asks a model at OpenRouter, for users who chose one in the option gate_model (_omm_gate)."""
import json
import os
import urllib.request

import _omm_outgoing as outgoing

URL = "https://openrouter.ai/api/v1/chat/completions"
SECONDS = 20


def ask(name, rule, text):
    """Every request asks for a place that stores nothing and does not train on it. Where a model
    has none, OpenRouter answers 404: never send it without the two."""
    body = {"model": name, "provider": {"zdr": True, "data_collection": "deny"}, "reasoning": {"effort": "low"}, "max_tokens": 2000,
            "messages": [{"role": "system", "content": rule}, {"role": "user", "content": outgoing.clean(text)}]}
    request = urllib.request.Request(URL, json.dumps(body).encode("utf-8"),
                                     {"Authorization": "Bearer " + key(), "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=SECONDS) as response:
        return json.loads(response.read().decode("utf-8"))["choices"][0]["message"]["content"]


def key():
    """The option openrouter_key. Claude Code keeps it with its own credentials and gives it to the hooks."""
    return (os.environ.get("CLAUDE_PLUGIN_OPTION_OPENROUTER_KEY") or "").strip()
