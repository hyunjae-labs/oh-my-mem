import fs from 'node:fs'
import zlib from 'node:zlib'

export const W = 2400, H = 1350
const INK = [0x17, 0x21, 0x1f], SOFT = [0x46, 0x58, 0x53], ORANGE = [0xc7, 0x44, 0x10], PAPER = [0xf1, 0xf4, 0xef]
const asset = (name) => zlib.brotliDecompressSync(fs.readFileSync(new URL(`../assets/${name}.br`, import.meta.url)))

let type
function letters() {
  if (type) return type
  const b = asset('type')
  const n = b.readUInt32LE(0)
  return (type = { glyphs: JSON.parse(b.toString('utf8', 4, 4 + n)), alpha: b.subarray(4 + n) })
}

// `name` inside a label is set in the code face.
const runs = (text, style) => text.split('`').map((t, i) => [t, i % 2 && style === 'label' ? 'code' : style])

export function measure(text, style) {
  const { glyphs } = letters()
  let w = 0
  for (const [t, s] of runs(text, style)) for (const ch of t) w += (glyphs[s][ch] || glyphs[s]['?'])[0]
  return w
}

function write(img, text, style, x, y, color, align = 'left') {
  const { glyphs, alpha } = letters()
  if (align !== 'left') x -= measure(text, style) / (align === 'center' ? 2 : 1)
  for (const [t, s] of runs(text, style)) {
    for (const ch of t) {
      const [adv, dx, dy, w, h, at] = glyphs[s][ch] || glyphs[s]['?']
      for (let j = 0; w && j < h; j++) {
        for (let i = 0; i < w; i++) {
          const a = alpha[at + j * w + i] / 255
          const p = ((y + dy + j) * W + Math.round(x + dx) + i) * 3
          if (a) for (let k = 0; k < 3; k++) img[p + k] = Math.round(img[p + k] * (1 - a) + color[k] * a)
        }
      }
      x += adv
    }
  }
}

const day = (t) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
const n = (x) => x.toLocaleString('en-US')
const s = (x, word) => `${n(x)} ${word}${x === 1 ? '' : 's'}`

// The rows add up to the number on the sign.
function rows(lines) {
  if (lines.length <= 6) return lines
  return [...lines.slice(0, 5), { label: `${lines.length - 5} other kinds of mistake`, count: lines.slice(5).reduce((a, l) => a + l.count, 0) }]
}

// Every text that depends on the person's data. A test checks that nothing
// but numbers, dates and the fixed labels gets in here.
export function wording(v) {
  const span = v.conversations ? (day(v.from) === day(v.to) ? day(v.from) : `${day(v.from)} – ${day(v.to)}`) : ''
  return {
    number: n(v.total),
    sub: v.total
      ? `It repeated itself in ${n(v.caught)} of ${s(v.conversations, 'conversation')}, ${span}`
      : `No mistake made twice in ${s(v.conversations, 'conversation')}, ${span}`,
    rows: v.total ? rows(v.lines).map((l) => [l.label, `×${n(l.count)}`]) : [
      ['Conversations on file', n(v.conversations)], ['Things it did in them', n(v.calls)], ['Errors of any kind', n(v.errors)], ['The same mistake again', '0'],
    ],
  }
}

export function draw(verdict) {
  const img = asset(verdict.total ? 'guilty' : 'clean')
  const t = wording(verdict)
  write(img, t.number, t.number.length < 5 ? 'big' : t.number.length < 6 ? 'mid' : 'small', 480, t.number.length < 5 ? 1160 : 1146, PAPER, 'center')
  write(img, t.sub, 'sub', 944, 438, SOFT)
  t.rows.forEach(([label, count], i) => {
    const y = 644 + 104 * i - 24
    write(img, label, 'label', 944, y, INK)
    write(img, count, 'count', 2304, y, ORANGE, 'right')
  })
  return png(img)
}

const CRC = Array.from({ length: 256 }, (_, i) => { for (let k = 0; k < 8; k++) i = i & 1 ? 0xedb88320 ^ (i >>> 1) : i >>> 1; return i >>> 0 })
function chunk(name, data) {
  const body = Buffer.concat([Buffer.from(name), data])
  let c = 0xffffffff
  for (const b of body) c = CRC[(c ^ b) & 255] ^ (c >>> 8)
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE((c ^ 0xffffffff) >>> 0, body.length + 4)
  return out
}
function png(rgb) {
  const head = Buffer.alloc(13)
  head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head[8] = 8; head[9] = 2
  const rows = Buffer.alloc((W * 3 + 1) * H)
  for (let y = 0; y < H; y++) rgb.copy(rows, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3)
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}
