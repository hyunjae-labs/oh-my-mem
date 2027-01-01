#!/usr/bin/env python3
"""The plugin as Anthropic's directory takes it: python3 .github/directory/build.py <empty folder>

The directory reads every file of the plugin folder and refuses what it cannot follow or what could run, such as
tests, workflows and the compressed pictures of repeat-offender. This copies only what the plugin needs to work.
"""
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
COPY = ("dist", "hooks", "scripts", "skills", "docs/GUIDE.md", "docs/DATA.md", "docs/DESIGN.md", "README.md", "CHANGELOG.md", "LICENSE",
        ".claude-plugin/plugin.json", ".claude-plugin/icon.png", "package.json", "package-lock.json")
PACKAGE = ("name", "version", "description", "type", "license", "homepage", "repository", "engines", "dependencies")
REPO = "https://github.com/hyunjae-labs/oh-my-mem/blob/main/"


def build(out):
    if out.exists() and any(out.iterdir()):
        sys.exit("%s is not empty" % out)
    for name in tracked():
        to = out / name
        to.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / name, to)
        shutil.copymode(ROOT / name, to)
    for skill in out.glob("skills/*/SKILL.md"):
        skill.write_text(without_grants(skill.read_text("utf-8")), "utf-8")
    for doc in [out / "README.md", out / "CHANGELOG.md", *out.glob("docs/*.md")]:
        doc.write_text(with_full_links(doc, out), "utf-8")
    package(out)


def tracked():
    names = subprocess.run(["git", "ls-files", "-z", "--", *COPY], cwd=ROOT, check=True, stdout=subprocess.PIPE).stdout
    return [n for n in names.decode("utf-8").split("\0") if n]


def without_grants(text):
    """Beside a lockfile a skill may not allow itself a shell command; Claude Code asks the user instead."""
    _, front, body = text.split("---\n", 2)
    return "---\n%s---\n%s" % (re.sub(r"(?m)^allowed-tools:.*\n(?:[ \t]+.*\n)*", "", front), body)


def with_full_links(doc, out):
    """Links to files that stay behind lead to the repository."""
    def link(m):
        path, _, part = m.group(2).partition("#")
        target = (doc.parent / path).resolve()
        if re.match(r"[a-z]+:", path) or not path or target.exists():
            return m.group(0)
        return m.group(1) + REPO + target.relative_to(out.resolve()).as_posix() + ("#" + part if part else "") + m.group(3)
    text = re.sub(r"(\]\()([^)\s]+)(\))", link, doc.read_text("utf-8"))
    return re.sub(r"(href=\")([^\"]+)(\")", link, text)


def package(out):
    """Only what an install needs, at the versions of the lockfile."""
    path, lock_path = out / "package.json", out / "package-lock.json"
    full, lock = json.loads(path.read_text("utf-8")), json.loads(lock_path.read_text("utf-8"))
    small = {k: full[k] for k in PACKAGE}
    lock["packages"][""].pop("devDependencies", None)
    lock["packages"][""].pop("bin", None)
    lock["packages"] = {k: v for k, v in lock["packages"].items() if not (v.get("dev") or v.get("devOptional"))}
    bad = [k for k, v in lock["packages"].items() if k and not (
        v.get("resolved", "").startswith("https://registry.npmjs.org/") and v.get("integrity", "").startswith("sha512-"))]
    if bad:
        sys.exit("not from the npm registry with a sha512 hash: " + ", ".join(bad))
    for file, data in ((path, small), (lock_path, lock)):
        file.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", "utf-8")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    build(Path(sys.argv[1]))
