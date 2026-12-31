"""The word index of facts and notes (hooks/_omm_index.py)."""
import json
import math
import os
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import _home  # noqa: F401
import sys

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "hooks"))
import _omm_core as core  # noqa: E402
import _omm_cues as cues  # noqa: E402
import _omm_index as index  # noqa: E402


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(os.path.realpath(tmp.name))
        self.project = self.base / "proj"
        self.project.mkdir()
        env = mock.patch.dict(os.environ, OMM_HOME=str(self.base / "home"))
        env.start()
        self.addCleanup(env.stop)
        self.dirs = core.Dirs(project=str(self.project))
        self.shared, self.knowledge = Path(self.dirs.shared), Path(self.dirs.knowledge)
        self.memory = index.Memory()
        self.addCleanup(self.memory.db.close)

    def note(self, folder, stem, description="", body="Body line.", **fields):
        folder.mkdir(parents=True, exist_ok=True)
        head = ["---", "name: " + stem] + (["description: " + description] if description else [])
        head += ["%s: %s" % f for f in fields.items()] + ["---", "", body]
        (folder / (stem + ".md")).write_text("\n".join(head), encoding="utf-8")

    def ids(self, text, here="", **kw):
        return [r["id"] for r in self.memory.rank(text, 10, here, **kw)]

    def fact(self, text, date="2026-12-01", proj="/p", when=()):
        return self.memory.add_facts([{"fact": text, "when": list(when), "date": date}], proj, "s")


class Words(unittest.TestCase):
    def test_the_cases_that_node_has_too(self):
        for text, expected in json.loads((ROOT / "tests" / "words.json").read_text(encoding="utf-8")):
            self.assertEqual(index.words(text), expected, text)


class Rank(Base):
    def test_the_score_is_the_documented_formula(self):
        self.fact("deploy gate needs approval")
        self.fact("invoice layout uses gate valve")
        first = self.memory.rank("deploy", 5, "/p")[0]
        n, df, f, length, mean = 2, 1, 3, 12, 13.5
        scale = math.log(1 + 388.5 / 1.5) / math.log(1 + 3.5 / 1.5)
        expected = scale * math.log(1 + (n - df + .5) / (df + .5)) * f * 2.2 / (f + 1.2 * (.25 + .75 * length / mean))
        self.assertAlmostEqual(first["score"], expected, 9)

    def test_other_projects_count_less(self):
        self.fact("deploy only through the release gate", proj="/other")
        self.fact("deploy with the script and wait", proj="/p")
        self.assertEqual(self.ids("deploy release gate", "/other")[0], "fact:1")
        weak = {r["id"]: r["score"] for r in self.memory.rank("deploy release gate", 5, "/p")}
        full = {r["id"]: r["score"] for r in self.memory.rank("deploy release gate", 5, "/other")}
        self.assertAlmostEqual(weak["fact:1"], .6 * full["fact:1"])

    def test_the_words_of_the_moment_find_a_fact(self):
        self.fact("Releases need a changelog entry", when=["서버 새 버전 배포해줘"])
        self.assertEqual(self.ids("서버 하나 더 배포하자"), ["fact:1"])

    def test_nothing_stored_nothing_found(self):
        self.assertEqual(self.ids("anything at all"), [])


class Facts(Base):
    def texts(self):
        return [r["desc"] for r in self.memory.db.execute("SELECT desc FROM records ORDER BY n")]

    def test_of_two_that_say_the_same_the_later_stays(self):
        self.fact("The API limit is 20 requests per second for this key", "2026-12-01")
        self.assertEqual(self.fact("The API limit is 20 requests per second for that key", "2026-12-05"), 1)
        self.assertEqual(self.fact("The API limit is 20 requests per second for that one key", "2026-11-05"), 0)
        self.assertEqual(self.texts(), ["The API limit is 20 requests per second for that key"])

    def test_alike_is_not_the_same(self):
        self.fact("The dev server runs on port 3000, started with npm run dev", proj="/a")
        self.fact("The dev server runs on port 3000, started with npm run dev", proj="/b")
        self.memory.add_facts([{"fact": "Batch %s was packed at 18:00 in the main hall" % n, "when": [], "date": "2026-12-01"}
                               for n in ("twelve", "thirteen", "14")], "/a", "s")
        self.fact("Batch 15 was packed at 18:00 in the main hall", proj="/a")
        self.assertEqual(len(self.texts()), 6)

    def test_a_slice_read_twice_stores_nothing_twice(self):
        self.assertEqual([self.fact("Backups run at noon"), self.fact("Backups run at noon")], [1, 0])

    def test_forget_takes_facts_only_and_leaves_no_words(self):
        self.fact("Backups run at noon")
        self.note(self.shared, "zsh", "zsh is the shell")
        self.memory.follow_notes(self.dirs)
        self.assertEqual(self.memory.forget(["fact:1", "shared/zsh"]), ["fact:1"])
        left = self.memory.db.execute("SELECT COUNT(*) FROM words WHERE n NOT IN (SELECT n FROM records)").fetchone()[0]
        self.assertEqual((left, self.ids("backups noon")), (0, []))


