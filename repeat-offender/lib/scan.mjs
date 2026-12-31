import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { judge } from './charges.mjs'

export function transcriptFolders(env = process.env, home = os.homedir()) {
  const roots = env.CLAUDE_CONFIG_DIR ? env.CLAUDE_CONFIG_DIR.split(',') : [path.join(home, '.claude'), path.join(home, '.config', 'claude')]
  return roots.map((r) => path.join(r.trim(), 'projects')).filter((d) => fs.existsSync(d))
}

function* jsonlFiles(dir) {
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) yield* jsonlFiles(p)
    else if (e.isFile() && e.name.endsWith('.jsonl')) yield p
  }
}

const ERROR = Buffer.from('"is_error":true')
const USE = Buffer.from('"type":"tool_use","id":"')
const TIME = Buffer.from('"timestamp":"')

function lineAt(buf, i) {
  const a = buf.lastIndexOf(10, i) + 1
  let b = buf.indexOf(10, i)
  if (b < 0) b = buf.length
  try { return [JSON.parse(buf.toString('utf8', a, b)), b] } catch { return [null, b] }
}

const timeAt = (buf, i) => (i < 0 ? NaN : Date.parse(buf.toString('latin1', i + TIME.length, i + TIME.length + 24)))
const blocks = (rec, type) => (rec?.type === type && Array.isArray(rec.message?.content) ? rec.message.content : [])
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '')

// The call stands before its result, mostly close by, so the search goes backwards.
function callOf(buf, id, before) {
  const needle = Buffer.from(`"id":"${id}"`)
  for (let i = buf.lastIndexOf(needle, before); i >= 0;) {
    const use = blocks(lineAt(buf, i)[0], 'assistant').find((b) => b?.id === id)
    if (use) return use
    const line = buf.lastIndexOf(10, i)
    i = line > 0 ? buf.lastIndexOf(needle, line) : -1
  }
  return null
}

// Hands a file over in pieces of whole lines, so that a transcript of
// gigabytes needs no gigabytes of memory.
let shared = Buffer.allocUnsafeSlow(1 << 16)
function pieces(file, size, each) {
  const fd = fs.openSync(file, 'r')
  try {
    let kept = 0, at = 0
    const total = fs.fstatSync(fd).size
    while (at < total) {
      const want = Math.min(size, total - at)
      if (kept + want > shared.length) { // a line longer than a piece makes it grow
        const bigger = Buffer.allocUnsafeSlow(Math.max(kept + want, Math.min(shared.length * 2, size * 2)))
        shared.copy(bigger, 0, 0, kept)
        shared = bigger
      }
      const n = fs.readSync(fd, shared, kept, want, at)
      if (!n) break
      at += n
      const filled = kept + n
      const end = at >= total ? filled : shared.lastIndexOf(10, filled - 1) + 1
      if (end > 0) each(shared.subarray(0, end))
      shared.copyWithin(0, end, filled)
      kept = filled - end
    }
  } finally { fs.closeSync(fd) }
}

// Only the lines of failed calls are parsed; the rest is searched as bytes.
// Gigabytes take seconds that way.
function readTranscript(file, size) {
  let start = NaN, last = NaN, owner
  const calls = [], errors = [], unmatched = new Map()
  pieces(file, size, (buf) => {
    if (!start) start = timeAt(buf, buf.indexOf(TIME))
    last = timeAt(buf, buf.lastIndexOf(TIME)) || last
    owner ||= (buf.toString('utf8', 0, 65536).match(/"sessionId":"([^"]+)"/) || [])[1]
    for (let i = buf.indexOf(USE); i >= 0; i = buf.indexOf(USE, i + 1)) {
      calls.push(buf.toString('latin1', i + USE.length, buf.indexOf(34, i + USE.length)))
    }
    for (let i = buf.indexOf(ERROR); i >= 0;) {
      const [rec, end] = lineAt(buf, i)
      for (const b of blocks(rec, 'user')) {
        if (b?.type !== 'tool_result' || !b.is_error || !b.tool_use_id) continue
        const e = { id: b.tool_use_id, ts: Date.parse(rec.timestamp) || start, text: textOf(b.content), cwd: rec.cwd || '', use: callOf(buf, b.tool_use_id, i) }
        errors.push(e)
        if (!e.use) unmatched.set(e.id, e)
      }
      i = buf.indexOf(ERROR, end)
    }
  })
  if (!start) return null
  // The call of an error may stand in an earlier piece.
  if (unmatched.size) {
    pieces(file, size, (buf) => {
      for (const e of unmatched.values()) if ((e.use = callOf(buf, e.id, buf.length))) unmatched.delete(e.id)
    })
  }

  // A helper's file belongs to the conversation that sent it.
  const parts = file.split(path.sep)
  const sub = parts.lastIndexOf('subagents')
  let session = path.basename(file, '.jsonl')
  if (sub > 0) session = parts[sub - 1]
  else if (session.startsWith('agent-')) session = owner || session
  return { session, start, last: last || start, calls,
    errors: errors.filter((e) => e.use).map(({ use, ...e }) => ({ ...e, tool: use.name, input: use.input })) }
}

