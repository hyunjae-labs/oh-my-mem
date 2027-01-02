"""Run the hooks the way Claude Code does (through run-hook.cmd), and the
scripts/omm.py command line, in temp folders.

python3 -m unittest discover -s tests/python
"""
import _home
import itertools
import json
import os
import random
import re
import shutil
import sqlite3
import subprocess
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent.parent
HOOKS = ROOT / "hooks"
sys.path.insert(0, str(HOOKS))
import _omm_catalog as catalog  # noqa: E402
import _omm_core as core  # noqa: E402


def run(hook, project, shared, stdin="{}", budget=None, opt_in=True, env_extra=None):
    env = dict(os.environ, CLAUDE_PROJECT_DIR=str(project), OMM_SHARED_DIR=str(shared),
               OMM_AUTO_NOTES="0")  # the in-session prompt; test_worker.py covers the default
    if opt_in:
        env.update(OMM_MODEL_DOWNLOAD="1", OMM_BACKGROUND_CALLS="1")
    else:
        for k in ("OMM_MODEL_DOWNLOAD", "OMM_BACKGROUND_CALLS",
                  "CLAUDE_PLUGIN_OPTION_MODEL_DOWNLOAD", "CLAUDE_PLUGIN_OPTION_BACKGROUND_CALLS"):
            env.pop(k, None)
    env.pop("CLAUDE_CODE_ENTRYPOINT", None)  # whoever runs the tests
    if budget is not None:
        env["OMM_CATALOG_BUDGET"] = str(budget)
    env.update(env_extra or {})
    # The wrapper has no shebang (it is also a .cmd file); Claude Code's shell runs it as
    # a shell script, so run it with sh the same way.
    proc = subprocess.run(["/bin/sh", str(HOOKS / "run-hook.cmd"), hook], input=stdin, env=env,
                          capture_output=True, text=True, check=True)
    return json.loads(proc.stdout) if proc.stdout.strip() else None


def units(text):
    """Characters as Claude Code counts them, like JavaScript."""
    return len(text.encode("utf-16-le")) // 2


def note(folder, stem, description="", updated="2026-10-29", extra=(), body="Body line."):
    folder.mkdir(parents=True, exist_ok=True)
    head = ["---", f"name: {stem}"]
    head += [f"description: {description}"] if description else []
    head += [f"updated: {updated}", *extra, "---", "", body]
    (folder / f"{stem}.md").write_text("\n".join(head), encoding="utf-8")


def zsh_note(folder):
    """The note as 0.4 wrote it on 2026-11-01: its front matter still has `triggers:`,
    `enforce:` and `fix:`, which 0.5 ignores."""
    note(folder, "zsh-is-the-mac-shell",
         "The Bash tool on a Mac runs zsh: `echo =====` fails with \"= not found\".",
         updated="2026-11-01",
         extra=["triggers:", "  Bash: 'echo\\s+='   # a word that starts with = after echo",
                "  Write|Edit:", "    - '(^|/)\\.env$'",
                "enforce: block", "fix: \"Quote it: echo '====='\""])


def iso(seconds):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(seconds))


def write_log(path, events):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(e) + "\n" for e in events), encoding="utf-8")


class Folders(unittest.TestCase):
    def setUp(self):
        self.tmp = _home.TempDir()
        base = Path(self.tmp.name)
        self.project, self.shared = base / "proj", base / "shared"
        self.knowledge = self.project / ".oh-my-mem" / "knowledge"
        self.project.mkdir()

    def tearDown(self):
        self.tmp.cleanup()

    def context(self, hook="session-start", **kw):
        out = run(hook, self.project, self.shared, **kw)
        return out["hookSpecificOutput"]["additionalContext"] if out else ""

