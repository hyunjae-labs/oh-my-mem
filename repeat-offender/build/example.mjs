// The picture of the README, from invented conversations.
import path from 'node:path'
import { writeFileSync } from 'node:fs'
import { Home, bash, ok } from '../test/fixture.mjs'
import { scan, convict } from '../lib/scan.mjs'
import { draw } from '../lib/card.mjs'

const MISTAKES = [ // made in every nth conversation
  [9, bash('timeout 60 npm test', 'Exit code 127\n(eval):1: command not found: timeout')],
  [11, { tool: 'Edit', input: { file_path: '/work/app/a.js' }, text: '<tool_use_error>File has not been read yet. Read it first before writing to it.</tool_use_error>' }],
  [16, bash("sed -i 's/a/b/' a.txt", 'Exit code 1\nsed: 1: "a.txt": invalid command code a')],
  [21, bash('sleep 60 && gh run view', 'Blocked: foreground sleep 60 followed by: gh run view')],
  [27, bash('echo a | grep -oP b', 'Exit code 2\ngrep: invalid option -- P')],
  [33, bash('echo === a', 'Exit code 1\n(eval):1: == not found')],
  [41, bash('git log', 'Exit code 128\nfatal: not a git repository (or any of the parent directories): .git')],
]
const home = new Home()
for (let d = 0; d < 164; d++) home.session(d / 5.5, [ok, ...MISTAKES.filter(([n], i) => (d + 3 * i) % n === 0).map(([, m]) => m)])
const verdict = convict(scan([path.join(home.dir, 'projects')]))
writeFileSync(new URL('../example.png', import.meta.url), draw(verdict))
console.log(verdict.total, verdict.caught, verdict.conversations, verdict.lines)
