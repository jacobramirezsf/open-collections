// Text as canvas artwork: the same effects that run on a found image run on lettering too, so a
// caption can be halftoned, riso'd or stitched alongside the art it sits next to.
import { TEXTURE_DEFAULTS, applyTexture, type EffectKind, type TextureParams } from './textures'
import { computeScreen, renderScreen } from './halftone'
import { getBlob, putBlob } from './blobstore'

export type FontGroup = 'Serif' | 'Sans' | 'Display' | 'Blackletter' | 'Script' | 'Mono' | 'Yours'

export interface FontDef {
  css: string // font-family stack
  label: string
  weights: number[]
  group: FontGroup
  google?: string // family spec for the Google Fonts stylesheet, fetched the first time it is needed
}

const g = (label: string, group: FontGroup, weights: number[] = [400], fallback = 'serif'): FontDef => ({
  css: `'${label}', ${fallback}`,
  label,
  weights,
  group,
  google: label.replace(/ /g, '+') + (weights.length > 1 || weights[0] !== 400 ? `:wght@${weights.join(';')}` : ''),
})

// The first twelve are loaded with the page (index.html); the rest arrive when the type panel opens.
export const FONTS: FontDef[] = [
  { css: "'Playfair Display', serif", label: 'Playfair Display', weights: [400, 700, 900], group: 'Serif' },
  { css: "'DM Serif Display', serif", label: 'DM Serif Display', weights: [400], group: 'Serif' },
  { css: "'Libre Baskerville', serif", label: 'Libre Baskerville', weights: [400, 700], group: 'Serif' },
  { css: "'Cormorant Garamond', serif", label: 'Cormorant Garamond', weights: [400, 700], group: 'Serif' },
  { css: "'Archivo Black', sans-serif", label: 'Archivo Black', weights: [400], group: 'Sans' },
  { css: "'Anton', sans-serif", label: 'Anton', weights: [400], group: 'Sans' },
  { css: "'Bebas Neue', sans-serif", label: 'Bebas Neue', weights: [400], group: 'Sans' },
  { css: "'Rubik Mono One', monospace", label: 'Rubik Mono One', weights: [400], group: 'Display' },
  { css: "'Space Mono', monospace", label: 'Space Mono', weights: [400, 700], group: 'Mono' },
  { css: "'Caveat', cursive", label: 'Caveat', weights: [400, 700], group: 'Script' },
  { css: 'Georgia, serif', label: 'Georgia', weights: [400, 700], group: 'Serif' },
  { css: 'Helvetica, Arial, sans-serif', label: 'Helvetica', weights: [400, 700], group: 'Sans' },
  g('EB Garamond', 'Serif', [400, 700]),
  g('Bodoni Moda', 'Serif', [400, 700, 900]),
  g('Fraunces', 'Serif', [400, 700, 900]),
  g('Lora', 'Serif', [400, 700]),
  g('Old Standard TT', 'Serif', [400, 700]),
  g('Cinzel', 'Serif', [400, 700, 900]),
  g('Playfair Display SC', 'Serif', [400, 700, 900]),
  g('Inter', 'Sans', [400, 700, 900], 'sans-serif'),
  g('Work Sans', 'Sans', [400, 700, 900], 'sans-serif'),
  g('Montserrat', 'Sans', [400, 700, 900], 'sans-serif'),
  g('Space Grotesk', 'Sans', [400, 700], 'sans-serif'),
  g('Oswald', 'Sans', [400, 700], 'sans-serif'),
  g('Barlow Condensed', 'Sans', [400, 700, 900], 'sans-serif'),
  g('Abril Fatface', 'Display'),
  g('Alfa Slab One', 'Display'),
  g('Ultra', 'Display'),
  g('Rye', 'Display'),
  g('Limelight', 'Display'),
  g('Righteous', 'Display', [400], 'sans-serif'),
  g('Shrikhand', 'Display'),
  g('Bungee', 'Display', [400], 'sans-serif'),
  g('Bungee Shade', 'Display', [400], 'sans-serif'),
  g('Monoton', 'Display', [400], 'sans-serif'),
  g('Fredericka the Great', 'Display'),
  g('Cinzel Decorative', 'Display', [400, 700, 900]),
  g('UnifrakturCook', 'Blackletter', [700]),
  g('UnifrakturMaguntia', 'Blackletter'),
  g('Pirata One', 'Blackletter'),
  g('Grenze Gotisch', 'Blackletter', [400, 700]),
  g('Lobster', 'Script', [400], 'cursive'),
  g('Pacifico', 'Script', [400], 'cursive'),
  g('Dancing Script', 'Script', [400, 700], 'cursive'),
  g('Great Vibes', 'Script', [400], 'cursive'),
  g('Sacramento', 'Script', [400], 'cursive'),
  g('Permanent Marker', 'Script', [400], 'cursive'),
  g('Rock Salt', 'Script', [400], 'cursive'),
  g('Homemade Apple', 'Script', [400], 'cursive'),
  g('IBM Plex Mono', 'Mono', [400, 700], 'monospace'),
  g('Courier Prime', 'Mono', [400, 700], 'monospace'),
  g('Special Elite', 'Mono', [400], 'monospace'),
  g('VT323', 'Mono', [400], 'monospace'),
  g('Press Start 2P', 'Mono', [400], 'monospace'),
]

