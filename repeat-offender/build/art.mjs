// Draws the two pictures and the letters once, so that the published tool
// needs no browser, no fonts and no dependencies to make its PNG.
//   npm i --no-save @fontsource/barlow-condensed @fontsource/ibm-plex-mono playwright && npm run art
import fs from 'node:fs'
import zlib from 'node:zlib'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const fontDir = process.env.FONTS || new URL('../node_modules/', import.meta.url).pathname
const S = 2, W = 1200, H = 675
const INK = '#17211F', WALL = '#D3DDD8', LINE = '#A9BAB3', ORANGE = '#F0591A', DARK = '#C74410'

const face = (family, pkg, w) => `@font-face{font-family:${family};font-weight:${w};src:url(data:font/woff2;base64,${
  fs.readFileSync(`${fontDir}/@fontsource/${pkg}/files/${pkg}-latin-${w}-normal.woff2`).toString('base64')})}`
const fonts = [500, 600, 700, 800].map((w) => face('Barlow', 'barlow-condensed', w)).join('') + [500, 600].map((w) => face('Plex', 'ibm-plex-mono', w)).join('')

export const ROWS = { top: 322, pitch: 52 }

const wall = () => {
  let s = ''
  for (let i = 0; i < 13; i++) {
    const y = ROWS.top - 52 * 5 + i * 52
    s += `<rect x="0" y="${y}" width="${W}" height="2" fill="${LINE}"/>`
    if (i < 12) s += `<rect x="0" y="${y + 26}" width="26" height="2" fill="${LINE}"/>`
    if (i < 9) s += `<text x="36" y="${y - 7}" font-family="Barlow" font-weight="600" font-size="19" fill="#6F837B">${200 - i * 20}K</text>`
  }
  return s
}
const mug = (clean) => `
  <g>
    <path d="M96 675 L112 486 Q120 424 180 408 L300 408 Q360 424 368 486 L384 675 Z" fill="${ORANGE}"/>
    <path d="M206 408 L240 456 L274 408 Z" fill="${DARK}"/>
    <rect x="213" y="368" width="54" height="50" fill="#3A4A46"/>
    <rect x="128" y="168" width="224" height="206" rx="26" fill="#F1F4EF"/>
    <rect x="128" y="168" width="224" height="206" rx="26" fill="none" stroke="${INK}" stroke-width="6"/>
    <rect x="150" y="190" width="180" height="140" rx="12" fill="${INK}"/>
    <circle cx="318" cy="351" r="6" fill="${ORANGE}"/>
    <rect x="152" y="348" width="54" height="6" rx="3" fill="#A9BAB3"/>
    ${clean
      ? `<path d="M176 262 l18 -20 l18 20 M268 262 l18 -20 l18 20 M218 282 l12 10 h20 l12 -10" fill="none" stroke="#F7B08F" stroke-width="10" stroke-linecap="square"/>`
      : `<path d="M176 230 l26 20 l-26 20 M304 230 l-26 20 l26 20 M222 290 h36" fill="none" stroke="#F7B08F" stroke-width="10" stroke-linecap="square"/>`}
    <rect x="72" y="448" width="336" height="178" rx="4" fill="${INK}"/>
    <rect x="80" y="456" width="320" height="162" rx="2" fill="none" stroke="#5B6D67" stroke-width="2"/>
    <text x="240" y="486" text-anchor="middle" font-family="Barlow" font-weight="600" font-size="23" fill="#F1F4EF">SAME MISTAKE, AGAIN</text>
    <text x="240" y="608" text-anchor="middle" font-family="Barlow" font-weight="600" font-size="23" fill="#F1F4EF">TIMES</text>
    <rect x="56" y="508" width="40" height="62" rx="18" fill="${ORANGE}" stroke="${INK}" stroke-width="4"/>
    <rect x="384" y="508" width="40" height="62" rx="18" fill="${ORANGE}" stroke="${INK}" stroke-width="4"/>
  </g>`