class Notes(Base):
    def test_rows_follow_the_files(self):
        self.note(self.shared, "zsh-traps", "zsh is the Mac shell", updated="2026-12-01")
        self.note(self.knowledge, "deploy-gate", "deploying", "Only `make release`.\n\n**Why:** it broke.")
        self.assertTrue(self.memory.follow_notes(self.dirs))
        self.assertFalse(self.memory.follow_notes(self.dirs))
        gate = self.memory.rank("deploying", 1)[0]
        self.assertEqual((gate["id"], gate["text"], gate["proj"]),
                         ("%s#deploy-gate" % self.project, "Only `make release`.", str(self.project)))
        self.note(self.knowledge, "deploy-gate", "shipping", "Only `make release`, from main.")
        (self.shared / "zsh-traps.md").unlink()
        self.memory.follow_notes(self.dirs)
        self.assertEqual((self.ids("deploying"), self.ids("shipping"), self.ids("shell")),
                         ([], [gate["id"]], []))

    def repo(self):
        git = lambda *a: subprocess.run(["git", "-C", str(self.project), "-c", "user.name=t", "-c", "user.email=t@example.com",
                                         *a], check=True, capture_output=True)
        git("init", "-q")
        git("commit", "-q", "--allow-empty", "-m", "x")
        git("worktree", "add", "-q", str(self.base / "tree"))
        return core.Dirs(project=str(self.base / "tree"))

    def test_a_worktree_leaves_the_notes_of_the_main_checkout(self):
        tree = self.repo()
        self.note(self.knowledge, "deploy-gate", "deploying")
        self.memory.follow_notes(self.dirs)
        self.memory.follow_notes(tree)
        self.assertEqual(len(self.ids("deploying")), 1)
        self.note(Path(tree.knowledge), "deploy-gate", "deploying")
        self.note(Path(tree.knowledge), "only-there", "releasing")
        self.memory.follow_notes(tree)
        self.assertEqual((len(self.ids("deploying")), len(self.ids("releasing"))), (1, 1))  # the same note once
        shutil.rmtree(self.base / "tree")
        self.memory.follow_notes(self.dirs)
        self.assertEqual((len(self.ids("deploying")), self.ids("releasing")), (1, []))

    def test_a_shared_note_replaced_in_one_project_holds_in_the_others(self):
        self.note(self.shared, "old-way", "deploying by hand")
        self.note(self.knowledge, "new-way", "shipping by script", supersedes="old-way")
        self.memory.follow_notes(self.dirs)
        self.assertEqual(self.ids("deploying", str(self.project)), [])
        self.assertEqual(self.ids("deploying", "/other"), ["shared/old-way"])

    def test_a_name_with_a_number_sign_goes_with_its_file(self):
        self.note(self.knowledge, "c#-traps", "disposing")
        self.memory.follow_notes(self.dirs)
        (self.knowledge / "c#-traps.md").unlink()
        self.memory.follow_notes(self.dirs)
        self.assertEqual(self.ids("disposing"), [])

    def test_another_projects_notes_stay(self):
        self.note(self.knowledge, "deploy-gate", "deploying")
        self.memory.follow_notes(self.dirs)
        other = self.base / "other"
        other.mkdir()
        self.memory.follow_notes(core.Dirs(project=str(other)))
        self.assertEqual(len(self.ids("deploying")), 1)

    def test_a_worktree_is_the_same_project(self):
        self.assertEqual(index.project_key(self.repo().project), str(self.project))

    def test_a_superseded_note_is_not_found(self):
        self.note(self.shared, "old-way", "deploying by hand")
        self.note(self.knowledge, "new-way", "deploying by script", supersedes="old-way")
        self.memory.follow_notes(self.dirs)
        self.assertEqual(self.ids("deploying", str(self.project)), ["%s#new-way" % self.project])

    def test_a_byte_order_mark_and_a_missing_description(self):
        self.shared.mkdir(parents=True)
        (self.shared / "windows.md").write_text("\ufeff---\nname: windows\n---\nCRLF breaks the shebang.", encoding="utf-8")
        self.memory.follow_notes(self.dirs)
        self.assertEqual(self.memory.rank("shebang", 1)[0]["desc"], "CRLF breaks the shebang.")


