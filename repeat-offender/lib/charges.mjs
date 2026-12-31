import path from 'node:path'

// What counts as a mistake. Everything counted falls under one of these charges.
// An error that fits none of them (a failing test, a build, a type check, a bug
// in code being written, a refused permission) is not counted at all.
//
// A charge gives:
//   key    what makes two errors "the same mistake"
//   label  what the picture may say: only the fixed texts of this file and the
//          program names in PUBLIC, never anything from the conversation
//   what   the detail for your own terminal

// Program names that are safe to print on a picture.
export const PUBLIC = new Set(`
apt apt-get awk aws az base64 bash bat brew bun bunx cargo cat chmod chown cmake conda convert cp curl cut date deno df
diff dig docker docker-compose du echo env eslint fd ffmpeg ffprobe file find flutter free gcloud gem gh git go gradle
grep gsed gtimeout head helm host htop identify ip java javac jest jq kubectl less ln ls lsof magick make md5 md5sum
mkdir mv mvn mypy mysql nc netstat nl node npm npx nproc open openssl pandoc perl pdftoppm pdftotext pgrep php pip pip3
pipx pkill playwright pnpm poetry prettier printf ps psql pwd pytest python python3 rails readlink realpath redis-cli rg
rm rsync ruby ruff rustc scp sed seq setsid sha256sum shasum shuf sleep sort split sqlite3 ss ssh stat sudo swift tac
tail tar tee terraform timeout tmux top touch tr tree tsc tsx uname uniq unzip uv uvx vercel vim vite vitest watch wc
wget which xargs xcodebuild xcrun xxd yarn yq zip zsh
`.trim().split(/\s+/))

const q = (s) => '`' + s + '`'
const known = (prog, yes, no) => (PUBLIC.has(prog) ? yes(q(prog)) : no)