export const FONT_GROUPS: FontGroup[] = ['Yours', 'Serif', 'Sans', 'Display', 'Blackletter', 'Script', 'Mono']

// ---- web fonts on demand ----
const sheets = new Map<string, Promise<void>>()
function loadSheet(spec: string): Promise<void> {
  let p = sheets.get(spec)
  if (!p) {
    p = new Promise<void>((done) => {
      const link = document.createElement('link')
      link.rel = 'stylesheet'
      link.href = `https://fonts.googleapis.com/css2?family=${spec}&display=swap`
      link.onload = () => done()
      link.onerror = () => done() // offline: the face falls back, the text still sets
      document.head.appendChild(link)
    })
    sheets.set(spec, p)
  }
  return p
}
// one stylesheet per family, so a family that fails to load cannot take the others with it
export function loadAllFontSheets(): Promise<void> {
  return Promise.all(FONTS.filter((f) => f.google).map((f) => loadSheet(f.google!))).then(() => undefined)
}
const ensureFont = (css: string): Promise<void> => {
  const def = FONTS.find((f) => f.css === css)
  return def?.google ? loadSheet(def.google) : Promise.resolve()
}

// ---- your own font files (.ttf / .otf / .woff / .woff2), kept in this browser ----
const CUSTOM_KEY = 'open-collections:fonts:v1'
interface CustomFont { family: string; key: string }
let custom: FontDef[] = []
let customReady: Promise<void> | null = null

