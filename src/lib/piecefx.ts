// Print effects on a canvas piece. The piece keeps its plain source and a recipe (which effects, in
// what order, with what settings); the look is rendered from those on demand. That keeps it
// editable later, lets one recipe be shared across several layers, and lets the export run the
// effects again on the full-resolution source instead of enlarging a preview.
import { computeScreen, renderScreen, type HalftoneParams } from './halftone'
import { TEXTURE_DEFAULTS, applyTexture, type EffectKind, type TextureParams } from './textures'

export interface PieceFx {
  stack: EffectKind[] // applied in this order
  tex: TextureParams // shared by every effect except halftone
  ht: HalftoneParams
}

export const FX_HT_DEFAULTS: HalftoneParams = { on: true, cell: 8, angle: 22, shape: 'dot', gain: 1.15, ink: '#141414', paper: 'transparent', invert: false }

// Pieces sit on the canvas background, so the paper starts out clear rather than a filled box.
export const FX_DEFAULTS: PieceFx = { stack: [], tex: { ...TEXTURE_DEFAULTS, paper: 'transparent' }, ht: { ...FX_HT_DEFAULTS } }

export const hasFx = (fx?: PieceFx | null): fx is PieceFx => !!fx && fx.stack.length > 0

// Effect sizes (dot pitch, grain, line spacing) are tuned in the editor against an 1800px preview.
// On the canvas they are measured against the artboard instead of the piece: a 1000-unit-wide
// canvas counts as that 1800px, so the same halftone has the same dot size on every layer however
// large each one is placed.
export const fxRefWidth = (scale: number) => Math.max(40, 900 * scale)

export function applyFx(base: HTMLCanvasElement, fx: PieceFx, refWidth: number): HTMLCanvasElement {
  let cur = base
  for (const k of fx.stack) {
    cur = k === 'halftone' ? renderScreen(computeScreen(cur, fx.ht, refWidth), fx.ht) : applyTexture(k, cur, fx.tex, refWidth, 1)
  }
  return cur
}

// A short stand-in for an image source, for telling renders apart. Long data: URLs are hashed in
// full. (They used to be told apart by their length and their two ends, but two drawings of the
// same shape in different colours can match on all three, and the second was then never redrawn.)
const ids = new Map<string, string>()
export function srcId(src: string): string {
  if (src.length <= 200) return src
  let id = ids.get(src)
  if (!id) {
    let a = 0x811c9dc5
    let b = 0x1505
    for (let i = 0; i < src.length; i++) {
      const c = src.charCodeAt(i)
      a = Math.imul(a ^ c, 0x01000193)
      b = (Math.imul(b, 33) + c) | 0
    }
    id = `${src.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`
    if (ids.size > 200) ids.clear()
    ids.set(src, id)
  }
  return id
}

// identifies a rendered result: same key, same pixels
export function fxKey(src: string, mask: string | undefined, fx: PieceFx, scale: number): string {
  return `${srcId(src)}|${mask ? srcId(mask) : ''}|${scale.toFixed(2)}|${JSON.stringify(fx)}`
}
