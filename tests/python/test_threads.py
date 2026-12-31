"""Tests for the threads of Claude projects: each gets a folder of its own from the Claude app, so
what is learned there says which project it is about. Deterministic, without a model.

python3 -m unittest discover -s tests/python
"""
import _home  # noqa: F401
import json
import os
import subprocess
import unittest
from unittest import mock

import test_index  # also puts hooks/ on sys.path
from test_project_messages import RELAYED, wake

import _omm_core as core
import _omm_index as index
import _omm_worker as worker

ONE, TWO = "chan_01AAAAAAAAAAAAAAAAAAAAAA", "chan_01BBBBBBBBBBBBBBBBBBBBBB"
MESSAGE = "cmsg_%s%s" % (ONE[5:], "x" * 24)


class Thread(test_index.Base):
    def setUp(self):
        super().setUp()
        patch = mock.patch.dict(os.environ, {"CLAUDE_CONFIG_DIR": str(self.base / "config")})
        patch.start()
        self.addCleanup(patch.stop)
        self.thread = self.folder("one")

    def folder(self, name):
        path = self.base / "Claude" / "scratch-workspaces" / "a" / name
        path.mkdir(parents=True)
        return path

    def talk(self, sid, *texts, **marks):
        path = self.base / "config" / "projects" / "-x" / (sid + ".jsonl")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("".join(json.dumps(dict({"type": "user", "message": {"role": "user", "content": t}}, **marks)) + "\n"
                                for t in texts), encoding="utf-8")
        return str(path)

    def test_the_project_is_named_by_the_tag_or_by_a_message(self):
        self.assertEqual(core.claude_project_in('<wake>\n<project id="%s" type="project">' % ONE), ONE)
        self.assertEqual(core.claude_project_in('<relay from="coordinator"><cited id="%s" author="user">' % MESSAGE), ONE)
        for text in ("", None, "no project here", '<project id="chan_1">', "cmsg_short", '<project id="../../x">'):
            self.assertEqual(core.claude_project_in(text), "", text)

    def test_it_is_kept_in_the_folder_of_the_thread(self):
        self.assertEqual(index.project_key(str(self.thread)), "")
        self.assertEqual(core.claude_project(str(self.thread), '<project id="%s">' % ONE), ONE)
        self.assertEqual(core.claude_project(str(self.thread), '<project id="%s">' % TWO), ONE)  # the first one stays
        self.assertEqual(index.project_key(str(self.thread)), "claude:" + ONE)
        self.assertEqual(core.claude_project(str(self.project), '<project id="%s">' % ONE), "")  # a real folder is its own project
        self.assertFalse((self.project / ".oh-my-mem" / "claude_project").exists())
        (self.thread / ".oh-my-mem" / "claude_project").write_text("nonsense\n", encoding="utf-8")
        self.assertEqual(index.project_key(str(self.thread)), "")

    def test_only_what_the_project_put_in_counts(self):
        said = '<relay from="coordinator"><cited id="%s" author="user">x</cited></relay>' % MESSAGE
        self.assertEqual(worker.claude_project_of(self.talk("a", "hello", said, **RELAYED)), ONE)
        self.assertEqual(worker.claude_project_of(self.talk("b", said)), "")  # typed or pasted
        self.assertEqual(worker.claude_project_of(str(self.base / "gone.jsonl")), "")

    def test_a_message_gets_the_records_of_its_own_project_first(self):
        for i in range(20):
            self.fact("Filler number %d about topic%d" % (i, i))
        self.fact("The launch date of the shop is 3 May", "2026-12-01", "claude:" + ONE)
        self.fact("The launch date of the album is 9 June", "2026-12-02", "claude:" + TWO)
        prompt = wake("when is the launch date again?").replace("chan_1", ONE)
        env = dict(os.environ, CLAUDE_PROJECT_DIR=str(self.thread))
        with mock.patch.object(worker, "_account", return_value="user_x"):
            prompt = prompt.replace('author-id=""', 'author-id="user_x"')
        proc = subprocess.run(["/bin/sh", str(test_index.ROOT / "hooks" / "run-hook.cmd"), "prompt"], env=env, capture_output=True,
                              text=True, input=json.dumps({"session_id": "s", "prompt": prompt}), check=True)
        self.assertEqual(index.project_key(str(self.thread)), "claude:" + ONE)
        self.assertEqual(proc.stderr, "")
        ranked = self.memory.rank("when is the launch date again?", 5, index.project_key(str(self.thread)))
        self.assertIn("shop", ranked[0]["desc"])
        self.assertLess(ranked[1]["score"], .7 * ranked[0]["score"])

    def test_facts_without_a_project_are_looked_at_once_and_a_copy_is_kept(self):
        said = '<relay from="coordinator"><cited id="%s" author="user">x</cited></relay>' % MESSAGE
        self.talk("s-one", said, **RELAYED)
        self.talk("s-typed", "no project")
        for sid, text in (("s-one", "The shop opens in May"), ("s-typed", "The invoice needs a stamp"), ("s-gone", "The printer is on floor 2")):
            self.memory.add_facts([{"fact": text, "date": "2026-12-01"}], "", sid)
        self.memory.add_facts([{"fact": "The gate needs approval", "date": "2026-12-01"}], "/repo", "s-one")
        self.assertEqual(worker.mark_old_facts(), 1)
        rows = dict(self.memory.db.execute("SELECT desc, proj FROM records").fetchall())
        self.assertEqual(rows, {"The shop opens in May": "claude:" + ONE, "The invoice needs a stamp": "", "The printer is on floor 2": "",
                                "The gate needs approval": "/repo"})
        self.assertTrue(os.path.exists(index.path() + ".before-0.1.2"))
        with mock.patch.object(worker, "claude_project_of", side_effect=AssertionError):
            self.assertEqual(worker.mark_old_facts(), 0)  # none is looked at twice
        self.memory.add_facts([{"fact": "The shop has two doors", "date": "2026-12-02"}], "", "s-one")
        self.assertEqual(worker.mark_old_facts(), 1)  # by a session that was still open on an older version

    def test_a_shared_note_can_be_about_one_project(self):
        self.note(self.shared, "shop-colors", "colors of the shop", "Green.")
        self.memory.follow_notes(self.dirs)
        path = self.shared / "shop-colors.md"
        path.write_text(path.read_text(encoding="utf-8").replace("---\n", "---\nclaude_project: %s\n" % ONE, 1), encoding="utf-8")
        self.memory.follow_notes(self.dirs)
        row = self.memory.get(["shared/shop-colors"])[0]
        self.assertEqual((row["proj"], row["desc"]), ("claude:" + ONE, "colors of the shop"))


if __name__ == "__main__":
    unittest.main()