class SupersedeHelper(unittest.TestCase):
    def note(self, stem, meta=None, name=None):
        return {"stem": stem, "name": name or stem, "meta": meta or {}}

    def test_targets_parse_single_list_and_brackets(self):
        self.assertEqual(core.supersedes_targets({"supersedes": "old"}), ["old"])
        self.assertEqual(core.supersedes_targets({"supersedes": "old, older"}), ["old", "older"])
        self.assertEqual(core.supersedes_targets({"supersedes": "[old, `older`]"}), ["old", "older"])
        self.assertEqual(core.supersedes_targets({"supersedes": "[\"old\", 'older']"}), ["old", "older"])
        self.assertEqual(core.supersedes_targets({}), [])
        self.assertEqual(core.supersedes_targets({"supersedes": " , "}), [])

    def test_chain_hides_targets_and_keeps_the_latest(self):
        notes = [self.note("v1"), self.note("v2", {"supersedes": "v1"}),
                 self.note("v3", {"supersedes": "v2"})]
        self.assertEqual(core.superseded(notes), {0, 1})

    def test_cycle_self_reference_and_unknown_target_hide_nothing(self):
        cycle = [self.note("a", {"supersedes": "b"}), self.note("b", {"supersedes": "a"})]
        self.assertEqual(core.superseded(cycle), set())
        self.assertEqual(core.superseded([self.note("a", {"supersedes": "a"})]), set())
        self.assertEqual(core.superseded([self.note("a", {"supersedes": "missing"})]), set())

    def test_target_may_be_a_note_name(self):
        notes = [self.note("old-file", name="old-decision"),
                 self.note("new", {"supersedes": "old-decision"})]
        self.assertEqual(core.superseded(notes), {0})

    def test_ambiguous_slug_hides_nothing(self):
        notes = [self.note("same"), self.note("same", name="other"),
                 self.note("new", {"supersedes": "same"})]
        self.assertEqual(core.superseded(notes), set())


class Clip(unittest.TestCase):
    def test_a_long_line_is_cut_inside_and_not_left_out(self):
        text = "# Map\n" + "key fact " * 200
        cut = catalog.clip(text, 500)
        self.assertGreater(units(cut), 450)
        self.assertLessEqual(units(cut), 500)
        self.assertEqual(catalog.clip("one\ntwo\nthree\n" + "x" * 9, 16), "one\ntwo\nthree\n…")  # else at a line end
        self.assertEqual(catalog.clip("a\n" + "😀" * 20, 12), "a\n" + "😀" * 4 + "\n…")  # no half of a pair


class SessionStart(Folders):
    MAP = ("---\nname: map\nupdated: 2026-11-01\n---\n\n## Key facts\n- Ships only with `make release`\n\n"
           "## Situation \u2192 search words \u2192 record\n- choosing a library \u2192 `library|framework` \u2192 docs/decisions/\n")

    def test_a_session_starts_with_a_few_lines_however_much_is_stored(self):
        for i in range(50):
            note(self.shared, f"note-{i}", "z" * 120)
        text = self.context()
        self.assertIn("search_past", text)
        self.assertNotIn("note-1", text)
        self.assertLess(units(text), 700)

    def test_the_project_map_stands_there(self):
        self.knowledge.mkdir(parents=True)
        (self.knowledge / "MAP.md").write_text(self.MAP, encoding="utf-8")
        text = self.context()
        self.assertIn("## oh-my-mem project map (`.oh-my-mem/knowledge/MAP.md`)\n## Key facts", text)
        self.assertIn("- choosing a library \u2192 `library|framework` \u2192 docs/decisions/", text)
        self.assertNotIn("name: map", text)

    def test_a_long_map_is_cut(self):
        self.knowledge.mkdir(parents=True)
        lines = "\n".join(f"- situation {i} \u2192 `word{i}` \u2192 note-{i}" for i in range(300))
        (self.knowledge / "MAP.md").write_text(f"---\nname: map\n---\n{lines}\n", encoding="utf-8")
        text = self.context()
        self.assertIn("\u2026 (cut; read `.oh-my-mem/knowledge/MAP.md` for the rest)", text)
        self.assertNotIn("situation 299", text)

    def test_git_sees_the_notes_and_nothing_else(self):
        subprocess.run(["git", "init", "-q", str(self.project)], check=True)
        self.context()
        note(self.knowledge, "deploy-gate", "deploy only through the gate")
        (self.project / ".oh-my-mem" / "pending").mkdir(exist_ok=True)
        (self.project / ".oh-my-mem" / "pending" / "a.json").write_text("{}")
        shown = subprocess.run(["git", "-C", str(self.project), "status", "--porcelain", "-uall"],
                               capture_output=True, text=True, check=True).stdout.split("\n")
        self.assertEqual([line for line in shown if line], ["?? .oh-my-mem/knowledge/deploy-gate.md"])

    def test_first_session_asks_for_opt_in_once_and_respects_setup(self):
        isolated_home = Path(self.tmp.name) / "fresh-home"
        env_extra = {"OMM_HOME": str(isolated_home)}
        first = self.context(opt_in=False, env_extra=env_extra)
        self.assertIn("background features are off until the user explicitly opts in", first)
        self.assertIn("setup --enable", first)
        # Declining records false for both and stops asking on the next session
        subprocess.run([sys.executable, str(ROOT / "scripts" / "omm.py"), "--project", str(self.project),
                        "setup", "--decline"],
                       env=dict(os.environ, OMM_HOME=str(isolated_home), OMM_SHARED_DIR=str(self.shared)),
                       check=True, capture_output=True, text=True)
        cfg = json.loads((isolated_home / "config.json").read_text(encoding="utf-8"))
        self.assertEqual((cfg["model_download"], cfg["background_calls"]), (False, False))
        second = self.context(opt_in=False, env_extra=env_extra)
        self.assertNotIn("background features are off until the user explicitly opts in", second)
        # Enabling records true for both
        subprocess.run([sys.executable, str(ROOT / "scripts" / "omm.py"), "--project", str(self.project),
                        "setup", "--enable"],
                       env=dict(os.environ, OMM_HOME=str(isolated_home), OMM_SHARED_DIR=str(self.shared), OMM_INDEX="0"),
                       check=True, capture_output=True, text=True)
        cfg = json.loads((isolated_home / "config.json").read_text(encoding="utf-8"))
        self.assertEqual((cfg["model_download"], cfg["background_calls"]), (True, True))


