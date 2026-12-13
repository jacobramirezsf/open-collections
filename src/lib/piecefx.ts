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

// identifies a rendered result: same key, same pixels
export function fxKey(src: string, fx: PieceFx, scale: number): string {
  // long data URLs are told apart by their length and both ends rather than hashed whole
  const s = src.length > 200 ? `${src.length}:${src.slice(0, 48)}:${src.slice(-48)}` : src
  return `${s}|${scale.toFixed(2)}|${JSON.stringify(fx)}`
}
