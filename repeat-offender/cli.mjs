#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { parseArgs } from 'node:util'
import { scan, convict, transcriptFolders } from './lib/scan.mjs'
import { draw } from './lib/card.mjs'

const HELP = `repeat-offender: how many times did your Claude make the same mistake again?

  npx repeat-offender            count, and save the picture
  npx repeat-offender --why      every mistake it counted, with dates and commands
  npx repeat-offender --days 30  only conversations of the last 30 days
  npx repeat-offender --out x.png
  npx repeat-offender --no-open  do not open the picture

It reads the Claude Code conversations on this computer (~/.claude/projects, or
CLAUDE_CONFIG_DIR). Nothing is sent anywhere and no AI is asked. The picture
holds numbers and fixed sentences only: no commands, paths or project names.

A mistake counts as made again when it had already happened in another
conversation before this one began, once per conversation. The first time is
free. Failing tests, builds and type checks are not counted, nor what you or a
permission rule refused.`

let opt
try {
  opt = parseArgs({ options: { why: { type: 'boolean' }, days: { type: 'string' }, out: { type: 'string' }, 'no-open': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } }).values
  if (opt.days && !(Number(opt.days) > 0)) throw new Error('--days needs a number, such as --days 30')
} catch (e) {
  console.error(`${e.message}\n\n${HELP}`)
  process.exit(2)
}
if (opt.help) { console.log(HELP); process.exit(0) }

const tty = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (code) => (t) => (tty ? `\x1b[${code}m${t}\x1b[0m` : `${t}`)
const bold = paint(1), dim = paint(2), orange = paint('38;5;208')
const n = (x) => x.toLocaleString('en-US')
const plural = (x, w) => `${n(x)} ${w}${x === 1 ? '' : 's'}`
const date = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const clip = (t, w) => { t = t.replace(/\s+/g, ' ').trim().replace(/[\x00-\x1f\x7f]/g, ''); return t.length > w ? t.slice(0, w - 1) + '…' : t }

const folders = transcriptFolders()
if (!folders.length) {
  console.error('No Claude Code conversations found on this computer (looked in ~/.claude/projects).\nIf yours are somewhere else, set CLAUDE_CONFIG_DIR.')
  process.exit(1)
}
const progress = process.stderr.isTTY && !opt.json
const verdict = convict(scan(folders, {
  since: opt.days ? Date.now() - opt.days * 864e5 : 0,
  onProgress: (i, of) => { if (progress && (i % 20 === 0 || i === of)) process.stderr.write(`\r  Reading the files… ${i}/${of}${i === of ? '\r\x1b[K' : ''}`) },
}))
if (!verdict.conversations) {
  console.error(opt.days ? `No conversations in the last ${opt.days} days.` : 'There are no conversations to look at yet. Come back after a few days of work.')
  process.exit(1)
}
if (opt.json) {
  const { total, lines, conversations, caught, calls, errors, from, to } = verdict
  console.log(JSON.stringify({ total, lines, conversations, caught, calls, errors, from: date(from), to: date(to) }, null, 2))
  process.exit(0)
}

console.log()
if (verdict.total) {
  console.log(`  Your Claude made the same mistake again ${bold(orange(plural(verdict.total, 'time')))}.`)
  console.log(dim(`  ${plural(verdict.conversations, 'conversation')}, ${date(verdict.from)} to ${date(verdict.to)}. It repeated itself in ${n(verdict.caught)} of them.\n`))
  const shown = opt.why ? verdict.guilty : verdict.guilty.slice(0, 8)
  const w = Math.max(...shown.map((g) => String(g.repeats).length))
  for (const g of shown) {
    console.log(`  ${orange(`×${String(g.repeats).padEnd(w)}`)}  ${bold(g.label.replace(/`/g, ''))}`)
    console.log(dim(`  ${' '.repeat(w + 3)}${clip(g.what, 90)}. First ${date(g.first.ts)}, last ${date(g.last.ts)}`))
    if (opt.why) for (const h of [g.first, ...g.again]) console.log(dim(`  ${' '.repeat(w + 3)}  ${date(h.ts)}  ${h.session.slice(0, 8)}  ${clip(h.did, 100)}`))
  }
  if (!opt.why) console.log(dim(`\n  ${verdict.guilty.length > 8 ? `${n(verdict.guilty.length - 8)} more. ` : ''}See every one with its date and command: npx repeat-offender --why`))
} else {
  console.log(`  ${bold('A clean record.')} No mistake made twice in ${plural(verdict.conversations, 'conversation')}.`)
  if (verdict.conversations < 10) console.log(dim('  That is not many yet. Claude Code keeps 30 days of them; try again in a week or two.'))
}
if (verdict.skipped) console.log(dim(`  ${plural(verdict.skipped, 'file')} could not be read and ${verdict.skipped === 1 ? 'was' : 'were'} left out.`))

const out = path.resolve(opt.out || path.join(os.homedir(), 'repeat-offender.png'))
try {
  fs.writeFileSync(out, draw(verdict))
} catch (e) {
  console.error(`\n  The picture could not be saved to ${out}: ${e.message}\n  Choose another place with --out.`)
  process.exit(1)
}
console.log(`\n  Picture: ${bold(out)}`)
console.log(dim('  Only numbers and fixed sentences are on it, no commands, paths or project names.'))
if (verdict.total) console.log(`\n  To give Claude a memory of these: ${bold('https://github.com/hyunjae-labs/oh-my-mem')}`)
console.log()

if (process.stdout.isTTY && !opt['no-open'] && !process.env.CI && !process.env.SSH_CONNECTION) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [out]] : process.platform === 'win32' ? ['explorer.exe', [out]] : ['xdg-open', [out]]
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
}
