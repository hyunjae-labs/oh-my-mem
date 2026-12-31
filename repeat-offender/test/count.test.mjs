import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Home, bash, ok } from './fixture.mjs'
import { scan, convict } from '../lib/scan.mjs'
import { draw, measure, wording, W, H } from '../lib/card.mjs'

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url))
const count = (home) => convict(scan([path.join(home.dir, 'projects')]))
const timeout = bash('timeout 5 x', 'Exit code 127\n(eval):1: command not found: timeout')
const run = (home, ...args) => spawnSync(process.execPath, [cli, '--out', path.join(home.dir, 'out.png'), ...args], { env: { ...process.env, CLAUDE_CONFIG_DIR: home.dir }, encoding: 'utf8' })

test('the first time is free, and a conversation counts once', () => {
  const h = new Home()
  h.session(0, [timeout, timeout, timeout])
  assert.equal(count(h).total, 0)
  h.session(1, [timeout, timeout, ok])
  h.session(2, [ok, timeout])
  h.session(3, [ok])
  const v = count(h)
  assert.deepEqual([v.total, v.caught, v.conversations, v.calls, v.errors], [2, 2, 4, 9, 6])
})

test('a conversation that had already begun could not know', () => {
  const h = new Home()
  h.session(5, [ok, timeout])
  h.session(5, [timeout]) // began at the same moment
  assert.equal(count(h).total, 0)
})

test('copies in resumed or forked conversations are not counted again', () => {
  const h = new Home()
  const { lines } = h.session(0, [timeout])
  h.session(1, [ok], { prefix: lines })
  assert.equal(count(h).total, 0)
  assert.equal(count(h).calls, 2)
})

test('helpers belong to the conversation that sent them', () => {
  const h = new Home()
  const { name } = h.session(0, [timeout])
  h.session(1, [timeout], { helperOf: name, name: 'agent-1' })
  assert.equal(count(h).total, 0)
  assert.equal(count(h).conversations, 1)
})

test('files read in small pieces give the same count', () => {
  const h = new Home()
  for (let d = 0; d < 4; d++) h.session(d, [ok, timeout, bash('echo ' + 'x'.repeat(700), null), timeout])
  const folder = [path.join(h.dir, 'projects')]
  const whole = convict(scan(folder))
  assert.equal(whole.total, 3)
  for (const piece of [64, 333, 1000, 4096]) assert.deepEqual(convict(scan(folder, { piece })), whole)
})

test('two different commands are two different mistakes', () => {
  const h = new Home()
  h.session(0, [timeout])
  h.session(1, [bash('shuf a', 'Exit code 127\n(eval):1: command not found: shuf')])
  assert.equal(count(h).total, 0)
})

test('nothing private reaches the picture', () => {
  const secret = 'acme-payroll'
  const h = new Home()
  for (let d = 0; d < 3; d++) {
    h.session(d, [
      bash(`${secret} --sync`, `Exit code 127\n(eval):1: command not found: ${secret}`),
      bash(`cat /work/${secret}/a`, `Exit code 1\ncat: /work/${secret}/a: No such file or directory`),
      bash(`python3 -c "import ${secret.replace('-', '_')}; run()"`, `ModuleNotFoundError: No module named '${secret.replace('-', '_')}'`),
      bash(`npm run ${secret}`, `npm error Missing script: "${secret}"`),
      { tool: `mcp__${secret}__pay`, input: {}, text: 'InputValidationError: The required parameter `acme` is missing' },
    ], { cwd: `/work/${secret}`, project: `-work-${secret}` })
  }
  const v = count(h)
  assert.equal(v.total, 10)
  assert.doesNotMatch(JSON.stringify(wording(v)), /acme|payroll|work/)
  const json = run(h, '--json')
  assert.doesNotMatch(json.stdout, /acme|payroll/)
})

test('every label fits its row and uses letters the picture has', () => {
  const src = fs.readFileSync(new URL('../lib/charges.mjs', import.meta.url), 'utf8')
  const labels = [...src.matchAll(/'((?:Ran|Typed|Tried|Forgot|Used|Wrote|Asked|Made|Imported|Went|Waited|Gave|Put|Shut|Misremembered|Filled|Edited|Replaced|Opened)\b[^'\n]*)'/g)].map((m) => m[1])
  assert.ok(labels.length > 15)
  for (const l of [...labels, 'Ran `docker-compose`, which is not installed', 'Asked `ffmpeg` for `subtitles`, which it does not have', 'Typed `echo ===`, which zsh takes for a command',
    'Ran `sudo` with nobody there to type the password', 'Ran `pip install` where Python forbids it']) {
    assert.match(l, /^[\x20-\x7e]+$/)
    assert.ok(measure(l, 'label') < 1220, l)
  }
})

test('the command saves a picture, with and without mistakes', () => {
  const h = new Home()
  h.session(0, [timeout])
  let r = run(h)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /A clean record/)
  h.session(1, [timeout])
  r = run(h, '--why')
  assert.match(r.stdout, /again 1 time\./)
  assert.match(r.stdout, /timeout 5 x/)
  const png = fs.readFileSync(path.join(h.dir, 'out.png'))
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [W, H])
})

test('no conversations, broken lines and wrong options end with a clear message', () => {
  const h = new Home()
  assert.equal(run(h).status, 1)
  h.session(0, [timeout])
  fs.appendFileSync(path.join(h.dir, 'projects', '-work-app', 'x.jsonl'), '{"is_error":true, broken\n\n')
  assert.equal(run(h).status, 0)
  const bad = run(h, '--days', 'x')
  assert.equal(bad.status, 2)
  assert.match(bad.stderr, /--days needs a number/)
})
