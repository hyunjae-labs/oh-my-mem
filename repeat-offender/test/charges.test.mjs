import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { judge } from '../lib/charges.mjs'

const key = (command, text, cwd = '/w') => judge({ tool: 'Bash', input: { command }, text, cwd })?.key ?? null
const tool = (name, text, input = {}) => judge({ tool: name, input, text, cwd: '/w' })?.key ?? null

test('mistakes that count', () => {
  for (const [command, text, want] of [
    ['timeout 5 x', 'Exit code 127\n(eval):1: command not found: timeout', 'not-installed:timeout'],
    ['cd a && python x.py', 'Exit code 127\nbash: line 1: python: command not found', 'not-installed:python'],
    ['shuf a', '/bin/sh: 1: shuf: not found', 'not-installed:shuf'],
    ['jq . a', "jq : The term 'jq' is not recognized as the name of a cmdlet", 'not-installed:jq'],
    ['echo a; echo === b', 'Exit code 1\na\n(eval):1: == not found', 'zsh-equals'],
    ['grep -r --include=*.x a', 'Exit code 1\n(eval):1: no matches found: --include=*.x', 'zsh-glob'],
    ['pip install a[b]', 'Exit code 1\nzsh:1: no matches found: a[b]', 'zsh-glob'],
    ['d() { x; }', "Exit code 1\n(eval):1: defining function based on alias `d'\n(eval):1: parse error near `()'", 'alias:d'],
    ['ls /a -d', 'Exit code 1\nls: -d: No such file or directory', 'late-flag:ls'],
    ['wc -l a.txt', 'Exit code 1\nwc: a.txt: open: No such file or directory', 'path:/w:a.txt'],
    ['status=1', 'Exit code 1\n(eval):1: read-only variable: status', 'zsh-var:status'],
    ["echo 'a", "Exit code 2\nbash: -c: line 1: unexpected EOF while looking for matching `''", "syntax:unexpected eof while looking for matching `''"],
    ['f() x', "Exit code 1\n(eval):1: parse error near `()'", "syntax:parse error near `()'"],
    ['sleep 9 && x', 'Blocked: foreground sleep 9 followed by: x', 'sleep'],
    ["sed -i 's/a/b/' x.txt", 'Exit code 1\nsed: 1: "x.txt": invalid command code x', 'bsd-sed'],
    ['cat a | head -n -2', 'Exit code 1\nhead: illegal line count -- -2', 'bsd-head'],
    ['cat a | grep -oP x', 'Exit code 2\ngrep: invalid option -- P', 'flag:grep:P'],
    ['date -d now', 'Exit code 1\ndate: illegal option -- d', 'flag:date:d'],
    ['cd x && gh pr list --foo', 'Exit code 1\nunknown flag: --foo', 'flag:gh:foo'],
    ['npm run nope', 'Exit code 1\nnpm error Missing script: "nope"', 'script:/w:nope'],
    ['git staus', "Exit code 1\ngit: 'staus' is not a git command. See 'git --help'.", 'sub:git:staus'],
    ['python3 -c "import yaml; print(yaml.safe_load(open(1)))"', "Exit code 1\nTraceback\nModuleNotFoundError: No module named 'yaml'", 'py::yaml'],
    ['python3 run.py', "Exit code 1\nTraceback\nModuleNotFoundError: No module named 'yaml'", 'py:/w:yaml'],
    ['git log', 'Exit code 128\nfatal: not a git repository (or any of the parent directories): .git', 'no-repo:/w'],
    ['cd /x/y && git log', 'Exit code 128\nfatal: not a git repository', `no-repo:${path.resolve('/x/y')}`],
    ['cat a/b.txt', 'Exit code 1\ncat: a/b.txt: No such file or directory', 'path:/w:a/b.txt'],
    ['cd /nope && ls', 'Exit code 1\n(eval):cd:1: no such file or directory: /nope', 'path:/nope'],
    ['ffmpeg -vf drawtext=x', "Exit code 8\n[AVFilterGraph] \nNo such filter: 'drawtext'", 'ffmpeg:drawtext'],
    ['npm start', 'Exit code 143\nCommand timed out after 2m 0.0s', 'timeout:npm start'],
  ]) assert.equal(key(command, text), want, command)
  assert.equal(tool('Edit', '<tool_use_error>File has not been read yet. Read it first before writing to it.</tool_use_error>'), 'unread')
  assert.equal(tool('Write', 'File has not been read yet.'), null)
  assert.equal(tool('WebFetch', 'Claude Code is unable to fetch from www.example.com'), 'site:www.example.com')
  assert.equal(tool('Edit', '<tool_use_error>String to replace not found in file.\nString: x</tool_use_error>', { file_path: '/a' }), 'no-match:/a')
  assert.equal(tool('Read', 'File content (31000 tokens) exceeds maximum allowed tokens (25000).'), 'too-big')
  assert.equal(tool('Read', 'EISDIR: illegal operation on a directory, read'), 'folder')
  assert.equal(tool('Grep', '<tool_use_error>InputValidationError: Grep failed: The required parameter `pattern` is missing</tool_use_error>'), 'form:Grep:pattern')
})

test('ordinary work does not count', () => {
  for (const [command, text] of [
    ['npm test', 'Exit code 1\nFAIL src/a.test.ts\n  expected 1 to be 2'],
    ['npx tsc', "Exit code 2\nsrc/a.ts(1,1): error TS2304: Cannot find name 'x'."],
    ['python3 a.py', "Exit code 1\nTraceback (most recent call last):\nKeyError: 'a'"],
    ['grep x a', 'Exit code 1'],
    ['ls /nope', 'Exit code 1\nls: /nope: No such file or directory'],
    ['git push', 'Exit code 1\n ! [rejected] main -> main (non-fast-forward)'],
    ['rm -rf x', "The user doesn't want to proceed with this tool use. The tool use was rejected"],
    ['timeout 5 x', 'PreToolUse:Bash hook error: command not found: timeout'],
    ['ls *.x', 'Exit code 1\n(eval):1: no matches found: *.x'],
    ['python3 -I run.py', "ModuleNotFoundError: No module named 'yaml'"],
    ['cat old.txt | head -5; false', 'head: illegal line count -- 0'],
    ['grep -h timeout ~/.claude/projects/a.jsonl', 'zsh:1: command not found: timeout'],
    ['python3 -c "import yaml"', "ModuleNotFoundError: No module named 'yaml'"],
    ["python3 -c 'import yaml; print(yaml.__version__)'", "ModuleNotFoundError: No module named 'yaml'"],
    ['cd "$X" && git log', 'fatal: not a git repository'],
    ['git -C /x log', 'fatal: not a git repository'],
    ['path=1; git log', 'zsh:1: command not found: git'],
    ['g="shuf -n"; $g', 'zsh:1: command not found: shuf -n'],
    // The words stand in what a command printed, not in what the shell said about this one
    ['tail log.txt; false', 'Exit code 1\nbash: line 3: foo: command not found'],
    ['cat notes.md; false', 'Exit code 1\nerror: unknown option --bar'],
    ['cat log; false', 'Exit code 1\nFileNotFoundError: [Errno 2] No such file or directory: \'/x/y\''],
  ]) assert.equal(key(command, text), null, command)
  assert.equal(tool('Edit', 'File has been modified since read, either by the user or by a linter.'), null)
  assert.equal(tool('Read', 'File content (31000 tokens) exceeds maximum allowed tokens (25000).', { offset: 5 }), null)
  assert.equal(tool('WebFetch', 'Request failed with status code 404'), null)
})
