"""What a session is given with a message (hooks/_omm_give.py), through the hooks as Claude Code runs them."""
import json
import os
import subprocess
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

import _home  # noqa: F401
import test_index
from test_index import ROOT

import _omm_core as core  # noqa: E402
import _omm_give as give  # noqa: E402
import _omm_index as index  # noqa: E402


class Messages(unittest.TestCase):
    def test_plain_ones(self):
        for text in ("", "응", "응 그렇게 해줘", "ok!", "go ahead", "/compact", "/oh-my-mem:mem-review now", "!ls", "ㅋㅋㅋ", "123", "続けてください", "谢谢！", "mach weiter", "obrigado!", "продолжай"):
            self.assertTrue(give.is_plain(text), text)
        for text in ("배포 어떻게 했었지", "run the tests", "서버 새 버전 올려줘", "デプロイして", "/srv/app/deploy.sh fails, why?", "<Button> does not render"):
            self.assertFalse(give.is_plain(text), text)

    def test_only_the_persons_words_count(self):
        wake = ('<wake reason="mention"><project id="c"><thread ts="t"><message from="human" trust="peer" id="1">older talk</message>'
                '<message trigger="true" from="human" trust="principal" id="2">deploy the site</message></thread></project></wake>')
        relay = ('Inside, <cited author="user"> entries are messages of members.\n\n<coordinator-relay><relay from="coordinator"><cited id="1" author="user">fix the login</cited>'
                 '<note>do other things</note></relay></coordinator-relay>')
        self.assertEqual(give.message_of(wake), "deploy the site")
        self.assertEqual(give.message_of(relay), "fix the login")
        self.assertEqual(give.message_of("[SYSTEM NOTIFICATION - NOT USER INPUT]\nA task deployed the site"), "")
        self.assertEqual(give.message_of("Permission granted for the folder"), "")
        self.assertEqual(give.message_of('Another Claude session sent a message:\n<cross-session-message from="x">\ndeploy the site\n</cross-session-message>\n\n'
                                         'This came from another Claude session'), "deploy the site")
        report = '<agent-message from="a1">\n[Subagent hand-back] The text below is the final report of a subagent.\n  deploy the site\n</agent-message>'
        restart = "The app was quit while you were working. Please continue from where you left off."
        for text in (report, "Another Claude session sent a message:\n" + report + "\n\nThat \"other Claude session\" is an agent", restart,
                     "[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]\n<system-reminder>\nIf a call failed\n</system-reminder>\n\n" + restart):
            self.assertEqual(give.message_of(text), "", text)
        self.assertTrue(give.message_of("What does this mean? " + report))
        self.assertTrue(give.message_of("Why does it say: " + restart))
        self.assertEqual(give.message_of("plain words <system-reminder>noise</system-reminder>"), "plain words")