const art = (clean) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="${WALL}"/>${wall()}
  <rect x="456" y="0" width="${W - 456}" height="262" fill="${WALL}"/>
  <rect x="456" y="${ROWS.top + ROWS.pitch * 5 + 3}" width="${W - 456}" height="120" fill="${WALL}"/>
  ${mug(clean)}
  <g font-family="Barlow" fill="${INK}">
    <text x="472" y="84" font-weight="600" font-size="44">${clean ? 'My Claude has a' : 'My Claude is a'}</text>
    <text x="468" y="172" font-weight="800" font-size="104" letter-spacing="-1">${clean ? 'CLEAN RECORD' : 'REPEAT OFFENDER'}</text>
    <rect x="472" y="608" width="282" height="42" rx="6" fill="${INK}"/>
    <text x="613" y="636" text-anchor="middle" font-family="Plex" font-weight="600" font-size="21" fill="#F1F4EF">npx repeat-offender</text>
    <text x="1152" y="626" text-anchor="end" font-weight="500" font-size="20" fill="#465853">Counted on my own computer. The first time is free.</text>
    <text x="1152" y="650" text-anchor="end" font-weight="600" font-size="20">github.com/hyunjae-labs/oh-my-mem</text>
  </g></svg>`

const STYLES = {
  label: ['500 29px Barlow'], code: ['500 23px Plex'], count: ['700 34px Barlow'], sub: ['500 26px Barlow'],
  big: ['800 114px Barlow', '0123456789,'], mid: ['800 96px Barlow', '0123456789,'], small: ['800 78px Barlow', '0123456789,'],
}
const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('') + '×–'

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: S })
for (const [name, clean] of [['guilty', false], ['clean', true]]) {
  await page.setContent(`<style>${fonts}body{margin:0}svg{display:block}</style>${art(clean)}`)
  await page.evaluate(() => document.fonts.ready)
  const png = await page.screenshot()
  const rgb = await page.evaluate(async (b64) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode()
    const c = new OffscreenCanvas(img.width, img.height).getContext('2d'); c.drawImage(img, 0, 0)
    const d = c.getImageData(0, 0, img.width, img.height).data
    let s = ''
    for (let i = 0; i < d.length; i += 4) s += String.fromCharCode(d[i], d[i + 1], d[i + 2])
    return btoa(s)
  }, png.toString('base64'))
  fs.writeFileSync(new URL(`../assets/${name}.br`, import.meta.url), zlib.brotliCompressSync(Buffer.from(rgb, 'base64'), { params: { [zlib.constants.BROTLI_PARAM_LGWIN]: 24 } }))
}
const type = await page.evaluate(async ([styles, ascii, S]) => {
  for (const [font] of Object.values(styles)) if (!(await document.fonts.load(font)).length) throw new Error(`no font for ${font}`)
  const out = {}, bytes = []
  for (const [name, [font, chars = ascii]] of Object.entries(styles)) {
    const px = +font.match(/(\d+)px/)[1]
    const c = new OffscreenCanvas(px * S * 2, px * S * 2).getContext('2d', { willReadFrequently: true })
    const glyphs = {}
    for (const ch of chars) {
      c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, 9999, 9999); c.setTransform(S, 0, 0, S, 0, 0)
      c.font = font
      const adv = c.measureText(ch).width * S
      c.fillText(ch, px / 2, px * 1.3)
      const { width: w, height: h } = c.canvas, a = c.getImageData(0, 0, w, h).data
      let x0 = w, x1 = -1, y0 = h, y1 = -1
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (a[(y * w + x) * 4 + 3]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y) }
      if (x1 < 0) { glyphs[ch] = [+adv.toFixed(2)]; continue }
      glyphs[ch] = [+adv.toFixed(2), x0 - (px / 2) * S, y0 - Math.round(px * 1.3 * S), x1 - x0 + 1, y1 - y0 + 1, bytes.length]
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) bytes.push(a[(y * w + x) * 4 + 3])
    }
    out[name] = glyphs
  }
  return { out, bytes }
}, [STYLES, ASCII, S])
await browser.close()
const meta = Buffer.from(JSON.stringify(type.out))
const len = Buffer.alloc(4); len.writeUInt32LE(meta.length)
fs.writeFileSync(new URL('../assets/type.br', import.meta.url), zlib.brotliCompressSync(Buffer.concat([len, meta, Buffer.from(type.bytes)])))
