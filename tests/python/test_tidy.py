"""Notes that say the same: one stands for both (_omm_tidy)."""
import json
import unittest
from unittest import mock

import _home  # noqa: F401
import test_index

import _omm_core as core  # noqa: E402
import _omm_records as records  # noqa: E402
import _omm_tidy as tidy  # noqa: E402


class Tidy(test_index.Base):
    def setUp(self):
        super().setUp()
        self.note(self.shared, "retry-limit", "HTTP 429 from the vendor", "Wait 60 seconds after a 429.\n\nUse `curl --retry 3`.")
        self.note(self.shared, "vendor-429", "the vendor answers 429", "Wait 60 seconds.\n\n- The limit is 20 calls: see https://example.com/limits")
        self.memory.follow_notes(self.dirs)
        self.asked, self.checked = [], []

    def run_(self, *answers, close=.95, check=None, **options):
        def near(text):
            return {r[0]: close for r in self.memory.db.execute("SELECT id FROM records")}

        def model(text):
            self.asked.append(text)
            return json.dumps([dict(a, n=n) for n, a in enumerate(answers, 1)])

        def checker(text):
            self.checked.append(text)
            return json.dumps([dict(check or {"same": True, "missing": [], "wrong": []}, n=1)])
        return tidy.run(self.project, model, near, **dict({"force": True, "checker": checker}, **options))

    def ids(self):
        with test_index.index.Memory() as memory:
            return {r[0] for r in memory.db.execute("SELECT id FROM records")}

    def text(self, name):
        return (self.shared / (name + ".md")).read_text(encoding="utf-8")

    SAME = {"is": "same", "keep": "A", "add": "- The limit is 20 calls: see https://example.com/limits"}

    def test_one_stands_for_both_and_can_be_taken_back(self):
        before = self.text("vendor-429")
        self.memory.save_cues([(r[0], r[1].split()[0], {"say": [], "steps": ["ask " + r[0]], "do": [], "see": []})
                               for r in self.memory.db.execute("SELECT id, hash FROM records").fetchall()])
        self.assertEqual([o[0] for o in self.run_(self.SAME)], ["merged"])
        self.assertIn("20 calls", self.text("retry-limit"))
        self.assertIn("curl --retry 3", self.text("retry-limit"))
        self.assertEqual(self.text("vendor-429"), before)
        self.assertEqual(self.ids(), {"shared/retry-limit"})
        row = self.memory.get(["shared/retry-limit"])[0]
        self.assertEqual(self.memory._cues(row["id"], row["hash"].split()[0])["steps"], ["ask shared/retry-limit", "ask shared/vendor-429"])
        self.assertEqual([r["id"] for r in self.memory.rank("vendor answers", 1)], ["shared/retry-limit"])
        self.assertTrue(tidy.undo(self.dirs, "vendor-429"))
        self.assertEqual(self.ids(), {"shared/retry-limit", "shared/vendor-429"})
        self.assertEqual(self.run_(self.SAME), [])  # and not merged again
        self.assertEqual(tidy.undo(self.dirs, "vendor-429"), "")

    def test_nothing_is_lost(self):
        for add, why in (("", "20"), ("The limit is 20 calls.", "does not stand"), ("- The limit is 20 calls: see https://example.com/limits" + "\nx" * 600, "no copy")):
            (what, _, _, detail), = self.run_(dict(self.SAME, add=add))
            self.assertEqual(what, "refused")
            self.assertIn(why, detail)
            self.assertEqual(len(self.ids()), 2)
            self.memory.db.execute("DELETE FROM tidied")
            self.memory.db.commit()

    def test_a_prohibition_and_words_of_the_user_have_to_stay(self):
        self.assertEqual(tidy.lost("Never call it twice.\n\nKept short (user, 2026-01-02: \"shorter please\")", "Call it once. 2026-01-02"),
                         sorted(["Never call it twice.", "Kept short (user, 2026-01-02: \"shorter please\")", '"shorter please"']))
        self.assertEqual(tidy.lost("Part 12 of `a b`", "Part 112 of a  b"), ["12"])

    def test_what_is_apart_is_asked_once(self):
        self.assertEqual(self.run_({"is": "apart"}), [])
        self.assertEqual(self.run_({"is": "apart"}), [])
        self.assertEqual(len(self.asked), 1)
        self.note(self.shared, "vendor-429", "the vendor answers 429", "Wait 90 seconds.")
        self.run_({"is": "apart"})
        self.assertEqual(len(self.asked), 2)

    def test_without_an_answer_the_pair_waits(self):
        self.assertEqual(self.run_(), [])
        self.run_({"is": "apart"})
        self.assertEqual(len(self.asked), 2)

    def test_a_contradiction_is_told_and_changes_nothing(self):
        before = self.text("vendor-429"), self.text("retry-limit")
        answer = {"is": "conflict", "outdated": "B", "old": "Wait 60 seconds.", "new": "Wait 90 seconds.", "why": "60 or 90"}
        self.assertEqual([o[0] for o in self.run_(answer)], ["conflict"])
        self.assertEqual((self.text("vendor-429"), self.text("retry-limit")), before)
        (told,) = records.load_decisions(self.dirs.project)
        self.assertEqual((told["record"], told["why"]), ("shared/vendor-429", "60 or 90"))

    def test_only_those_that_are_closest_to_each_other(self):
        self.note(self.shared, "third", "something else", "Other.")
        self.memory.follow_notes(self.dirs)
        notes = tidy._notes(self.memory, self.dirs)
        text = {"%s: %s" % (n["desc"], n["text"]): n["title"] for n in notes}
        table = {"retry-limit": {"vendor-429": .7, "third": .6}, "vendor-429": {"retry-limit": .7, "third": .5}, "third": {"retry-limit": .6, "vendor-429": .5}}
        near = lambda words: {"shared/" + k: v for k, v in table[text[words]].items()}
        names = lambda new: [tuple(n["title"] for n in pair) for pair in tidy.pairs(notes, new, near)]
        self.assertEqual(names(notes), [("retry-limit", "vendor-429")])
        self.assertEqual(names([n for n in notes if n["title"] == "third"]), [])
        self.assertIsNone(tidy.pairs(notes, notes, lambda words: None))

    def test_only_when_enough_is_new(self):
        self.run_({"is": "apart"}, force=False)
        self.assertEqual(self.asked, [])
        with mock.patch.object(tidy, "NEW", 2):
            self.run_({"is": "apart"}, force=False)
        self.assertEqual(len(self.asked), 1)

    def test_nothing_is_merged_that_the_second_look_objects_to(self):
        for check, why in (({"same": False}, "not the same lesson"), ({"same": True, "missing": ["when the vendor answers"]}, "when the vendor answers"),
                           ({"same": True, "wrong": ["60 and 90"]}, "60 and 90"), ({"missing": []}, "not checked")):
            (what, _, _, detail), = self.run_(self.SAME, check=check)
            self.assertEqual(what, "refused")
            self.assertIn(why, detail)
            self.assertEqual(len(self.ids()), 2)
            self.memory.db.execute("DELETE FROM tidied")
            self.memory.db.commit()
        self.assertIn("could not be carried out: missing or wrong: when the vendor answers", "".join(self.asked))
        self.assertIn("20 calls", self.checked[0].split("STAYS")[1])

    def test_the_description_says_when_both_matter(self):
        self.note(self.shared, "retry-limit", "HTTP 429 from the vendor", "Wait 60 seconds after a 429.", updated="2026-11-02")
        self.note(self.shared, "vendor-429", "the vendor answers 429", "Wait 60 seconds.\n\n- The limit is 20 calls: see https://example.com/limits", updated="2026-12-15")
        self.memory.follow_notes(self.dirs)
        self.run_(dict(self.SAME, when="HTTP 429 from the vendor, or its limit"))
        self.assertIn("updated: 2026-12-15", self.text("retry-limit"))
        self.assertIn("description: HTTP 429 from the vendor, or its limit", self.text("retry-limit"))
        self.assertIn("supersedes: vendor-429", self.text("retry-limit"))

    def test_a_dry_run_changes_nothing(self):
        before = {n: self.text(n) for n in ("retry-limit", "vendor-429")}
        self.assertEqual([o[0] for o in self.run_(self.SAME, dry_run=True)], ["merged"])
        self.assertEqual({n: self.text(n) for n in before}, before)
        self.assertEqual(len(core.note_files(self.dirs.shared)), 2)

    def test_of_a_shared_note_and_one_of_a_project_the_project_keeps_its_own(self):
        self.note(self.knowledge, "our-429", "429 here", "Wait 60 seconds after a 429. Use `curl --retry 3`. Ask team 7.")
        (self.shared / "vendor-429.md").unlink()
        self.memory.follow_notes(self.dirs)
        pair = sorted(tidy._notes(self.memory, self.dirs), key=lambda n: n["id"])
        own, shared = pair if not pair[0]["shared"] else pair[::-1]
        self.assertRaises(ValueError, tidy.plan, shared, own, "")
        keep = "AB"[pair.index(own)]
        self.assertEqual([o[0] for o in self.run_({"is": "same", "keep": keep, "add": "", "when": "429 here: HTTP 429 from the vendor"})], ["merged"])
        hidden = {r[0] for r in self.memory.db.execute("SELECT id FROM hides")}
        self.assertEqual((hidden, len(self.ids())), ({"shared/retry-limit"}, 2))  # hidden here only


if __name__ == "__main__":
    unittest.main()