class Cues(Base):
    def test_a_note_is_found_by_the_words_people_use(self):
        self.note(self.shared, "retry-limit", "HTTP 429 from the vendor")
        asked = []

        def model(prompt, _):
            asked.append(prompt)
            return json.dumps([{"n": 0, "say": ["why is the download stuck again"], "do": ["curl"], "see": []}])

        self.assertEqual(cues.write(self.project, model), 1)
        self.assertEqual(self.ids("download stuck"), ["shared/retry-limit"])
        self.assertEqual((cues.write(self.project, model), len(asked)), (0, 1))
        self.note(self.shared, "retry-limit", "HTTP 429 from the vendor", "Wait a minute.")
        self.memory.follow_notes(self.dirs)
        self.assertEqual(self.ids("download stuck"), ["shared/retry-limit"])  # the old ones until there are new ones
        self.assertEqual(cues.write(self.project, model), 1)

    def test_the_model_sees_how_the_user_writes(self):
        self.note(self.shared, "retry-limit", "HTTP 429 from the vendor")
        asked = []
        cues.write(self.project, lambda p, m: asked.append(p) or "[]")
        self.assertTrue(asked[0].startswith("### 0 retry-limit"))  # nothing is known yet
        self.fact("The server is in Oslo", when=["Wo steht der Server?", "Server umziehen"])
        self.fact("No message is known for this one")
        self.note(self.shared, "other-limit", "HTTP 503 from the vendor")
        cues.write(self.project, lambda p, m: asked.append(p) or "[]")
        self.assertTrue(asked[1].startswith("THE USER WRITES LIKE THIS: Wo steht der Server?\n\n### 0 other-limit"), asked[1])

    def test_no_answer_is_tried_again_later_and_later(self):
        self.note(self.shared, "retry-limit", "HTTP 429 from the vendor")
        calls = []
        for hours, due in ((0, 1), (.1, 1), (.2, 2), (.5, 2), (1, 3)):
            with mock.patch.object(index.time, "time", lambda now=time.time() + hours * 3600: now):
                cues.write(self.project, lambda p, m: calls.append(p) or "sorry")
                self.assertFalse(cues.missing(self.project))
            self.assertEqual(len(calls), due, hours)

    def test_a_cue_of_the_wrong_kind_is_left_out(self):
        self.note(self.shared, "retry-limit", "HTTP 429 from the vendor")
        cues.write(self.project, lambda p, m: '[{"n": 0, "say": ["stuck again"], "do": 3}]')
        self.assertEqual(self.ids("stuck"), ["shared/retry-limit"])


class Damage(Base):
    def test_a_damaged_file_is_put_aside_and_the_backup_takes_over(self):
        self.fact("Backups run at noon")
        index.back_up()
        self.fact("Later than the backup")
        self.memory.db.close()
        for ending in ("-wal", "-shm"):
            Path(index.path() + ending).unlink(missing_ok=True)
        Path(index.path()).write_bytes(b"not a database" * 100)
        index.back_up()
        with index.Memory() as memory:
            self.assertEqual([r["desc"] for r in memory.db.execute("SELECT desc FROM records")], ["Backups run at noon"])
        self.assertEqual(len(list(Path(core.home()).glob("memory.db.damaged-*"))), 1)

    def test_only_this_user_can_read_it(self):
        self.assertEqual(os.stat(core.home()).st_mode & 0o77, 0)


if __name__ == "__main__":
    unittest.main()
