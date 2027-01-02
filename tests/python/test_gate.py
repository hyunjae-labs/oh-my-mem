"""Who decides about unclear notes (_omm_gate): the option, a model at OpenRouter, and Sonnet when that fails."""
import io
import json
import os
import sys
import time
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

import _home  # (keeps the real ~/.oh-my-mem out of the tests)

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "hooks"))
import _omm_gate as gate  # noqa: E402
import _omm_openrouter as openrouter  # noqa: E402
import _omm_outgoing as outgoing  # noqa: E402

FLASH = "google/gemini-3.5-flash-lite"


class GateTest(unittest.TestCase):
    def setUp(self):
        self.home = _home.TempDir()
        self.addCleanup(self.home.cleanup)
        env = {k: v for k, v in os.environ.items() if k not in ("OMM_GATE", "OPENROUTER_API_KEY") and not k.startswith("CLAUDE_PLUGIN_OPTION_")}
        self.set_env(dict(env, OMM_HOME=self.home.name, OMM_BACKGROUND_CALLS="1"))
        self.claude, self.sent = [], []

    def set_env(self, env):
        patch = mock.patch.dict(os.environ, env, clear=True)
        patch.start()
        self.addCleanup(patch.stop)

    def decide(self, text="USER ASKED: x", reply='{"fit": [0, 2]}'):
        """What decide() gives when OpenRouter answers ``reply`` (an exception: fails with it) and Sonnet always says 1."""
        def urlopen(request, timeout):
            self.sent.append((request.get_header("Authorization"), json.loads(request.data)))
            if isinstance(reply, Exception):
                raise reply
            return io.BytesIO(json.dumps({"choices": [{"message": {"content": reply}}]}).encode())
        with mock.patch("urllib.request.urlopen", urlopen), \
                mock.patch("_omm_worker.default_runner", lambda text, model, **k: self.claude.append(model) or '{"fit": [2]}'):
            return gate.decide(text)

    def test_who_decides(self):
        self.assertEqual(gate.model(), "sonnet")
        os.environ["CLAUDE_PLUGIN_OPTION_GATE_MODEL"] = "opus"
        self.assertEqual(gate.model(), "opus")
        os.environ["OMM_GATE"] = FLASH
        self.assertEqual(gate.model(), FLASH)
        for nobody in ("0", "off", "None"):
            os.environ["OMM_GATE"] = nobody
            self.assertFalse(gate.wanted(), nobody)

    def test_a_claude_model_never_goes_to_openrouter(self):
        self.set_env({"CLAUDE_PLUGIN_OPTION_GATE_MODEL": "opus", "CLAUDE_PLUGIN_OPTION_OPENROUTER_KEY": "k",
                      "OMM_HOME": self.home.name, "OMM_BACKGROUND_CALLS": "1"})
        self.decide()
        self.assertEqual((self.claude, self.sent), (["opus"], []))

    def test_requires_explicit_opt_in_before_any_call(self):
        os.environ.pop("OMM_BACKGROUND_CALLS", None)
        os.environ.update(CLAUDE_PLUGIN_OPTION_GATE_MODEL=FLASH, CLAUDE_PLUGIN_OPTION_OPENROUTER_KEY="k")
        self.assertFalse(gate.wanted())
        with self.assertRaisesRegex(gate.NoAnswer, "not enabled"):
            self.decide()
        self.assertEqual((self.claude, self.sent), ([], []))

    def test_every_request_asks_for_no_storage_and_no_training(self):
        os.environ.update(CLAUDE_PLUGIN_OPTION_GATE_MODEL=FLASH, CLAUDE_PLUGIN_OPTION_OPENROUTER_KEY="k")
        self.assertEqual(self.decide(), '{"fit": [0, 2]}')
        [(who, body)] = self.sent
        self.assertEqual((who, body["model"], body["provider"], self.claude), ("Bearer k", FLASH, {"zdr": True, "data_collection": "deny"}, []))

    def test_secrets_stay_here(self):
        os.environ.update(CLAUDE_PLUGIN_OPTION_GATE_MODEL=FLASH, CLAUDE_PLUGIN_OPTION_OPENROUTER_KEY="k")
        self.decide("password: hunter2hunter | deploy to staging")
        self.assertEqual(self.sent[0][1]["messages"][1]["content"].count("hunter"), 0)
        jwt = "eyJhbGciOiJIUzI1NiJ9." + "eyJzdWIiOiIxMjM0In0." + "SflKxwRJSMeKKF2QT4"
        for text, secret in (("-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nq83vEjRWeJA\n-----END RSA PRIVATE KEY-----", "MIIE|q83v|KEY"),
                             ("-----BEGIN PRIVATE KEY----- MIIEowIBAAKCAQEA cut off", "MIIE|cut"),
                             ("cookie " + jwt, "eyJ|Sfl"), ("Authorization: Bearer abcdefghijklmnopqrstuvwxyz", "abcdef"),
                             ("Authorization: Basic dXNlcjpwYXNz", "dXNl"), ("curl -u admin:pa$$word https://x.io", "admin|pa\\$|word"),
                             ("postgres://admin:my$pass*123@db.internal/app", "admin|my|pass|123"), ("DB_PASSWORD=$uperSecret123 run", "uper|123"),
                             ('passphrase: "correct horse battery staple"', "correct|horse|staple"), ("--api-key abcdefgh1", "abcd"),
                             ('{"client_secret": "a bcdef"}', "bcdef"), ("https://x.io/f?sig=Zm9v&a=1", "Zm9v"), ("ASIA" + "ABCDEFGHIJKLMNOP", "ASIA|ABCD"),
                             ("sk-" + "test0123456789abcdef", "sk-|test|abcdef"), ("5f4dcc3b5aa765d61d8327deb882cf99", "5f4d|cf99"),
                             ("비밀번호는 test1234 입니다", "test1234"), ("mail me@example.com now", "me@|example"), ("전화 010-1234-5678", "010|5678"),
                             ("card-4111-1111-1111-1111", "4111"), ("2026-12-31-010-1234-5678", "010|5678"),
                             ("mysql -u root -pMyS3cr3t mydb", "MyS3"), ("sshpass -p hunter2hunter ssh me@host", "hunter"),
                             ("redis-cli -h db -a mysecretpass", "mysecret"), ("docker login -u me -p dckr_abc", "dckr"), ("MYSQL_PWD=MyS3cr3t mysql mydb", "MyS3"),
                             ("curl -H 'Authorization: Token abc123def'", "abc123"), ("curl -H 'Cookie: sessionid=abc123def'", "abc123"),
                             ("curl -b 'sid=abc123def' https://x.io", "abc123"), ("https://x.io/v1?auth=abc123&b=2", "abc123"),
                             ('curl -u "admin:pa\\"ssword" https://x.io', "admin|ssword"), ('PASSWORD="a\\"rest123" run', "rest123")):
            left = outgoing.clean(text)
            self.assertNotRegex(left, secret, text)
            self.assertIn("[removed]", left)

    def test_what_says_what_the_work_is_stays(self):
        for text in ("npm install react@18.2.0", "git clone git@github.com:org/repo.git", "Deploy on 2026-12-31 at 09:00", "python3 -m unittest discover -s tests", "python3 -u script.py", "git push -u origin main", "git checkout -b fix/login", "docker run -p 8080:80 web", "ssh -p 22 host",
                     "Check the size of report-q4.pdf | ls -la report-q4.pdf", "claude-code-model-setting-pinned-id-does-not-follow-new-models"):
            self.assertEqual(outgoing.clean(text), text)

    def test_long_text_does_not_take_long(self):
        start = time.time()
        for text in ("a" * 6000, "password " * 700, "1 " * 3000, "x@" * 3000, "--token-" * 800, "a.b-c@d." * 800):
            outgoing.clean(text)
        self.assertLess(time.time() - start, 5)

    def test_the_key_is_only_taken_from_the_option(self):
        os.environ.update(CLAUDE_PLUGIN_OPTION_GATE_MODEL=FLASH, OPENROUTER_API_KEY="k")
        self.decide()
        self.assertEqual(self.sent, [])

    def test_sonnet_stands_in_and_the_user_hears_of_it_once_a_day(self):
        os.environ.update(CLAUDE_PLUGIN_OPTION_GATE_MODEL=FLASH, CLAUDE_PLUGIN_OPTION_OPENROUTER_KEY="k")
        broken = urllib.error.HTTPError(openrouter.URL, 402, "Payment Required", {}, None)
        self.assertEqual(self.decide(reply=broken), '{"fit": [2]}')
        self.assertEqual(self.decide(), '{"fit": [2]}')  # not asked again so soon
        self.assertEqual((len(self.sent), self.claude), (1, ["sonnet", "sonnet"]))
        self.assertIn("402", gate.trouble_line())
        self.assertEqual(gate.trouble_line(), "")
        with mock.patch.object(gate.time, "time", lambda now=time.time(): now + gate.REST + 1):
            self.assertEqual(self.decide(), '{"fit": [0, 2]}')  # it answers again
        self.assertEqual(gate.trouble(), {})

    def test_no_key_or_no_number_is_a_failure_too(self):
        os.environ["CLAUDE_PLUGIN_OPTION_GATE_MODEL"] = FLASH
        self.assertEqual(self.decide(), '{"fit": [2]}')
        self.assertEqual((self.sent, gate.trouble()["why"]), ([], "no OpenRouter key"))
        gate._forget_trouble()
        gate._forget_trouble()  # two processes can get here
        os.environ["CLAUDE_PLUGIN_OPTION_OPENROUTER_KEY"] = "k"
        self.assertEqual(self.decide(reply="I cannot say"), '{"fit": [2]}')
        self.assertEqual(gate.trouble()["why"], "no numbers in its answer")

    def test_without_the_openrouter_part_sonnet_decides_and_says_why(self):
        os.environ.update(CLAUDE_PLUGIN_OPTION_GATE_MODEL=FLASH, CLAUDE_PLUGIN_OPTION_OPENROUTER_KEY="k")
        with mock.patch.dict(sys.modules, {"_omm_openrouter": None}):
            self.assertEqual(self.decide(), '{"fit": [2]}')
        self.assertEqual((self.sent, self.claude), ([], ["sonnet"]))
        self.assertIn("only asks Claude models", gate.trouble_line())

    def test_a_failure_never_shows_the_key(self):
        os.environ.update(CLAUDE_PLUGIN_OPTION_GATE_MODEL=FLASH, CLAUDE_PLUGIN_OPTION_OPENROUTER_KEY="sk-or-key\n")
        self.decide()
        self.assertEqual(self.sent[0][0], "Bearer sk-or-key")
        self.decide(reply=ValueError("Invalid header value b'Bearer sk-or-key'"))
        self.assertNotIn("sk-or", json.dumps(gate.trouble()) + gate.trouble_line())


if __name__ == "__main__":
    unittest.main()
