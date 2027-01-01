"""A call that changes something is held once when a note applies to it (hooks/_omm_hold.py)."""
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from unittest import mock
import unittest

import _home  # noqa: F401
import test_watch
from test_index import ROOT

import _omm_doing as doing  # noqa: E402
import _omm_gate as gate  # noqa: E402
import _omm_give as give  # noqa: E402
import _omm_hold as hold  # noqa: E402
import _omm_index as index  # noqa: E402
import _omm_near as near_  # noqa: E402
import _omm_watch as watch  # noqa: E402

NOTE = "shared/npm-publish-rules"


class Changes(unittest.TestCase):
    def test_what_only_looks(self):
        for command in ("ls -la", "cat a | head -3", "cd x && git status 2>&1 | tail -5", "git -C x log --oneline", "gh pr view 3", "npm view x version",
                        "grep -rn 'a; rm b' .", "sed -n 1,20p a.txt", "find . -name '*.py' | xargs grep x", "deployctl --help", "node --version 2>/dev/null",
                        "for f in a b; do echo $f; done", "curl -s https://x.io/a", "X=1 date # rm a", "jq . a > /tmp/b", "", "docker logs web",
                        "timeout 5 tail -f log", "cat <<'E'\nrm -rf x\nE", "python3 a.py --help", "grep '# x' a", "ls # don"):
            self.assertFalse(hold.changes("Bash", {"command": command}), command)

    def test_what_may_change_something(self):
        for command in ("npm publish", "ls && rm a", "cat a > b", "sed -i s/a/b/ c", "find . -name x -delete", "git push", "cd x\ngit commit -m 'a b'",
                        "curl -X POST https://x.io", "python3 run.py", "echo a | tee b", "deployctl push --to staging", "echo 'not closed", "sudo rm x",
                        "cat > a.py <<'E'\nprint(1)\nE", "if true; then make build; fi", "A=1 B=2 ./run.sh", "echo a \\\n  > b", "# it's late\nrm a", "ls # all\nrm a"):
            self.assertTrue(hold.changes("Bash", {"command": command}), command)

    def test_tools(self):
        for tool, expected in (("Edit", True), ("Write", True), ("Read", False), ("WebFetch", False), ("mcp__x__send", False)):
            self.assertEqual(hold.changes(tool, {"file_path": "a"}), expected, tool)
        self.assertFalse(hold.changes("Bash", None))


