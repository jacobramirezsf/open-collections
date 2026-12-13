// Erase & restore (mask refinement): paint away parts of an image or paint the original back,
// with a soft brush or a magic wand (tap a colour to take that whole area), deep pinch-zoom,
// invert / soften / shrink / expand, and undo — the manual
// mask workflow from collage apps, done non-destructively over the pristine original.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

const WORK_MAX = 2200
const LOUPE = 128 // px across: the magnifier shown above a finger while it paints
const UNDO_CAP = 15

// Erasing a canvas layer in place: the layer is shown where it sits on the canvas (turned, flipped
// and stretched the same way) with the layers under and over it drawn around it, so the brush can
// follow what the other layers are doing. Only this layer is ever painted.
export interface MaskContext {
  // image pixel → world: the layer's rotation, flip and stretch, as a CSS matrix(a, b, c, d)
  matrix: [number, number, number, number]
  below: ReactNode // positioned in world coordinates (image pixel 0,0 is the world origin)
  above: ReactNode
  blend?: string // the layer's own blend mode and opacity, so it looks the way it does on the canvas
  opacity?: number
}

interface Props {
  original: HTMLCanvasElement // pristine RGB source
  current: HTMLCanvasElement // current image (its alpha seeds the mask)
  display?: HTMLCanvasElement // what to show while painting, when the layer is drawn through effects
  context?: MaskContext
  // Keeping the erasing separate from the image: start from this mask (its alpha is what shows)
  // and hand the finished mask back, leaving the image itself untouched so it can be restored later.
  seedMask?: HTMLCanvasElement | null
  onApplyMask?: (mask: HTMLCanvasElement) => void
  onApply: (result: HTMLCanvasElement) => void
  onClose: () => void
}

const CONTEXT_KEY = 'open-collections:erase-in-place'

const IDENTITY: [number, number, number, number] = [1, 0, 0, 1]

// the size an image is painted at inside the tool
export function maskWorkSize(src: { width: number; height: number }): { w: number; h: number } {
  const k = Math.min(1, WORK_MAX / Math.max(src.width, src.height))
  return { w: Math.max(1, Math.round(src.width * k)), h: Math.max(1, Math.round(src.height * k)) }
}

function scaled(src: HTMLCanvasElement, max: number): HTMLCanvasElement {
  const k = Math.min(1, max / Math.max(src.width, src.height))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(src.width * k))
  c.height = Math.max(1, Math.round(src.height * k))
  c.getContext('2d')!.drawImage(src, 0, 0, c.width, c.height)
  return c
}

function cloneCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = src.width
  c.height = src.height
  c.getContext('2d')!.drawImage(src, 0, 0)
  return c
}

