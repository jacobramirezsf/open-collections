// Simple shapes as canvas artwork. Like lettering, a shape is drawn to an image and kept with the
// settings it was drawn from, so it stays editable, and being an image it takes the same print
// effects, blending, erasing and layering as everything else on the canvas.
export type ShapeKind = 'rect' | 'ellipse' | 'triangle' | 'polygon' | 'star' | 'heart' | 'line' | 'arrow'

export const SHAPES: { kind: ShapeKind; label: string }[] = [
  { kind: 'rect', label: 'Rectangle' },
  { kind: 'ellipse', label: 'Circle' },
  { kind: 'triangle', label: 'Triangle' },
  { kind: 'polygon', label: 'Polygon' },
  { kind: 'star', label: 'Star' },
  { kind: 'heart', label: 'Heart' },
  { kind: 'line', label: 'Line' },
  { kind: 'arrow', label: 'Arrow' },
]

export interface ShapeProps {
  kind: ShapeKind
  filled: boolean
  fill: string
  strokeW: number // outline thickness as a fraction of the shorter side; 0 is none. For a line, its thickness against its length.
  stroke: string
  radius: number // rectangle corners, 0 (square) to 0.5 (fully round), against the shorter side
  sides: number // polygon sides, or star points
  inner: number // star: how deep the notches go, as the inner radius over the outer
  ratio: number // width over height
}

export const SHAPE_DEFAULTS: ShapeProps = { kind: 'rect', filled: true, fill: '#e4572e', strokeW: 0, stroke: '#141414', radius: 0, sides: 5, inner: 0.45, ratio: 1 }

// a line or arrow is all stroke: its proportions come from its thickness, not from `ratio`
export const isLinear = (k: ShapeKind) => k === 'line' || k === 'arrow'

const LONG = 1200 // longest side of the render, in pixels; the piece is scaled on the canvas

// points of a regular polygon or star, stretched to touch all four sides of a w × h box
function ring(n: number, inner: number | null, x: number, y: number, w: number, h: number): [number, number][] {
  const pts: [number, number][] = []
  const count = inner === null ? n : n * 2
  for (let i = 0; i < count; i++) {
    const r = inner !== null && i % 2 ? inner : 1
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / count
    pts.push([Math.cos(a) * r, Math.sin(a) * r])
  }
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  const x0 = Math.min(...xs)
  const y0 = Math.min(...ys)
  const sw = Math.max(...xs) - x0 || 1
  const sh = Math.max(...ys) - y0 || 1
  return pts.map(([px, py]) => [x + ((px - x0) / sw) * w, y + ((py - y0) / sh) * h])
}

// the outline of a shape inside the box (x, y, w, h)
function trace(ctx: CanvasRenderingContext2D, p: ShapeProps, x: number, y: number, w: number, h: number) {
  ctx.beginPath()
  if (p.kind === 'rect') {
    ctx.roundRect(x, y, w, h, Math.max(0, Math.min(0.5, p.radius)) * Math.min(w, h))
    return
  }
  if (p.kind === 'ellipse') {
    ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2)
    return
  }
  if (p.kind === 'heart') {
    const cx = x + w / 2
    ctx.moveTo(cx, y + h)
    ctx.bezierCurveTo(x - w * 0.08, y + h * 0.62, x + w * 0.02, y - h * 0.02, x + w * 0.27, y)
    ctx.bezierCurveTo(x + w * 0.4, y, cx, y + h * 0.1, cx, y + h * 0.26)
    ctx.bezierCurveTo(cx, y + h * 0.1, x + w * 0.6, y, x + w * 0.73, y)
    ctx.bezierCurveTo(x + w * 0.98, y - h * 0.02, x + w * 1.08, y + h * 0.62, cx, y + h)
    ctx.closePath()
    return
  }
  const n = p.kind === 'triangle' ? 3 : Math.max(3, Math.min(24, Math.round(p.sides)))
  const pts = ring(n, p.kind === 'star' ? Math.max(0.1, Math.min(0.95, p.inner)) : null, x, y, w, h)
  pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)))
  ctx.closePath()
}

export function renderShape(raw: ShapeProps): HTMLCanvasElement {
  const p = { ...SHAPE_DEFAULTS, ...raw }
  const c = document.createElement('canvas')
  if (isLinear(p.kind)) {
    // drawn left to right; turn the piece on the canvas to point it anywhere
    const t = Math.max(2, Math.max(0.004, p.strokeW || 0.02) * LONG)
    const head = p.kind === 'arrow' ? t * 4.2 : 0
    c.width = LONG
    c.height = Math.ceil(Math.max(t, head))
    const ctx = c.getContext('2d')!
    const mid = c.height / 2
    ctx.fillStyle = p.stroke
    ctx.fillRect(0, mid - t / 2, LONG - head * 0.8, t)
    if (head) {
      ctx.beginPath()
      ctx.moveTo(LONG, mid)
      ctx.lineTo(LONG - head, mid - head / 2)
      ctx.lineTo(LONG - head, mid + head / 2)
      ctx.closePath()
      ctx.fill()
    }
    return c
  }
  const ratio = Math.max(0.05, Math.min(20, p.ratio || 1))
  c.width = Math.round(ratio >= 1 ? LONG : LONG * ratio)
  c.height = Math.round(ratio >= 1 ? LONG / ratio : LONG)
  const ctx = c.getContext('2d')!
  const short = Math.min(c.width, c.height)
  const drawn = p.filled || p.strokeW > 0
  const sw = (drawn ? Math.max(0, Math.min(0.45, p.strokeW)) : 0.04) * short // nothing chosen: show a thin outline rather than an invisible piece
  // the outline is kept inside the box, so the piece is exactly as big as the shape looks
  trace(ctx, p, sw / 2, sw / 2, c.width - sw, c.height - sw)
  if (p.filled) {
    ctx.fillStyle = p.fill
    ctx.fill()
  }
  if (sw > 0) {
    ctx.strokeStyle = p.stroke
    ctx.lineWidth = sw
    ctx.lineJoin = 'round'
    ctx.stroke()
  }
  return c
}