export function scan(folders, { since = 0, onProgress, piece = 1 << 26 } = {}) {
  const files = folders.flatMap((d) => [...jsonlFiles(d)])
  const read = []
  let skipped = 0
  files.forEach((f, i) => {
    try { const r = readTranscript(f, piece); if (r) read.push(r) } catch { skipped++ }
    onProgress?.(i + 1, files.length)
  })
  read.sort((a, b) => a.start - b.start)

  const sessions = new Map()
  const counted = new Set() // resumed and forked conversations carry copies of older calls
  for (const r of read) {
    const s = sessions.get(r.session) || { id: r.session, start: r.start, last: r.last, calls: 0 }
    s.start = Math.min(s.start, r.start)
    s.last = Math.max(s.last, r.last)
    for (const id of r.calls) if (!counted.has(id)) { counted.add(id); s.calls++ }
    sessions.set(r.session, s)
  }
  for (const [id, s] of sessions) if (!s.calls || s.start < since) sessions.delete(id)

  const seen = new Set()
  const crimes = new Map()
  let errors = 0
  for (const r of read) {
    if (!sessions.has(r.session)) continue
    for (const e of r.errors) {
      if (seen.has(e.id)) continue
      seen.add(e.id)
      errors++
      const charge = judge(e)
      if (!charge) continue
      const c = crimes.get(charge.key) || { ...charge, hits: [] }
      c.hits.push({ ts: e.ts, session: r.session, tool: e.tool, did: e.input?.command || e.input?.file_path || '', cwd: e.cwd })
      crimes.set(charge.key, c)
    }
  }
  return { sessions, crimes: [...crimes.values()], errors, files: files.length, skipped }
}

// The rule: a mistake was made again when it had already happened in another
// conversation before this one began. It counts once per conversation, however
// often it happens in there. The first time is free.
export function convict({ sessions, crimes, ...rest }) {
  const guilty = []
  const caught = new Set()
  for (const c of crimes) {
    c.hits.sort((a, b) => a.ts - b.ts)
    const first = c.hits[0]
    const again = new Map()
    for (const h of c.hits) {
      if (h.session !== first.session && sessions.get(h.session).start > first.ts && !again.has(h.session)) again.set(h.session, h)
    }
    if (!again.size) continue
    for (const s of again.keys()) caught.add(s)
    guilty.push({ ...c, first, again: [...again.values()], repeats: again.size, last: [...again.values()].at(-1) })
  }
  guilty.sort((a, b) => b.repeats - a.repeats || b.last.ts - a.last.ts)

  // Mistakes with the same public wording share one line of the picture.
  const lines = new Map()
  for (const g of guilty) lines.set(g.label, (lines.get(g.label) || 0) + g.repeats)

  const all = [...sessions.values()]
  return {
    total: guilty.reduce((n, g) => n + g.repeats, 0),
    guilty,
    lines: [...lines].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count),
    conversations: all.length,
    caught: caught.size,
    calls: all.reduce((n, s) => n + s.calls, 0),
    from: all.length ? all.reduce((n, s) => Math.min(n, s.start), Infinity) : 0,
    to: all.reduce((n, s) => Math.max(n, s.last), 0),
    ...rest,
  }
}