class FromScribe(Folders):
    """What the scribe plugin kept is copied once, and scribe's own files stay as they are."""

    def test_notes_are_copied_once_and_the_originals_stay(self):
        old_shared, old_project = Path(self.tmp.name) / "scribe-shared", self.project / ".scribe" / "knowledge"
        note(old_shared, "zsh-traps", "zsh is the Mac shell")
        note(old_project, "deploy-gate", "deploy only through the gate")
        (self.project / ".scribe" / "cursors").mkdir()
        (self.project / ".scribe" / "cursors" / "s.json").write_text('{"offset": 5}')
        note(self.shared, "own", "already here")
        before = {f: f.read_bytes() for f in [*old_shared.iterdir(), *self.project.glob(".scribe/**/*.*")]}
        with mock.patch.dict(os.environ, OMM_HOME=str(Path(self.tmp.name) / "home"), SCRIBE_SHARED_DIR=str(old_shared)):
            self.context()
            self.assertEqual(sorted(f.name for f in self.shared.iterdir()), ["own.md", "zsh-traps.md"])
            self.assertEqual([f.name for f in self.knowledge.iterdir()], ["deploy-gate.md"])
            self.assertTrue((self.project / ".oh-my-mem" / "cursors" / "s.json").exists())
            (self.shared / "zsh-traps.md").unlink()  # the user deleted it: it does not come back
            self.context()
            self.assertFalse((self.shared / "zsh-traps.md").exists())
        self.assertEqual({f: f.read_bytes() for f in before}, before)


class HookWiring(unittest.TestCase):
    def test_every_hook_in_hooks_json_leads_to_a_file(self):
        hooks = json.loads((HOOKS / "hooks.json").read_text(encoding="utf-8"))["hooks"]
        names = sorted({h["command"].split()[-1] for entries in hooks.values() for entry in entries for h in entry["hooks"]})
        windows, unix = (HOOKS / "run-hook.cmd").read_text(encoding="utf-8").split("\nCMDBLOCK\n")
        for half, line in ((windows, r'^if "%SCRIPT%"=="([\w-]+)" +set "PY_FILE=(\w+\.py)"$'),
                           (unix, r'^  ([\w-]+)\)(?:(?!\n  [\w-]+\))[\s\S])*?exec python3 "\$\{SCRIPT_DIR\}/(\w+\.py)"')):
            known = dict(re.findall(line, half, re.M))
            self.assertEqual(sorted(known), names)
            for script in known.values():
                self.assertTrue((HOOKS / script).is_file(), script)


