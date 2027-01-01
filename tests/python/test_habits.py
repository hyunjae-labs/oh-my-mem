"""What goes wrong again and again becomes a few lines at the start of a conversation (hooks/_omm_habits.py)."""
import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import _home  # noqa: F401

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "hooks"))

import _omm_core as core  # noqa: E402
import _omm_habits as habits  # noqa: E402

DAY = 86400
ALIAS = "(eval):1: defining function based on alias `gs'\n(eval):1: parse error near `()'"


class Base(unittest.TestCase):
    def setUp(self):
        self.base = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.base)
        patch = mock.patch.dict(os.environ, OMM_HOME=str(self.base / "home"), CLAUDE_CONFIG_DIR=str(self.base / "claude"))
        patch.start()
        self.addCleanup(patch.stop)
        self.now = time.time()

    def talk(self, name, calls, days=1, sub="", prefix=None):
        """A transcript. ``calls``: [(tool, input, result, failed)]."""
        folder = self.base / "claude" / "projects" / "p" / (name + "/subagents" if sub else "")
        folder.mkdir(parents=True, exist_ok=True)
        at = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(self.now - days * DAY))
        with open(folder / ((sub or name) + ".jsonl"), "w", encoding="utf-8") as f:
            for n, (tool, given, result, failed) in enumerate(calls):
                i = "%s-%d" % (prefix or name + sub, n)
                f.write(json.dumps({"type": "assistant", "timestamp": at, "message": {"content": [{"type": "tool_use", "id": i, "name": tool, "input": given}]}}) + "\n")
                f.write(json.dumps({"type": "user", "timestamp": at, "cwd": "/w/" + name, "message": {"content": [
                    {"type": "tool_result", "tool_use_id": i, "content": result, "is_error": failed}]}}) + "\n")

    def alias(self, name, days, **more):
        self.talk(name, [("Bash", {"command": "gs() { git status; }; gs %s" % name}, "Exit code 1\n" + ALIAS, True), ("Bash", {"command": "ls"}, "a", False),
                         ("Bash", {"command": "show() { git status; }; show %s" % name}, "ok", False)], days, **more)


class Count(Base):
    def test_a_failure_of_three_conversations_and_what_worked(self):
        for n in range(3):
            self.alias("t%d" % n, n + 1)
        groups = habits.kinds(habits.failures())
        self.assertEqual([len(g) for g in groups], [3])
        text = habits.describe(groups)
        self.assertIn("KIND 1: 3 conversations, 3 times", text)
        self.assertIn("ERROR: (eval):1: defining function based on alias `gs'", text)
        self.assertIn("WORKED: show() { git status; }", text)

    def test_too_few_conversations_or_days(self):
        self.alias("a", 1)
        self.alias("b", 2)
        self.alias("c", 3, prefix="b")  # the same calls in another file: the conversation went on there
        self.assertEqual(habits.kinds(habits.failures()), [])
        for n in range(3):
            self.talk("same-day-%d" % n, [("Bash", {"command": "foo"}, "zsh:1: command not found: foo", True)], 1)
        self.assertEqual(habits.kinds(habits.failures()), [])

    def test_a_helper_belongs_to_its_conversation(self):
        for n in range(3):
            self.alias("one", n + 1, sub="agent-%d" % n)
        self.assertEqual({f.session for f in habits.failures()}, {"one"})

    def test_only_what_happened_before_a_day(self):
        for n in range(4):
            self.alias("t%d" % n, n + 1)
        self.assertEqual(len(habits.failures(until=self.now - 2.5 * DAY)), 2)
        self.assertEqual(len(habits.failures(days=3.5)), 3)

    def test_a_hidden_failure_counts_and_ordinary_output_does_not(self):
        self.talk("a", [("Bash", {"command": "gtimeout 3 x | tail"}, "zsh:1: command not found: gtimeout", False), ("Bash", {"command": "cat log"}, "error: 3 tests failed", False),
                        ("Read", {"file_path": "/x"}, "zsh:1: command not found: y", False), ("Bash", {"command": "rm x"}, "The user doesn't want to proceed", True)])
        self.assertEqual([f.error for f in habits.failures()], ["zsh:1: command not found: gtimeout"])

    def test_paths_and_numbers_do_not_make_another_kind(self):
        one, two = (habits._kind("Read", "File /Users/%s/x%d.py is too big: %d tokens" % (n, k, k)) for n, k in (("a", 1), ("b", 20)))
        self.assertEqual(one, two)

    def test_secrets_stay_away(self):
        for n in range(3):
            self.talk("t%d" % n, [("Bash", {"command": "API_TOKEN=abcd1234efgh5678 deploy"}, "deploy: unknown option --x", True)], n + 1)
        self.assertNotIn("abcd1234", habits.describe(habits.kinds(habits.failures())))


class Lines(Base):
    def setUp(self):
        super().setUp()
        for n in range(3):
            self.alias("t%d" % n, n + 1)

    def run_(self, answer, **more):
        self.asked = []
        return habits.run(lambda text: self.asked.append(text) or answer, **more)

    def test_written_once_a_week_and_shown(self):
        self.assertEqual(habits.section(), "")
        self.assertTrue(self.run_('{"lines": [{"line": "zsh: gs is an alias; give a function another name.", "kinds": [1, 9]}]}'))
        self.assertEqual(habits.section(), habits.HEAD + "- zsh: gs is an alias; give a function another name.")
        self.assertEqual(len(habits.load()["lines"][0]["kinds"]), 1)
        self.assertFalse(self.run_("{}"))
        self.assertTrue(self.run_('{"lines": []}', force=True))
        self.assertIn("- zsh: gs is an alias", self.asked[0])
        self.assertIn("gs is an alias", habits.section())  # an empty answer takes nothing away
        with mock.patch.dict(os.environ, OMM_HABITS="0"):
            self.assertEqual(habits.section(), "")

    def test_a_line_with_a_secret_or_too_long_is_left_out(self):
        self.run_(json.dumps({"lines": [{"line": "Use password: hunter2hunter"}, {"line": "x" * 400}, {"line": "Good."}, "no"]}))
        self.assertEqual([item["line"] for item in habits.load()["lines"]], ["Good."])

    def test_without_an_answer_it_is_tried_again(self):
        with self.assertRaises(ValueError):
            self.run_("no idea")
        self.assertEqual(habits.load()["lines"], [])
        self.assertFalse(self.run_("no idea"))  # not at once
        with mock.patch("time.time", return_value=self.now + 1.1 * DAY):
            self.assertTrue(self.run_('{"lines": [{"line": "Good."}]}'))
        self.assertFalse(os.path.exists(os.path.join(core.home(), "habits.lock")))

    def test_nothing_came_back_no_question(self):
        shutil.rmtree(self.base / "claude")
        self.assertTrue(self.run_("{}"))
        self.assertEqual(self.asked, [])


if __name__ == "__main__":
    unittest.main()