class Given(test_index.Base):
    def setUp(self):
        super().setUp()
        here = index.project_key(str(self.project))
        for i in range(20):  # so that a word can be rare
            self.fact("Filler number %d about topic%d and matter%d" % (i, i, i), proj=here)
        self.fact("The staging deploy needs the VPN and takes 12 minutes", "2026-12-03", here, ["deploy staging"])
        self.note(self.knowledge, "staging-window", "before a staging deploy", "Deploy staging only before noon.\n\n**Why:** backups.",
                  updated="2026-12-04")

    def hook(self, name, **data):
        env = dict(os.environ, CLAUDE_PROJECT_DIR=str(self.project))
        proc = subprocess.run(["/bin/sh", str(ROOT / "hooks" / "run-hook.cmd"), name], env=env, capture_output=True, text=True,
                              input=json.dumps(dict({"session_id": "s"}, **data)), check=True)
        self.assertEqual(proc.stderr, "")
        return json.loads(proc.stdout) if proc.stdout else {}

    def ask(self, prompt):
        return self.hook("prompt", prompt=prompt).get("hookSpecificOutput", {}).get("additionalContext", "")

    def test_the_records_that_fit_come_once(self):
        text = self.ask("deploy to staging: is the VPN needed, only before noon")
        self.assertIn("- The staging deploy needs the VPN and takes 12 minutes (2026-12-03)", text)
        self.assertIn("- NOTE .oh-my-mem/knowledge/staging-window.md: before a staging deploy → Deploy staging only before noon. (2026-12-04)", text)
        self.assertNotIn("Filler", text)
        self.assertEqual(self.ask("deploy to staging: is the VPN needed, only before noon"), "")
        self.note(self.knowledge, "staging-window", "before a staging deploy", "Deploy staging only before ten.")
        self.assertIn("before ten", self.ask("deploy to staging: is the VPN needed, only before noon"))  # what changed comes again

    def test_a_message_that_comes_again_brings_nothing_else(self):
        """A timer's prompt would bring notes that fit it less and less."""
        text = "deploy to staging, run %d: is the VPN needed, only before noon"
        self.assertTrue(self.ask(text % 1))
        self.fact("The staging VPN needs a new deploy key before noon", "2026-12-05", index.project_key(str(self.project)), ["deploy staging VPN"])
        self.assertEqual(self.ask(text % 2), "")
        self.assertIn("deploy key", self.ask("deploy staging over the VPN before noon"))

    def test_after_a_compaction_they_can_come_again(self):
        self.assertTrue(self.ask("deploy to staging: is the VPN needed, only before noon"))
        self.hook("session-start", source="compact")
        self.assertTrue(self.ask("deploy to staging: is the VPN needed, only before noon"))

    def test_most_messages_get_nothing(self):
        for prompt in ("yes", "what is the weather like in Lisbon", "refactor this function please"):
            self.assertEqual(self.ask(prompt), "", prompt)

    def test_meaning_finds_what_the_words_do_not(self):
        note = "%s#staging-window" % os.path.realpath(self.project)
        message = "is it a good moment to roll out the preview machines"
        self.assertEqual(give.pick(self.memory, message, "", ()), [])
        near = {r["id"]: give.USUAL for r in self.memory.db.execute("SELECT id FROM records")}
        self.memory.follow_notes(self.dirs)
        self.assertEqual(give.pick(self.memory, message, "", (), dict(near, **{note: give.USUAL})), [])
        found = give.pick(self.memory, message, "", (), dict(near, **{note: give.USUAL + 6 * give.SPREAD}))
        self.assertEqual([r["id"] for r in found], [note])
        self.assertEqual(give.pick(self.memory, message, "", {note}, dict(near, **{note: give.USUAL + 6 * give.SPREAD})), [])

    def test_a_record_of_another_project_counts_less(self):
        self.memory.follow_notes(self.dirs)
        note = "%s#staging-window" % os.path.realpath(self.project)
        near = {note: give.USUAL + 6 * give.SPREAD}
        self.assertTrue(give.pick(self.memory, "is it a good moment to roll out", index.project_key(str(self.project)), (), near))
        self.assertEqual(give.pick(self.memory, "is it a good moment to roll out", "/another", (), near), [])

    def test_a_note_behind_facts_that_repeat_the_message_is_asked_about(self):
        self.memory.follow_notes(self.dirs)
        message, note = "is it a good moment to roll out", "%s#staging-window" % os.path.realpath(self.project)
        near = dict({"fact:%d" % n: give.USUAL + 14 * give.SPREAD for n in range(1, 8)}, **{note: give.USUAL + 6 * give.SPREAD})
        found, held = give.weigh(self.memory, message, "", (), near)
        self.assertEqual(([r["kind"] for r in found], held["id"]), (["fact"] * give.LINES, note))
        self.assertIsNone(give.weigh(self.memory, message, "", (), dict(near, **{note: give.USUAL + 2 * give.SPREAD}))[1])
        self.assertIsNone(give.weigh(self.memory, message, "", {note}, near)[1])
        self.assertIsNone(give.weigh(self.memory, message, "", (), {note: near[note]})[1])  # it comes by itself

        started = []
        with mock.patch.object(give, "meaning", lambda message: near), mock.patch.object(core, "start_detached", started.append):
            with mock.patch.dict(os.environ, OMM_GATE="0"):
                give.ask(self.dirs, "nobody", message)
            self.assertEqual(started, [])
            with mock.patch.dict(os.environ, OMM_GATE="sonnet", CLAUDE_CODE_ENTRYPOINT="cli"):
                text = give.ask(self.dirs, "somebody", message)
                give.ask(self.dirs, "somebody", message)
        self.assertEqual(len(started), 1)
        self.assertNotIn("- NOTE", text)
        with open(started[0][-1], encoding="utf-8") as f:
            question = json.load(f)
        self.assertEqual((question["story"].splitlines()[0], question["notes"][0][0], question["sure"]), ("USER ASKED: " + message, note, False))

    def test_at_most_three_and_only_close_ones(self):
        self.memory.follow_notes(self.dirs)
        near = {"fact:%d" % n: give.USUAL + (12 - n) * give.SPREAD for n in range(1, 12)}
        found = [r["id"] for r in give.pick(self.memory, "is it a good moment to roll out", "", (), near)]
        self.assertEqual(found, ["fact:%d" % n for n in range(1, 4)])
        self.assertTrue(all(r["score"] >= give.FLOOR for r in give.pick(self.memory, "is it a good moment", "", (), near)))

    def test_a_record_without_a_vector_is_found_by_its_words(self):
        message = "deploy to staging: is the VPN needed, only before noon"
        self.memory.follow_notes(self.dirs)
        words = [r["id"] for r in give.pick(self.memory, message, "", ())]
        self.assertIn("fact:21", words)
        near = {"fact:1": give.USUAL}  # the model is there, but has not seen the newest records yet
        self.assertIn("fact:21", [r["id"] for r in give.pick(self.memory, message, "", (), near)])

    def test_the_message_goes_to_the_model_that_is_installed(self):
        self.assertEqual(give.meaning("deploy"), {})  # no conversations yet, so nothing is started
        node = self.base / "node"
        with mock.patch.object(give.near_, "ready", lambda: True), mock.patch.object(give.shutil, "which", lambda _: str(node)), \
                mock.patch.object(give.near_, "ask", lambda *_: None):
            for script, expected in (("#!/bin/sh\ncat > '%s'; echo '{\"fact:1\": 0.8}'; kill -9 $$\n" % (self.base / "got"), {"fact:1": .8}),
                                     ("#!/bin/sh\necho broken\n", {}), ("#!/bin/sh\necho '[1]'\n", {})):
                node.write_text(script)
                node.chmod(0o755)
                self.assertEqual(give.meaning("deploy" * 500), expected)
            self.assertEqual(len((self.base / "got").read_text()), give.MEANT_BY)
            node.write_text("#!/bin/sh\nexec sleep 5\n")
            with mock.patch.object(give, "NEAR_SECONDS", .2):
                self.assertEqual(give.meaning("deploy"), {})  # a message does not wait for it
        with mock.patch.object(give.near_, "ready", lambda: True), mock.patch.object(give.near_, "ask", lambda kind, text: {"fact:2": .9} if kind == "message" else None):
            self.assertEqual(give.meaning("deploy"), {"fact:2": .9})  # the loaded one is quicker

    def test_no_model_is_asked(self):
        with mock.patch.object(give.core, "start_detached", side_effect=AssertionError("started something")):
            self.assertTrue(give.ask(self.dirs, "x", "deploy to staging: is the VPN needed, only before noon"))

    def test_a_broken_index_never_stops_a_message(self):
        self.memory.db.close()
        Path(index.path()).write_bytes(b"not a database" * 100)
        self.assertEqual(self.ask("deploy to staging: is the VPN needed, only before noon"), "")

    def test_it_is_quick(self):
        started = time.time()
        self.ask("deploy to staging: is the VPN needed, only before noon")
        self.assertLess(time.time() - started, 2)


if __name__ == "__main__":
    unittest.main()