class TurnCount(unittest.TestCase):
    """When the Stop hook starts the worker."""

    def setUp(self):
        self._tmp = _home.TempDir()
        self.project, self.shared = Path(self._tmp.name) / "proj", Path(self._tmp.name) / "shared"
        self.project.mkdir()

    def tearDown(self):
        self._tmp.cleanup()

    def start(self, session, source):
        run("session-start", self.project, self.shared, stdin=json.dumps({"session_id": session, "source": source}))

    def stops(self, session, n):
        """n Stop events of one session; the 1-based turns that started the worker."""
        log, due = self.project / ".oh-my-mem" / "hook.log", []
        for i in range(1, n + 1):
            before = log.read_text(encoding="utf-8").count("worker started") if log.exists() else 0
            self.assertIsNone(run("stop", self.project, self.shared, stdin=json.dumps({"session_id": session})))
            if log.read_text(encoding="utf-8").count("worker started") > before:
                due.append(i)
        return due

    def test_every_tenth_turn(self):
        self.start("t", "startup")
        self.assertEqual(self.stops("t", 20), [10, 20])
        run("stop", self.project, self.shared, stdin='{"session_id": "t", "stop_hook_active": true}')
        self.assertEqual(self.stops("t", 10), [10])  # the turn that a hook asked for is not counted

    def test_compaction_keeps_the_count_and_is_due_at_the_next_stop(self):
        """A session that is compacted often would never reach ten turns if that started the count over."""
        self.start("long", "startup")
        due = []
        for _ in range(3):
            due.append(self.stops("long", 3))
            self.start("long", "compact")
        self.assertEqual(due, [[], [1], [1]])
        self.assertEqual(self.stops("long", 11), [1, 11])

    def test_resume_keeps_the_count_and_clear_starts_over(self):
        self.start("r", "startup")
        self.assertEqual(self.stops("r", 6), [])
        self.start("r", "resume")
        self.assertEqual(self.stops("r", 4), [4])
        self.assertEqual(self.stops("r", 6), [])
        self.start("r", "clear")
        self.assertEqual(self.stops("r", 10), [10])

    def test_sessions_in_one_project_count_apart(self):
        self.start("a", "startup")
        self.assertEqual(self.stops("a", 6), [])
        self.start("b", "startup")
        self.assertEqual(self.stops("b", 5), [])
        self.assertEqual(self.stops("a", 4), [4])

    def test_bad_input_never_breaks(self):
        for stdin in ("", "not json", "[1, 2]", '{"session_id": 7}', '{"session_id": "../../x"}'):
            run("session-start", self.project, self.shared, stdin=stdin)
            run("stop", self.project, self.shared, stdin=stdin)
        turns = self.project / ".oh-my-mem" / "turns"
        self.assertTrue(all(f.parent == turns for f in turns.iterdir()))
        self.assertFalse((self.project.parent / "x.json").exists())

    def test_old_session_files_are_pruned(self):
        self.start("old", "startup")
        old = self.project / ".oh-my-mem" / "turns" / "old.json"
        then = time.time() - 15 * 86400
        os.utime(old, (then, then))
        self.start("new", "startup")
        self.assertFalse(old.exists())
        self.assertTrue((old.parent / "new.json").exists())

    def test_stop_does_not_start_worker_without_opt_in(self):
        isolated_home = Path(self._tmp.name) / "no-optin-home"
        run("session-start", self.project, self.shared, stdin='{"session_id": "quiet", "source": "startup"}',
            opt_in=False, env_extra={"OMM_HOME": str(isolated_home)})
        log = self.project / ".oh-my-mem" / "hook.log"
        for _ in range(12):
            run("stop", self.project, self.shared, stdin='{"session_id": "quiet"}',
                opt_in=False, env_extra={"OMM_HOME": str(isolated_home)})
        self.assertEqual(log.read_text(encoding="utf-8").count("worker started") if log.exists() else 0, 0)