// Magic wand: every pixel whose colour is within `tol` (largest channel difference, 0–255) of the
// colour under the tap. Contiguous keeps only the area connected to the tap; otherwise it takes
// that colour wherever it appears. Returns a white canvas whose alpha is the selection. Pixels just
// outside the edge get partial alpha by how close their colour is, so the cut is not stair-stepped
// and the antialiased fringe between a subject and a flat background goes with the background.
function wandSelect(img: ImageData, sx: number, sy: number, tol: number, contiguous: boolean): HTMLCanvasElement | null {
  const { width: w, height: h, data: d } = img
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return null
  // the reference is the average of the 3×3 under the tap, so one noisy pixel does not decide it
  let r0 = 0, g0 = 0, b0 = 0, n = 0
  for (let y = Math.max(0, sy - 1); y <= Math.min(h - 1, sy + 1); y++) {
    for (let x = Math.max(0, sx - 1); x <= Math.min(w - 1, sx + 1); x++) {
      const i = (y * w + x) * 4
      r0 += d[i]; g0 += d[i + 1]; b0 += d[i + 2]; n++
    }
  }
  r0 /= n; g0 /= n; b0 /= n
  const diff = (p: number) => {
    const i = p * 4
    return Math.max(Math.abs(d[i] - r0), Math.abs(d[i + 1] - g0), Math.abs(d[i + 2] - b0))
  }
  const sel = new Uint8Array(w * h) // alpha of the selection
  if (contiguous) {
    const stack = new Int32Array(w * h)
    let top = 0
    const seed = sy * w + sx
    sel[seed] = 255
    stack[top++] = seed
    while (top) {
      const p = stack[--top]
      const x = p % w
      if (x > 0 && !sel[p - 1] && diff(p - 1) <= tol) { sel[p - 1] = 255; stack[top++] = p - 1 }
      if (x < w - 1 && !sel[p + 1] && diff(p + 1) <= tol) { sel[p + 1] = 255; stack[top++] = p + 1 }
      if (p >= w && !sel[p - w] && diff(p - w) <= tol) { sel[p - w] = 255; stack[top++] = p - w }
      if (p < w * (h - 1) && !sel[p + w] && diff(p + w) <= tol) { sel[p + w] = 255; stack[top++] = p + w }
    }
  } else {
    for (let p = 0; p < w * h; p++) if (diff(p) <= tol) sel[p] = 255
  }
  // feather: the ring of pixels touching the selection
  const ramp = tol + 12
  const edge: number[] = []
  for (let p = 0; p < w * h; p++) {
    if (sel[p]) continue
    const x = p % w
    if ((x > 0 && sel[p - 1] === 255) || (x < w - 1 && sel[p + 1] === 255) || (p >= w && sel[p - w] === 255) || (p < w * (h - 1) && sel[p + w] === 255)) edge.push(p)
  }
  for (const p of edge) sel[p] = Math.max(0, Math.round(255 * (1 - (diff(p) - tol) / ramp)))
  const out = document.createElement('canvas')
  out.width = w
  out.height = h
  const oc = out.getContext('2d')!
  const od = oc.createImageData(w, h)
  for (let p = 0; p < w * h; p++) {
    if (!sel[p]) continue
    const i = p * 4
    od.data[i] = od.data[i + 1] = od.data[i + 2] = 255
    od.data[i + 3] = sel[p]
  }
  oc.putImageData(od, 0, 0)
  return out
}

