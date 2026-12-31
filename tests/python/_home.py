"""Imported first by every test file: nothing a test does may reach the real records, settings or
conversations of whoever runs it, nor call the real Claude."""
import atexit
import os
import shutil
import tempfile

BASE = tempfile.mkdtemp(prefix="omm-test-")
atexit.register(shutil.rmtree, BASE, True)
os.makedirs(os.path.join(BASE, "bin"))
with open(os.path.join(BASE, "bin", "claude"), "w") as f:
    f.write("#!/bin/sh\necho 'no Claude in tests' >&2\nexit 1\n")
os.chmod(os.path.join(BASE, "bin", "claude"), 0o755)
os.environ.update(OMM_HOME=os.path.join(BASE, "home"), CLAUDE_CONFIG_DIR=os.path.join(BASE, "config"), OMM_INDEX="0",
                  PATH=os.path.join(BASE, "bin") + os.pathsep + os.environ["PATH"])
for name in [n for n in os.environ if n.startswith("OMM_") and n not in ("OMM_HOME", "OMM_INDEX")] \
        + ["SCRIBE_WORKER", "SCRIBE_SHARED_DIR", "CLAUDE_CODE_ENTRYPOINT"]:
    os.environ.pop(name, None)