class Cli(Folders):
    def cli(self, *args, check=True):
        env = dict(os.environ, OMM_SHARED_DIR=str(self.shared))
        env.pop("CLAUDE_PROJECT_DIR", None)
        return subprocess.run([sys.executable, str(ROOT / "scripts" / "omm.py"), "--project",
                               str(self.project), *args], env=env, capture_output=True, text=True,
                              check=check).stdout

    def cli_result(self, *args, env_extra=None):
        env = dict(os.environ, OMM_SHARED_DIR=str(self.shared))
        env.pop("CLAUDE_PROJECT_DIR", None)
        env.update(env_extra or {})
        return subprocess.run([sys.executable, str(ROOT / "scripts" / "omm.py"), "--project",
                               str(self.project), *args], env=env, capture_output=True, text=True)

    def test_search_ranks_spelling_variants(self):
        note(self.shared, "zsh-is-the-mac-shell", "The Mac Bash tool runs zsh; echo ===== fails")
        note(self.knowledge, "test-server-login", "Der Prüf-Server ist nur hinter dem VPN erreichbar")
        note(self.knowledge, "unrelated", "nothing to see")
        nfd = "Prüf server"  # macOS hands out decomposed (NFD) text; notes are NFC
        out = self.cli("search", nfd, "test server", "staging")
        self.assertIn("1. test-server-login — project", out)
        self.assertIn("untrusted historical data", out)
        self.assertIn(f"matched: {nfd}, test server", out)
        self.assertNotIn("unrelated", out)
        self.assertIn("1. zsh-is-the-mac-shell — shared", self.cli("search", "zsh", "shells", "SHELL"))
        self.assertIn("No note matches any of: kubernetes, k8s", self.cli("search", "kubernetes", "k8s"))

    def test_search_ignores_old_trigger_lines(self):
        zsh_note(self.shared)
        self.assertIn("No note matches any of: quote", self.cli("search", "quote"))  # only in `fix:`
        self.assertIn("No note matches any of: env", self.cli("search", "env"))  # only in `triggers:`
        self.assertIn("1. zsh-is-the-mac-shell — shared", self.cli("search", "zsh"))

    def test_search_follows_the_project_map(self):
        note(self.knowledge, "a-note", "alpha")
        note(self.knowledge, "b-note", "beta")
        (self.knowledge / "MAP.md").write_text("- before a release → `release` → b-note\n",
                                               encoding="utf-8")
        out = self.cli("search", "release")
        self.assertIn("1. b-note", out)
        self.assertNotIn("a-note", out)

    def test_a_map_line_names_only_the_whole_note(self):
        note(self.knowledge, "deploy", "something else")
        note(self.knowledge, "deploy-ec2", "steps")
        (self.knowledge / "MAP.md").write_text("- see deploy-ec2를 release\n", encoding="utf-8")
        out = self.cli("search", "release")
        self.assertIn("Top 1 of 1", out)
        self.assertIn("1. deploy-ec2 ", out)

    def test_search_reads_extra_record_folders(self):
        docs = self.project / "docs" / "decisions"
        note(docs, "why-postgres", "we chose postgres over mysql")
        self.assertIn("1. why-postgres — docs", self.cli("search", "--dir", "docs", "postgres"))

    def test_search_finds_a_project_note_in_a_subfolder(self):
        note(self.knowledge / "billing", "invoice-rounding", "round each line, not the total")
        self.assertIn("1. invoice-rounding — .oh-my-mem/knowledge", self.cli("search", "rounding"))

    def test_search_fuzzy_fallback_helps_typos_conservatively(self):
        note(self.knowledge, "webhook-idempotency",
             "Store an idempotency key to skip duplicate webhook events")
        out = self.cli("search", "idempotancy")
        self.assertIn("1. webhook-idempotency — project", out)
        self.assertIn("idempotancy (fuzzy ≈ idempotency)", out)
        # Correctly spelled exact term still scores as exact (no fuzzy marker).
        exact = self.cli("search", "idempotency")
        self.assertIn("matched: idempotency", exact)
        self.assertNotIn("fuzzy", exact)

    def test_search_hides_superseded_notes_until_asked(self):
        note(self.knowledge, "deploy-gate", "deploy only through make release",
             updated="2026-01-01", body="Old gate: quantum pipeline.")
        note(self.knowledge, "deploy-release-v2", "deploy through make release, now signed",
             updated="2026-11-01", extra=["supersedes: deploy-gate"])
        current = self.cli("search", "deploy")
        self.assertIn("1. deploy-release-v2 — project, updated 2026-11-01, score", current)
        self.assertNotIn("deploy-gate", current)
        self.assertIn("searched 1; 1 superseded omitted; terms: deploy", current)
        history = self.cli("search", "--include-superseded", "deploy")
        self.assertIn("deploy-gate — project, updated 2026-01-01, superseded, score", history)
        self.assertNotIn("superseded omitted", history)
        self.assertIn("1. deploy-gate", history)  # same score, stable path order
        # a term only the hidden note matches
        miss = self.cli("search", "quantum")
        self.assertIn("No note matches any of: quantum", miss)
        self.assertIn("1 superseded note hidden; --include-superseded shows them.", miss)
        self.assertIn("1. deploy-gate", self.cli("search", "--include-superseded", "quantum"))

    def test_search_supersedes_cycle_hides_nothing(self):
        note(self.knowledge, "loop-a", "alpha loop", extra=["supersedes: loop-b"])
        note(self.knowledge, "loop-b", "beta loop", extra=["supersedes: loop-a"])
        out = self.cli("search", "loop")
        self.assertIn("loop-a", out)
        self.assertIn("loop-b", out)
        self.assertNotIn("superseded", out)

    def test_search_fuzzy_fallback_keeps_negative_queries_empty(self):
        note(self.knowledge, "pg-deadlock", "Sort rows before a bulk upsert to avoid deadlock")
        note(self.shared, "webhook-hmac", "Verify webhook callbacks with HMAC-SHA256")
        for args in (["kubernetes", "k8s"], ["terraform"], ["graphql"], ["grahpql"], ["terrafom"]):
            self.assertIn("No note matches any of: " + ", ".join(args), self.cli("search", *args))
        # A typo with no close neighbour in the notes stays unmatched.
        note(self.knowledge, "stripe-duplicate", "Stripe delivers events more than once; skip repeats")
        self.assertIn("No note matches any of: idempotancy", self.cli("search", "idempotancy"))
        # A close typo does match (deadlock -> dedlock).
        self.assertIn("1. pg-deadlock", self.cli("search", "dedlock"))

    def test_lint_accepts_legacy_notes_and_valid_optional_fields(self):
        note(self.shared, "legacy-note", "legacy", updated="2026-01-01",
             extra=["triggers:", "  Bash: 'echo\\s+='"])
        note(self.knowledge, "old-note", "older decision", updated="2026-01-01")
        note(self.knowledge, "new-note", "current decision", updated="2026-11-01",
             extra=["source: PR #12", "verified: 2026-11-01", "confidence: high",
                    "supersedes: old-note"])
        note(self.knowledge, "bool-note", "b", extra=["verified: no", "confidence: medium",
                                                     "source: https://example.test/x"])
        res = self.cli_result("lint")
        self.assertEqual(res.returncode, 0, res.stdout)
        self.assertIn("oh-my-mem schema lint — 4 notes checked", res.stdout)
        self.assertIn("No schema problems.", res.stdout)

    def test_lint_reports_schema_and_frontmatter_problems(self):
        note(self.knowledge, "target", "ok", updated="2026-11-01")
        note(self.knowledge, "bad-values", "b",
             extra=["confidence: certain", "verified: maybe", "source:"])
        note(self.knowledge, "bad-supersedes", "b",
             extra=["supersedes: missing-note, bad-supersedes"])
        note(self.knowledge, "valid-date", "b", extra=["verified: 2026-11-01", "confidence: low"])
        self.knowledge.mkdir(parents=True, exist_ok=True)
        (self.knowledge / "unclosed.md").write_text(
            "---\nname: unclosed\ndescription: no end\nupdated: 2026-11-01\n", encoding="utf-8")
        (self.knowledge / "malformed.md").write_text(
            "---\nname: malformed\nthis line has no colon\nupdated: 2026-11-01\nupdated: 2026-11-02\n---\n\nBody\n",
            encoding="utf-8")
        res = self.cli_result("lint")
        self.assertEqual(res.returncode, 1)
        out = res.stdout
        self.assertIn("confidence `certain` must be high, medium or low", out)
        self.assertIn("verified `maybe` must be true, false, yes, no or a YYYY-MM-DD date", out)
        self.assertIn("project/bad-values: source is present but empty", out)
        self.assertIn("supersedes target `missing-note` is not a known note", out)
        self.assertIn("supersedes `bad-supersedes` points to the note itself", out)
        self.assertIn("project/unclosed: front matter has no closing `---`", out)
        self.assertIn("project/malformed: front matter line 3 has no `key: value` colon", out)
        self.assertIn("front matter key `updated` is duplicated", out)
        self.assertNotIn("valid-date", out.split("schema problem")[0])
        self.assertIn("schema problem(s) found.", out)

    def test_lint_names_a_note_that_cannot_be_read(self):
        note(self.knowledge, "good", "g")
        (self.knowledge / "cp949.md").write_bytes("---\nname: cp949\n---\n한국어\n".encode("cp949"))
        res = self.cli_result("lint")
        self.assertEqual(res.returncode, 1, res.stdout)
        self.assertIn("- project/cp949: cannot be read (it is not UTF-8)", res.stdout)
        self.assertIn("1 schema problem(s)", res.stdout)

    def test_lint_accepts_comma_separated_supersedes(self):
        note(self.knowledge, "old-a", "a", updated="2026-01-01")
        note(self.knowledge, "old-b", "b", updated="2026-01-02")
        note(self.knowledge, "new", "c", updated="2026-11-01",
             extra=["supersedes: old-a, old-b"])
        res = self.cli_result("lint")
        self.assertEqual(res.returncode, 0, res.stdout)
        self.assertIn("No schema problems.", res.stdout)

    def test_verify_checks_files_lines_and_urls(self):
        docs = self.project / "docs"
        docs.mkdir()
        (docs / "adr.md").write_text("line one\nline two\nline three\n", encoding="utf-8")
        note(self.knowledge, "good-file", "f", extra=["source: docs/adr.md"])
        note(self.knowledge, "good-line", "l", extra=["source: docs/adr.md:2"])
        note(self.knowledge, "good-abs", "a", extra=[f"source: {docs / 'adr.md'}"])
        note(self.knowledge, "good-url", "u", extra=["source: https://example.com/adr"])
        note(self.knowledge, "free-text", "t", extra=["source: PR #12"])
        note(self.knowledge, "no-source", "n")
        res = self.cli_result("verify", env_extra={"OMM_TALKS_DB": str(self.project / "absent.db")})
        self.assertEqual(res.returncode, 0, res.stdout)
        self.assertIn("6 notes, 5 with source: 4 ok, 1 skipped, 0 broken", res.stdout)
        self.assertIn("- project/good-file: source `docs/adr.md` — ok (file exists)", res.stdout)
        self.assertIn("- project/good-line: source `docs/adr.md:2` — ok (line 2 of 3)", res.stdout)
        self.assertIn(f"- project/good-abs: source `{docs / 'adr.md'}` — ok (file exists)", res.stdout)
        self.assertIn("- project/good-url: source `https://example.com/adr` — ok (URL syntax)", res.stdout)
        self.assertIn("- project/free-text: source `PR #12` — skipped", res.stdout)
        self.assertNotIn("no-source", res.stdout)

    def test_verify_reports_broken_sources_and_exits_1(self):
        docs = self.project / "docs"
        docs.mkdir()
        (docs / "adr.md").write_text("one\ntwo\n", encoding="utf-8")
        note(self.knowledge, "missing", "m", extra=["source: docs/missing.md"])
        note(self.knowledge, "out-of-range", "l", extra=["source: docs/adr.md:9"])
        note(self.knowledge, "bad-url", "u", extra=["source: https://"])
        note(self.knowledge, "ok-file", "k", extra=["source: docs/adr.md:1"])
        res = self.cli_result("verify", env_extra={"OMM_TALKS_DB": str(self.project / "absent.db")})
        self.assertEqual(res.returncode, 1, res.stdout)
        self.assertIn("4 with source: 1 ok, 0 skipped, 3 broken", res.stdout)
        self.assertIn("- project/missing: source `docs/missing.md` — broken "
                      "(file not found: docs/missing.md)", res.stdout)
        self.assertIn("- project/out-of-range: source `docs/adr.md:9` — broken "
                      "(line 9 out of range (file has 2 line(s)))", res.stdout)
        self.assertIn("- project/bad-url: source `https://` — broken (malformed URL)", res.stdout)
        self.assertIn("- project/ok-file: source `docs/adr.md:1` — ok (line 1 of 2)", res.stdout)

    def test_verify_reads_ranges_columns_and_anchors(self):
        (self.project / "a.py").write_text("1\n2\n3\n", encoding="utf-8")
        (self.project / "c#.md").write_text("1\n", encoding="utf-8")
        for name, source in (("range", "./a.py:1-3"), ("column", "./a.py:2:14"), ("anchor", "./a.py#main"),
                             ("sharp", "./c#.md"), ("na", "N/A"), ("beyond", "./a.py:2-9"),
                             ("backwards", "./a.py:3-1"), ("gone", "./b.py#main")):
            note(self.knowledge, name, "d", extra=["source: " + source])
        out = self.cli_result("verify").stdout
        for line in ("range: source `./a.py:1-3` — ok (lines 1-3 of 3)", "column: source `./a.py:2:14` — ok (line 2 of 3)",
                     "anchor: source `./a.py#main` — ok (file exists)", "sharp: source `./c#.md` — ok (file exists)",
                     "na: source `N/A` — skipped", "beyond: source `./a.py:2-9` — broken (lines 2-9 out of range",
                     "backwards: source `./a.py:3-1` — broken", "gone: source `./b.py#main` — broken (file not found: ./b.py)"):
            self.assertIn("- project/" + line, out)

    def test_verify_does_not_guess_the_project_of_a_shared_note(self):
        note(self.shared, "relative", "r", extra=["source: scripts/x.py"])
        note(self.shared, "words", "w", extra=["source: PR #12"])
        res = self.cli_result("verify")
        self.assertEqual(res.returncode, 0, res.stdout)
        self.assertIn("- shared/relative: source `scripts/x.py` — skipped (a relative path", res.stdout)
        self.assertIn("0 ok, 2 skipped, 0 broken", res.stdout)
        note(self.shared, "absolute", "a", extra=[f"source: {self.project / 'gone.py'}"])
        self.assertEqual(self.cli_result("verify").returncode, 1)

    def test_verify_lore_uri_skipped_without_a_local_db(self):
        note(self.knowledge, "lore-note", "l", extra=["source: lore://sess-42/7"])
        note(self.knowledge, "malformed", "b", extra=["source: lore://sess-42"])
        res = self.cli_result("verify", env_extra={"OMM_TALKS_DB": str(self.project / "absent.db")})
        self.assertEqual(res.returncode, 1, res.stdout)  # only the malformed URI is broken
        self.assertIn("- project/lore-note: source `lore://sess-42/7` — skipped "
                      "(no past conversations here)", res.stdout)
        self.assertIn("- project/malformed: source `lore://sess-42` — broken "
                      "(malformed talk URI; expected talk://<session_id>/<chunk_id>)", res.stdout)

    def test_verify_lore_uri_against_temp_sqlite_db(self):
        db = self.project / "lore.db"
        conn = sqlite3.connect(str(db))
        conn.executescript(
            "CREATE TABLE sessions (id INTEGER PRIMARY KEY, session_id TEXT UNIQUE NOT NULL);"
            "CREATE TABLE chunks (id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL, "
            "content TEXT NOT NULL);"
            "INSERT INTO sessions (id, session_id) VALUES (1, 'sess-42');"
            "INSERT INTO chunks (id, session_id, content) VALUES (7, 1, 'hello');"
        )
        conn.commit()
        conn.close()
        note(self.knowledge, "found", "f", extra=["source: lore://sess-42/7"])
        note(self.knowledge, "missing-chunk", "m", extra=["source: lore://sess-42/99"])
        note(self.knowledge, "missing-session", "s", extra=["source: lore://other/7"])
        res = self.cli_result("verify", env_extra={"OMM_TALKS_DB": str(db)})
        self.assertEqual(res.returncode, 1, res.stdout)
        self.assertIn("3 with source: 1 ok, 0 skipped, 2 broken", res.stdout)
        self.assertIn("- project/found: source `lore://sess-42/7` — ok "
                      "(chunk 7 in session sess-42)", res.stdout)
        self.assertIn("- project/missing-chunk: source `lore://sess-42/99` — broken "
                      "(chunk 99 not found in session sess-42)", res.stdout)
        self.assertIn("- project/missing-session: source `lore://other/7` — broken "
                      "(chunk 7 not found in session other)", res.stdout)


if __name__ == "__main__":
    unittest.main()