export default function MaskTool({ original, current, display, context, seedMask, onApplyMask, onApply, onClose }: Props) {
  const stageRef = useRef<HTMLDivElement>(null)
  const worldRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<HTMLCanvasElement>(null)
  // image pixel → world. Without a canvas around it the image is simply upright.
  const M = context?.matrix ?? IDENTITY
  const det = M[0] * M[3] - M[1] * M[2] || 1
  const Mi: [number, number, number, number] = [M[3] / det, -M[1] / det, -M[2] / det, M[0] / det]
  const [around, setAround] = useState(() => {
    try { return localStorage.getItem(CONTEXT_KEY) !== 'off' } catch { return true }
  })
  const showAround = !!context && around
  const baseRef = useRef<HTMLCanvasElement | null>(null)
  const maskRef = useRef<HTMLCanvasElement | null>(null)
  const initialMask = useRef<HTMLCanvasElement | null>(null)
  const tf = useRef({ z: 1, tx: 0, ty: 0 }) // image → screen: s = t + z·p
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const stroke = useRef<null | { last: { x: number; y: number }; before: HTMLCanvasElement }>(null)
  const pinch = useRef<null | { dist: number; cx: number; cy: number; z: number; tx: number; ty: number }>(null)
  const raf = useRef(0)
  const spaceHeld = useRef(false)
  const undoStack = useRef<Blob[]>([])
  const redoStack = useRef<Blob[]>([])

  const basePixels = useRef<ImageData | null>(null) // read once, on the first wand tap
  const wandDown = useRef<null | { id: number; x: number; y: number }>(null)
  // the last wand tap, kept so the tolerance slider can redo it in place instead of stacking taps
  const lastWand = useRef<null | { x: number; y: number; before: HTMLCanvasElement; mode: 'erase' | 'restore' }>(null)
  const loupeRef = useRef<HTMLCanvasElement>(null)
  const loupeAt = useRef<null | { cx: number; cy: number }>(null) // finger position while the loupe is up

  const [mode, setMode] = useState<'erase' | 'restore'>('erase')
  const [tool, setTool] = useState<'brush' | 'wand'>('brush')
  const [tolerance, setTolerance] = useState(24) // 0–255, largest channel difference
  const [contiguous, setContiguous] = useState(true)
  const [size, setSize] = useState(44) // screen px
  const [soft, setSoft] = useState(0.55) // 0 hard … 1 soft
  const [histLen, setHistLen] = useState({ u: 0, r: 0 })
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null)
  const [workWidth, setWorkWidth] = useState(0) // the size the brush actually paints at
  const [loupePos, setLoupePos] = useState<{ left: number; top: number } | null>(null)
  const [wandLive, setWandLive] = useState(false) // a wand tap the slider can still adjust
  // read by the draw loop, which outlives any one render
  const live = useRef({ mode, tool, size })
  live.current = { mode, tool, size }

  // ---- setup ----
  useEffect(() => {
    let base = scaled(original, WORK_MAX)
    if (display) {
      // same working size as the source, showing the layer as it is drawn on the canvas
      const shown = document.createElement('canvas')
      shown.width = base.width
      shown.height = base.height
      shown.getContext('2d')!.drawImage(display, 0, 0, shown.width, shown.height)
      base = shown
    }
    baseRef.current = base
    setWorkWidth(base.width)
    // seed the mask from the current image's alpha (white where visible, transparent where erased)
    const mask = document.createElement('canvas')
    mask.width = base.width
    mask.height = base.height
    const mc = mask.getContext('2d')!
    mc.drawImage(seedMask || current, 0, 0, mask.width, mask.height)
    mc.globalCompositeOperation = 'source-in'
    mc.fillStyle = '#fff'
    mc.fillRect(0, 0, mask.width, mask.height)
    mc.globalCompositeOperation = 'source-over'
    maskRef.current = mask
    initialMask.current = cloneCanvas(mask)
    const view = viewRef.current!
    view.width = base.width
    view.height = base.height
    // fit into the stage
    const st = stageRef.current!.getBoundingClientRect()
    // the image's footprint in world coordinates, once turned and stretched
    const xs = [0, M[0] * base.width, M[2] * base.height, M[0] * base.width + M[2] * base.height]
    const ys = [0, M[1] * base.width, M[3] * base.height, M[1] * base.width + M[3] * base.height]
    const bx = Math.min(...xs)
    const by = Math.min(...ys)
    const bw = Math.max(...xs) - bx
    const bh = Math.max(...ys) - by
    // with the canvas around it, leave room to see what the layer sits against
    const room = context ? 0.72 : 1
    const z = Math.min((st.width - 24) / bw, (st.height - 24) / bh) * room
    tf.current = { z, tx: (st.width - bw * z) / 2 - bx * z, ty: (st.height - bh * z) / 2 - by * z }
    applyTf()
    compose()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const applyTf = () => {
    const v = worldRef.current
    if (!v) return
    const { z, tx, ty } = tf.current
    v.style.transform = `translate(${tx}px, ${ty}px) scale(${z})`
  }

  const compose = useCallback(() => {
    cancelAnimationFrame(raf.current)
    raf.current = requestAnimationFrame(() => {
      const v = viewRef.current
      const base = baseRef.current
      const mask = maskRef.current
      if (!v || !base || !mask) return
      const ctx = v.getContext('2d')!
      ctx.clearRect(0, 0, v.width, v.height)
      ctx.drawImage(base, 0, 0)
      ctx.globalCompositeOperation = 'destination-in'
      ctx.drawImage(mask, 0, 0)
      if (live.current.mode === 'restore') {
        // a faint ghost of what was removed, so you can see what there is to bring back
        ctx.globalCompositeOperation = 'destination-over'
        ctx.globalAlpha = 0.3
        ctx.drawImage(base, 0, 0)
        ctx.globalAlpha = 1
      }
      ctx.globalCompositeOperation = 'source-over'
      drawLoupe()
    })
  }, [])
  useEffect(() => {
    compose()
  }, [mode, compose])

  // ---- loupe: on touch the finger hides the very spot being edited, so show it enlarged nearby ----
  const drawLoupe = () => {
    const at = loupeAt.current
    const c = loupeRef.current
    const v = viewRef.current
    const stage = stageRef.current
    if (!at || !c || !v || !stage) return
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    if (c.width !== LOUPE * dpr) c.width = c.height = LOUPE * dpr
    const r = stage.getBoundingClientRect()
    const { z, tx, ty } = tf.current
    // the finger's position in world coordinates
    const px = (at.cx - r.left - tx) / z
    const py = (at.cy - r.top - ty) / z
    const { tool, size } = live.current
    // enough magnification to see the edge, but never so much that the brush outgrows the glass
    const mag = tool === 'brush' ? Math.max(1.25, Math.min(3, (LOUPE * 0.7) / size)) : 2.5
    const k = z * mag * dpr
    const ctx = c.getContext('2d')!
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, c.width, c.height)
    ctx.setTransform(k * M[0], k * M[1], k * M[2], k * M[3], c.width / 2 - px * k, c.height / 2 - py * k)
    ctx.imageSmoothingEnabled = z * mag < 3
    ctx.drawImage(v, 0, 0)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const mid = LOUPE / 2
    const mark = (color: string, width: number) => {
      ctx.strokeStyle = color
      ctx.lineWidth = width
      ctx.beginPath()
      if (tool === 'brush') {
        ctx.arc(mid, mid, (size * mag) / 2, 0, Math.PI * 2)
      } else {
        ctx.moveTo(mid - 9, mid); ctx.lineTo(mid - 3, mid); ctx.moveTo(mid + 3, mid); ctx.lineTo(mid + 9, mid)
        ctx.moveTo(mid, mid - 9); ctx.lineTo(mid, mid - 3); ctx.moveTo(mid, mid + 3); ctx.lineTo(mid, mid + 9)
      }
      ctx.stroke()
    }
    mark('rgba(255,255,255,0.9)', 3.5)
    mark('rgba(20,20,20,0.9)', 1.5)
  }

  // above the finger; beside it when the finger is too near the top for that
  const showLoupe = (cx: number, cy: number) => {
    const r = stageRef.current!.getBoundingClientRect()
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
    let left = clamp(cx - LOUPE / 2, r.left + 8, r.right - LOUPE - 8)
    let top = cy - LOUPE - 56
    if (top < r.top + 8) {
      top = clamp(cy - LOUPE / 2, r.top + 8, r.bottom - LOUPE - 8)
      left = cx > r.left + r.width / 2 ? cx - LOUPE - 64 : cx + 64
    }
    loupeAt.current = { cx, cy }
    setLoupePos({ left, top })
  }
  const hideLoupe = () => {
    loupeAt.current = null
    setLoupePos(null)
  }

  const showOthers = (on: boolean) => {
    setAround(on)
    try { localStorage.setItem(CONTEXT_KEY, on ? 'on' : 'off') } catch { /* the choice just is not remembered */ }
  }

  // ---- history ----
  const pushUndo = useCallback((snapshot: HTMLCanvasElement) => {
    snapshot.toBlob((b) => {
      if (!b) return
      undoStack.current.push(b)
      if (undoStack.current.length > UNDO_CAP) undoStack.current.shift()
      redoStack.current = []
      setHistLen({ u: undoStack.current.length, r: 0 })
    }, 'image/png')
  }, [])

  const restoreBlob = useCallback(async (b: Blob) => {
    const bmp = await createImageBitmap(b)
    const mask = maskRef.current!
    const mc = mask.getContext('2d')!
    mc.clearRect(0, 0, mask.width, mask.height)
    mc.drawImage(bmp, 0, 0)
    bmp.close()
    compose()
  }, [compose])

  const forgetWand = () => {
    lastWand.current = null
    setWandLive(false)
  }

  const undo = useCallback(async () => {
    const b = undoStack.current.pop()
    if (!b) return
    forgetWand()
    const cur: Blob | null = await new Promise((r) => maskRef.current!.toBlob(r, 'image/png'))
    if (cur) redoStack.current.push(cur)
    await restoreBlob(b)
    setHistLen({ u: undoStack.current.length, r: redoStack.current.length })
  }, [restoreBlob])

  const redo = useCallback(async () => {
    const b = redoStack.current.pop()
    if (!b) return
    forgetWand()
    const cur: Blob | null = await new Promise((r) => maskRef.current!.toBlob(r, 'image/png'))
    if (cur) undoStack.current.push(cur)
    await restoreBlob(b)
    setHistLen({ u: undoStack.current.length, r: redoStack.current.length })
  }, [restoreBlob])

  // ---- brushing ----
  const toImage = (cx: number, cy: number) => {
    const r = stageRef.current!.getBoundingClientRect()
    const { z, tx, ty } = tf.current
    const wx = (cx - r.left - tx) / z
    const wy = (cy - r.top - ty) / z
    return { x: Mi[0] * wx + Mi[2] * wy, y: Mi[1] * wx + Mi[3] * wy }
  }

  const stamp = useCallback((x: number, y: number) => {
    const mask = maskRef.current
    if (!mask) return
    const mc = mask.getContext('2d')!
    const rad = Math.max(1.5, size / tf.current.z / 2)
    const hard = 1 - soft
    // drawn through the inverse of the layer's transform, so the brush stays round on screen even
    // when the layer is stretched or turned
    mc.save()
    mc.translate(x, y)
    mc.transform(Mi[0], Mi[1], Mi[2], Mi[3], 0, 0)
    const g = mc.createRadialGradient(0, 0, rad * Math.max(0.05, hard * 0.95), 0, 0, rad)
    g.addColorStop(0, 'rgba(255,255,255,1)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    mc.globalCompositeOperation = mode === 'erase' ? 'destination-out' : 'source-over'
    mc.fillStyle = g
    mc.beginPath()
    mc.arc(0, 0, rad, 0, Math.PI * 2)
    mc.fill()
    mc.restore()
    mc.globalCompositeOperation = 'source-over'
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, soft, mode])

  const paintTo = useCallback((x: number, y: number) => {
    const st = stroke.current
    if (!st) return
    // spaced by the brush's narrowest reach in image pixels, so a stretched layer leaves no gaps
    const squash = Math.min(Math.hypot(Mi[0], Mi[1]), Math.hypot(Mi[2], Mi[3]))
    const rad = Math.max(1.5, (size / tf.current.z / 2) * squash)
    const spacing = Math.max(0.75, rad * 0.35)
    const dx = x - st.last.x
    const dy = y - st.last.y
    const dist = Math.hypot(dx, dy)
    const steps = Math.max(1, Math.floor(dist / spacing))
    for (let i = 1; i <= steps; i++) stamp(st.last.x + (dx * i) / steps, st.last.y + (dy * i) / steps)
    st.last = { x: st.last.x + (dx * steps) / Math.max(1, steps), y: st.last.y + (dy * steps) / Math.max(1, steps) }
    if (dist > spacing) st.last = { x, y }
    compose()
  }, [size, stamp, compose])

  // ---- magic wand ----
  // Redraws the mask as it was before the tap, then takes the selection out of it (or puts it
  // back), so the same tap can be redone at another tolerance.
  const applyWand = (w: NonNullable<typeof lastWand.current>) => {
    const base = baseRef.current
    const mask = maskRef.current
    if (!base || !mask) return
    if (!basePixels.current) basePixels.current = base.getContext('2d')!.getImageData(0, 0, base.width, base.height)
    const sel = wandSelect(basePixels.current, w.x, w.y, tolerance, contiguous)
    if (!sel) return
    const mc = mask.getContext('2d')!
    mc.clearRect(0, 0, mask.width, mask.height)
    mc.drawImage(w.before, 0, 0)
    mc.globalCompositeOperation = w.mode === 'erase' ? 'destination-out' : 'source-over'
    mc.drawImage(sel, 0, 0)
    mc.globalCompositeOperation = 'source-over'
    compose()
  }

  const wandAt = (cx: number, cy: number) => {
    const base = baseRef.current
    const mask = maskRef.current
    if (!base || !mask) return
    const p = toImage(cx, cy)
    const x = Math.floor(p.x)
    const y = Math.floor(p.y)
    if (x < 0 || y < 0 || x >= base.width || y >= base.height) return
    const before = cloneCanvas(mask)
    pushUndo(before)
    lastWand.current = { x, y, before, mode }
    setWandLive(true)
    applyWand(lastWand.current)
  }

  // moving the tolerance (or the connected switch) redoes the last tap rather than needing a new one
  useEffect(() => {
    const w = lastWand.current
    if (!w) return
    const id = requestAnimationFrame(() => applyWand(w))
    return () => cancelAnimationFrame(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tolerance, contiguous])

  const onPointerDown = (e: React.PointerEvent) => {
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointers.current.size === 2) {
      // second finger: cancel any in-progress stroke, switch to pinch-zoom/pan
      if (stroke.current) {
        const before = stroke.current.before
        const mask = maskRef.current!
        const mc = mask.getContext('2d')!
        mc.clearRect(0, 0, mask.width, mask.height)
        mc.drawImage(before, 0, 0)
        stroke.current = null
        compose()
      }
      wandDown.current = null
      hideLoupe()
      const [a, b] = [...pointers.current.values()]
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, ...tf.current }
    } else if (pointers.current.size === 1) {
      if (spaceHeld.current) {
        pinch.current = { dist: 0, cx: e.clientX, cy: e.clientY, ...tf.current }
        return
      }
      if (tool === 'wand') {
        // the wand acts on release, so a second finger can still turn the touch into a pinch
        wandDown.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
        if (e.pointerType === 'touch') {
          showLoupe(e.clientX, e.clientY)
          drawLoupe()
        }
        return
      }
      forgetWand()
      if (e.pointerType === 'touch') showLoupe(e.clientX, e.clientY)
      const p = toImage(e.clientX, e.clientY)
      stroke.current = { last: p, before: cloneCanvas(maskRef.current!) }
      pushUndo(stroke.current.before)
      stamp(p.x, p.y)
      compose()
    }
  }

  const onPointerMove = (e: React.PointerEvent) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    setCursor({ x: e.clientX, y: e.clientY })
    if (loupeAt.current && pointers.current.size === 1) {
      showLoupe(e.clientX, e.clientY)
      drawLoupe()
    }
    if (pinch.current) {
      if (pointers.current.size >= 2) {
        const [a, b] = [...pointers.current.values()]
        const dist = Math.hypot(a.x - b.x, a.y - b.y)
        const cx = (a.x + b.x) / 2
        const cy = (a.y + b.y) / 2
        const p = pinch.current
        const z = Math.min(24, Math.max(0.1, (p.z * dist) / (p.dist || 1)))
        // keep the pinch midpoint fixed in image space
        const r = stageRef.current!.getBoundingClientRect()
        const ix = (p.cx - r.left - p.tx) / p.z
        const iy = (p.cy - r.top - p.ty) / p.z
        tf.current = { z, tx: cx - r.left - ix * z, ty: cy - r.top - iy * z }
        applyTf()
      } else if (spaceHeld.current && pointers.current.size === 1) {
        const p = pinch.current
        tf.current = { z: p.z, tx: p.tx + (e.clientX - p.cx), ty: p.ty + (e.clientY - p.cy) }
        applyTf()
      }
      return
    }
    if (stroke.current && pointers.current.size === 1) {
      const p = toImage(e.clientX, e.clientY)
      paintTo(p.x, p.y)
    }
  }

  const onPointerUp = (e: React.PointerEvent) => {
    const w = wandDown.current
    if (w && w.id === e.pointerId) {
      wandDown.current = null
      // it takes the spot under the pointer on release, so a finger can slide to aim with the loupe
      if (e.type === 'pointerup') wandAt(e.clientX, e.clientY)
    }
    hideLoupe()
    pointers.current.delete(e.pointerId)
    if (pointers.current.size < 2) pinch.current = spaceHeld.current && pointers.current.size === 1 ? pinch.current : null
    if (pointers.current.size === 0) stroke.current = null
  }

  // desktop: wheel zoom toward cursor; hold Space to pan
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const { z, tx, ty } = tf.current
      const nz = Math.min(24, Math.max(0.1, z * Math.exp(-e.deltaY * 0.0018)))
      const ix = (e.clientX - r.left - tx) / z
      const iy = (e.clientY - r.top - ty) / z
      tf.current = { z: nz, tx: e.clientX - r.left - ix * nz, ty: e.clientY - r.top - iy * nz }
      applyTf()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spaceHeld.current = e.type === 'keydown'
        if (e.type === 'keydown') e.preventDefault()
      }
      if (e.type === 'keydown' && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) void redo()
        else void undo()
      }
      if (e.type === 'keydown' && e.key === 'Escape') onClose()
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    return () => {
      el.removeEventListener('wheel', onWheel)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
    }
  }, [undo, redo, onClose])

  // ---- mask ops ----
  const withHistory = useCallback((fn: (mask: HTMLCanvasElement) => void) => {
    const mask = maskRef.current
    if (!mask) return
    forgetWand()
    pushUndo(cloneCanvas(mask))
    fn(mask)
    compose()
  }, [pushUndo, compose])

  const invert = () => withHistory((mask) => {
    const inv = document.createElement('canvas')
    inv.width = mask.width
    inv.height = mask.height
    const ic = inv.getContext('2d')!
    ic.fillStyle = '#fff'
    ic.fillRect(0, 0, inv.width, inv.height)
    ic.globalCompositeOperation = 'destination-out'
    ic.drawImage(mask, 0, 0)
    const mc = mask.getContext('2d')!
    mc.clearRect(0, 0, mask.width, mask.height)
    mc.drawImage(inv, 0, 0)
  })

  const soften = () => withHistory((mask) => {
    const tmp = cloneCanvas(mask)
    const mc = mask.getContext('2d')!
    mc.clearRect(0, 0, mask.width, mask.height)
    mc.filter = 'blur(1.6px)'
    mc.drawImage(tmp, 0, 0)
    mc.filter = 'none'
  })

  const morph = (grow: boolean) => withHistory((mask) => {
    // blur, then push the soft alpha through a steep ramp: low threshold grows the mask,
    // high threshold chokes it
    const mc = mask.getContext('2d')!
    const tmp = cloneCanvas(mask)
    mc.clearRect(0, 0, mask.width, mask.height)
    mc.filter = 'blur(2.5px)'
    mc.drawImage(tmp, 0, 0)
    mc.filter = 'none'
    const img = mc.getImageData(0, 0, mask.width, mask.height)
    const d = img.data
    const t = grow ? 74 : 182
    for (let i = 3; i < d.length; i += 4) {
      d[i] = Math.max(0, Math.min(255, (d[i] - t) * 6 + 128))
    }
    mc.putImageData(img, 0, 0)
  })

  const reset = () => withHistory((mask) => {
    const mc = mask.getContext('2d')!
    mc.clearRect(0, 0, mask.width, mask.height)
    mc.drawImage(initialMask.current!, 0, 0)
  })

  const restoreAll = () => withHistory((mask) => {
    const mc = mask.getContext('2d')!
    mc.fillStyle = '#fff'
    mc.fillRect(0, 0, mask.width, mask.height)
  })

  // Painting happens at a working size so the brush stays responsive, but the result is applied to
  // the full-resolution original: erasing part of a picture should not shrink the rest of it.
  const apply = () => {
    const mask = maskRef.current
    if (!mask) return
    if (onApplyMask) {
      onApplyMask(cloneCanvas(mask))
      return
    }
    const out = document.createElement('canvas')
    out.width = original.width
    out.height = original.height
    const ctx = out.getContext('2d')!
    ctx.drawImage(original, 0, 0)
    ctx.globalCompositeOperation = 'destination-in'
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(mask, 0, 0, out.width, out.height)
    ctx.globalCompositeOperation = 'source-over'
    onApply(out)
  }

  return (
    <div className="mask-tool" role="dialog" aria-modal="true">
      <div className="vtop">
        <button className="btn" onClick={onClose}>Cancel</button>
        <strong style={{ fontSize: 13 }}>Erase &amp; restore</strong>
        <span style={{ flex: 1 }} />
        <button className="btn small" onClick={() => void undo()} disabled={!histLen.u} aria-label="Undo">↩</button>
        <button className="btn small" onClick={() => void redo()} disabled={!histLen.r} aria-label="Redo">↪</button>
        <button className="btn primary" onClick={apply}>Apply</button>
      </div>
      <div
        className="mask-stage"
        ref={stageRef}
        style={{ touchAction: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => setCursor(null)}
      >
        <div ref={worldRef} className="mask-world">
          {showAround && context!.below}
          <canvas
            ref={viewRef}
            className="mask-view"
            style={{
              transform: `matrix(${M[0]}, ${M[1]}, ${M[2]}, ${M[3]}, 0, 0)`,
              mixBlendMode: (showAround && context!.blend && context!.blend !== 'normal' ? context!.blend : undefined) as React.CSSProperties['mixBlendMode'],
              opacity: showAround ? context!.opacity ?? 1 : 1,
            }}
          />
          {showAround && context!.above}
        </div>
        <canvas ref={loupeRef} className="mask-loupe" style={{ width: LOUPE, height: LOUPE, left: loupePos?.left, top: loupePos?.top, display: loupePos ? 'block' : 'none' }} />
        {cursor && tool === 'brush' && (
          <div
            className="brush-ring"
            style={{ width: size, height: size, left: cursor.x - size / 2, top: cursor.y - size / 2 }}
          />
        )}
      </div>
      <div className="mask-dock">
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <div className="seg">
            <button type="button" className={tool === 'brush' ? 'active' : ''} onClick={() => setTool('brush')}>Brush</button>
            <button type="button" className={tool === 'wand' ? 'active' : ''} onClick={() => setTool('wand')} title="Tap a colour to erase or restore that whole area">Magic wand</button>
          </div>
          <div className="seg">
            <button type="button" className={mode === 'erase' ? 'active' : ''} onClick={() => setMode('erase')}>Erase</button>
            <button type="button" className={mode === 'restore' ? 'active' : ''} onClick={() => setMode('restore')}>Restore</button>
          </div>
          {context && (
            <div className="seg" title="Show the rest of the canvas while you erase. Only this layer is erased either way.">
              <button type="button" className={around ? 'active' : ''} onClick={() => showOthers(true)}>On canvas</button>
              <button type="button" className={!around ? 'active' : ''} onClick={() => showOthers(false)}>This layer only</button>
            </div>
          )}
          <div className="chips" style={{ margin: 0 }}>
            <button className="btn small" onClick={invert}>Invert</button>
            <button className="btn small" onClick={soften}>Soften</button>
            <button className="btn small" onClick={() => morph(false)}>Shrink</button>
            <button className="btn small" onClick={() => morph(true)}>Expand</button>
            <button className="btn small" onClick={reset} title="Back to how it was when you opened this">Reset</button>
            {onApplyMask && <button className="btn small" onClick={restoreAll} title="Bring back everything that has been erased from this layer">Restore all</button>}
          </div>
        </div>
        {tool === 'brush' ? (
          <div className="controls-wrap" style={{ marginTop: 8 }}>
            <label className="slider">
              <span className="label">Brush size · {size}px</span>
              <input type="range" min={10} max={140} step={2} value={size} onChange={(e) => setSize(Number(e.target.value))} />
            </label>
            <label className="slider">
              <span className="label">Softness · {Math.round(soft * 100)}%</span>
              <input type="range" min={0} max={1} step={0.05} value={soft} onChange={(e) => setSoft(Number(e.target.value))} />
            </label>
          </div>
        ) : (
          <div className="controls-wrap" style={{ marginTop: 8, alignItems: 'end' }}>
            <label className="slider">
              <span className="label">Tolerance · {tolerance}</span>
              <input type="range" min={0} max={120} step={1} value={tolerance} onChange={(e) => setTolerance(Number(e.target.value))} />
            </label>
            <label className="check" style={{ height: 30 }} title="On: only the area connected to where you tap. Off: that colour everywhere in the image.">
              <input type="checkbox" checked={contiguous} onChange={(e) => setContiguous(e.target.checked)} /> Connected area only
            </label>
          </div>
        )}
        <p className="faint" style={{ fontSize: 11, margin: '6px 0 0' }}>
          {tool === 'brush'
            ? 'One finger paints · pinch to zoom in close · on desktop scroll zooms, hold space to pan. '
            : wandLive
              ? 'Move the tolerance to grow or shrink that last tap; it updates as you drag. Tap again for the next area. '
              : `Tap a colour to ${mode} everything close to it, then adjust the tolerance to fit. On a phone, slide your finger to aim before lifting. `}
          {onApplyMask
            ? 'Nothing is removed for good: open this again any time and use Restore to paint erased parts back.'
            : `Edits run at ${workWidth}px for speed; Apply writes them back onto the full ${original.width} × ${original.height}px image.`}
        </p>
      </div>
    </div>
  )
}