// Not Claude's doing: the user, a permission rule or a hook said no, or a call beside it failed first.
const NOT_CLAUDE = /^(?:The user doesn't want|User rejected|\[Request interrupted|Permission (?:to use|for)|Claude requested permissions|This command requires approval|Cancelled: parallel|Sibling)|hook (?:error|blocked|denied)|denied (?:this|by)/i

const words = (command) => new Set(command.split(/[\s;|&()<>"'`$={},]+/).flatMap((w) => [w, w.split('/').pop()]))

// Every program of a chain: "FOO=1 /usr/bin/git a && ls" is git and ls.
function programs(command) {
  return command.split(/\n|&&|\|\||[;|&]|\$\(/).map((part) => {
    const w = part.trim().split(/\s+/)
    while (w.length && (/^\w+=/.test(w[0]) || /^(sudo|time|env|then|do|else|if|while|!|\(|\{|command|exec|nohup)$/.test(w[0]))) w.shift()
    return { prog: (w[0] || '').replace(/^["'(]+|["')]+$/g, '').split('/').pop(), args: w.slice(1) }
  }).filter((p) => p.prog)
}

const SHELL = String.raw`(?:\(eval\)|zsh|bash|sh|dash|(?:/usr)?/bin/(?:ba|z|da)?sh|/opt/\S+/bash)`
const AT = String.raw`(?:[: ]+(?:line )?\d+)?`
const sh = (rest, flags = 'm') => new RegExp(`^${SHELL}${AT}: ${rest}`, flags)
const NOT_FOUND = [
  sh(String.raw`command not found: (\S+)$`),
  sh(String.raw`([^:\s]+): (?:command )?not found$`),
  /^(?:.*: )?The term '([^']+)' is not recognized/m,
  /^'([^']+)' is not recognized as an internal or external command/m,
]
const ZSH_EQUALS = sh('=+ not found')
// Only where quotes are the answer: --include=*.js, a ? in an address, package[extra]
const ZSH_GLOB = sh(String.raw`no matches found: (?:--?[\w-]+=\S|\w+://|[\w.-]+\[[\w,]+\]$)`)
const ZSH_ALIAS = sh("defining function based on alias [`'](.+?)'")
const ZSH_VAR = sh(String.raw`read-only variable: (\w+)`)
const SYNTAX = sh(String.raw`(?:-c: line \d+: |eval: line \d+: )?((?:parse error near|syntax error near unexpected token|syntax error:|unexpected EOF while looking for matching|unmatched)[^\n]{0,24}|bad substitution)`, 'mi')
const FLAG = /^(?:(?:error|Error|ERROR|fatal): )?(?:([\w.-]+): )?(?:(?:error|fatal): )?(?:unrecognized|unrecognised|unknown|illegal|invalid|unexpected)(?: shorthand| long| command[- ]line)? (?:option|argument|flag)s?(?: found| provided)?:?\s*(?:--\s)?['"`‘]?(-{0,2}[A-Za-z][\w-]*)/m
// Missing all of a sudden, these say that something else broke the PATH.
const ALWAYS_THERE = new Set('awk cat chmod cp cut date echo env find git grep head ls mkdir mv rm sed sh sleep sort tail tr uname wc which xargs'.split(' '))
const PATHS = [
  new RegExp(`^${SHELL}(?::cd)?${AT}: (?:cd: )?no such file or directory: (.+)$`, 'm'),
  sh(String.raw`(?:cd: )?(.+?): No such file or directory$`),
  /^(?:cat|head|tail|sed|u?grep|wc|cp|mv|node): (?:cannot (?:open|stat) |can't read )?['‘"]?(.+?)['’"]?(?: for reading|: open)?: No such file or directory$/m,
  /can't open file '(.+?)': \[Errno 2\]/,
  /^FileNotFoundError: \[Errno 2\] No such file or directory: ['"](.+?)['"]/m,
]
const first = (res, text) => { for (const r of res) { const m = text.match(r); if (m) return m } return null }

function shell(command, text, cwd) {
  let m
  // Reading old conversations prints old errors.
  if (/\.claude\/projects|repeat-offender/.test(command)) return null
  const typed = words(command)
  const has = (w) => typed.has(w)

  if (/^(?:Error: )?Blocked: (?:foreground |standalone )?sleep/m.test(text)) {
    return { key: 'sleep', what: 'foreground sleep is blocked', label: `Tried to ${q('sleep')} on the job` }
  }
  if (ZSH_EQUALS.test(text)) {
    return { key: 'zsh-equals', what: 'zsh: === not found (echo === without quotes)', label: `Typed ${q('echo ===')}, which zsh takes for a command` }
  }
  m = first(NOT_FOUND, text)
  if (m && has(m[1]) && !ALWAYS_THERE.has(m[1])) {
    return { key: `not-installed:${m[1]}`, what: `command not found: ${m[1]}`,
      label: known(m[1], (p) => `Ran ${p}, which is not installed`, 'Ran a command that is not installed') }
  }
  if (ZSH_GLOB.test(text)) return { key: 'zsh-glob', what: 'zsh: no matches found', label: 'Forgot that zsh wants quotes around * and ?' }
  m = text.match(ZSH_ALIAS)
  if (m) return { key: `alias:${m[1]}`, what: `zsh: ${m[1]} is an alias already, a function cannot have that name`, label: 'Gave a function a name the shell already had' }
  m = text.match(ZSH_VAR)
  if (m && has(m[1])) return { key: `zsh-var:${m[1]}`, what: `zsh: read-only variable: ${m[1]}`, label: 'Used a variable name that zsh keeps for itself' }
  m = text.match(SYNTAX)
  if (m) {
    const near = m[1].toLowerCase().trim()
    return { key: `syntax:${near}`, what: `shell: ${near}`, label: 'Wrote a shell command the shell cannot read' }
  }

  if (has('sed') && /^sed: \d+: .*(?:invalid command code|extra characters at the end|expects \\ followed|undefined label|unterminated)/m.test(text)) {
    return { key: 'bsd-sed', what: 'sed: GNU syntax on BSD sed', label: `Used Linux ${q('sed')} on a Mac` }
  }
  m = text.match(/^head: illegal (?:line|byte) count -- (-?\d+)/m)
  if (m && new RegExp(String.raw`\bhead\s+-(?:[nc]\s*)?${m[1]}(?!\d)`).test(command)) {
    return { key: 'bsd-head', what: 'head: BSD head takes no count of 0 or below', label: `Used Linux ${q('head')} on a Mac` }
  }
  m = text.match(/No such filter: '?(\w+)/)
  if (m && has('ffmpeg')) {
    return { key: `ffmpeg:${m[1]}`, what: `ffmpeg: no such filter: ${m[1]}`, label: /^(?:drawtext|subtitles|ass)$/.test(m[1]) ? `Asked ${q('ffmpeg')} for ${q(m[1])}, which it does not have` : `Asked ${q('ffmpeg')} for a filter it does not have` }
  }
  m = text.match(/^(ls|cp|mv|rm|cat|grep|du|wc|find|chmod): (-[A-Za-z]+)(?:: open)?: No such file or directory$/m)
  if (m && has(m[2])) return { key: `late-flag:${m[1]}`, what: `${m[1]}: ${m[2]} came after the file name`, label: 'Put the flags after the file name on a Mac' }

  m = text.match(FLAG)
  if (m) {
    const bare = m[2].replace(/^-+/, '')
    const uses = (p) => p.args.some((a) => {
      const name = a.replace(/^["']/, '').split('=')[0]
      return name === `-${bare}` || name === `--${bare}` || (bare.length === 1 && /^-[A-Za-z0-9]+$/.test(name) && name.includes(bare))
    })
    const ps = programs(command)
    const p = ps.find((p) => p.prog === m[1] && uses(p)) || (m[1] && ps.some((p) => p.prog === m[1]) ? null : ps.find(uses))
    if (p) {
      return { key: `flag:${p.prog}:${bare}`, what: `${p.prog}: unknown option ${m[2]}`,
        label: known(p.prog, (n) => `Made up a flag for ${n}`, 'Made up a flag that does not exist') }
    }
  }
  m = text.match(/^(?:error: |Error: )?(?:npm (?:ERR!|error) )?(?:unknown (?:sub)?command:?|unrecognized subcommand)\s*["'`]?([\w:-]+)/mi) ||
      text.match(/^(?:git|docker|gh|cargo): '?([\w-]+)'? is not a (?:git|docker|gh|cargo) command/m)
  const sub = m && programs(command).find((p) => p.args[0] === m[1] || p.args.includes(m[1]))
  if (sub) {
    return { key: `sub:${sub.prog}:${m[1]}`, what: `${sub.prog}: unknown command ${m[1]}`,
      label: known(sub.prog, (n) => `Made up a ${n} command`, 'Made up a command that does not exist') }
  }
  m = text.match(/Missing script: "?([^"\n]+?)"?$/m)
  if (m) return { key: `script:${cwd}:${m[1]}`, what: `npm: missing script: ${m[1]}`, label: 'Ran an npm script that does not exist' }

  if (/externally-managed-environment/.test(text) && /\bpip3?\b/.test(command)) {
    return { key: 'pep668', what: 'pip: externally-managed-environment', label: `Ran ${q('pip install')} where Python forbids it` }
  }
  m = text.match(/^ModuleNotFoundError: No module named '?([\w.]+)/m) || text.match(/: No module named ([\w.]+)$/m)
  // `python -I` hides packages that are there, so its complaint proves nothing.
  if (m && !onlyLooks(command) && !/\bpython[\d.]*\s+(?:-\w+\s+)*-\w*I/.test(command)) {
    // Typed in the command itself, it is the same mistake anywhere on this
    // computer; inside a script it is only the same in the same folder.
    const name = m[1].split('.')[0]
    return { key: `py:${has(name) ? '' : cwd}:${name}`, what: `python: no module named ${name}`, label: 'Imported a Python package that is not installed' }
  }
  if (/^fatal: not a git repository/m.test(text) && has('git')) {
    const dir = gitFolder(command, cwd)
    return dir && { key: `no-repo:${dir}`, what: `not a git repository: ${dir}`, label: `Ran ${q('git')} where there is no repo` }
  }
  if (/^sudo: (?:a (?:terminal|password) is required|no tty present)/m.test(text)) {
    return { key: 'sudo', what: 'sudo: a password is required', label: `Ran ${q('sudo')} with nobody there to type the password` }
  }
  // `ls` and `find` are left out: looking whether something is there is no mistake.
  m = first(PATHS, text)
  if (m && command.includes(m[1])) return missing(m[1], cwd)

  if (/Command timed out after/.test(text)) {
    const c = command.replace(/\s+/g, ' ').trim()
    return { key: `timeout:${c}`, what: `timed out: ${c}`, label: 'Waited again for a command that never ends' }
  }
  return null
}

// `python -c "import x"` and no more is a look whether x is there, and no mistake.
function onlyLooks(command) {
  const m = command.match(/\bpython[\d.]*\s+(?:-\w+\s+)*-\w*c\s+(["'])([\s\S]*?)\1/)
  return !!m && m[2].split(/[;\n]/).map((l) => l.trim()).every((l) => !l || /^(?:import|from)\s/.test(l) || /^print\((?:\s*(?:[\w.]+\.__(?:version|file)__|(["'])[^"']*\1)\s*,?)*\)$/.test(l))
}

// The folder git really ran in, or null when the command does not make that plain.
function gitFolder(command, cwd) {
  const c = command.trim()
  const cd = c.match(/^cd\s+(["']?)([^\s"'$;&|]+)\1\s*(?:&&|;|\n)/)
  const rest = cd ? c.slice(cd[0].length) : c
  if (/(?:^|[\s;&|(])cd\s|\s-C\s|--git-dir|\bGIT_DIR=/.test(rest)) return null
  return cd ? path.resolve(cwd || '/', cd[2]) : cwd
}

const missing = (p, cwd) => ({ key: `path:${/^([/~]|[A-Za-z]:)/.test(p) ? '' : cwd + ':'}${p}`, what: `no such file: ${p}`,
  label: 'Went back to a file that is not there' })

export function judge({ tool, input, text, cwd = '' }) {
  text = text.replace(/^\s*<tool_use_error>/, '').replace(/^Error: /, '')
  if (NOT_CLAUDE.test(text.slice(0, 600))) return null
  input ||= {}

  if (/^InputValidationError/.test(text)) {
    const issue = (text.match(/parameter [`'"]?(\w+)[`'"]? (?:is missing|type)/) || text.match(/unexpected parameter [`'"]?(\w+)/) || [])[1] || ''
    return { key: `form:${tool}:${issue}`, what: `${tool}: invalid input${issue && ` (${issue})`}`, label: 'Filled in the form of its own tool wrong' }
  }
  if (/^(?:Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) {
    // Not for Write: it also says so when the file was read with `cat`, or written before a summary.
    if (tool !== 'Write' && /File has not been read yet/.test(text)) return { key: 'unread', what: 'Edit: file has not been read yet', label: 'Edited a file without reading it first' }
    if (/String to replace not found in file/.test(text)) return { key: `no-match:${input.file_path}`, what: `text to replace not found in ${input.file_path}`, label: 'Misremembered the text of the same file' }
    if (/old_string and new_string are exactly the same/.test(text)) return { key: 'no-change', what: 'old_string and new_string are the same', label: 'Replaced text with the very same text' }
    return null
  }
  if (tool === 'Read') {
    // With a range it was read in parts, and one part turned out too long.
    if (/exceeds maximum allowed (?:tokens|size)/.test(text) && !input.offset && !input.limit) return { key: 'too-big', what: 'file exceeds the maximum size of Read', label: 'Opened a file too big to read in one go' }
    if (/^EISDIR/.test(text)) return { key: 'folder', what: 'EISDIR: Read on a folder', label: 'Opened a folder as if it were a file' }
    if (/^File does not exist/.test(text) && input.file_path) return missing(input.file_path, cwd)
    return null
  }
  if (tool === 'WebFetch') {
    const m = text.match(/unable to fetch from ([\w.-]+)/)
    return m && { key: `site:${m[1]}`, what: `WebFetch: ${m[1]} cannot be fetched`, label: 'Went back to a website its own tool cannot open' }
  }
  if ((tool === 'Bash' || tool === 'PowerShell') && typeof input.command === 'string') return shell(input.command, text, cwd)
  return null
}
