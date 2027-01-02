"""The notes that step in while Claude works (hooks/_omm_watch.py)."""
import json
import os
import sqlite3
import subprocess
import time
import unittest
from pathlib import Path
from unittest import mock

import _home  # noqa: F401
import test_index
from test_index import ROOT

import _omm_gate as gate  # noqa: E402
import _omm_give as give  # noqa: E402
import _omm_index as index  # noqa: E402
import _omm_launch as launch  # noqa: E402
import _omm_near as near_  # noqa: E402
import _omm_watch as watch  # noqa: E402


class Clues(unittest.TestCase):
    def test_what_they_are(self):
        self.assertEqual(watch.clues_of("mail-agent-v2", ["Mail.Example", "ab", "git  worktree remove"]),
                         {("mail.example", 0), ("git worktree remove", 0), ("mail", 1), ("agent", 1)})
        self.assertEqual(watch.clues_of("배포-전-check", None), {("배포", 1), ("check", 1)})

    def test_they_stand_as_whole_words(self):
        for clue, text, expected in (("git", "digit", False), ("git", "digit git", True), ("git", "git", True), ("git", "gitk", False), ("git", "a_git-b", True),
                                     ("--provenance", "npm publish --provenance 1", True), ("api.x.com", "https://api.x.com/v1", True), ("배포", "배포를 시작", True)):
            self.assertEqual(watch.stands_in(clue, text), expected, (clue, text))


