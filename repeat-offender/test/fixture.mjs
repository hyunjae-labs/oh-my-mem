// Made-up conversations in the shape Claude Code writes them.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DAY = 864e5
export const T0 = Date.parse('2026-01-05T09:00:00.000Z')
let next = 0
export const bash = (command, text) => ({ tool: 'Bash', input: { command }, text })
export const ok = bash('ls', null)

export class Home {
  constructor() { this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ro-')) }
  // session(day, calls): each call is { tool, input, text, id }; text null means it went well
  session(day, calls, { cwd = '/work/app', project = '-work-app', name = `s${String(++next).padStart(7, '0')}`, helperOf, prefix = [] } = {}) {
    const lines = [...prefix]
    calls.forEach((c, i) => {
      const id = c.id || `toolu_${++next}`
      const timestamp = new Date(T0 + day * DAY + i * 1000).toISOString()
      const base = { cwd, sessionId: helperOf || name, timestamp }
      const use = { ...base, type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: c.tool, input: c.input }] } }
      lines.push(use, { ...use, type: 'api-request-blob' }, { ...base, type: 'user', message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content: c.text ?? 'fine', is_error: c.text != null }] } })
    })
    const at = path.join(this.dir, 'projects', project, ...(helperOf ? [helperOf, 'subagents'] : []))
    fs.mkdirSync(at, { recursive: true })
    fs.writeFileSync(path.join(at, `${name}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    return { name, lines }
  }
}