const customDef = (family: string): FontDef => ({ css: `'${family}', sans-serif`, label: family, weights: [400], group: 'Yours' })
function customList(): CustomFont[] {
  try {
    const v = JSON.parse(localStorage.getItem(CUSTOM_KEY) || '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}
async function register(family: string, blob: Blob): Promise<void> {
  const face = new FontFace(family, await blob.arrayBuffer())
  await face.load()
  document.fonts.add(face)
  if (!custom.some((f) => f.label === family)) custom = [...custom, customDef(family)]
}
// registers every saved font once per page load; text set in one needs it back before it is edited
export function loadCustomFonts(): Promise<void> {
  if (!customReady) {
    customReady = (async () => {
      for (const f of customList()) {
        try {
          const blob = await getBlob(f.key)
          if (blob) await register(f.family, blob)
        } catch {
          /* a font that no longer loads is skipped */
        }
      }
    })()
  }
  return customReady
}
export const customFonts = (): FontDef[] => custom
export const allFonts = (): FontDef[] => [...custom, ...FONTS]

export async function addCustomFont(file: File): Promise<FontDef> {
  await loadCustomFonts()
  const family = file.name.replace(/\.(ttf|otf|woff2?)$/i, '').replace(/['"\\]/g, '').trim().slice(0, 60) || 'My font'
  await register(family, file) // throws if the file is not a font the browser can read
  const key = `font-${family}`
  const saved = await putBlob(key, file)
  if (saved) {
    const list = customList().filter((f) => f.family !== family)
    try {
      localStorage.setItem(CUSTOM_KEY, JSON.stringify([...list, { family, key }]))
    } catch {
      /* usable for this visit even if it cannot be remembered */
    }
  }
  return custom.find((f) => f.label === family)!
}

export type TextShape = 'straight' | 'arch' | 'valley' | 'circle' | 'stack'

export const TEXT_SHAPES: { key: TextShape; label: string }[] = [
  { key: 'straight', label: 'Straight' },
  { key: 'arch', label: 'Arch' },
  { key: 'valley', label: 'Valley' },
  { key: 'circle', label: 'Circle' },
  { key: 'stack', label: 'Stack' },
]

export interface TextProps {
  value: string
  font: string
  weight: number
  color: string
  italic: boolean
  align: 'left' | 'center' | 'right'
  tracking: number // em
  leading: number // multiple of font size
  shape: TextShape
  curve: number // 0..1, how hard an arch or valley bends
  effect?: EffectKind | 'none'
  // everything below was added later and is optional, so older text pieces still open
  caps?: 'none' | 'upper' | 'lower'
  wrap?: number // straight text only: break lines at this width, in em; 0 leaves the lines as typed
  fill?: boolean // false sets the letters as outline only
  strokeW?: number // outline thickness in em; 0 is none
  strokeColor?: string
  shadow?: boolean
  shadowColor?: string
  shadowX?: number // em
  shadowY?: number // em
  shadowBlur?: number // em; 0 is a hard offset shadow
  box?: boolean // a filled label behind the text
  boxColor?: string
  boxPad?: number // em
  boxRadius?: number // em
}

export const TEXT_DEFAULTS: TextProps = {
  value: 'Open Collections',
  font: FONTS[0].css,
  weight: 700,
  color: '#141414',
  italic: false,
  align: 'center',
  tracking: 0,
  leading: 1.12,
  shape: 'straight',
  curve: 0.45,
  effect: 'none',
  caps: 'none',
  wrap: 0,
  fill: true,
  strokeW: 0,
  strokeColor: '#ffffff',
  shadow: false,
  shadowColor: '#000000',
  shadowX: 0.04,
  shadowY: 0.04,
  shadowBlur: 0,
  box: false,
  boxColor: '#f3f1e8',
  boxPad: 0.3,
  boxRadius: 0.1,
}

export const FONT_PX = 200 // render size; the piece is scaled on the canvas, so this is just fidelity

export async function renderTextPiece(raw: TextProps): Promise<HTMLCanvasElement> {
  const p = { ...TEXT_DEFAULTS, ...raw }
  const value = p.caps === 'upper' ? p.value.toUpperCase() : p.caps === 'lower' ? p.value.toLowerCase() : p.value
  // wait for the webfont, otherwise the first render silently falls back to a system face
  const spec = `${p.italic ? 'italic ' : ''}${p.weight} ${FONT_PX}px ${p.font}`
  try {
    await Promise.all([ensureFont(p.font), loadCustomFonts()])
    await document.fonts.load(spec, value || 'A')
  } catch {
    /* fall through to whatever is available */
  }
  const measure = document.createElement('canvas').getContext('2d')!
  measure.font = spec
  if ('letterSpacing' in measure) (measure as any).letterSpacing = `${p.tracking}em`
  const widthOf = (t: string) => measure.measureText(t).width

  const lineH = FONT_PX * p.leading
  const strokePx = Math.max(0, p.strokeW || 0) * FONT_PX
  const shadowOn = !!p.shadow
  const sx = shadowOn ? (p.shadowX || 0) * FONT_PX : 0
  const sy = shadowOn ? (p.shadowY || 0) * FONT_PX : 0
  const sb = shadowOn ? Math.max(0, p.shadowBlur || 0) * FONT_PX : 0

  // lines for straight text: as typed, or broken at the wrap width
  const lines: string[] = []
  if (p.shape === 'straight') {
    // A line too long to draw in one piece is broken for you, at a width that still fits, rather
    // than refused: pasting a paragraph in should give a paragraph.
    const widest = Math.max(0, ...(value || ' ').split('\n').map((l) => widthOf(l)))
    const max = (p.wrap || 0) > 0 ? (p.wrap as number) * FONT_PX : widest > 6400 ? 6000 : 0
    for (const para of (value || ' ').split('\n')) {
      if (!max) {
        lines.push(para)
        continue
      }
      let line = ''
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const next = line ? line + ' ' + word : word
        if (line && widthOf(next) > max) {
          lines.push(line)
          line = word
        } else line = next
      }
      lines.push(line)
    }
  }
  const words = p.shape === 'stack' ? value.split(/\s+/).filter(Boolean) : []
  const chars = [...value.replace(/\n/g, ' ')]
  const advances = p.shape === 'straight' || p.shape === 'stack' ? [] : chars.map((c) => widthOf(c))
  const total = advances.reduce((a, b) => a + b, 0)
  const sweep = p.shape === 'circle' ? Math.PI * 2 : Math.max(0.15, p.curve) * Math.PI * 1.25
  const R = total / sweep

  // `ink` is either fillText or strokeText: all outlines are laid down before any fill, so one
  // letter's outline never overlaps its neighbour's face
  const draw = (ctx: CanvasRenderingContext2D, cx: number, cy: number, ink: (t: string, x: number, y: number) => void) => {
    ctx.font = spec
    if ('letterSpacing' in ctx) (ctx as any).letterSpacing = `${p.tracking}em`
    ctx.textBaseline = 'middle'

    if (p.shape === 'stack') {
      // each word on its own line, stretched to a common width: a stacked lockup
      const widths = words.map((w) => widthOf(w))
      const target = Math.max(1, ...widths)
      ctx.textAlign = 'center'
      const top = cy - (lineH * words.length) / 2
      words.forEach((w, i) => {
        ctx.save()
        ctx.translate(cx, top + lineH * (i + 0.5))
        ctx.scale(target / Math.max(1, widths[i]), 1)
        ink(w, 0, 0)
        ctx.restore()
      })
      return
    }

    if (p.shape === 'straight') {
      ctx.textAlign = p.align === 'center' ? 'center' : p.align === 'right' ? 'right' : 'left'
      const maxW = Math.max(1, ...lines.map((l) => widthOf(l || ' ')))
      const x = p.align === 'center' ? cx : p.align === 'right' ? cx + maxW / 2 : cx - maxW / 2
      const top = cy - (lineH * lines.length) / 2
      lines.forEach((l, i) => ink(l, x, top + lineH * (i + 0.5)))
      return
    }

    // curved: place each glyph explicitly on a circle. An arch bows up with the centre of
    // curvature below; a valley bows down with the centre above and the glyphs kept upright.
    ctx.textAlign = 'center'
    let angle = -sweep / 2
    chars.forEach((ch, i) => {
      const a = angle + advances[i] / (2 * R)
      let px: number
      let py: number
      let rot: number
      if (p.shape === 'valley') {
        px = cx + R * Math.sin(a)
        py = cy - R + R * Math.cos(a)
        rot = -a
      } else {
        // arch, and the full ring, both curve around a centre below the middle of the line
        px = cx + R * Math.sin(a)
        py = cy + R - R * Math.cos(a)
        rot = a
      }
      ctx.save()
      ctx.translate(px, py)
      ctx.rotate(rot)
      ink(ch, 0, 0)
      ctx.restore()
      angle += advances[i] / R
    })
  }

  // a working canvas sized to the layout (plus room for outline and shadow), trimmed afterwards to
  // what was actually inked: this keeps every shape tight without an analytic bounding box
  const margin = Math.ceil(FONT_PX * 1.5 + strokePx * 2 + Math.abs(sx) + Math.abs(sy) + sb * 3)
  let bw: number
  let bh: number
  let cx: number
  let cy: number
  if (p.shape === 'straight' || p.shape === 'stack') {
    const n = p.shape === 'stack' ? Math.max(1, words.length) : lines.length
    const maxW = p.shape === 'stack' ? Math.max(1, ...words.map((w) => widthOf(w))) : Math.max(1, ...lines.map((l) => widthOf(l || ' ')))
    bw = Math.ceil(maxW + margin * 2)
    bh = Math.ceil(lineH * n + margin * 2)
    cx = bw / 2
    cy = bh / 2
  } else {
    // the glyphs sit on a circle of radius R; centre that circle on the working canvas
    bw = bh = Math.ceil(2 * R + margin * 2)
    cx = bw / 2
    cy = p.shape === 'valley' ? bh / 2 + R : bh / 2 - R
  }
  const MAX = 8192
  if (bw > MAX || bh > MAX) throw new Error('that is too much text for one piece; split it into two')
  const ink = document.createElement('canvas')
  ink.width = bw
  ink.height = bh
  const ictx = ink.getContext('2d')!
  if (strokePx > 0) {
    ictx.strokeStyle = p.strokeColor || '#ffffff'
    ictx.lineJoin = 'round'
    // with a fill on top only the outer half shows, so double it to get the thickness asked for
    ictx.lineWidth = p.fill !== false ? strokePx * 2 : strokePx
    draw(ictx, cx, cy, (t, x, y) => ictx.strokeText(t, x, y))
  }
  if (p.fill !== false || strokePx <= 0) {
    // outline-only needs an outline to exist; without one the face is filled after all
    ictx.fillStyle = p.color
    draw(ictx, cx, cy, (t, x, y) => ictx.fillText(t, x, y))
  }
  const big = document.createElement('canvas')
  big.width = bw
  big.height = bh
  const bctx = big.getContext('2d', { willReadFrequently: true })!
  if (shadowOn) {
    // the shadow is cast by the finished lettering as one layer, so it falls behind every letter
    bctx.shadowColor = p.shadowColor || '#000000'
    bctx.shadowOffsetX = sx
    bctx.shadowOffsetY = sy
    bctx.shadowBlur = sb
  }
  bctx.drawImage(ink, 0, 0)
  bctx.shadowColor = 'transparent'
  const data = bctx.getImageData(0, 0, bw, bh).data
  let x0 = bw, y0 = bh, x1 = 0, y1 = 0
  for (let y = 0; y < bh; y++) {
    const row = y * bw * 4 + 3
    for (let x = 0; x < bw; x++) {
      if (data[row + x * 4] > 4) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
    }
  }
  if (x1 < x0 || y1 < y0) {
    x0 = 0; y0 = 0; x1 = 1; y1 = 1
  }
  const pad = Math.round(FONT_PX * (p.box ? Math.max(0, p.boxPad ?? 0.3) : 0.16))
  const c = document.createElement('canvas')
  c.width = x1 - x0 + 1 + pad * 2
  c.height = y1 - y0 + 1 + pad * 2
  const cctx = c.getContext('2d')!
  if (p.box) {
    cctx.fillStyle = p.boxColor || '#f3f1e8'
    const r = Math.min(c.width, c.height) / 2
    cctx.beginPath()
    cctx.roundRect(0, 0, c.width, c.height, Math.min(r, Math.max(0, p.boxRadius ?? 0) * FONT_PX))
    cctx.fill()
  }
  cctx.drawImage(big, x0 - pad, y0 - pad, c.width, c.height, 0, 0, c.width, c.height)

  if (p.effect && p.effect !== 'none') {
    if (p.effect === 'halftone') {
      // halftone lives in its own module rather than the shared texture table
      const ht = { on: true, cell: 10, angle: 22, shape: 'dot' as const, gain: 1.15, ink: p.color, paper: 'transparent', invert: false }
      return renderScreen(computeScreen(c, ht, c.width), ht)
    }
    const params: TextureParams = { ...TEXTURE_DEFAULTS, paper: 'transparent', ink: p.color }
    return applyTexture(p.effect, c, params, c.width, 1)
  }
  return c
}