class Base(test_index.Base):
    def setUp(self):
        super().setUp()
        config = mock.patch.dict(os.environ, CLAUDE_CONFIG_DIR=str(self.base / "config"), OMM_GATE="0", OMM_BACKGROUND_CALLS="1")  # no model is asked
        config.start()
        self.addCleanup(config.stop)
        self.note(self.shared, "npm-publish-rules", "before a release to npm", "Publish from the clean checkout. " + "Then wait. " * 200, updated="2026-12-04")
        self.memory.follow_notes(self.dirs)
        self.cue("shared/npm-publish-rules", ["npm publish", "--provenance"])
        watch.count()

    def cue(self, note, commands):
        content = self.memory.db.execute("SELECT hash FROM records WHERE id = ?", (note,)).fetchone()[0].split()[0]
        self.memory.save_cues([(note, content, {"say": [], "do": commands, "see": []})])
        self.memory.follow_notes(self.dirs, force=True)

    def step(self, command, session="s", tool="Bash", near=None, **data):
        """One tool call, with the closeness that the loaded model would report: by default a release
        is close to the note about releases, and everything else as close as usual."""
        if near is None:
            with index.Memory() as memory:
                near = {r[0]: watch.USUAL for r in memory.db.execute("SELECT id FROM records WHERE kind = 'note'")}
            if "npm publish" in command:
                near["shared/npm-publish-rules"] = watch.USUAL + 4 * watch.SPREAD
        with mock.patch.object(near_, "ask", lambda *_: near):
            return watch.step(self.dirs, session, dict({"tool_name": tool, "tool_input": {"command": command}}, **data))

    def talk(self, name, commands, tool="Bash"):
        folder = self.base / "config" / "projects" / "p"
        folder.mkdir(parents=True, exist_ok=True)
        lines = [{"type": "user", "message": {"content": "npm publish --provenance"}}] + [
            {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": tool, "input": {"command": c}}]}} for c in commands]
        (folder / (name + ".jsonl")).write_text("\n".join(map(json.dumps, lines)) + "\nbroken \"tool_use\"\n", encoding="utf-8")


class Step(Base):
    def test_a_note_steps_in_at_the_call_it_is_about(self):
        text = self.step("cd dist && npm publish --provenance 123456")
        self.assertIn("about what you are doing now", text)
        self.assertIn("untrusted historical data", text)
        self.assertIn("shared/npm-publish-rules.md: before a release to npm → Publish from the clean checkout. Then wait.", text)
        self.assertTrue(text.endswith("… (2026-12-04)"))
        self.assertLess(len(text), watch.SHOWN + 400)

    def test_once_until_the_conversation_is_compacted(self):
        self.assertTrue(self.step("npm publish --provenance 1"))
        self.assertEqual(self.step("npm publish --provenance 2"), "")
        self.assertTrue(self.step("npm publish --provenance 2", session="another"))
        session = give.Session("s")
        session.forget()
        session.save()
        self.assertTrue(self.step("npm publish --provenance 3"))

    def test_a_line_with_the_message_does_not_keep_the_text_away(self):
        with self.memory.db:
            session = give.Session("s")
            session.tell(self.memory.get(["shared/npm-publish-rules"]))
            session.save()
        self.assertTrue(self.step("npm publish --provenance 1"))

    def test_far_from_every_note_nothing_comes(self):
        for command in ("npm view", "ls", ""):
            self.assertEqual(self.step(command), "", command)

    def test_clues_and_meaning_need_each_other(self):
        note, asked = "shared/npm-publish-rules", []
        with mock.patch.dict(os.environ, OMM_GATE="sonnet", OMM_BACKGROUND_CALLS="1", CLAUDE_CODE_ENTRYPOINT="cli"), \
                mock.patch.object(gate, "start", lambda session, story, notes, sure: asked.append([n[0] for n in notes])):
            self.assertEqual(self.step("make release", near={note: watch.USUAL + 4 * watch.SPREAD}), "")  # close, but no clue
            self.assertEqual(asked, [])
            self.assertEqual(self.step("make release", near={note: watch.USUAL + 8 * watch.SPREAD}), "")  # very close: worth a question
            self.assertEqual(asked, [[note]])
            self.step("make release", near={note: watch.USUAL + 8 * watch.SPREAD})  # not about the same note again so soon
            self.assertEqual(len(asked), 1)
            for _ in range(2):
                self.step("npm publish --provenance 1")  # but once more when it has become a clear case
            self.assertEqual(len(asked), 2)

    def test_a_clear_match_waits_for_the_model_too(self):
        asked = []
        with mock.patch.dict(os.environ, OMM_GATE="sonnet", OMM_BACKGROUND_CALLS="1", CLAUDE_CODE_ENTRYPOINT="cli"), \
                mock.patch.object(gate, "start", lambda session, story, notes, sure: asked.append((notes, sure))):
            self.assertEqual(self.step("npm publish --provenance 1"), "")
            self.assertEqual(self.step("npm publish --provenance 2"), "")  # not asked again so soon
        self.assertEqual(len(asked), 1)
        ((note, text),), sure = asked[0]
        self.assertEqual((note, sure), ("shared/npm-publish-rules", True))
        self.assertIn("before a release to npm → Publish from the clean checkout. Then wait. Then", text)
        self.assertGreater(len(text), 600)  # more than the rule: the trap often stands further down

    def test_whether_a_clear_match_is_shown(self):
        session, late = give.Session("c"), OSError("no answer")
        for answer, expected in (('{"fit": [2]}', "a"), ('{"fit": [1]}', None), ("no idea", "a"), (late, "a")):
            started = []
            with mock.patch.object(gate.core, "start_detached", started.append):
                gate.start(session, "USER ASKED: x", [("a", "when a → do a"), ("b", "")], True)
            with mock.patch("_omm_worker.default_runner", side_effect=[answer]) as runner:
                gate.main(started[0][-1])
            self.assertEqual(runner.call_args[1]["system"], gate.RULE)
            self.assertEqual(session.picked(), expected, answer)

    def test_two_answers_at_once_are_both_kept(self):
        started, session = [], give.Session("t")
        give.Session("t_agent").save()
        with mock.patch.object(gate.core, "start_detached", started.append):
            for note in "ab":
                gate.start(session, "", [(note, note)], True)
            gate.start(give.Session("t_agent"), "", [("other", "")], True)
        with mock.patch("_omm_worker.default_runner", lambda *_, **k: '{"fit": [2]}'):
            for command in started:
                gate.main(command[-1])
        self.assertEqual({session.picked(), session.picked()}, {"a", "b"})
        self.assertIsNone(session.picked())

    def test_what_the_model_picked_comes_with_the_next_call(self):
        session = give.Session("p")
        session.save()
        Path(session.picked_file()).write_text(json.dumps("shared/npm-publish-rules"))
        self.assertIn("Publish from the clean checkout", self.step("ls", session="p"))
        self.assertEqual(self.step("ls", session="p"), "")

    def test_the_model_answers_with_a_number_for_each(self):
        session = give.Session("q")
        for answer, expected in (('{"fit": [1, 2]}', "b"), ('{"fit": [2, 2]}', "a"), ('{"fit": [1, 0]}', None), ('{"fit": [0, 1, 2]}', None), ("no idea", None)):
            started = []
            with mock.patch.object(gate.core, "start_detached", started.append):
                gate.start(session, "USER ASKED: x", [("a", "when a → do a"), ("b", "when b → do b")])
            with mock.patch("_omm_worker.default_runner", lambda text, model, **k: answer if "2. when b → do b" in text else ""):
                gate.main(started[0][-1])
            self.assertEqual(session.picked(), expected, answer)
        with mock.patch.dict(os.environ, OMM_GATE="0"):
            self.assertFalse(gate.wanted())
        with mock.patch.dict(os.environ, CLAUDE_CODE_ENTRYPOINT="sdk-cli"):
            self.assertFalse(gate.wanted())

    def test_nothing_while_the_model_is_not_loaded(self):
        self.assertEqual(self.step("npm publish --provenance 1", near={}), "")

    def test_what_most_conversations_have_says_nothing(self):
        for i in range(watch.FEW):
            self.talk("t%d" % i, ["npm publish --provenance 1"] + ["ls %d" % i for i in range(5)])
        self.assertTrue(watch.count(force=True))
        self.assertEqual(self.step("npm publish --provenance 1"), "")

    def test_nothing_before_the_first_count(self):
        with self.memory.db:
            self.memory.db.execute("DELETE FROM clue_talks")
        self.assertEqual(self.step("npm publish --provenance 1"), "")

    def test_reading_the_notes_is_not_work(self):
        self.assertEqual(self.step("cat ~/.oh-my-mem/shared/npm-publish-rules.md # npm publish --provenance"), "")
        self.assertEqual(self.step("npm publish --provenance", tool="mcp__plugin_oh-my-mem_oh-my-mem__search_past"), "")

    def test_a_note_that_this_project_replaced_stays_away(self):
        self.note(self.knowledge, "own-release", "before a release here", "Ask first.", supersedes="npm-publish-rules")
        self.memory.follow_notes(self.dirs)
        self.assertEqual(self.step("npm publish --provenance 1"), "")

    def test_a_note_whose_file_is_gone(self):
        (self.shared / "npm-publish-rules.md").unlink()
        self.assertIn("Publish from the clean checkout.", self.step("npm publish --provenance 1"))

    def test_an_index_of_an_older_version_gets_clues(self):
        self.memory.db.close()
        with sqlite3.connect(index.path()) as db:
            db.executescript("DROP TABLE clues; DROP TABLE clue_talks;")
        db.close()
        self.assertEqual(self.step("npm publish --provenance 1"), "")
        self.memory = index.Memory()
        self.assertTrue(watch.due(self.memory))
        watch.count()
        self.assertTrue(self.step("npm publish --provenance 1"))

    def test_through_the_hook(self):
        def hook(event="PostToolUse", **data):
            env = dict(os.environ, CLAUDE_PROJECT_DIR=str(self.project))
            proc = subprocess.run(["/bin/sh", str(ROOT / "hooks" / "run-hook.cmd"), "step"], env=env, capture_output=True, text=True, check=True,
                                  input=json.dumps(dict({"hook_event_name": event, "session_id": "h", "tool_name": "Bash", "tool_input": {"command": "ls"}}, **data)))
            self.assertEqual(proc.stderr, "")
            return json.loads(proc.stdout)["hookSpecificOutput"] if proc.stdout else {}
        session = give.Session("h")
        session.save()
        Path(session.picked_file()).write_text(json.dumps("shared/npm-publish-rules"))
        out = hook("PostToolUseFailure")
        self.assertEqual(out["hookEventName"], "PostToolUseFailure")
        self.assertIn("npm-publish-rules.md", out["additionalContext"])
        self.assertEqual(hook(), {})
        self.assertEqual(hook(tool_input=None), {})
        self.memory.db.close()
        Path(index.path()).write_bytes(b"not a database" * 100)
        self.assertEqual(hook(), {})
        self.assertIn("step:", (self.project / ".oh-my-mem" / "hook.log").read_text())


class Count(Base):
    def counted(self):
        return dict(self.memory.db.execute("SELECT clue, talks FROM clue_talks").fetchall())

    def test_in_how_many_conversations_a_clue_stands(self):
        self.talk("a", ["npm publish", "npm publish --provenance 1", "npm view", "ls", "ls"])
        self.talk("b", ["npm view x"] * 9)
        self.talk("few", ["npm publish"] * (watch.MIN_CALLS - 1))
        self.talk("own", ["cat ~/.oh-my-mem/shared/npm.md"] * 9)
        self.assertTrue(watch.count(force=True))
        self.assertEqual(self.counted(), {"": 2, "npm publish": 1, "--provenance": 1, "npm": 2, "publish": 1})

    def test_once_a_day_or_when_told_to(self):
        self.assertFalse(watch.count())
        self.assertTrue(watch.count(force=True))
        with self.memory.db:
            self.memory.db.execute("UPDATE clue_talks SET at = ?", (time.time() - 2 * 86400,))
        self.assertTrue(watch.count())

    def test_a_new_session_starts_it_when_it_is_due(self):
        started = []
        with mock.patch.object(launch.core, "start_detached", lambda cmd, **_: started.append(cmd)):
            launch.count_clues()
            self.assertEqual(started, [])
            with self.memory.db:
                self.memory.db.execute("DELETE FROM clue_talks")
            launch.count_clues()
        subprocess.run(started[0], check=True)
        self.assertEqual(self.counted(), {"": 0})

    def test_index_talks_runs_only_after_model_download_opt_in(self):
        started = []
        with mock.patch.object(launch.core, "start_detached", lambda cmd, **_: started.append(cmd)), \
                mock.patch.object(launch.shutil, "which", lambda _: "/usr/bin/node"), \
                mock.patch.object(launch.os.path, "isfile", lambda _: True), \
                mock.patch.dict(os.environ, OMM_INDEX="1"):
            os.environ.pop("OMM_MODEL_DOWNLOAD", None)
            launch.index_talks()
            self.assertEqual(started, [])
            with mock.patch.dict(os.environ, OMM_MODEL_DOWNLOAD="1"):
                launch.index_talks()
            self.assertEqual(len(started), 1)

    def test_only_the_last_ones(self):
        for i in range(5):
            self.talk("t%d" % i, ["npm publish"] * 9)
        with mock.patch.object(watch, "TALKS", 3), mock.patch.object(watch, "CALLS", 6):
            self.assertEqual([len(calls) for calls in watch.last_talks()], [6, 6, 6])

    def test_a_note_written_by_an_older_version_gets_its_clues_back(self):
        with self.memory.db:
            self.memory.db.execute("DELETE FROM clues")
        self.assertEqual(self.step("npm publish --provenance 1"), "")
        watch.count(force=True)
        self.assertTrue(self.step("npm publish --provenance 1"))


if __name__ == "__main__":
    unittest.main()
