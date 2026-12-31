"""The short text for what Claude is doing now (hooks/_omm_doing.py)."""
import json
import unittest

import _home  # noqa: F401
import test_index  # noqa: F401

import _omm_doing as doing  # noqa: E402


class Doing(unittest.TestCase):
    def test_a_command_is_its_description_and_its_names(self):
        given = {"command": "cd ~/x && npm publish --access public <<EOF\nsecret stuff.py\nEOF\ncurl -s https://api.example.com/v1/a?b=c | jq . > out.json",
                 "description": "Release the package"}
        text = doing.query("Bash", given, "The report is done.\n\nNow the release. It goes to npm.", "")
        self.assertEqual(text.split(" | ")[:2], ["Now the release. It goes to npm.", "Release the package"])
        for word in ("npm publish --access", "api.example.com/v1/a", "out.json"):
            self.assertIn(word, text)
        for word in ("report", "secret", "~/x", "jq"):
            self.assertNotIn(word, text)

    def test_other_tools(self):
        self.assertEqual(doing.query("Edit", {"file_path": "/a/b/c.py", "new_string": "x" * 999}, ""), "Edit b/c.py")
        self.assertIn("claude ai Gmail search threads", doing.query("mcp__x_claude_ai_Gmail__search_threads", {"query": "invoice"}, "").replace("x ", ""))
        self.assertIn("error: no such file", doing.query("Bash", {"command": "cat x"}, "", "no such file"))
        self.assertEqual(doing.query("Bash", None, ""), "")

    def test_files_of_any_kind_of_work(self):
        for command, files in (("vim cmd/main.go src/lib.rs", ["main.go", "lib.rs"]), ("javac App.java && kotlinc A.kt", ["App.java", "A.kt"]),
                               ("cc -O2 main.c util.h -o app", ["main.c", "util.h"]), ("terraform fmt net.tf; php a.php", ["net.tf", "a.php"]),
                               ("node -e 'x.c.y(); x.h(1); a.b'", [])):
            self.assertEqual(doing.names(command)[2], files, command)

    def test_only_the_end_of_what_was_said(self):
        self.assertEqual(doing.last_sentences("A long report. " * 40 + "\n\nFirst. Then this. And that.\n```\ncode\n```"), "Then this. And that.")
        self.assertEqual(doing.last_sentences(None), "")

    def test_the_story_for_the_model_that_decides(self):
        use = lambda n, command: {"type": "assistant", "message": {"content": [{"type": "text", "text": "Step %d." % n}, {"type": "tool_use", "id": "t%d" % n, "name": "Bash",
                                                                                                                         "input": {"command": command, "description": "do %d" % n}}]}}
        failed = {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t8", "is_error": True, "content": "exit 1"}]}}
        entries = [{"type": "user", "message": {"content": "release it"}}] + [use(n, "run %d" % n) for n in range(9)] + [failed, use(9, "npm publish"), use(10, "later")]
        story = doing.story(entries, "t9")
        self.assertTrue(story.startswith("USER ASKED: release it"))
        self.assertIn(">>> Step 9. | do 9\n    Bash npm publish do 9", story)
        self.assertIn("- Step 8. | do 8 (failed: exit 1)", story)
        self.assertNotIn("do 2", story)  # only the last seven
        self.assertNotIn("later", story)
        self.assertEqual(doing.said_before(entries, "t9"), "Step 9.")
        self.assertEqual(doing.said_before(entries, "none"), "")
        json.dumps(story)


if __name__ == "__main__":
    unittest.main()