class Hold(test_watch.Base):
    def setUp(self):
        super().setUp()
        for patch in (mock.patch.dict(os.environ, OMM_GATE="sonnet", CLAUDE_CODE_ENTRYPOINT="cli"), mock.patch.object(hold, "WAIT", .3)):
            patch.start()
            self.addCleanup(patch.stop)
        self.asked = []

    def before(self, command="npm publish --provenance 1", answer='{"fit": [3]}', session="s", tool="Bash", given=None, close=True, **data):
        """One call before it runs. ``answer``: what the model says at once; None when it is still thinking."""
        with index.Memory() as memory:
            near = {r[0]: watch.USUAL for r in memory.db.execute("SELECT id FROM records WHERE kind = 'note'")}
        if close:
            near[NOTE] = watch.USUAL + 4 * watch.SPREAD

        def start(cmd, **_):
            self.asked.append(cmd[-1])
            if answer is not None:
                with mock.patch("_omm_worker.default_runner", side_effect=[answer]):
                    gate.main(cmd[-1])
        with mock.patch.object(near_, "ask", lambda *_: near), mock.patch.object(gate.core, "start_detached", start):
            return hold.before(self.dirs, session, dict({"tool_name": tool, "tool_input": given or {"command": command}, "tool_use_id": "t1"}, **data))

    def test_held_once_then_the_same_call_runs(self):
        text = self.before()
        self.assertTrue(text.startswith(hold.HERE))
        self.assertIn("shared/npm-publish-rules.md: before a release to npm → Publish from the clean checkout.", text)
        self.assertEqual(self.before(), "")
        self.assertEqual(self.before("npm publish --provenance 2"), "")  # nor another call for the same note
        self.assertEqual(self.step("npm publish --provenance 1"), "")    # and the note does not come again with the result
        self.assertEqual(len(self.asked), 1)

    def test_a_note_that_changed_since_does_not_hold_again(self):
        self.assertTrue(self.before())
        self.note(self.shared, "npm-publish-rules", "before a release to npm", "Another text.", updated="2026-12-05")
        self.memory.follow_notes(self.dirs)
        self.assertEqual(self.before(), "")
        self.assertEqual(self.before("npm publish --provenance 9"), "")

    def test_a_note_that_need_not_be_read_first_comes_with_the_result(self):
        self.assertEqual(self.before(answer='{"fit": [2]}'), "")
        self.assertIn("Publish from", self.step("npm publish --provenance 1"))

    def test_without_a_yes_it_runs(self):
        for n, answer in enumerate(('{"fit": [1]}', "no idea", OSError("offline"))):
            self.assertEqual(self.before(answer=answer, session="n%d" % n), "", answer)
        self.assertIn("Publish from", self.step("ls", session="n2"))  # nobody answered about a clear match: with a result, as before
        self.assertEqual(self.step("ls", session="n0"), "")

    def test_a_slow_answer_does_not_keep_it_and_comes_later(self):
        began = time.time()
        self.assertEqual(self.before(answer=None), "")
        self.assertLess(time.time() - began, 2)
        with mock.patch("_omm_worker.default_runner", side_effect=['{"fit": [2]}']):
            gate.main(self.asked[0])
        self.assertIn("Publish from", self.step("ls"))

    def test_a_yes_to_a_note_that_the_search_put_lower(self):
        self.note(self.shared, "npm-login", "before npm publish asks for a login", "Use the token.", updated="2026-12-05")
        self.memory.follow_notes(self.dirs)
        self.cue("shared/npm-login", ["npm whoami"])
        with mock.patch.object(watch, "LEAST", -9):
            self.assertIn("Use the token.", self.before(answer='{"fit": [0, 3]}'))

    def test_a_note_that_waits_to_be_shown_is_asked_about_beside_the_call(self):
        for name, later in (("answered", True), ("still looking", False)):
            session = give.Session(name)
            session.data["asked"] = {NOTE: [0, True]}
            if not later:
                open_question = Path(self.base / "q.ask")
                open_question.write_text("")
                session.data["asking"] = [[str(open_question), [NOTE]]]
            session.save()
            if later:
                Path(session.picked_file()).write_text(json.dumps(NOTE))
            self.assertTrue(self.before(session=name), name)

    def test_a_clear_case_that_was_refused_beside_another_call_is_asked_about_again(self):
        with mock.patch.object(gate.core, "start_detached", lambda *_, **k: None):
            self.assertEqual(self.step("npm publish --dry-run --provenance", session="r"), "")
        os.remove(give.Session("r").data["asking"][0][0])  # answered: no
        self.assertTrue(self.before(session="r"))
        self.assertEqual(self.before("npm publish --provenance 3", session="u", answer='{"fit": [1]}'), "")
        self.assertTrue(self.before("npm publish --provenance 4", session="u"))

    def test_the_model_sees_the_whole_call_and_another_question(self):
        with mock.patch.object(gate, "decide", side_effect=['{"fit": [3]}']) as decide, mock.patch.object(gate.core, "start_detached", lambda cmd, **_: gate.main(cmd[-1])), \
                mock.patch.object(near_, "ask", lambda *_: {NOTE: watch.USUAL + 4 * watch.SPREAD}):
            self.assertTrue(hold.before(self.dirs, "w", {"tool_name": "Bash", "tool_input": {"command": "npm publish --provenance " + "x" * 900 + " --tag next"}, "tool_use_id": "t"}))
        text, rule = decide.call_args[0]
        with mock.patch("_omm_worker.default_runner", return_value="") as runner:
            gate.decide("", gate.BEFORE)
            gate.decide("")
        self.assertEqual([c[1]["effort"] for c in runner.call_args_list], ["low", "medium"])
        self.assertIn("THE CALL:\ncommand: npm publish", text)
        self.assertIn("--tag next", text)
        self.assertEqual(rule, gate.BEFORE)
        self.assertIn("3 = the step must not run", rule)

    def test_what_is_never_held(self):
        for name, given in (("looks", {"command": "npm view x # npm publish --provenance"}), ("long", {"command": "npm publish --provenance " + "x" * hold.LONGEST})):
            self.assertEqual(self.before(given=given), "", name)
        for env in ({"OMM_HOLD": "0"}, {"OMM_GATE": "0"}, {"CLAUDE_CODE_ENTRYPOINT": "sdk-cli"}):
            with mock.patch.dict(os.environ, env):
                self.assertEqual(self.before(), "", env)
        self.assertEqual(self.asked, [])

    def test_when_it_cannot_be_remembered_it_is_not_held(self):
        with mock.patch.object(give.Session, "save", side_effect=OSError("disk full")), self.assertRaises(OSError):
            self.before()

    def test_the_call_is_in_the_story_before_the_transcript_has_it(self):
        entries = [{"type": "assistant", "message": {"content": [{"type": "text", "text": "Now the release."}]}}]
        data = {"tool_use_id": "t1", "tool_name": "Bash", "tool_input": {"command": "npm publish"}}
        entries = doing.up_to(entries, data)
        self.assertEqual(doing.said_before(entries, "t1"), "Now the release.")
        self.assertIn(">>> Now the release. | npm", doing.story(entries, "t1"))
        self.assertEqual(doing.up_to(entries, data), entries)

    def test_through_the_hook(self):
        def hook(**data):
            proc = subprocess.run(["/bin/sh", str(ROOT / "hooks" / "run-hook.cmd"), "hold"], env=dict(os.environ, CLAUDE_PROJECT_DIR=str(self.project)), capture_output=True,
                                  text=True, check=True, input=json.dumps(dict({"hook_event_name": "PreToolUse", "session_id": "h", "tool_name": "Bash"}, **data)))
            self.assertEqual(proc.stderr, "")
            return json.loads(proc.stdout)["hookSpecificOutput"] if proc.stdout else {}
        self.assertEqual(hook(tool_input={"command": "ls"}), {})
        self.assertEqual(hook(tool_input={"command": "npm publish"}), {})  # the model on this computer does not run here
        self.memory.db.close()
        Path(index.path()).write_bytes(b"not a database" * 100)
        self.assertEqual(hook(tool_input={"command": "npm publish"}), {})
        self.assertIn("hold:", (self.project / ".oh-my-mem" / "hook.log").read_text())


if __name__ == "__main__":
    unittest.main()
