// Canvas studio (mobile-first): arrange saved edits, board items and uploads on one artboard —
// drag to move, pinch to scale/rotate, layer strip, paper backgrounds, undo, export/share.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { boardStore, type Board } from '../lib/boards'
import { IDB_PREFIX, putBlob } from '../lib/blobstore'
import { BLEND_MODES, canvasStore, isMissingSrc, pieceSize, type CanvasSaveState, type CanvasSize, rememberCanvas, type BlendMode, type CanvasDoc, type CanvasPiece } from '../lib/canvas'
import { FONT_PX, TEXT_DEFAULTS, loadCustomFonts, renderTextPiece, type TextProps } from '../lib/textpiece'
import { FX_DEFAULTS, FX_HT_DEFAULTS, applyFx, fxKey, fxRefWidth, hasFx, srcId, type PieceFx } from '../lib/piecefx'
import { TEXTURE_DEFAULTS, effectDef } from '../lib/textures'
import MaskTool, { maskWorkSize, type MaskContext } from './MaskTool'
import FxPanel from './CanvasFx'
import TextPanel from './TextPanel'
import ShapePanel from './ShapePanel'
import { EyedropContext } from './ColorInput'
import { SHAPE_DEFAULTS, isLinear, renderShape, type ShapeProps } from '../lib/shapepiece'
import BackgroundPicker, { backgroundImageUrl, backgroundLabel, isContainedBackground, isSheetValue } from './BackgroundPicker'
import { isLocalUrl, proxyImageUrl, uploadEdit } from '../lib/api'
import { saveImage } from '../lib/save'
import { withDpi } from '../lib/pngdpi'
import { onAuthChange } from '../lib/account'
import { useBodyLock } from './Panels'
import { ToolIntro, markToolIntroSeen, toolIntroSeen } from './Intro'
import type { Item } from '../../shared/types'

const CANVAS_W = 1000 // internal units; height = CANVAS_W / aspect

// Enlarging a small source in one jump gives mush; doubling repeatedly with smoothing on keeps far
// more of the weave and stitching, which matters because the garment photographs are only ~750px.
function upscale(img: CanvasImageSource, tw: number, th: number): HTMLCanvasElement {
  let w = (img as HTMLImageElement).naturalWidth || (img as HTMLCanvasElement).width
  let h = (img as HTMLImageElement).naturalHeight || (img as HTMLCanvasElement).height
  let cur: CanvasImageSource = img
  while (w * 2 <= tw) {
    w = Math.min(tw, w * 2)
    h = Math.min(th, h * 2)
    const step = document.createElement('canvas')
    step.width = w
    step.height = h
    const sc = step.getContext('2d')!
    sc.imageSmoothingQuality = 'high'
    sc.drawImage(cur, 0, 0, w, h)
    cur = step
  }
  if (cur === img) {
    const one = document.createElement('canvas')
    one.width = w
    one.height = h
    one.getContext('2d')!.drawImage(img, 0, 0, w, h)
    return one
  }
  return cur as HTMLCanvasElement
}
const isTouch = () => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((ok) => {
    const im = new Image()
    if (!isLocalUrl(url)) im.crossOrigin = 'anonymous'
    im.onload = () => ok(im)
    im.onerror = () => ok(null)
    im.src = url
  })
}

// an image as a canvas `w` pixels wide, keeping its own proportions
function toWidth(img: HTMLImageElement, w: number): HTMLCanvasElement {
  const h = Math.max(1, Math.round((w * img.naturalHeight) / img.naturalWidth))
  if (w > img.naturalWidth * 1.8) return upscale(img, w, h)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, w, h)
  return c
}

// the piece's mask, when it has one that can be drawn (one kept on another device cannot)
const maskOf = (p: { mask?: string }) => (p.mask && !isMissingSrc(p.mask) ? p.mask : undefined)

// cut a canvas down to what a mask's alpha lets through
async function applyMask(c: HTMLCanvasElement, mask?: string | HTMLCanvasElement | null): Promise<HTMLCanvasElement> {
  const m = typeof mask === 'string' ? await loadImage(mask) : mask
  if (!m) return c
  const ctx = c.getContext('2d')!
  ctx.globalCompositeOperation = 'destination-in'
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(m, 0, 0, c.width, c.height)
  ctx.globalCompositeOperation = 'source-over'
  return c
}

// what places a piece on the canvas; two pieces that agree on all of it overlap the same way
const placeKey = (p: CanvasPiece) => [p.x, p.y, p.scale, p.rotation, p.flipH ? 1 : 0, p.stretch ?? 1, p.w, p.h].map((n) => Math.round(n * 100) / 100).join(',')

// Knockout mask for one piece: everything of it that shows once the knockout pieces above it have
// cleared their outlines out of it. Returned in the piece's own frame (white where it shows), with
// the piece's own erasing folded in, so it can be used wherever a plain mask is.
//
// `outline(q)` gives a knockout piece's silhouette: its image, less whatever has been erased from
// it. The outline is what clears the layer below, not the ink an effect later draws inside it,
// which is the point: a halftone's dots must not let the lower layer show between them.
async function knockMask(p: CanvasPiece, tops: CanvasPiece[], long: number, outline: (q: CanvasPiece) => Promise<HTMLCanvasElement | null>): Promise<HTMLCanvasElement> {
  const size = pieceSize(p)
  const k = long / Math.max(size.w, size.h) // pixels per canvas unit
  const W = Math.max(2, Math.round(size.w * k))
  const H = Math.max(2, Math.round(size.h * k))
  const out = document.createElement('canvas')
  out.width = W
  out.height = H
  const ctx = out.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, W, H)
  const hole = document.createElement('canvas')
  hole.width = W
  hole.height = H
  const hc = hole.getContext('2d')!
  for (const q of tops) {
    const sil = await outline(q)
    if (!sil) continue
    const qs = pieceSize(q)
    hc.setTransform(1, 0, 0, 1, 0, 0)
    hc.globalCompositeOperation = 'source-over'
    hc.clearRect(0, 0, W, H)
    // canvas units → this piece's own pixels, then the upper piece placed as it is on the canvas
    hc.translate(W / 2, H / 2)
    hc.scale((W / size.w) * (p.flipH ? -1 : 1), H / size.h)
    hc.rotate((-p.rotation * Math.PI) / 180)
    hc.translate(q.x - p.x, q.y - p.y)
    hc.rotate((q.rotation * Math.PI) / 180)
    if (q.flipH) hc.scale(-1, 1)
    hc.imageSmoothingQuality = 'high'
    hc.drawImage(sil, -qs.w / 2, -qs.h / 2, qs.w, qs.h)
    hc.setTransform(1, 0, 0, 1, 0, 0)
    // Overlap (a printer's trap): pull the hole's edge inward, so the lower layer carries on a
    // little way under the upper one and no sliver of paper shows where they meet. The hole is
    // kept only where it still covers itself when nudged in every direction.
    const trap = Math.max(0, q.knockTrap || 0)
    if (trap > 0) {
      const base = document.createElement('canvas')
      base.width = W
      base.height = H
      base.getContext('2d')!.drawImage(hole, 0, 0)
      hc.globalCompositeOperation = 'destination-in'
      for (let i = 0; i < 16; i++) {
        const a = (i * Math.PI) / 8
        hc.drawImage(base, Math.cos(a) * trap * (W / size.w), Math.sin(a) * trap * (H / size.h))
      }
      hc.globalCompositeOperation = 'source-over'
    }
    ctx.globalCompositeOperation = 'destination-out'
    ctx.drawImage(hole, 0, 0)
    ctx.globalCompositeOperation = 'source-over'
  }
  return applyMask(out, maskOf(p))
}

// The colour a piece of lettering or a shape is drawn in, if it is one of those.
const ownInkOf = (p?: Pick<CanvasPiece, 'text' | 'shape'> | null): string | null =>
  p?.text ? p.text.color : p?.shape ? (isLinear(p.shape.kind) || !p.shape.filled ? p.shape.stroke : p.shape.fill) : null

// Effects on lettering and shapes start out in the piece's own colour. When that colour is
// changed afterwards, the effect inks that were still matching it change with it; an ink that was
// deliberately set to something else is left alone.
function followInk(fx: PieceFx | undefined, from: string | null, to: string | null): PieceFx | undefined {
  if (!fx || !from || !to || from.toLowerCase() === to.toLowerCase()) return fx
  const same = (c: string) => c.toLowerCase() === from.toLowerCase()
  if (!same(fx.tex.ink) && !same(fx.ht.ink)) return fx
  return { ...fx, tex: same(fx.tex.ink) ? { ...fx.tex, ink: to } : fx.tex, ht: same(fx.ht.ink) ? { ...fx.ht, ink: to } : fx.ht }
}

// CSS for showing an image through its mask; `fit` matches how the image itself is fitted
function maskCss(mask: string | undefined, fit: '100% 100%' | 'contain'): React.CSSProperties {
  if (!mask) return {}
  const url = `url("${mask}")`
  return { maskImage: url, WebkitMaskImage: url, maskSize: fit, WebkitMaskSize: fit, maskRepeat: 'no-repeat', WebkitMaskRepeat: 'no-repeat', maskPosition: 'center', WebkitMaskPosition: 'center' }
}

// How large a background image is drawn. A full-bleed paper always covers the canvas. A cut-out
// sheet or a garment is shown whole inside it, unless it has been set to fill: then it is enlarged
// to cover the canvas, a little past the edge so its torn border falls outside.
function bgScale(bg: string, fit: 'fit' | 'fill' | undefined, W: number, H: number, ew: number, eh: number, grow: number): number {
  if (!isContainedBackground(bg)) return Math.max(W / ew, H / eh)
  return fit === 'fill' ? Math.max(W / ew, H / eh) * 1.12 : Math.min(W / ew, H / eh) * grow
}

const FX_PREVIEW = 1200 // longest edge the on-screen effect preview is rendered at
// The widest a piece can be made: twelve times the half-canvas, so six canvases across. Long
// lines of type and merged layers pass the old limit of two canvases without being oversized.
const MAX_SCALE = 12
// layers copied with ⌘C; kept outside the component so they can be pasted into another canvas
let clipboard: CanvasPiece[] = []
let clipboardPastes = 0
const newId = () => Math.random().toString(36).slice(2, 9)
type Box = { x0: number; x1: number; y0: number; y1: number }
type AlignMode = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom'
type Handle = 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w'
type Start = { x: number; y: number; scale: number; rotation: number; stretch: number }

interface Props {
  id: string
  onClose: () => void
}

// What the canvas can be set to. A plain shape has no size of its own; the others are exact,
// in pixels for a screen or in inches or centimetres for print.
interface SizePreset { key: string; label: string; aspect?: number; size?: CanvasSize }
const px = (label: string, w: number, h: number): SizePreset => ({ key: `px:${w}x${h}`, label: `${label} · ${w} × ${h} px`, size: { w, h, unit: 'px' } })
const print = (label: string, w: number, h: number, unit: 'in' | 'cm'): SizePreset => ({ key: `${unit}:${w}x${h}`, label: `${label} · ${w} × ${h} ${unit}`, size: { w, h, unit } })
const SIZE_GROUPS: { label: string; items: SizePreset[] }[] = [
  {
    label: 'Shape',
    items: [['4:5', 4 / 5], ['1:1', 1], ['3:4', 3 / 4], ['4:3', 4 / 3], ['16:9', 16 / 9], ['9:16', 9 / 16]].map(([label, aspect]) => ({ key: `a:${label}`, label: label as string, aspect: aspect as number })),
  },
  {
    label: 'Instagram',
    items: [px('Post, portrait 4:5', 1080, 1350), px('Post, tall 3:4 (fills the grid)', 1080, 1440), px('Post, square', 1080, 1080), px('Post, landscape', 1080, 566), px('Story or reel', 1080, 1920)],
  },
  {
    label: 'Paper',
    // the everyday sheets only; anything else, larger included, is typed in under Custom size
    items: [print('Photo', 4, 6, 'in'), print('Card', 5, 7, 'in'), print('Letter', 8.5, 11, 'in'), print('Tabloid', 11, 17, 'in'), print('A5', 14.8, 21, 'cm'), print('A4', 21, 29.7, 'cm'), print('A3', 29.7, 42, 'cm')],
  },
]
const SIZE_PRESETS = SIZE_GROUPS.flatMap((g) => g.items)
const sameSize = (a?: CanvasSize, b?: CanvasSize) => !!a && !!b && a.unit === b.unit && Math.abs(a.w - b.w) < 0.001 && Math.abs(a.h - b.h) < 0.001
const SIZE_LIMIT = { in: 72, cm: 180, px: 12000 } as const
const EXPORT_MAX_EDGE = 12000
const EXPORT_MAX_PIXELS = 90e6

// The sizes a canvas can be downloaded at. `scale` is against the 2000px-wide base render.
interface ExportChoice { label: string; title: string; scale: number; dpi?: number }
function exportChoices(aspect: number, size?: CanvasSize): { choices: ExportChoice[]; preferred: number } {
  const fits = (w: number) => w >= 200 && Math.max(w, w / aspect) <= EXPORT_MAX_EDGE && (w * w) / aspect <= EXPORT_MAX_PIXELS
  const dims = (w: number) => `${Math.round(w)} × ${Math.round(w / aspect)} px`
  if (!size) {
    return { choices: [1, 2, 3].map((k) => ({ label: `${2000 * k} px`, title: dims(2000 * k), scale: k })), preferred: 1 }
  }
  if (size.unit === 'px') {
    const choices = [1, 2, 3, 4].filter((k) => k === 1 || fits(size.w * k)).map((k) => ({ label: k === 1 ? `${dims(size.w)} (exact)` : `${dims(size.w * k)} (${k}×)`, title: dims(size.w * k), scale: (size.w * k) / 2000 }))
    return { choices, preferred: 0 }
  }
  const inches = size.unit === 'cm' ? size.w / 2.54 : size.w
  let dpis = [150, 300, 600].filter((d) => fits(inches * d))
  if (!dpis.length) dpis = [Math.max(20, Math.floor(Math.min(EXPORT_MAX_EDGE / Math.max(inches, inches / aspect), Math.sqrt((EXPORT_MAX_PIXELS * aspect) / (inches * inches)))))] // very large: the most that can be drawn
  const choices = dpis.map((d) => ({ label: `${d} dpi · ${dims(inches * d)}`, title: `${size.w} × ${size.h} ${size.unit} at ${d} dots per inch`, scale: (inches * d) / 2000, dpi: d }))
  return { choices, preferred: Math.max(0, dpis.includes(300) ? dpis.indexOf(300) : dpis.length - 1) }
}

// canvases saved before the picker used a `paper:` prefix
const bgValue = (raw: string) => (raw.startsWith('paper:') ? 'img:' + raw.slice(6) : raw)

function pieceSrcForItem(item: Item): string {
  if (isLocalUrl(item.originalImageUrl)) return item.originalImageUrl!
  if (item.source === 'edits') return item.originalImageUrl || item.imageUrl || item.thumbnailUrl || ''
  return proxyImageUrl(item, 'view')
}

// The on-screen piece uses a light rendition; exports re-fetch the full-resolution original so a
// 4000–6000px canvas is genuinely sharp rather than an upscale of the preview.
function pieceHiForItem(item: Item): string | undefined {
  if (isLocalUrl(item.originalImageUrl)) return undefined
  if (item.source === 'edits') return undefined
  return proxyImageUrl(item, 'orig')
}

export default function CanvasStudio({ id, onClose }: Props) {
  useBodyLock()
  const [doc, setDoc] = useState<CanvasDoc | null>(canvasStore.get(id) ?? null)
  const [selected, setSelected] = useState<string[]>([])
  const [marquee, setMarquee] = useState<null | { x0: number; y0: number; x1: number; y1: number }>(null)
  const [exportPick, setExportPick] = useState<number | null>(null) // null: the size's usual choice
  const [customSize, setCustomSize] = useState(false) // the width × height fields are open
  const exportSet = exportChoices(doc?.aspect ?? 1, doc?.size)
  const exportChoice = exportSet.choices[Math.min(exportPick ?? exportSet.preferred, exportSet.choices.length - 1)]
  const exportScale = exportChoice.scale
  // lettering being set: `before` is the layer list to go back to if it is cancelled
  const [textEdit, setTextEdit] = useState<null | { id: string; props: TextProps; isNew: boolean; before: string }>(null)
  const [shapeEdit, setShapeEdit] = useState<null | { id: string; props: ShapeProps; isNew: boolean; before: string }>(null)
  const [fxOpen, setFxOpen] = useState(false)
  const [dropping, setDropping] = useState(false) // image files are being dragged over the canvas
  const [fxUrls, setFxUrls] = useState<Record<string, { key: string; url: string }>>({}) // rendered effects, by piece
  const [fxBusy, setFxBusy] = useState(false)
  const [knockUrls, setKnockUrls] = useState<Record<string, { key: string; url: string }>>({}) // knockout masks, by the piece they cut into
  const [bgPicker, setBgPicker] = useState(false)
  const [erasing, setErasing] = useState<null | { id: string; canvas: HTMLCanvasElement; display?: HTMLCanvasElement; mask: HTMLCanvasElement | null }>(null)
  const [saveState, setSaveState] = useState<CanvasSaveState>(canvasStore.saveState())
  useEffect(() => canvasStore.subscribe(() => setSaveState(canvasStore.saveState())), [])
  const [bgNatural, setBgNatural] = useState<{ w: number; h: number } | null>(null)
  const [view, setView] = useState({ z: 1, x: 0, y: 0 }) // artboard zoom and pan
  const pan = useRef<null | { x: number; y: number; vx: number; vy: number }>(null)
  const [spaceHeld, setSpaceHeld] = useState(false) // hold space and drag anywhere to move around the canvas
  const [panning, setPanning] = useState(false)
  const [picker, setPicker] = useState(false)
  const [menu, setMenu] = useState(false)
  const [help, setHelp] = useState(() => !toolIntroSeen('canvas'))
  const [busy, setBusy] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  // guide lines shown while a drag is snapped: their positions in canvas units
  const [snap, setSnap] = useState<{ v: number | null; h: number | null }>({ v: null, h: null })
  const [alignTo, setAlignTo] = useState<'selection' | 'canvas'>('selection') // what several layers line up against
  const [user, setUser] = useState<string | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const boardRef = useRef<HTMLDivElement>(null)
  const history = useRef<string[]>([])
  const future = useRef<string[]>([])
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<null | {
    kind: 'move' | 'pinch' | 'handle' | 'marquee' | 'rotate'
    corner?: Handle
    ids: string[]
    px: number // pointer position at gesture start, in canvas units
    py: number
    starts: Map<string, Start>
    cx?: number // selection centroid at gesture start
    cy?: number
    dist?: number
    angle?: number
    moved?: boolean
    sx?: number // where the pointer went down, on screen
    sy?: number
    // moving: the selection's bounds at the start, and the lines it can snap to
    box?: Box
    snapX?: number[]
    snapY?: number[]
  }>(null)

  useEffect(() => onAuthChange((s) => setUser(s.user)), [])
  useEffect(() => rememberCanvas(id), [id])
  useEffect(() => {
    const url = backgroundImageUrl(bgValue(doc?.background || ''))
    if (!url) {
      setBgNatural(null)
      return
    }
    let dead = false
    const im = new Image()
    im.onload = () => !dead && setBgNatural({ w: im.naturalWidth, h: im.naturalHeight })
    im.src = url
    return () => {
      dead = true
    }
  }, [doc?.background])
  useEffect(() => canvasStore.subscribe(() => setDoc(canvasStore.get(id) ?? null)), [id])
  // say so when the browser refuses to keep the canvas, rather than losing it quietly on reload
  const storeError = useRef<string | null>(null)
  useEffect(
    () =>
      canvasStore.subscribe(() => {
        const err = canvasStore.lastPersistError()
        if (err && err !== storeError.current) {
          setToast(err)
          setTimeout(() => setToast(null), 6000)
        }
        storeError.current = err
      }),
    [],
  )

  const say = useCallback((m: string) => {
    setToast(m)
    setTimeout(() => setToast(null), 2400)
  }, [])

  const snapshot = useCallback(() => {
    if (!doc) return
    history.current.push(JSON.stringify({ pieces: doc.pieces, background: doc.background, aspect: doc.aspect, size: doc.size ?? null, bgFit: doc.bgFit ?? null, bgRotate: doc.bgRotate ?? 0 }))
    if (history.current.length > 40) history.current.shift()
    future.current = []
  }, [doc])

  const restore = useCallback(
    (json: string) => {
      const s = JSON.parse(json)
      // (snapshots from before sizes were remembered leave the size as it is)
      canvasStore.update(id, { pieces: s.pieces, background: s.background, aspect: s.aspect, ...('size' in s ? { size: s.size ?? undefined, bgFit: s.bgFit ?? undefined, bgRotate: s.bgRotate ?? 0 } : {}) })
    },
    [id],
  )

  const undo = useCallback(() => {
    if (!doc || !history.current.length) return
    future.current.push(JSON.stringify({ pieces: doc.pieces, background: doc.background, aspect: doc.aspect, size: doc.size ?? null, bgFit: doc.bgFit ?? null, bgRotate: doc.bgRotate ?? 0 }))
    restore(history.current.pop()!)
  }, [doc, restore])

  const redo = useCallback(() => {
    if (!doc || !future.current.length) return
    history.current.push(JSON.stringify({ pieces: doc.pieces, background: doc.background, aspect: doc.aspect, size: doc.size ?? null, bgFit: doc.bgFit ?? null, bgRotate: doc.bgRotate ?? 0 }))
    restore(future.current.pop()!)
  }, [doc, restore])

  // ---- fit the artboard into the stage ----
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const update = () => setStageSize({ w: el.clientWidth, h: el.clientHeight })
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const aspect = doc?.aspect ?? 1
  const boardW = Math.min(stageSize.w - 24, (stageSize.h - 24) * aspect) * view.z
  const boardH = boardW / aspect
  const unit = boardW / CANVAS_W // canvas units → screen px
  const canvasH = CANVAS_W / aspect

  const selSet = useMemo(() => new Set(selected), [selected])
  const selPieces = useMemo(() => (doc ? doc.pieces.filter((p) => selSet.has(p.id)) : []), [doc, selSet])
  const one = selPieces.length === 1 ? selPieces[0] : null // affordances that only make sense for a single piece

  // The layers as a drag in progress has them, set the instant each pointer move is handled. The
  // drag is saved from this and not from what was last drawn: the release can arrive before the
  // screen has caught up with the final move, and saving the drawn state then lost that move
  // (or, released outside the canvas, the whole drag).
  const inFlight = useRef<CanvasPiece[] | null>(null)
  const updatePieces = useCallback(
    (fn: (p: CanvasPiece) => Partial<CanvasPiece> | null, commitDoc = false) => {
      if (!doc) return
      const pieces = doc.pieces.map((p) => {
        const patch = fn(p)
        return patch ? { ...p, ...patch } : p
      })
      if (commitDoc) canvasStore.update(id, { pieces })
      else {
        inFlight.current = pieces
        setDoc({ ...doc, pieces }) // transient while gesturing
      }
    },
    [doc, id],
  )

  const startsOf = (ids: string[]) => {
    const m = new Map<string, Start>()
    for (const p of doc?.pieces || []) if (ids.includes(p.id)) m.set(p.id, { x: p.x, y: p.y, scale: p.scale, rotation: p.rotation, stretch: p.stretch ?? 1 })
    return m
  }
  const centroidOf = (ids: string[]) => {
    const ps = (doc?.pieces || []).filter((p) => ids.includes(p.id))
    if (!ps.length) return { cx: CANVAS_W / 2, cy: canvasH / 2 }
    return { cx: ps.reduce((a, p) => a + p.x, 0) / ps.length, cy: ps.reduce((a, p) => a + p.y, 0) / ps.length }
  }
  // scale + rotate a whole selection about its centroid, so a group keeps its arrangement
  const transformGroup = (g: NonNullable<typeof gesture.current>, k: number, dA: number) => {
    const rad = (dA * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    updatePieces((p) => {
      const st = g.starts.get(p.id)
      if (!st) return null
      const dx = (st.x - (g.cx || 0)) * k
      const dy = (st.y - (g.cy || 0)) * k
      return {
        x: (g.cx || 0) + dx * cos - dy * sin,
        y: (g.cy || 0) + dx * sin + dy * cos,
        scale: Math.max(0.05, Math.min(MAX_SCALE, st.scale * k)),
        rotation: st.rotation + dA,
      }
    })
  }
  // axis-aligned bounds of a rotated piece, for marquee hit-testing
  const boundsOf = (p: CanvasPiece) => {
    const { w, h } = pieceSize(p)
    const rad = (p.rotation * Math.PI) / 180
    const ex = (Math.abs(Math.cos(rad)) * w + Math.abs(Math.sin(rad)) * h) / 2
    const ey = (Math.abs(Math.sin(rad)) * w + Math.abs(Math.cos(rad)) * h) / 2
    return { x0: p.x - ex, x1: p.x + ex, y0: p.y - ey, y1: p.y + ey }
  }

  const unionOf = (ps: CanvasPiece[]): Box | undefined => {
    if (!ps.length) return undefined
    const bs = ps.map(boundsOf)
    return { x0: Math.min(...bs.map((b) => b.x0)), x1: Math.max(...bs.map((b) => b.x1)), y0: Math.min(...bs.map((b) => b.y0)), y1: Math.max(...bs.map((b) => b.y1)) }
  }

  // ---- align and distribute ----
  // how far a box has to move to line up with a frame
  const shiftTo = (b: Box, frame: Box, mode: AlignMode) => {
    if (mode === 'left') return { dx: frame.x0 - b.x0, dy: 0 }
    if (mode === 'right') return { dx: frame.x1 - b.x1, dy: 0 }
    if (mode === 'hcenter') return { dx: (frame.x0 + frame.x1) / 2 - (b.x0 + b.x1) / 2, dy: 0 }
    if (mode === 'top') return { dx: 0, dy: frame.y0 - b.y0 }
    if (mode === 'bottom') return { dx: 0, dy: frame.y1 - b.y1 }
    return { dx: 0, dy: (frame.y0 + frame.y1) / 2 - (b.y0 + b.y1) / 2 }
  }
  const commitMoves = (moves: Map<string, { dx: number; dy: number }>) => {
    if (!doc || ![...moves.values()].some((m) => Math.abs(m.dx) > 0.01 || Math.abs(m.dy) > 0.01)) return
    snapshot()
    canvasStore.update(id, { pieces: doc.pieces.map((p) => (moves.has(p.id) ? { ...p, x: p.x + moves.get(p.id)!.dx, y: p.y + moves.get(p.id)!.dy } : p)) })
  }
  // One layer lines up with the canvas. Several line up with each other, or, against the canvas,
  // move together as a group so their arrangement is kept.
  const alignSel = (mode: AlignMode) => {
    const ps = selPieces.filter((p) => !p.locked)
    const all = unionOf(ps)
    if (!all) return
    const page: Box = { x0: 0, x1: CANVAS_W, y0: 0, y1: canvasH }
    const moves = new Map<string, { dx: number; dy: number }>()
    if (ps.length === 1 || alignTo === 'canvas') {
      const m = shiftTo(all, page, mode)
      ps.forEach((p) => moves.set(p.id, m))
    } else {
      ps.forEach((p) => moves.set(p.id, shiftTo(boundsOf(p), all, mode)))
    }
    commitMoves(moves)
  }
  // equal gaps between three or more layers; the two outermost stay where they are
  const distributeSel = (axis: 'x' | 'y') => {
    const ps = selPieces.filter((p) => !p.locked)
    if (ps.length < 3) return
    const lo = axis === 'x' ? 'x0' : 'y0'
    const hi = axis === 'x' ? 'x1' : 'y1'
    const items = ps.map((p) => ({ p, b: boundsOf(p) })).sort((a, b) => a.b[lo] + a.b[hi] - (b.b[lo] + b.b[hi]))
    const span = Math.max(...items.map((i) => i.b[hi])) - Math.min(...items.map((i) => i.b[lo]))
    const gap = (span - items.reduce((sum, i) => sum + (i.b[hi] - i.b[lo]), 0)) / (items.length - 1)
    const moves = new Map<string, { dx: number; dy: number }>()
    let at = Math.min(...items.map((i) => i.b[lo]))
    for (const { p, b } of items) {
      const d = at - b[lo]
      moves.set(p.id, axis === 'x' ? { dx: d, dy: 0 } : { dx: 0, dy: d })
      at += b[hi] - b[lo] + gap
    }
    commitMoves(moves)
  }

  // ---- gestures ----
  const clientToCanvas = (cx: number, cy: number) => {
    const r = boardRef.current!.getBoundingClientRect()
    return { x: (cx - r.left) / unit, y: (cy - r.top) / unit }
  }

  const onPiecePointerDown = (e: React.PointerEvent, p: CanvasPiece) => {
    if (p.locked) return // a locked layer stays put; unlock it from the layer strip
    e.stopPropagation()
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const inSel = selSet.has(p.id)
    if (e.shiftKey) {
      setSelected(inSel ? selected.filter((x) => x !== p.id) : [...selected, p.id])
      return
    }
    // dragging a piece that's part of a multi-selection moves the whole group
    const ids = inSel && selected.length > 1 ? selected : [p.id]
    if (!inSel || selected.length <= 1) setSelected([p.id])
    if (pointers.current.size === 1) {
      snapshot()
      const pt = clientToCanvas(e.clientX, e.clientY)
      // lines worth snapping to: the canvas edges and centre, and the edges and centres of every
      // layer that is staying put
      const snapX = [0, CANVAS_W / 2, CANVAS_W]
      const snapY = [0, canvasH / 2, canvasH]
      for (const q of doc?.pieces || []) {
        if (ids.includes(q.id)) continue
        const b = boundsOf(q)
        snapX.push(b.x0, (b.x0 + b.x1) / 2, b.x1)
        snapY.push(b.y0, (b.y0 + b.y1) / 2, b.y1)
      }
      gesture.current = { kind: 'move', ids, px: pt.x, py: pt.y, sx: e.clientX, sy: e.clientY, starts: startsOf(ids), box: unionOf((doc?.pieces || []).filter((q) => ids.includes(q.id))), snapX, snapY }
    }
  }

  // runs before any layer or handle sees the press
  const onStagePointerDownCapture = (e: React.PointerEvent) => {
    if (!spaceHeld || (e.target as HTMLElement).closest('.layerstrip, .zoombar')) return
    e.stopPropagation()
    e.preventDefault()
    pan.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }
    setPanning(true)
  }

  const onStagePointerDown = (e: React.PointerEvent) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointers.current.size === 2 && selPieces.length) {
      const [a, b] = [...pointers.current.values()]
      snapshot()
      const ids = selPieces.map((p) => p.id)
      const { cx, cy } = centroidOf(ids)
      gesture.current = {
        kind: 'pinch',
        ids,
        px: 0,
        py: 0,
        starts: startsOf(ids),
        cx,
        cy,
        dist: Math.hypot(a.x - b.x, a.y - b.y),
        angle: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI,
      }
      setMarquee(null)
    } else if (e.target === stageRef.current) {
      // the surround pans the view
      pan.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }
    } else if (e.target === boardRef.current) {
      // drag across empty canvas to sweep up everything inside the rectangle
      const pt = clientToCanvas(e.clientX, e.clientY)
      gesture.current = { kind: 'marquee', ids: [], px: pt.x, py: pt.y, starts: new Map() }
      setMarquee({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y })
    }
  }

  const onPointerMove = (e: React.PointerEvent) => {
    // The mouse is back over the canvas with no button held, yet a drag is still in progress: it
    // was let go somewhere that sent no event (outside the window). Finish it here.
    if (e.pointerType === 'mouse' && e.buttons === 0 && (gesture.current || pan.current)) {
      endGesture(e)
      return
    }
    if (pan.current) {
      const p0 = pan.current
      setView((v) => ({ ...v, x: p0.vx + (e.clientX - p0.x), y: p0.vy + (e.clientY - p0.y) }))
      return
    }
    if (!pointers.current.has(e.pointerId) || !doc) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const g = gesture.current
    if (!g) return
    if (g.kind === 'pinch' && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()]
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
      transformGroup(g, dist / (g.dist || 1), angle - (g.angle || 0))
      g.moved = true
    } else if (g.kind === 'rotate' && pointers.current.size === 1) {
      const pt = clientToCanvas(e.clientX, e.clientY)
      const now = (Math.atan2(pt.y - (g.cy || 0), pt.x - (g.cx || 0)) * 180) / Math.PI
      const st = g.starts.get(g.ids[0])!
      let deg = st.rotation + (now - (g.angle || 0))
      if (e.shiftKey) deg = Math.round(deg / 15) * 15 // snap while shift is held
      updatePieces((p) => (p.id === g.ids[0] ? { rotation: deg } : null))
      g.moved = true
    } else if (g.kind === 'marquee' && pointers.current.size === 1) {
      const pt = clientToCanvas(e.clientX, e.clientY)
      setMarquee((m) => (m ? { ...m, x1: pt.x, y1: pt.y } : m))
      g.moved = true
    } else if ((g.kind === 'move' || g.kind === 'handle') && pointers.current.size === 1) {
      const pt = clientToCanvas(e.clientX, e.clientY)
      if (g.kind === 'move') {
        // Measured from where the pointer went down on screen, not from where that was on the
        // canvas: on a phone, selecting a layer makes the tool area taller and the canvas shift,
        // and the layer used to leap by that much the moment the drag began.
        let dx = g.sx !== undefined ? (e.clientX - g.sx) / unit : pt.x - g.px
        let dy = g.sy !== undefined ? (e.clientY - g.sy) / unit : pt.y - g.py
        // The selection's edges and centre catch on the canvas and on other layers when they come
        // within a few screen pixels; holding cmd/ctrl lets it move freely.
        let gv: number | null = null
        let gh: number | null = null
        if (g.box && !e.metaKey && !e.ctrlKey) {
          const reach = 7 / unit
          const nearest = (points: number[], lines: number[]) => {
            let best: { d: number; line: number } | null = null
            for (const pnt of points) for (const line of lines) if (Math.abs(line - pnt) < reach && (!best || Math.abs(line - pnt) < Math.abs(best.d))) best = { d: line - pnt, line }
            return best
          }
          const b = g.box
          const sx = nearest([b.x0 + dx, (b.x0 + b.x1) / 2 + dx, b.x1 + dx], g.snapX || [])
          const sy = nearest([b.y0 + dy, (b.y0 + b.y1) / 2 + dy, b.y1 + dy], g.snapY || [])
          if (sx) { dx += sx.d; gv = sx.line }
          if (sy) { dy += sy.d; gh = sy.line }
        }
        if (gv !== snap.v || gh !== snap.h) setSnap({ v: gv, h: gh })
        updatePieces((p) => {
          const st = g.starts.get(p.id)
          return st ? { x: st.x + dx, y: st.y + dy } : null
        })
      } else {
        // A handle resizes against the opposite corner or edge, which stays where it is. Corners
        // keep the proportions unless the piece's aspect is unlocked (shift swaps that for one
        // drag); the edge handles only exist when it is unlocked and move one side.
        const piece = doc.pieces.find((p) => p.id === g.ids[0])
        const st = g.starts.get(g.ids[0])
        if (piece && st && g.corner) {
          const { w: w0, h: h0 } = pieceSize({ ...piece, scale: st.scale, stretch: st.stretch })
          const rad = (st.rotation * Math.PI) / 180
          const cos = Math.cos(rad)
          const sin = Math.sin(rad)
          // the pointer in the piece's own frame: origin at its centre, axes along its sides
          const lx = (pt.x - st.x) * cos + (pt.y - st.y) * sin
          const ly = -(pt.x - st.x) * sin + (pt.y - st.y) * cos
          // a flipped piece is mirrored on screen, handles included
          const sx = (g.corner.includes('w') ? -1 : g.corner.includes('e') ? 1 : 0) * (piece.flipH ? -1 : 1)
          const sy = g.corner.includes('n') ? -1 : g.corner.includes('s') ? 1 : 0
          const ax = (-sx * w0) / 2
          const ay = (-sy * h0) / 2
          const free = sx === 0 || sy === 0 || !!piece.freeAspect !== e.shiftKey
          let w1 = w0
          let h1 = h0
          if (free) {
            if (sx) w1 = (lx - ax) * sx
            if (sy) h1 = (ly - ay) * sy
          } else {
            w1 = (w0 * Math.hypot(lx - ax, ly - ay)) / Math.max(1, Math.hypot(w0, h0))
          }
          const scale = Math.max(0.05, Math.min(MAX_SCALE, w1 / 500))
          w1 = 500 * scale
          const natural = (w1 * piece.h) / piece.w
          const stretch = free ? Math.max(0.05, Math.min(20, Math.max(8, h1) / natural)) : st.stretch
          h1 = natural * stretch
          const mx = ax + (sx * w1) / 2
          const my = ay + (sy * h1) / 2
          const patch = { scale, stretch: Math.abs(stretch - 1) < 0.004 ? undefined : stretch, x: st.x + mx * cos - my * sin, y: st.y + mx * sin + my * cos }
          updatePieces((p) => (p.id === piece.id ? patch : null))
        }
      }
      g.moved = true
    }
  }

  const endGesture = (e: React.PointerEvent) => {
    pan.current = null
    if (panning) setPanning(false)
    pointers.current.delete(e.pointerId)
    if (pointers.current.size === 0 && gesture.current) {
      const g = gesture.current
      gesture.current = null
      setSnap({ v: null, h: null })
      if (g.kind === 'marquee') {
        const m = marquee
        setMarquee(null)
        if (m && doc) {
          const x0 = Math.min(m.x0, m.x1)
          const x1 = Math.max(m.x0, m.x1)
          const y0 = Math.min(m.y0, m.y1)
          const y1 = Math.max(m.y0, m.y1)
          if (x1 - x0 < 8 && y1 - y0 < 8) setSelected([]) // a tap on empty canvas clears
          else {
            const hit = doc.pieces.filter((p) => {
              if (p.locked) return false
              const b = boundsOf(p)
              return b.x0 < x1 && b.x1 > x0 && b.y0 < y1 && b.y1 > y0
            })
            setSelected(hit.map((p) => p.id))
            if (hit.length) say(`${hit.length} selected`)
          }
        }
        return
      }
      if (g.moved && doc) canvasStore.update(id, { pieces: inFlight.current ?? doc.pieces })
      else history.current.pop() // no-op gesture: drop the snapshot
      inFlight.current = null
    }
  }

  const onHandleDown = (e: React.PointerEvent, p: CanvasPiece, corner: Handle) => {
    e.stopPropagation()
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    snapshot()
    gesture.current = { kind: 'handle', ids: [p.id], px: 0, py: 0, starts: startsOf([p.id]), corner }
  }

  const onRotateDown = (e: React.PointerEvent, p: CanvasPiece) => {
    e.stopPropagation()
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    snapshot()
    const pt = clientToCanvas(e.clientX, e.clientY)
    gesture.current = {
      kind: 'rotate',
      ids: [p.id],
      px: 0,
      py: 0,
      starts: startsOf([p.id]),
      cx: p.x,
      cy: p.y,
      angle: (Math.atan2(pt.y - p.y, pt.x - p.x) * 180) / Math.PI,
    }
  }

  // ---- piece management ----
  const addFromItem = (item: Item) => {
    if (!doc) return
    snapshot()
    const src = pieceSrcForItem(item)
    const img = new Image()
    if (!isLocalUrl(src)) img.crossOrigin = 'anonymous'
    img.onload = () => {
      const n = doc.pieces.length
      const piece: CanvasPiece = {
        id: newId(),
        src,
        x: CANVAS_W / 2 + ((n % 3) - 1) * 60,
        y: canvasH / 2 + (((n / 3) | 0) % 3 - 1) * 60,
        scale: 0.9,
        rotation: 0,
        w: img.naturalWidth,
        h: img.naturalHeight,
        title: item.title,
        hi: pieceHiForItem(item),
      }
      canvasStore.update(id, { pieces: [...(canvasStore.get(id)?.pieces || []), piece] })
      setSelected([piece.id])
      say(`Added “${item.title.slice(0, 34)}”`)
    }
    img.onerror = () => say('Could not load that image')
    img.src = src
  }

  // Bring in image files from the device: picked in the Add image panel, dropped onto the canvas,
  // or pasted. Several arrive as one undo step, fanned out a little so none hides another; `at`
  // puts them where they were dropped.
  const addUploads = async (files: File[], at?: { x: number; y: number }) => {
    const images = files.filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i.test(f.name))
    if (!images.length) return say('Those files are not images')
    setBusy(images.length > 1 ? `Adding ${images.length} images…` : 'Adding image…')
    const made: CanvasPiece[] = []
    for (const [i, file] of images.entries()) {
      const url = URL.createObjectURL(file)
      const img = await loadImage(url)
      URL.revokeObjectURL(url)
      if (!img || !img.naturalWidth) continue
      const c = toWidth(img, Math.max(1, Math.round(img.naturalWidth * Math.min(1, 2600 / Math.max(img.naturalWidth, img.naturalHeight)))))
      made.push({
        id: newId(),
        src: c.toDataURL('image/png'), // keep alpha for cutout uploads
        x: (at?.x ?? CANVAS_W / 2) + i * 36,
        y: (at?.y ?? canvasH / 2) + i * 36,
        scale: 0.9,
        rotation: 0,
        w: c.width,
        h: c.height,
        title: file.name || 'Pasted image',
      })
    }
    setBusy(null)
    if (!made.length) return say('Could not read that image')
    if (made.length < images.length) say(`${images.length - made.length} of those could not be read as images`)
    snapshot()
    canvasStore.update(id, { pieces: [...(canvasStore.get(id)?.pieces || []), ...made] })
    setSelected(made.map((p) => p.id))
  }

  // ---- copy and paste ----
  // ⌘C keeps the selected layers; ⌘V puts copies of them on this canvas (or on another canvas
  // opened afterwards). An image on the system clipboard, from a screenshot or another app, is
  // pasted as a new layer instead.
  const pasteLayers = () => {
    const cur = canvasStore.get(id)
    if (!cur || !clipboard.length) return false
    clipboardPastes += 1
    const copies = clipboard.map((p) => ({ ...p, id: newId(), locked: undefined, x: p.x + 40 * clipboardPastes, y: p.y + 40 * clipboardPastes }))
    snapshot()
    canvasStore.update(id, { pieces: [...cur.pieces, ...copies] })
    setSelected(copies.map((c) => c.id))
    return true
  }
  const copyPaste = useRef({ addUploads, pasteLayers })
  copyPaste.current = { addUploads, pasteLayers }
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      if (document.querySelector('.mask-tool')) return
      const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'))
      if (files.length) {
        e.preventDefault()
        void copyPaste.current.addUploads(files)
      } else if (copyPaste.current.pasteLayers()) e.preventDefault()
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])

  // `burst` names a run of changes that should undo as one step (dragging a slider sends dozens;
  // without this each took a place in the undo history and pushed older steps out of it).
  const lastBurst = useRef({ name: '', at: 0 })
  const mutateSel = (fn: (p: CanvasPiece) => Partial<CanvasPiece>, burst?: string) => {
    if (!doc || !selPieces.length) return
    const now = Date.now()
    if (!burst || burst !== lastBurst.current.name || now - lastBurst.current.at > 900) snapshot()
    lastBurst.current = { name: burst || '', at: now }
    canvasStore.update(id, { pieces: doc.pieces.map((p) => (selSet.has(p.id) ? { ...p, ...fn(p) } : p)) })
  }
  const removeSel = () => {
    if (!doc || !selPieces.length) return
    snapshot()
    canvasStore.update(id, { pieces: doc.pieces.filter((p) => !selSet.has(p.id)) })
    setSelected([])
  }
  const duplicateSel = () => {
    if (!doc || !selPieces.length) return
    snapshot()
    const copies = selPieces.map((p) => ({ ...p, id: newId(), x: p.x + 40, y: p.y + 40 }))
    canvasStore.update(id, { pieces: [...doc.pieces, ...copies] })
    setSelected(copies.map((c) => c.id))
  }
  const reorderSel = (dir: 1 | -1) => {
    if (!doc || !selPieces.length) return
    const pieces = doc.pieces.slice()
    // walk in the direction of travel so a multi-selection keeps its relative order
    const order = dir === 1 ? [...selPieces].reverse() : selPieces
    let changed = false
    for (const piece of order) {
      const idx = pieces.findIndex((p) => p.id === piece.id)
      const to = idx + dir
      if (to < 0 || to >= pieces.length || selSet.has(pieces[to].id)) continue
      pieces.splice(idx, 1)
      pieces.splice(to, 0, piece)
      changed = true
    }
    if (!changed) return
    snapshot()
    canvasStore.update(id, { pieces })
  }
  const selectAll = () => setSelected((doc?.pieces || []).filter((p) => !p.locked).map((p) => p.id))
  const toggleLock = (pid: string) => {
    if (!doc) return
    snapshot()
    canvasStore.update(id, { pieces: doc.pieces.map((p) => (p.id === pid ? { ...p, locked: !p.locked } : p)) })
  }
  // move one layer through the stack; +1 is toward the front
  const movePiece = (pid: string, dir: 1 | -1) => {
    if (!doc) return
    const idx = doc.pieces.findIndex((p) => p.id === pid)
    const to = idx + dir
    if (idx < 0 || to < 0 || to >= doc.pieces.length) return
    snapshot()
    const pieces = doc.pieces.slice()
    const [moved] = pieces.splice(idx, 1)
    pieces.splice(to, 0, moved)
    canvasStore.update(id, { pieces })
  }

  // A drag that started on the canvas carries on, and ends, wherever the pointer goes: over the
  // tool column, the layer strip or the top bar. Without this, letting go outside the canvas area
  // left the drag unfinished.
  const dragHandlers = useRef({ move: onPointerMove, end: endGesture })
  dragHandlers.current = { move: onPointerMove, end: endGesture }
  useEffect(() => {
    const outside = (e: PointerEvent) => !stageRef.current?.contains(e.target as Node)
    const move = (e: PointerEvent) => {
      if (outside(e) && (gesture.current || pan.current)) dragHandlers.current.move(e as unknown as React.PointerEvent)
    }
    const end = (e: PointerEvent) => {
      if (outside(e) && (gesture.current || pan.current || pointers.current.has(e.pointerId))) dragHandlers.current.end(e as unknown as React.PointerEvent)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
  }, [])

  // ---- desktop: hold space to pan ----
  // With space down, a drag moves the view wherever it starts, over a layer or a handle included,
  // and nothing on the canvas is selected or moved.
  const eraseOpen = !!erasing
  useEffect(() => {
    if (eraseOpen) return // the eraser has its own space-to-pan
    const typing = (t: EventTarget | null) => {
      const el = t as HTMLElement | null
      if (!el || !el.tagName) return false
      if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable) return true
      return el.tagName === 'INPUT' && !['range', 'checkbox', 'color', 'file'].includes((el as HTMLInputElement).type)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || typing(e.target)) return
      // space would otherwise scroll the page, or press whichever button was clicked last
      e.preventDefault()
      if (e.type === 'keydown' && !e.repeat) {
        ;(document.activeElement as HTMLElement | null)?.blur?.()
        setSpaceHeld(true)
      }
      if (e.type === 'keyup') setSpaceHeld(false)
    }
    const release = () => setSpaceHeld(false)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
      window.removeEventListener('blur', release)
      setSpaceHeld(false)
    }
  }, [eraseOpen])

  // ---- desktop: keyboard shortcuts ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return
      if (erasing) return // the eraser has its own keys; none of these should reach the canvas
      if (e.key === 'Escape') {
        if (picker || menu) return // their backdrops handle it
        if (textEdit) finishText()
        else if (shapeEdit) finishShape()
        else if (fxOpen) setFxOpen(false)
        else if (selected.length) setSelected([])
        else onClose()
        return
      }
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return }
      if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); selectAll(); return }
      if (!selPieces.length) return
      if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSel(); return }
      if (mod && e.key.toLowerCase() === 'c' && !window.getSelection()?.toString()) {
        clipboard = selPieces.map((p) => ({ ...p }))
        clipboardPastes = 0
        say(selPieces.length === 1 ? 'Layer copied. ⌘V pastes it.' : `${selPieces.length} layers copied. ⌘V pastes them.`)
        return // not prevented: the system clipboard is left to do what it does
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        // with a panel open the key is far more likely meant for a control in it than for the layer
        if (!textEdit && !shapeEdit && !fxOpen) removeSel()
        return
      }
      if (e.key === ']') { reorderSel(1); return }
      if (e.key === '[') { reorderSel(-1); return }
      if (e.key.startsWith('Arrow')) {
        e.preventDefault()
        const step = e.shiftKey ? 20 : 5
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
        mutateSel((p) => (p.locked ? {} : { x: p.x + dx, y: p.y + dy })) // a locked layer stays put
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // ---- desktop: wheel scales the selected piece (alt+wheel rotates) ----
  const wheelLive = useRef<{ active: boolean; timer: number; g: typeof gesture.current }>({ active: false, timer: 0, g: null })
  const liveRefs = useRef({ doc, selPieces, snapshot, startsOf, centroidOf, transformGroup })
  liveRefs.current = { doc, selPieces, snapshot, startsOf, centroidOf, transformGroup }
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      const L = liveRefs.current
      if (!L.doc) return
      if (!L.selPieces.length || e.ctrlKey || e.metaKey) {
        // nothing selected (or a pinch-zoom gesture): zoom the whole artboard instead
        e.preventDefault()
        setView((v) => ({ ...v, z: Math.max(0.4, Math.min(6, v.z * Math.exp(-e.deltaY * 0.0015))) }))
        return
      }
      e.preventDefault()
      if (!wheelLive.current.active) {
        wheelLive.current.active = true
        L.snapshot()
        const ids = L.selPieces.map((p) => p.id)
        const { cx, cy } = L.centroidOf(ids)
        wheelLive.current.g = { kind: 'pinch', ids, px: 0, py: 0, starts: L.startsOf(ids), cx, cy, dist: 1, angle: 0 }
      }
      const g = wheelLive.current.g!
      // accumulate across the whole wheel burst so the gesture stays reversible
      if (e.altKey) g.angle = (g.angle || 0) + e.deltaY * 0.12
      else g.dist = Math.max(0.02, (g.dist || 1) * Math.exp(-e.deltaY * 0.0016))
      L.transformGroup(g, g.dist || 1, g.angle || 0)
      window.clearTimeout(wheelLive.current.timer)
      wheelLive.current.timer = window.setTimeout(() => {
        wheelLive.current.active = false
        wheelLive.current.g = null
        const cur = liveRefs.current.doc
        if (cur) canvasStore.update(cur.id, { pieces: inFlight.current ?? cur.pieces })
        inFlight.current = null
      }, 350)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // ---- lettering ----
  // A text piece is a rendered image plus the settings it was set with. While the type panel is
  // open every change re-renders it in place, so the lettering is judged against the canvas.
  const textSeq = useRef(0)
  const textTimer = useRef(0)
  const textPending = useRef<null | { id: string; props: TextProps }>(null)
  useEffect(() => {
    void loadCustomFonts()
  }, [])

  const renderText = useCallback(
    async (pieceId: string, props: TextProps) => {
      const seq = ++textSeq.current
      try {
        const c = await renderTextPiece(props)
        if (seq !== textSeq.current) return // a newer edit is already on its way
        const src = c.toDataURL('image/png')
        const cur = canvasStore.get(id)
        if (!cur) return
        canvasStore.update(id, {
          pieces: cur.pieces.map((p) =>
            // the width follows the text so the letters keep their size as words are added or removed
            // (a mask painted on the old lettering no longer lines up with the new, so it goes)
            p.id === pieceId ? { ...p, src, mask: undefined, scale: (p.scale * c.width) / p.w, w: c.width, h: c.height, text: props, title: props.value.slice(0, 40), fx: followInk(p.fx, ownInkOf(p), props.color) } : p,
          ),
        })
      } catch (e) {
        say('Could not set that type: ' + (e as Error).message)
      }
    },
    [id, say],
  )

  const addText = useCallback(async () => {
    if (!doc) return
    const props = { ...TEXT_DEFAULTS }
    setBusy('Setting type…')
    try {
      const c = await renderTextPiece(props)
      const before = JSON.stringify(doc.pieces)
      snapshot()
      const piece: CanvasPiece = {
        id: newId(),
        src: c.toDataURL('image/png'),
        x: CANVAS_W / 2,
        y: canvasH / 2,
        scale: (72 * c.width) / (500 * FONT_PX), // letters about 72 units tall on the 1000-unit canvas
        rotation: 0,
        w: c.width,
        h: c.height,
        title: props.value.slice(0, 40),
        text: props,
      }
      canvasStore.update(id, { pieces: [...(canvasStore.get(id)?.pieces || []), piece] })
      setSelected([piece.id])
      setFxOpen(false)
      setTextEdit({ id: piece.id, props, isNew: true, before })
    } catch (e) {
      say('Could not set that type: ' + (e as Error).message)
    } finally {
      setBusy(null)
    }
  }, [doc, id, canvasH, snapshot, say])

  // Text used to carry one print effect of its own, picked from a list and drawn into the
  // lettering at fixed settings. Such a piece is moved onto the layer effects, which have every
  // setting, the first time it is edited: the lettering is set plain again and the same effect is
  // put on the layer at a size that matches how it looked.
  const liftTextEffects = async (ids: string[]) => {
    const start = canvasStore.get(id)
    const old = (start?.pieces || []).filter((p) => ids.includes(p.id) && p.text?.effect && p.text.effect !== 'none')
    if (!old.length) return
    const made = new Map<string, Partial<CanvasPiece>>()
    for (const p of old) {
      try {
        const effect = p.text!.effect as Exclude<TextProps['effect'], 'none' | undefined>
        const text = { ...p.text!, effect: 'none' as const }
        const c = await renderTextPiece(text)
        const scale = (p.scale * c.width) / p.w
        // the old effect was sized against the lettering's own pixels; layer effects are sized
        // against the canvas, so the sizes are carried across at the piece's current scale
        const k = (900 * scale) / c.width
        const lifted: PieceFx =
          effect === 'halftone'
            ? { stack: ['halftone'], tex: { ...FX_DEFAULTS.tex }, ht: { ...FX_HT_DEFAULTS, cell: Math.max(1.5, Math.min(28, Math.round(10 * k * 2) / 2)), ink: text.color } }
            : { stack: [effect], tex: { ...TEXTURE_DEFAULTS, paper: 'transparent', ink: text.color, size: Math.max(1, Math.round(TEXTURE_DEFAULTS.size * k * 10) / 10) }, ht: { ...FX_HT_DEFAULTS } }
        const fx: PieceFx = hasFx(p.fx) ? { ...p.fx, stack: [...lifted.stack, ...p.fx.stack.filter((x) => !lifted.stack.includes(x))] } : lifted
        made.set(p.id, { src: c.toDataURL('image/png'), w: c.width, h: c.height, scale, text, fx })
      } catch {
        /* left as it was */
      }
    }
    const cur = canvasStore.get(id)
    if (cur && made.size) canvasStore.update(id, { pieces: cur.pieces.map((p) => (made.has(p.id) ? { ...p, ...made.get(p.id) } : p)) })
  }

  const editText = async (p: CanvasPiece) => {
    if (!doc || !p.text || p.locked) return
    snapshot()
    const before = JSON.stringify(doc.pieces)
    setSelected([p.id])
    setFxOpen(false)
    await liftTextEffects([p.id])
    const now = canvasStore.get(id)?.pieces.find((x) => x.id === p.id)
    if (!now?.text) return
    setTextEdit({ id: p.id, props: { ...TEXT_DEFAULTS, ...now.text }, isNew: false, before })
  }

  // open the effects panel for the selection (old text effects first become layer effects)
  const openFx = async () => {
    if (selPieces.some((p) => p.text?.effect && p.text.effect !== 'none')) {
      snapshot()
      await liftTextEffects(selPieces.map((p) => p.id))
    }
    setFxOpen(true)
  }

  const changeText = (props: TextProps) => {
    if (!textEdit) return
    setTextEdit({ ...textEdit, props })
    textPending.current = { id: textEdit.id, props }
    window.clearTimeout(textTimer.current)
    textTimer.current = window.setTimeout(() => {
      const t = textPending.current
      textPending.current = null
      if (t) void renderText(t.id, t.props)
    }, 110)
  }

  const finishText = () => {
    window.clearTimeout(textTimer.current)
    const t = textPending.current
    textPending.current = null
    setTextEdit(null)
    if (!textEdit) return
    const tid = textEdit.id
    const cur = canvasStore.get(id)
    if (!(t ? t.props : textEdit.props).value.trim()) {
      // left with nothing typed: there is no lettering to keep, so the piece goes rather than
      // staying on the canvas as an invisible layer
      textSeq.current++
      if (cur) canvasStore.update(id, { pieces: textEdit.isNew ? JSON.parse(textEdit.before) : cur.pieces.filter((p) => p.id !== tid) })
      if (textEdit.isNew) history.current.pop()
      setSelected((sel) => sel.filter((x) => x !== tid))
      return
    }
    if (t) void renderText(t.id, t.props)
    // opened and closed without a change: do not leave an undo step that undoes nothing
    else if (cur && !textEdit.isNew && JSON.stringify(cur.pieces) === textEdit.before) history.current.pop()
  }

  const cancelText = () => {
    if (!textEdit) return
    window.clearTimeout(textTimer.current)
    textPending.current = null
    textSeq.current++ // drop a render still in flight
    canvasStore.update(id, { pieces: JSON.parse(textEdit.before) })
    history.current.pop()
    if (textEdit.isNew) setSelected([])
    setTextEdit(null)
  }

  // the panel follows its piece: selecting something else or removing it ends the edit
  useEffect(() => {
    if (!textEdit) return
    const still = doc?.pieces.some((p) => p.id === textEdit.id)
    if (!still || selected.length !== 1 || selected[0] !== textEdit.id) finishText()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, doc?.pieces.length])

  // ---- shapes ----
  // A shape is drawn to an image from its settings, the way lettering is, and redrawn in place
  // as the panel changes them. Drawing is immediate, so there is nothing to wait for.
  const shapePatch = (p: CanvasPiece, shape: ShapeProps): Partial<CanvasPiece> => {
    const c = renderShape(shape)
    return { src: c.toDataURL('image/png'), w: c.width, h: c.height, shape, stretch: undefined }
  }
  const addShape = () => {
    if (!doc) return
    const before = JSON.stringify(doc.pieces)
    snapshot()
    const props = { ...SHAPE_DEFAULTS }
    const base = { id: newId(), src: '', x: CANVAS_W / 2, y: canvasH / 2, scale: 0.5, rotation: 0, w: 1, h: 1, title: 'Shape', freeAspect: true }
    const piece: CanvasPiece = { ...base, ...shapePatch(base, props) }
    canvasStore.update(id, { pieces: [...doc.pieces, piece] })
    setSelected([piece.id])
    setFxOpen(false)
    setShapeEdit({ id: piece.id, props, isNew: true, before })
  }
  const editShape = (p: CanvasPiece) => {
    if (!doc || !p.shape || p.locked) return
    snapshot()
    setSelected([p.id])
    setFxOpen(false)
    setShapeEdit({ id: p.id, props: { ...SHAPE_DEFAULTS, ...p.shape }, isNew: false, before: JSON.stringify(doc.pieces) })
  }
  const changeShape = (props: ShapeProps) => {
    if (!shapeEdit) return
    const cur = canvasStore.get(id)
    const piece = cur?.pieces.find((p) => p.id === shapeEdit.id)
    if (!cur || !piece) return
    // the proportions are whatever the piece has been dragged to on the canvas
    const next = { ...props, ratio: piece.shape?.ratio ?? props.ratio }
    setShapeEdit({ ...shapeEdit, props: next })
    canvasStore.update(id, { pieces: cur.pieces.map((p) => (p.id === shapeEdit.id ? { ...p, ...shapePatch(p, next), fx: followInk(p.fx, ownInkOf(p), ownInkOf({ shape: next })) } : p)) })
  }
  const finishShape = () => {
    // opened and closed without a change: do not leave an undo step that undoes nothing
    const cur = canvasStore.get(id)
    if (shapeEdit && !shapeEdit.isNew && cur && JSON.stringify(cur.pieces) === shapeEdit.before) history.current.pop()
    setShapeEdit(null)
  }
  const cancelShape = () => {
    if (!shapeEdit) return
    canvasStore.update(id, { pieces: JSON.parse(shapeEdit.before) })
    history.current.pop()
    if (shapeEdit.isNew) setSelected([])
    setShapeEdit(null)
  }
  useEffect(() => {
    if (!shapeEdit) return
    const still = doc?.pieces.some((p) => p.id === shapeEdit.id)
    if (!still || selected.length !== 1 || selected[0] !== shapeEdit.id) finishShape()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, doc?.pieces.length])
  // Stretching a shape would stretch its outline with it, thick one way and thin the other. So
  // once a stretch is let go the shape is drawn again at its new proportions, outline even.
  useEffect(() => {
    if (!doc) return
    const timer = window.setTimeout(() => {
      const cur = canvasStore.get(id)
      if (!cur || gesture.current) return
      let changed = false
      const pieces = cur.pieces.map((p) => {
        if (!p.shape || !p.stretch || p.stretch === 1 || isLinear(p.shape.kind)) return p
        changed = true
        return { ...p, ...shapePatch(p, { ...p.shape, ratio: p.w / p.h / p.stretch }) }
      })
      if (changed) canvasStore.update(id, { pieces })
    }, 120)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc])

  // ---- knockout ----
  // A piece set to knock out clears its outline from every layer under it. Each layer that is cut
  // into gets a mask worked out from where the pieces sit, redone whenever any of them moves, and
  // used in place of its plain erase mask everywhere the piece is drawn.
  const knockLive = useRef<Record<string, { key: string; url: string }>>({})
  const knockRun = useRef(0)
  const outlines = useRef(new Map<string, Promise<HTMLCanvasElement | null>>())
  // a knockout piece's silhouette: its image at a working size, less what was erased from it
  const outlineOf = (q: CanvasPiece) => {
    const k = q.src + '|' + (maskOf(q) || '')
    let o = outlines.current.get(k)
    if (!o) {
      o = loadImage(q.src).then((im) => (im ? applyMask(toWidth(im, Math.max(1, Math.round(im.naturalWidth * Math.min(1, 1000 / Math.max(im.naturalWidth, im.naturalHeight))))), maskOf(q)) : null))
      outlines.current.set(k, o)
      if (outlines.current.size > 24) outlines.current.delete(outlines.current.keys().next().value!)
    }
    return o
  }
  const knockersAbove = (pieces: CanvasPiece[], i: number) => pieces.slice(i + 1).filter((q) => q.knockout && !isMissingSrc(q.src))
  useEffect(() => {
    if (!doc) return
    const pieces = doc.pieces
    const timer = window.setTimeout(async () => {
      const run = ++knockRun.current
      const next = { ...knockLive.current }
      const want = new Map<string, { p: CanvasPiece; tops: CanvasPiece[]; key: string }>()
      pieces.forEach((p, i) => {
        const tops = knockersAbove(pieces, i)
        if (!tops.length || isMissingSrc(p.src)) return
        const key = [placeKey(p), maskOf(p) || '', ...tops.map((q) => `${q.id}:${placeKey(q)}:${q.knockTrap || 0}:${srcId(q.src)}:${maskOf(q) || ''}`)].join('|')
        want.set(p.id, { p, tops, key })
      })
      let dirty = false
      for (const pid of Object.keys(next)) {
        if (!want.has(pid)) {
          URL.revokeObjectURL(next[pid].url)
          delete next[pid]
          dirty = true
        }
      }
      for (const [pid, w] of want) {
        if (next[pid]?.key === w.key) continue
        try {
          const c = await knockMask(w.p, w.tops, 1200, outlineOf)
          const blob: Blob | null = await new Promise((r) => c.toBlob(r, 'image/png'))
          if (run !== knockRun.current) return
          if (!blob) continue
          if (next[pid]) URL.revokeObjectURL(next[pid].url)
          next[pid] = { key: w.key, url: URL.createObjectURL(blob) }
          dirty = true
        } catch (e) {
          console.warn('knockout mask failed', e)
        }
      }
      if (dirty && run === knockRun.current) {
        knockLive.current = next
        setKnockUrls({ ...next })
      }
    }, 90)
    return () => window.clearTimeout(timer)
  }, [doc])
  useEffect(() => () => Object.values(knockLive.current).forEach((v) => URL.revokeObjectURL(v.url)), [])
  // the mask a piece is drawn through: with the knockouts above it when there are any
  const effMask = (p: CanvasPiece) => knockUrls[p.id]?.url ?? maskOf(p)

  // ---- print effects on layers ----
  // The look is rendered from each piece's plain source and its recipe, and kept only for this
  // visit: nothing large is stored, and the recipe stays editable.
  const fxLive = useRef<Record<string, { key: string; url: string }>>({})
  const fxRun = useRef(0)
  const fxBases = useRef(new Map<string, Promise<HTMLCanvasElement | null>>())
  // the piece's image at preview size, with what has been erased taken out
  const fxBase = (src: string, mask?: string) => {
    const k = src + '|' + (mask || '')
    let b = fxBases.current.get(k)
    if (!b) {
      b = loadImage(src).then((im) => (im ? applyMask(toWidth(im, Math.max(1, Math.round(im.naturalWidth * Math.min(1, FX_PREVIEW / Math.max(im.naturalWidth, im.naturalHeight))))), mask) : null))
      fxBases.current.set(k, b)
      if (fxBases.current.size > 24) fxBases.current.delete(fxBases.current.keys().next().value!)
    }
    return b
  }
  useEffect(() => {
    if (!doc) return
    const pieces = doc.pieces
    const timer = window.setTimeout(async () => {
      const run = ++fxRun.current
      const next = { ...fxLive.current }
      const publish = () => {
        fxLive.current = next
        setFxUrls({ ...next })
      }
      let dirty = false
      for (const pid of Object.keys(next)) {
        if (!pieces.some((p) => p.id === pid && hasFx(p.fx))) {
          URL.revokeObjectURL(next[pid].url)
          delete next[pid]
          dirty = true
        }
      }
      if (dirty) publish()
      for (const p of pieces) {
        if (!hasFx(p.fx)) continue
        const key = fxKey(p.src, effMask(p), p.fx, p.scale)
        if (next[p.id]?.key === key) continue
        setFxBusy(true)
        const base = await fxBase(p.src, effMask(p))
        await new Promise((r) => setTimeout(r, 0)) // let the panel repaint between layers
        if (run !== fxRun.current) return
        if (!base) continue
        try {
          const out = applyFx(base, p.fx, fxRefWidth(p.scale))
          const blob: Blob | null = await new Promise((r) => out.toBlob(r, 'image/png'))
          if (run !== fxRun.current) return
          if (!blob) continue
          if (next[p.id]) URL.revokeObjectURL(next[p.id].url)
          next[p.id] = { key, url: URL.createObjectURL(blob) }
          publish()
        } catch (e) {
          console.warn('effect render failed', e)
        }
      }
      setFxBusy(false)
    }, 140)
    return () => window.clearTimeout(timer)
  }, [doc, knockUrls])
  useEffect(() => () => Object.values(fxLive.current).forEach((v) => URL.revokeObjectURL(v.url)), [])

  // what a piece looks like right now: through its effects once they have rendered
  const fxShown = (p: CanvasPiece) => hasFx(p.fx) && !!fxUrls[p.id]
  const shownSrc = (p: CanvasPiece) => (fxShown(p) ? fxUrls[p.id].url : p.src)
  // the plain image is shown through its mask; an effect render already has the mask in it
  const shownMask = (p: CanvasPiece, fit: '100% 100%' | 'contain' = '100% 100%') => (fxShown(p) ? {} : maskCss(effMask(p), fit))

  const fxSession = useRef(0)
  const fxCommit = useRef(0)
  const setSelFx = (fx: PieceFx) => {
    if (!doc || !selPieces.length) return
    const now = Date.now()
    if (now - fxSession.current > 900) snapshot() // one undo step per burst of slider movement
    fxSession.current = now
    const value = fx.stack.length ? fx : undefined
    updatePieces((p) => (selSet.has(p.id) ? { fx: value } : null))
    window.clearTimeout(fxCommit.current)
    fxCommit.current = window.setTimeout(() => {
      const cur = liveRefs.current.doc
      if (cur) canvasStore.update(cur.id, { pieces: inFlight.current ?? cur.pieces })
      inFlight.current = null
    }, 320)
  }
  useEffect(() => {
    if (fxOpen && !selected.length) setFxOpen(false)
  }, [fxOpen, selected.length])

  // ---- erase, and cut out the background, of one piece ----
  const toCanvas = (im: HTMLImageElement) => {
    const c = document.createElement('canvas')
    c.width = im.naturalWidth
    c.height = im.naturalHeight
    c.getContext('2d')!.drawImage(im, 0, 0)
    return c
  }
  const openErase = async (p: CanvasPiece) => {
    setBusy('Opening…')
    const im = await loadImage(p.src)
    const m = maskOf(p) ? await loadImage(maskOf(p)!) : null
    if (!im) {
      setBusy(null)
      say('Could not open that piece for erasing')
      return
    }
    // A layer with effects is painted as it looks on the canvas. The effects are run on the whole
    // image, erased parts included, so there is something to see when they are restored.
    let display: HTMLCanvasElement | undefined
    if (hasFx(p.fx)) {
      await new Promise((r) => setTimeout(r, 30)) // let "Opening…" show first
      try {
        display = applyFx(toWidth(im, Math.max(1, Math.round(im.naturalWidth * Math.min(1, FX_PREVIEW / Math.max(im.naturalWidth, im.naturalHeight))))), p.fx, fxRefWidth(p.scale))
      } catch {
        /* fall back to the plain image */
      }
    }
    setBusy(null)
    setErasing({ id: p.id, canvas: toCanvas(im), display, mask: m ? toCanvas(m) : null })
  }

  // Background removal, the same two routes as the image editor: the free one that runs on the
  // device, and the precise one that sends the picture to the cutout service (it costs a studio
  // credit, so it is the second thing to try). Either way the outline is traced at a working size
  // and kept as the layer's mask, so the image itself is untouched.
  const cutOut = async (p: CanvasPiece, precise = false) => {
    setBusy(precise ? 'Removing background (precise)…' : 'Removing background on-device…')
    try {
      const im = (p.hi ? await loadImage(p.hi) : null) || (await loadImage(p.src))
      if (!im) throw new Error('the image would not load')
      const small = toWidth(im, Math.round(im.naturalWidth * Math.min(1, (precise ? 2200 : 2400) / Math.max(im.naturalWidth, im.naturalHeight))))
      let out: Blob
      if (precise) {
        // sent as a JPEG to stay under the request limit; one with transparency goes onto white first
        const flat = document.createElement('canvas')
        flat.width = small.width
        flat.height = small.height
        const fc = flat.getContext('2d')!
        fc.fillStyle = '#fff'
        fc.fillRect(0, 0, flat.width, flat.height)
        fc.drawImage(small, 0, 0)
        const res = await fetch('/api/removebg', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ image: flat.toDataURL('image/jpeg', 0.92) }) })
        if (!res.ok) {
          let msg = `the cutout service answered ${res.status}`
          try {
            msg = (await res.json())?.error || msg
          } catch { /* keep the status */ }
          throw new Error(msg)
        }
        out = await res.blob()
      } else {
        const input: Blob = await new Promise((r, j) => small.toBlob((b) => (b ? r(b) : j(new Error('encode failed'))), 'image/png'))
        const { removeBackground } = await import('@imgly/background-removal')
        out = await removeBackground(input, {
          output: { format: 'image/png', quality: 1 },
          progress: (key: string, cur: number, total: number) => {
            if (key.startsWith('fetch:')) setBusy(`Preparing cutout model… ${total ? Math.round((cur / total) * 100) : 0}%`)
            else setBusy('Removing background on-device…')
          },
        })
      }
      const url = URL.createObjectURL(out)
      const cut = await loadImage(url)
      URL.revokeObjectURL(url)
      if (!cut) throw new Error('the cutout came back empty')
      // Kept as the layer's mask, not cut into the image: anything the cutout took by mistake
      // can be painted back with Erase / restore. A new cutout starts from the whole image, so
      // trying the precise one after the standard one is not held to the first one's mistakes.
      const mask = document.createElement('canvas')
      mask.width = cut.naturalWidth
      mask.height = cut.naturalHeight
      const ctx = mask.getContext('2d')!
      ctx.drawImage(cut, 0, 0)
      ctx.globalCompositeOperation = 'source-in'
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, mask.width, mask.height)
      ctx.globalCompositeOperation = 'source-over'
      const cur = canvasStore.get(id)
      if (!cur) return
      snapshot()
      canvasStore.update(id, { pieces: cur.pieces.map((x) => (x.id === p.id ? { ...x, mask: mask.toDataURL('image/png') } : x)) })
    } catch (e) {
      const msg = (e as Error).message
      say(/MIME type|dynamically imported|Importing a module/i.test(msg) ? 'The app updated in the background. Reload the page to use the cutout.' : 'Cutout failed: ' + msg)
    } finally {
      setBusy(null)
    }
  }

  // ---- export ----
  // Draw one piece as it stands on the canvas (effects, erasing, blend, opacity and all) onto a
  // context scaled at `k` pixels per canvas unit. `tops` are the knockout pieces to cut out of it.
  const paintPiece = async (ctx: CanvasRenderingContext2D, p: CanvasPiece, k: number, tops: CanvasPiece[], light: boolean) => {
    // prefer the full-resolution original; fall back to the on-screen source if it won't load
    const img = (p.hi && !light ? await loadImage(p.hi) : null) || (await loadImage(p.src))
    if (!img) return
    const size = pieceSize(p)
    const wpx = size.w * k
    const hpx = size.h * k
    let drawSrc: CanvasImageSource = wpx > img.naturalWidth * 1.8 ? upscale(img, Math.round(wpx), Math.round((wpx * p.h) / p.w)) : img
    // what the piece is cut down to: its own erasing, and the outlines of any knockout pieces
    // above it, worked out again at this size so the edge is as sharp as the rest
    const cut: string | HTMLCanvasElement | undefined = tops.length ? await knockMask(p, tops, Math.max(64, Math.min(4000, Math.round(Math.max(wpx, hpx)))), outlineOf) : maskOf(p)
    if (hasFx(p.fx)) {
      // run the effects again at the size the piece is drawn, so dots and grain are sharp rather
      // than enlarged from the on-screen preview
      const base = await applyMask(toWidth(img, Math.max(64, Math.min(4000, Math.round(wpx)))), cut)
      drawSrc = applyFx(base, p.fx, fxRefWidth(p.scale))
    } else if (cut) {
      // erased and knocked-out parts are left out; the image itself still has them
      drawSrc = await applyMask(toWidth(img, Math.max(64, Math.min(4000, Math.round(wpx)))), cut)
    }
    ctx.imageSmoothingQuality = 'high'
    ctx.save()
    ctx.translate(p.x * k, p.y * k)
    ctx.rotate((p.rotation * Math.PI) / 180)
    if (p.flipH) ctx.scale(-1, 1)
    ctx.globalCompositeOperation = (p.blend && p.blend !== 'normal' ? p.blend : 'source-over') as GlobalCompositeOperation
    ctx.globalAlpha = p.opacity ?? 1
    ctx.drawImage(drawSrc, -wpx / 2, -hpx / 2, wpx, hpx)
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
    ctx.restore()
  }

  // ---- merge layers ----
  // One selected layer merges into the layer under it; several merge with each other. They are
  // drawn together, exactly as they look, into a single image layer that takes the place of the
  // lowest one. That is a flattening: text, shapes and effects stop being editable in it, and
  // undo is the way back.
  const mergeSel = async () => {
    if (!doc || busy) return
    let set = selPieces
    if (set.length === 1) {
      const idx = doc.pieces.indexOf(set[0])
      if (idx <= 0) return say('There is no layer under this one to merge into')
      set = [doc.pieces[idx - 1], set[0]]
    }
    if (set.length < 2) return
    if (set.some((p) => p.locked)) return say('Unlock the layers first')
    if (set.some((p) => isMissingSrc(p.src))) return say('One of these layers has an image that is on another device')
    const box = unionOf(set)!
    setBusy('Merging…')
    await new Promise((r) => setTimeout(r, 30))
    try {
      // sharp enough for the most detailed layer in the set, within what a canvas can hold
      const detail = Math.max(...set.map((p) => (hasFx(p.fx) ? 2 : p.w / pieceSize(p).w)))
      const k = Math.max(0.2, Math.min(detail, 4000 / Math.max(box.x1 - box.x0, box.y1 - box.y0)))
      const c = document.createElement('canvas')
      c.width = Math.max(1, Math.ceil((box.x1 - box.x0) * k))
      c.height = Math.max(1, Math.ceil((box.y1 - box.y0) * k))
      const ctx = c.getContext('2d')!
      ctx.translate(-box.x0 * k, -box.y0 * k)
      for (const [i, p] of set.entries()) {
        // the lowest keeps its blend mode as the merged layer's own; within the set it is the base
        await paintPiece(ctx, i === 0 ? { ...p, blend: 'normal' } : p, k, set.slice(i + 1).filter((q) => q.knockout), false)
      }
      const merged: CanvasPiece = {
        id: newId(),
        src: c.toDataURL('image/png'),
        x: (box.x0 + box.x1) / 2,
        y: (box.y0 + box.y1) / 2,
        scale: (box.x1 - box.x0) / 500,
        rotation: 0,
        w: c.width,
        h: c.height,
        title: 'Merged layers',
        blend: set[0].blend,
        knockout: set.every((p) => p.knockout) || undefined,
      }
      const cur = canvasStore.get(id)
      if (!cur) return
      const ids = new Set(set.map((p) => p.id))
      snapshot()
      canvasStore.update(id, { pieces: cur.pieces.flatMap((p) => (p.id === set[0].id ? [merged] : ids.has(p.id) ? [] : [p])) })
      setFxOpen(false)
      setSelected([merged.id])
      say(`${set.length} layers merged into one image. Undo brings them back.`)
    } catch (e) {
      say('Could not merge: ' + (e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  // `light` draws from the on-screen images instead of fetching each full-resolution original
  const renderCanvas = useCallback(async (scale = exportScale, light = false): Promise<HTMLCanvasElement> => {
    if (!doc) throw new Error('no canvas')
    const W = 2000 * scale
    const H = Math.round(W / doc.aspect)
    const c = document.createElement('canvas')
    c.width = W
    c.height = H
    const ctx = c.getContext('2d')!
    const bg = bgValue(doc.background)
    const bgUrl = backgroundImageUrl(bg)
    if (bgUrl) {
      const img = await new Promise<HTMLImageElement>((ok, bad) => {
        const im = new Image()
        im.onload = () => ok(im)
        im.onerror = () => bad(new Error('background failed'))
        im.src = bgUrl
      })
      const deg = doc.bgRotate || 0
      const turned = deg % 180 !== 0
      const nw = img.naturalWidth
      const nh = img.naturalHeight
      const ew = turned ? nh : nw
      const eh = turned ? nw : nh
      // a cut-out sheet or garment keeps its silhouette (contain); a full-bleed paper covers
      const grow = bg.startsWith('garment:') ? 1.16 : 1
      const k = bgScale(bg, doc.bgFit, W, H, ew, eh, grow)
      ctx.save()
      ctx.translate(W / 2, H / 2)
      ctx.rotate((deg * Math.PI) / 180)
      const src = k > 1.8 ? upscale(img, Math.round(nw * k), Math.round(nh * k)) : img
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(src, (-nw * k) / 2, (-nh * k) / 2, nw * k, nh * k)
      ctx.restore()
    } else if (doc.background !== 'transparent') {
      ctx.fillStyle = doc.background
      ctx.fillRect(0, 0, W, H)
    }
    const k = W / CANVAS_W
    for (const [index, p] of doc.pieces.entries()) await paintPiece(ctx, p, k, knockersAbove(doc.pieces, index), light)
    return c
  }, [doc, exportScale])

  // A small picture of the canvas for the lists it appears in, redrawn a moment after it changes.
  const thumbKey = useRef('')
  useEffect(() => {
    if (!doc || !doc.pieces.length) return
    const key = JSON.stringify([doc.pieces.map((p) => [p.id, placeKey(p), srcId(p.src), p.mask ? srcId(p.mask) : '', p.fx, p.blend, p.opacity, p.knockout, p.knockTrap]), doc.background, doc.aspect, doc.bgRotate])
    if (!thumbKey.current) thumbKey.current = doc.thumb ? key : '' // already has one for how it was left
    if (key === thumbKey.current) return
    const timer = window.setTimeout(async () => {
      try {
        const c = await renderCanvas(0.13, true)
        const flat = document.createElement('canvas')
        flat.width = c.width
        flat.height = c.height
        const ctx = flat.getContext('2d')!
        ctx.fillStyle = '#f3f1e8'
        ctx.fillRect(0, 0, flat.width, flat.height)
        ctx.drawImage(c, 0, 0)
        thumbKey.current = key
        if (canvasStore.get(id)) canvasStore.update(id, { thumb: flat.toDataURL('image/jpeg', 0.72) })
      } catch {
        /* the list just shows it without a picture */
      }
    }, 2500)
    return () => window.clearTimeout(timer)
  }, [doc, id, renderCanvas])

  // ---- eyedropper ----
  // Picks a colour for whichever colour control asked. Where the browser has its own eyedropper
  // (Chrome, Edge) that is used, and it can sample anywhere on screen. Elsewhere the canvas is
  // drawn once and the next click on it reads the colour from that drawing.
  const [dropper, setDropper] = useState<null | { shot: HTMLCanvasElement; done: (hex: string | null) => void }>(null)
  const [dropHover, setDropHover] = useState<null | { hex: string | null; x: number; y: number }>(null)
  const pickColor = useCallback(async (): Promise<string | null> => {
    const Native = (window as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper
    if (Native) {
      try {
        const hex = (await new Native().open()).sRGBHex
        return /^#[0-9a-f]{6}$/i.test(hex) ? hex.toLowerCase() : null
      } catch {
        return null // dismissed with Escape
      }
    }
    try {
      const shot = await renderCanvas(Math.max(0.25, Math.min(1, boardW / 2000)), true)
      return await new Promise<string | null>((done) => setDropper({ shot, done }))
    } catch {
      say('Could not read the canvas colours')
      return null
    }
  }, [renderCanvas, boardW, say])
  // the colour of the canvas under a point on screen, from the drawing made when the dropper opened
  const dropAt = (cx: number, cy: number): string | null => {
    const r = boardRef.current?.getBoundingClientRect()
    if (!dropper || !r) return null
    const x = Math.floor(((cx - r.left) / r.width) * dropper.shot.width)
    const y = Math.floor(((cy - r.top) / r.height) * dropper.shot.height)
    if (x < 0 || y < 0 || x >= dropper.shot.width || y >= dropper.shot.height) return null
    const d = dropper.shot.getContext('2d', { willReadFrequently: true })!.getImageData(x, y, 1, 1).data
    if (d[3] < 8) return null // nothing there: a transparent canvas
    // a see-through pixel is read as it looks over white
    const over = (v: number) => Math.round(v * (d[3] / 255) + 255 * (1 - d[3] / 255))
    return '#' + [d[0], d[1], d[2]].map((v) => over(v).toString(16).padStart(2, '0')).join('')
  }
  const endDrop = (hex: string | null) => {
    dropper?.done(hex)
    setDropper(null)
    setDropHover(null)
  }
  useEffect(() => {
    if (!dropper) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      endDrop(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dropper])

  const exportImage = useCallback(() => {
    setBusy('Rendering…')
    setTimeout(async () => {
      try {
        const c = await renderCanvas()
        let blob: Blob | null = await new Promise((r) => c.toBlob(r, 'image/png'))
        if (!blob) throw new Error('render failed')
        // a canvas with a physical size carries its resolution, so it prints at that size
        if (exportChoice.dpi) blob = await withDpi(blob, exportChoice.dpi)
        await saveImage(blob, `${(doc?.name || 'canvas').replace(/[^a-zA-Z0-9._-]+/g, '-')}.png`)
      } catch (e) {
        say('Export failed: ' + (e as Error).message)
      } finally {
        setBusy(null)
      }
    }, 30)
  }, [renderCanvas, doc, say, exportChoice.dpi])

  const saveToEdits = useCallback(() => {
    setBusy('Saving…')
    setTimeout(async () => {
      try {
        const full = await renderCanvas()
        let url: string
        // (Save to Edits uploads a bounded rendition of this; Save/Download keeps the full size.)
        if (user) {
          // upload a bounded rendition; only downscale finished pixels until it fits the cap
          let c: HTMLCanvasElement = full
          if (c.width > 1600) {
            const s2 = document.createElement('canvas')
            s2.width = 1600
            s2.height = Math.round((1600 * c.height) / c.width)
            s2.getContext('2d')!.drawImage(c, 0, 0, s2.width, s2.height)
            c = s2
          }
          let blob: Blob | null = await new Promise((r) => c.toBlob(r, 'image/png'))
          while (blob && blob.size > 4_200_000 && c.width > 700) {
            const s2 = document.createElement('canvas')
            s2.width = Math.round(c.width * 0.8)
            s2.height = Math.round(c.height * 0.8)
            s2.getContext('2d')!.drawImage(c, 0, 0, s2.width, s2.height)
            c = s2
            blob = await new Promise((r) => c.toBlob(r, 'image/png'))
          }
          if (!blob) throw new Error('render failed')
          url = await uploadEdit(blob, 'image/png')
        } else {
          const small = document.createElement('canvas')
          small.width = 1400
          small.height = Math.round(1400 / (doc?.aspect || 1))
          small.getContext('2d')!.drawImage(full, 0, 0, small.width, small.height)
          // stored in IndexedDB rather than as a data URL, so repeated saves do not exhaust
          // the origin's localStorage quota
          const blob: Blob | null = await new Promise((r) => small.toBlob(r, 'image/jpeg', 0.85))
          if (!blob) throw new Error('render failed')
          const key = `canvas-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
          if (!(await putBlob(key, blob))) throw new Error('This browser would not store the image (private browsing can block it).')
          url = IDB_PREFIX + key
        }
        const item: Item = {
          // one entry per canvas: saving again updates its picture rather than adding another
          id: `edits:canvas-${doc?.id}`,
          canvasId: doc?.id,
          source: 'edits',
          sourceName: 'My edits',
          sourceUrl: '',
          title: `${doc?.name || 'Canvas'} · collage`,
          creator: 'Canvas studio',
          dateDisplay: new Date().toLocaleDateString(),
          yearStart: null,
          yearEnd: null,
          objectType: 'Canvas',
          medium: `${doc?.pieces.length ?? 0} pieces`,
          culture: null,
          place: null,
          publicDomain: null,
          rightsLabel: 'Collage of open collection works',
          licenseUrl: null,
          thumbnailUrl: url,
          imageUrl: url,
          originalImageUrl: url,
          width: null,
          height: null,
          contentType: 'image',
          files: [],
        }
        const board = boardStore.create('Edits', 'edits')
        boardStore.upsertItem(board.id, item)
        const failed = boardStore.lastPersistError()
        if (failed) throw new Error(failed)
        say((user ? 'Saved to your Edits board' : 'Saved to Edits (this browser)') + '. Open it there and choose “Keep editing in Canvas” to come back to the layers.')
      } catch (e) {
        say('Save failed: ' + (e as Error).message)
      } finally {
        setBusy(null)
      }
    }, 30)
  }, [renderCanvas, doc, user, say])

  if (!doc) {
    return (
      <div className="viewer canvas-studio">
        <div className="vtop">
          <button className="btn" onClick={onClose}>← Back</button>
          <strong style={{ fontSize: 13 }}>Canvas</strong>
        </div>
        <div className="empty"><p>This canvas no longer exists.</p></div>
      </div>
    )
  }

  const CHECKER = 'repeating-conic-gradient(#e3e0d9 0% 25%, #efece6 0% 50%)'
  const bgVal = bgValue(doc.background)
  const bgUrl = backgroundImageUrl(bgVal)
  const bgStyle: React.CSSProperties = bgUrl
    ? { backgroundImage: CHECKER, backgroundSize: '16px 16px' }
    : bgVal === 'transparent'
      ? { backgroundImage: CHECKER, backgroundSize: '16px 16px' }
      : { background: bgVal }
  // the sheet is a real element rather than a CSS background so it can be turned 90 degrees
  const bgImgStyle = (bw = boardW, bh = boardH): React.CSSProperties | null => {
    if (!bgUrl || !bgNatural) return null
    const deg = doc.bgRotate || 0
    const turned = deg % 180 !== 0
    const ew = turned ? bgNatural.h : bgNatural.w
    const eh = turned ? bgNatural.w : bgNatural.h
    // garments read better filling more of the board than a strict contain
    const grow = bgVal.startsWith('garment:') ? 1.16 : 1
    const k = bgScale(bgVal, doc.bgFit, bw, bh, ew, eh, grow)
    return {
      position: 'absolute',
      left: '50%',
      top: '50%',
      width: bgNatural.w * k,
      height: bgNatural.h * k,
      transform: `translate(-50%, -50%) rotate(${deg}deg)`,
      pointerEvents: 'none',
    }
  }

  // where a piece sits and how it is drawn, at `u` screen pixels per canvas unit
  const pieceStyle = (p: CanvasPiece, u: number): React.CSSProperties => {
    const size = pieceSize(p)
    return {
      width: size.w * u,
      height: size.h * u,
      left: p.x * u - (size.w * u) / 2,
      top: p.y * u - (size.h * u) / 2,
      transform: `rotate(${p.rotation}deg)${p.flipH ? ' scaleX(-1)' : ''}`,
      mixBlendMode: (p.blend && p.blend !== 'normal' ? p.blend : undefined) as React.CSSProperties['mixBlendMode'],
      opacity: p.opacity ?? 1,
    }
  }

  // The rest of the canvas, laid out around the layer being erased. The eraser works in the
  // layer's own pixels, so the canvas is drawn at whatever scale makes the two line up.
  const eraseContext = (): MaskContext | undefined => {
    const p = erasing && doc.pieces.find((x) => x.id === erasing.id)
    if (!erasing || !p) return undefined
    const idx = doc.pieces.indexOf(p)
    const work = maskWorkSize(erasing.canvas)
    const size = pieceSize(p)
    const u = work.w / size.w // eraser pixels per canvas unit
    const ay = (size.h * u) / work.h
    const rad = (p.rotation * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    const fx = p.flipH ? -1 : 1
    const matrix: MaskContext['matrix'] = [fx * cos, fx * sin, -ay * sin, ay * cos]
    // the layer's centre in eraser coordinates fixes where the canvas origin falls
    const cx = (matrix[0] * work.w) / 2 + (matrix[2] * work.h) / 2
    const cy = (matrix[1] * work.w) / 2 + (matrix[3] * work.h) / 2
    const frame: React.CSSProperties = { left: cx - p.x * u, top: cy - p.y * u, width: CANVAS_W * u, height: canvasH * u }
    const layer = (q: CanvasPiece) => (
      <div key={q.id} className="piece" style={pieceStyle(q, u)}>
        <img src={shownSrc(q)} alt="" draggable={false} style={shownMask(q)} />
      </div>
    )
    const bgImg = bgUrl ? bgImgStyle(CANVAS_W * u, canvasH * u) : null
    return {
      matrix,
      blend: p.blend,
      opacity: p.opacity,
      below: (
        <div className="mask-artboard" style={{ ...frame, ...bgStyle }}>
          {bgUrl && bgImg && <img className="artboard-bg" src={bgUrl} alt="" draggable={false} style={bgImg} />}
          {doc.pieces.slice(0, idx).map(layer)}
        </div>
      ),
      above: <div className="mask-artboard" style={frame}>{doc.pieces.slice(idx + 1).map(layer)}</div>,
    }
  }

  // With no effects yet, the panel starts from the layer's own colour when it has one (lettering
  // or a shape), so a halftone of orange text comes out orange rather than black.
  const ownInk = ownInkOf(one)
  const fxStart: PieceFx = ownInk ? { ...FX_DEFAULTS, tex: { ...FX_DEFAULTS.tex, ink: ownInk }, ht: { ...FX_DEFAULTS.ht, ink: ownInk } } : FX_DEFAULTS
  const sizeKey = doc.size
    ? SIZE_PRESETS.find((x) => sameSize(x.size, doc.size))?.key ?? 'custom'
    : SIZE_PRESETS.find((x) => x.aspect && Math.abs(x.aspect - doc.aspect) < 0.0005)?.key ?? 'custom'
  // an exact size also sets the canvas's shape; what is on it stays where it is
  const setSize = (size: CanvasSize) => {
    const max = SIZE_LIMIT[size.unit]
    const w = Math.min(max, size.w)
    const h = Math.min(max, size.h)
    if (!(w > 0) || !(h > 0) || w / h > 20 || h / w > 20) return
    snapshot()
    setExportPick(null)
    canvasStore.update(id, { size: { w, h, unit: size.unit }, aspect: w / h })
  }
  const selFx = selPieces.find((p) => hasFx(p.fx))?.fx ?? fxStart
  const fxMixed = selPieces.length > 1 && new Set(selPieces.map((p) => JSON.stringify(hasFx(p.fx) ? p.fx : null))).size > 1
  const textPiece = textEdit ? doc.pieces.find((p) => p.id === textEdit.id) : undefined
  const shapePiece = shapeEdit ? doc.pieces.find((p) => p.id === shapeEdit.id) : undefined
  const panel = textEdit && textPiece ? 'text' : shapeEdit && shapePiece ? 'shape' : fxOpen && selPieces.length ? 'fx' : null
  const anyStretched = selPieces.some((p) => p.stretch && p.stretch !== 1)
  const allFree = selPieces.length > 0 && selPieces.every((p) => p.freeAspect)
  const allKnock = selPieces.length > 0 && selPieces.every((p) => p.knockout)

  return (
    <div className={'viewer canvas-studio' + (panel ? ' panel-open' : '')} role="dialog" aria-modal="true">
      <div className="vtop">
        <button className="btn" onClick={onClose}>← Back</button>
        <button className="btn link" style={{ fontWeight: 700 }} onClick={() => { const n = prompt('Canvas name', doc.name); if (n) canvasStore.update(id, { name: n }) }}>{doc.name}</button>
        <button className="btn small" onClick={() => setMenu(true)}>☰</button>
        <button className="btn small" onClick={() => setHelp(true)} aria-label="How Canvas works" title="How Canvas works">?</button>
        <span style={{ flex: 1 }} />
        <span className={'save-state' + (saveState === 'error' ? ' bad' : '')} title={SAVE_STATES[saveState].title}>{SAVE_STATES[saveState].label}</span>
        <button className="btn small" onClick={undo} disabled={!history.current.length} aria-label="Undo">↩</button>
        <button className="btn small" onClick={redo} disabled={!future.current.length} aria-label="Redo">↪</button>
        <button className="btn primary" onClick={exportImage} disabled={!!busy}>{isTouch() ? 'Save' : 'Download'}</button>
      </div>
      <div
        className={'stage canvas-stage' + (spaceHeld ? ' space-pan' : '') + (panning ? ' panning' : '')}
        ref={stageRef}
        onPointerDownCapture={onStagePointerDownCapture}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; if (!dropping) setDropping(true) } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false) }}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return
          e.preventDefault()
          setDropping(false)
          void addUploads([...e.dataTransfer.files], clientToCanvas(e.clientX, e.clientY))
        }}
        style={{ touchAction: 'none', overflow: 'hidden', background: '#2a2925' }}
        onPointerDown={onStagePointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endGesture}
        onPointerCancel={endGesture}
      >
        {busy && <div className="busy-pill" style={{ position: 'absolute', zIndex: 5 }}>{busy}</div>}
        {dropping && <div className="drop-veil"><span>Drop images to add them to the canvas</span></div>}
        {dropper && (
          <div
            className="dropper-veil"
            onPointerDown={(e) => e.stopPropagation()}
            onPointerMove={(e) => setDropHover({ hex: dropAt(e.clientX, e.clientY), x: e.clientX, y: e.clientY })}
            onPointerLeave={() => setDropHover(null)}
            onClick={(e) => {
              const hex = dropAt(e.clientX, e.clientY)
              if (hex) endDrop(hex)
            }}
          >
            <span className="dropper-hint">Click a colour on the canvas · Esc to cancel</span>
            {dropHover && (
              <span className="dropper-chip" style={{ left: dropHover.x + 16, top: dropHover.y + 16 }}>
                <i style={{ background: dropHover.hex || 'transparent' }} />
                {dropHover.hex || 'off the canvas'}
              </span>
            )}
          </div>
        )}
        <div className="artboard" ref={boardRef} style={{ width: boardW, height: boardH, transform: `translate(${view.x}px, ${view.y}px)`, ...bgStyle }}>
          {bgUrl && bgImgStyle() && <img className="artboard-bg" src={bgUrl} alt="" draggable={false} style={bgImgStyle()!} />}
          {snap.v !== null && <div className="guide gv" style={{ left: snap.v * unit }} />}
          {snap.h !== null && <div className="guide gh" style={{ top: snap.h * unit }} />}
          {marquee && (
            <div
              className="marquee"
              style={{
                left: Math.min(marquee.x0, marquee.x1) * unit,
                top: Math.min(marquee.y0, marquee.y1) * unit,
                width: Math.abs(marquee.x1 - marquee.x0) * unit,
                height: Math.abs(marquee.y1 - marquee.y0) * unit,
              }}
            />
          )}
          {doc.pieces.map((p) => (
            <div
              key={p.id}
              className={'piece' + (selSet.has(p.id) ? ' sel' : '') + (isMissingSrc(p.src) ? ' missing' : '')}
              style={pieceStyle(p, unit)}
              onPointerDown={(e) => onPiecePointerDown(e, p)}
              onDoubleClick={() => (p.text ? void editText(p) : p.shape ? editShape(p) : undefined)}
            >
              {isMissingSrc(p.src) ? (
                <span className="piece-missing">This image is stored on the device it was added from</span>
              ) : (
                <img src={shownSrc(p)} alt={p.title || ''} draggable={false} style={shownMask(p)} />
              )}
            </div>
          ))}
          {/* the handles sit above every layer, so a piece under another one can still be resized */}
          {one && !one.locked && (
            <div className="piece-handles" style={{ ...pieceStyle(one, unit), mixBlendMode: undefined, opacity: 1 }}>
              {(['nw', 'ne', 'sw', 'se'] as const).map((c) => (
                <span key={c} className={'scale-handle ' + c} onPointerDown={(e) => onHandleDown(e, one, c)} title={one.freeAspect ? 'Drag to resize freely, hold shift to keep the proportions' : 'Drag to resize, hold shift to stretch'} />
              ))}
              {one.freeAspect && (['n', 's', 'e', 'w'] as const).map((c) => (
                <span key={c} className={'scale-handle edge ' + c} onPointerDown={(e) => onHandleDown(e, one, c)} title="Drag to stretch this side" />
              ))}
              <span className="rotate-handle" onPointerDown={(e) => onRotateDown(e, one)} title="Drag to rotate, hold shift to snap" />
            </div>
          )}
        </div>
        {doc.pieces.length > 0 && (
          <div className="layerstrip">
            {[...doc.pieces].reverse().map((p) => (
              <div key={p.id} className={'layerrow' + (selSet.has(p.id) ? ' sel' : '')}>
                <button
                  className={'layerthumb' + (selSet.has(p.id) ? ' sel' : '') + (p.locked ? ' locked' : '')}
                  onClick={(e) => setSelected(e.shiftKey ? (selSet.has(p.id) ? selected.filter((x) => x !== p.id) : [...selected, p.id]) : [p.id])}
                  title={p.title || 'Layer'}
                >
                  {!isMissingSrc(p.src) && <img src={shownSrc(p)} alt="" draggable={false} style={shownMask(p, 'contain')} />}
                  <span className="layerlock" onClick={(e) => { e.stopPropagation(); toggleLock(p.id) }} title={p.locked ? 'Unlock this layer' : 'Lock this layer'}>
                    {p.locked ? '🔒' : '🔓'}
                  </span>
                </button>
                {selSet.has(p.id) && (
                  <div className="layermove">
                    <button onClick={() => movePiece(p.id, 1)} disabled={doc.pieces[doc.pieces.length - 1]?.id === p.id} title="Bring forward">▲</button>
                    <button onClick={() => movePiece(p.id, -1)} disabled={doc.pieces[0]?.id === p.id} title="Send back">▼</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        <div className="zoombar">
          <button onClick={() => setView((v) => ({ ...v, z: Math.max(0.4, v.z / 1.25) }))} title="Zoom out">−</button>
          <button className="zoomlabel" onClick={() => setView({ z: 1, x: 0, y: 0 })} title="Fit the canvas">{Math.round(view.z * 100)}%</button>
          <button onClick={() => setView((v) => ({ ...v, z: Math.min(6, v.z * 1.25) }))} title="Zoom in">+</button>
        </div>
        {doc.pieces.length === 0 && !busy && (
          <div className="ph" style={{ position: 'absolute', color: '#bdb9af', textAlign: 'center' }}>
            <p style={{ margin: 0 }}>Empty canvas</p>
            <p style={{ margin: '4px 0 0', fontSize: 12 }}>Add images from your edits, boards, or device.</p>
          </div>
        )}
      </div>
      {help && <ToolIntro kind="canvas" onClose={() => { markToolIntroSeen('canvas'); setHelp(false) }} />}
      <EyedropContext.Provider value={pickColor}>
      <div className="canvas-dock">
        {panel === 'text' && textEdit && textPiece && (
          <TextPanel
            props={textEdit.props}
            isNew={textEdit.isNew}
            size={(FONT_PX * 500 * textPiece.scale) / textPiece.w}
            onChange={changeText}
            onSize={(n) => {
              const cur = canvasStore.get(id)
              if (cur) canvasStore.update(id, { pieces: cur.pieces.map((p) => (p.id === textEdit.id ? { ...p, scale: (n * p.w) / (500 * FONT_PX) } : p)) })
            }}
            onDone={finishText}
            onCancel={cancelText}
            effects={hasFx(textPiece.fx) ? textPiece.fx.stack.map((k) => (k === 'halftone' ? 'Halftone' : effectDef(k).label)).join(' + ') : ''}
            onEffects={() => { finishText(); setFxOpen(true) }}
            say={say}
          />
        )}
        {panel === 'shape' && shapeEdit && (
          <ShapePanel
            props={shapeEdit.props}
            isNew={shapeEdit.isNew}
            onChange={changeShape}
            onDone={finishShape}
            onCancel={cancelShape}
            onEffects={() => { setShapeEdit(null); setFxOpen(true) }}
          />
        )}
        {panel === 'fx' && (
          <FxPanel fx={selFx} count={selPieces.length} mixed={fxMixed} rendering={fxBusy} onChange={setSelFx} onDone={() => setFxOpen(false)} />
        )}
        {!panel && (<>
        <div className="chips" style={{ margin: 0 }}>
          <button className="btn small primary" onClick={() => setPicker(true)}>+ Add image</button>
          <button className="btn small" onClick={() => void addText()} disabled={!!busy}>+ Add text</button>
          <button className="btn small" onClick={addShape}>+ Add shape</button>
          <button className="btn small" onClick={() => setBgPicker(true)} style={{ gap: 6 }}>
            <span
              className="bg-swatch"
              style={bgUrl ? { backgroundImage: `url(${bgUrl})` } : bgVal === 'transparent' ? { backgroundImage: CHECKER, backgroundSize: '8px 8px' } : { background: bgVal }}
            />
            {isSheetValue(bgVal) ? backgroundLabel(bgVal) : bgVal === 'transparent' ? 'Transparent' : 'Colour'}
          </button>
          {isSheetValue(bgVal) && (
            <button className="btn small" onClick={() => { snapshot(); canvasStore.update(id, { bgRotate: ((doc.bgRotate || 0) + 90) % 360 }) }} title="Turn the sheet 90 degrees">
              Rotate
            </button>
          )}
          {isSheetValue(bgVal) && isContainedBackground(bgVal) && (
            <button
              className={'btn small' + (doc.bgFit === 'fill' ? ' active' : '')}
              onClick={() => { snapshot(); canvasStore.update(id, { bgFit: doc.bgFit === 'fill' ? undefined : 'fill' }) }}
              title={doc.bgFit === 'fill' ? 'The background is enlarged to cover the whole canvas. Click to show the whole sheet inside it again.' : 'The whole sheet is shown inside the canvas. Click to enlarge it so it covers the canvas edge to edge.'}
            >
              {doc.bgFit === 'fill' ? 'Background fills canvas' : 'Fill canvas with background'}
            </button>
          )}
          <select
            className="input btn-like"
            title="Canvas size"
            aria-label="Canvas size"
            value={sizeKey}
            onChange={(e) => {
              const v = e.target.value
              if (v === 'custom') {
                setCustomSize(true)
                if (!doc.size) setSize({ w: 8, h: Math.round((8 / doc.aspect) * 100) / 100, unit: 'in' })
                return
              }
              const pre = SIZE_PRESETS.find((x) => x.key === v)
              if (!pre) return
              setCustomSize(false)
              if (pre.size) setSize(pre.size)
              else { snapshot(); setExportPick(null); canvasStore.update(id, { aspect: pre.aspect!, size: undefined }) }
            }}
          >
            {SIZE_GROUPS.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.items.map((it) => (
                  <option key={it.key} value={it.key}>{it.label}</option>
                ))}
              </optgroup>
            ))}
            <optgroup label="Your own">
              <option value="custom">{doc.size && sizeKey === 'custom' ? `Custom · ${doc.size.w} × ${doc.size.h} ${doc.size.unit}` : 'Custom size…'}</option>
            </optgroup>
          </select>
          {doc.size && (customSize || sizeKey === 'custom') && (
            <div className="size-fields">
              <SizeField label="Width" value={doc.size.w} max={SIZE_LIMIT[doc.size.unit]} onChange={(w) => setSize({ ...doc.size!, w })} />
              <span className="faint">×</span>
              <SizeField label="Height" value={doc.size.h} max={SIZE_LIMIT[doc.size.unit]} onChange={(h) => setSize({ ...doc.size!, h })} />
              <select
                className="input"
                aria-label="Units"
                value={doc.size.unit}
                onChange={(e) => {
                  // the same sheet in the new unit, not the same numbers
                  const to = e.target.value as CanvasSize['unit']
                  const inch = (n: number) => (doc.size!.unit === 'cm' ? n / 2.54 : doc.size!.unit === 'px' ? n / 300 : n)
                  const out = (n: number) => (to === 'cm' ? Math.round(n * 2.54 * 100) / 100 : to === 'px' ? Math.round(n * 300) : Math.round(n * 100) / 100)
                  setSize({ w: out(inch(doc.size!.w)), h: out(inch(doc.size!.h)), unit: to })
                }}
              >
                <option value="in">in</option>
                <option value="cm">cm</option>
                <option value="px">px</option>
              </select>
            </div>
          )}
          {doc.size && (
            <button className="btn small" onClick={() => setSize({ ...doc.size!, w: doc.size!.h, h: doc.size!.w })} title="Swap the width and height">
              {doc.size.w >= doc.size.h ? 'Turn to portrait' : 'Turn to landscape'}
            </button>
          )}
          <select
            className="input btn-like"
            title="The size the canvas is downloaded at"
            aria-label="Download size"
            value={String(Math.min(exportPick ?? exportSet.preferred, exportSet.choices.length - 1))}
            onChange={(e) => setExportPick(Number(e.target.value))}
          >
            {exportSet.choices.map((c, i) => (
              <option key={i} value={String(i)} title={c.title}>{c.label}</option>
            ))}
          </select>
          <button className="btn small" onClick={saveToEdits} disabled={!!busy || !doc.pieces.length}>Save to Edits</button>
        </div>
        <p className="desktop-hint faint">Scroll to zoom the canvas, drag around it or hold space and drag anywhere to pan · drag empty canvas to select several · scroll to scale · alt+scroll rotates · layers snap to each other and the canvas as you drag (hold ⌘ to turn that off) · shift+drag a corner stretches · double-click text or a shape to edit it · arrows nudge · ⌘C ⌘V copy and paste layers · drop or paste images to add them · [ ] reorder · ⌫ removes</p>
        {selPieces.length > 0 && (
          <div className="chips" style={{ margin: '6px 0 0' }}>
            <span className="faint" style={{ fontSize: 11, alignSelf: 'center', flex: '0 0 auto' }}>
              {selPieces.length === 1 ? 'Selected:' : `${selPieces.length} selected:`}
            </span>
            {selPieces.length > 0 && (
              <select
                className="input btn-like"
                title="How this piece mixes with what is underneath"
                value={one?.blend || (selPieces.every((p) => p.blend === selPieces[0].blend) ? selPieces[0].blend || 'normal' : 'normal')}
                onChange={(e) => mutateSel(() => ({ blend: e.target.value as BlendMode }))}
              >
                {BLEND_MODES.map((m) => (
                  <option key={m.key} value={m.key}>{m.label}</option>
                ))}
              </select>
            )}
            {selPieces.length > 0 && (
              <label className="opacity-ctl" title="Opacity">
                <input
                  type="range"
                  min={0.05}
                  max={1}
                  step={0.05}
                  value={one?.opacity ?? 1}
                  onChange={(e) => mutateSel(() => ({ opacity: Number(e.target.value) }), 'opacity')}
                />
                <span>{Math.round((one?.opacity ?? 1) * 100)}%</span>
              </label>
            )}
            {one?.text && !one.locked && (
              <button className="btn small" onClick={() => void editText(one)}>Edit text</button>
            )}
            {one?.shape && !one.locked && (
              <button className="btn small" onClick={() => editShape(one)}>Edit shape</button>
            )}
            <button className={'btn small' + (selPieces.some((p) => hasFx(p.fx)) ? ' active' : '')} onClick={() => void openFx()} title="Halftone, riso, CMYK, duotone and the other print effects, on every selected layer">
              {selPieces.length > 1 ? `Effects on ${selPieces.length} layers` : 'Effects'}
            </button>
            {one && !one.locked && (
              <button className="btn small" onClick={() => void openErase(one)} disabled={!!busy} title="Paint parts of this layer away, or paint erased parts back, with the other layers in view">Erase / restore</button>
            )}
            {one && !one.locked && !one.text && !one.shape && (
              <>
                <button className="btn small" onClick={() => void cutOut(one)} disabled={!!busy} title="Remove the background of this layer, free, on your device. Erase / restore can bring any of it back.">Cut out</button>
                <button className="btn small" onClick={() => void cutOut(one, true)} disabled={!!busy} title="Higher-fidelity cutout for tricky edges. Uses studio credits, so try the standard one first.">Precise cutout</button>
              </>
            )}
            <button
              className={'btn small' + (allFree ? ' active' : '')}
              onClick={() => mutateSel(() => ({ freeAspect: !allFree }))}
              title={allFree ? 'Corners and sides resize freely. Click to keep the proportions again.' : 'Resizing keeps the proportions. Click to stretch freely.'}
            >
              {allFree ? 'Aspect unlocked' : 'Aspect locked'}
            </button>
            <button
              className={'btn small' + (allKnock ? ' active' : '')}
              onClick={() => mutateSel(() => ({ knockout: !allKnock }))}
              title="Clear the layers underneath out of this layer's outline, so its ink prints on clean paper instead of over theirs. Nothing is erased: switch it off and they are back."
            >
              {allKnock ? 'Knocking out layers below' : 'Knock out layers below'}
            </button>
            {allKnock && (
              <label className="opacity-ctl" title="How far the layers below carry on under this layer's edge. A little overlap hides any sliver of paper where they meet.">
                <span style={{ flex: '0 0 auto' }}>Overlap</span>
                <input type="range" min={0} max={12} step={0.5} value={selPieces[0].knockTrap || 0} onChange={(e) => mutateSel(() => ({ knockTrap: Number(e.target.value) || undefined }), 'overlap')} />
                <span>{selPieces[0].knockTrap || 0}</span>
              </label>
            )}
            {anyStretched && (
              <button className="btn small" onClick={() => mutateSel(() => ({ stretch: undefined }))} title="Undo any stretching and return to the original proportions">Reset proportions</button>
            )}
            <div className="align-tools">
              <span className="label" style={{ margin: 0 }}>{selPieces.length === 1 ? 'Align on canvas' : 'Align'}</span>
              {selPieces.length > 1 && (
                <div className="seg">
                  <button type="button" className={alignTo === 'selection' ? 'active' : ''} onClick={() => setAlignTo('selection')} title="Line the selected layers up with each other">to each other</button>
                  <button type="button" className={alignTo === 'canvas' ? 'active' : ''} onClick={() => setAlignTo('canvas')} title="Move the selected layers together, as a group, against the canvas">on canvas</button>
                </div>
              )}
              <div className="align-row">
                {ALIGN_MODES.map((m) => (
                  <button key={m.mode} type="button" className="align-btn" onClick={() => alignSel(m.mode)} title={m.label} aria-label={m.label}>
                    <AlignIcon mode={m.mode} />
                  </button>
                ))}
              </div>
              {selPieces.length > 2 && (
                <div className="align-row">
                  <button type="button" className="btn small" onClick={() => distributeSel('x')} title="Equal gaps between the layers, left to right">Space across</button>
                  <button type="button" className="btn small" onClick={() => distributeSel('y')} title="Equal gaps between the layers, top to bottom">Space down</button>
                </div>
              )}
            </div>
            <button className="btn small" onClick={() => mutateSel((p) => ({ flipH: !p.flipH }))}>Flip</button>
            <button className="btn small" onClick={() => mutateSel(() => ({ rotation: 0 }))}>Straighten</button>
            <button className="btn small" onClick={duplicateSel}>Duplicate</button>
            <button
              className="btn small"
              onClick={() => void mergeSel()}
              disabled={!!busy || (selPieces.length === 1 && doc.pieces[0]?.id === selPieces[0].id)}
              title={selPieces.length > 1 ? 'Flatten the selected layers into one image layer' : 'Flatten this layer into the one under it, as a single image layer'}
            >
              {selPieces.length > 1 ? `Merge ${selPieces.length} layers` : 'Merge down'}
            </button>
            <button className="btn small" onClick={() => reorderSel(1)}>Forward</button>
            <button className="btn small" onClick={() => reorderSel(-1)}>Back</button>
            <button className="btn small" onClick={() => selPieces.forEach((p) => toggleLock(p.id))}>
              {selPieces.every((p) => p.locked) ? 'Unlock' : 'Lock'}
            </button>
            <button className="btn small danger" onClick={removeSel}>Remove</button>
            {doc.pieces.length > selPieces.length && <button className="btn small" onClick={selectAll}>Select all</button>}
            <button className="btn small" onClick={() => setSelected([])}>Deselect</button>
          </div>
        )}
        {!selPieces.length && doc.pieces.length > 1 && (
          <div className="chips" style={{ margin: '6px 0 0' }}>
            <span className="faint" style={{ fontSize: 11, alignSelf: 'center', flex: '0 0 auto' }}>Drag across the canvas to select several ·</span>
            <button className="btn small" onClick={selectAll}>Select all</button>
          </div>
        )}
        </>)}
      </div>
      </EyedropContext.Provider>

      {erasing && (
        <MaskTool
          original={erasing.canvas}
          current={erasing.canvas}
          display={erasing.display}
          context={eraseContext()}
          seedMask={erasing.mask}
          onApply={() => setErasing(null)}
          onApplyMask={(mask) => {
            snapshot()
            const cur = canvasStore.get(id)
            if (cur) canvasStore.update(id, { pieces: cur.pieces.map((p) => (p.id === erasing.id ? { ...p, mask: mask.toDataURL('image/png') } : p)) })
            setErasing(null)
          }}
          onClose={() => setErasing(null)}
        />
      )}
      {bgPicker && (
        <BackgroundPicker
          value={bgVal}
          color={isSheetValue(bgVal) || bgVal === 'transparent' ? '#f3f1e8' : bgVal}
          rotate={doc.bgRotate || 0}
          onRotate={(deg) => canvasStore.update(id, { bgRotate: deg })}
          onColor={(hex) => canvasStore.update(id, { background: hex, bgRotate: 0 })}
          onEyedrop={async () => {
            setBgPicker(false)
            const hex = await pickColor()
            if (hex) { snapshot(); canvasStore.update(id, { background: hex, bgRotate: 0 }) }
          }}
          onPick={(v) => { snapshot(); canvasStore.update(id, { background: v === 'none' ? '#f3f1e8' : v, bgRotate: 0 }) }}
          onClose={() => setBgPicker(false)}
        />
      )}
      {picker && <AddPicker onAdd={addFromItem} onUpload={(fs) => void addUploads(fs)} onClose={() => setPicker(false)} />}
      {menu && (
        <CanvasMenu
          currentId={id}
          onClose={() => setMenu(false)}
          onOpen={(cid) => {
            setMenu(false)
            if (cid !== id) location.hash = `#/canvas/${cid}`
          }}
        />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

// A number box that only commits a usable value, so a half-typed size does not reshape the canvas
function SizeField({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = () => {
    const n = Number(text)
    if (n > 0 && n <= max) { if (n !== value) onChange(n) } else setText(String(value))
  }
  return (
    <input
      className="input"
      type="number"
      inputMode="decimal"
      min={0}
      max={max}
      step="any"
      aria-label={label}
      title={label}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') { commit(); (e.target as HTMLInputElement).blur() } }}
    />
  )
}

const SAVE_STATES: Record<CanvasSaveState, { label: string; title: string }> = {
  local: { label: 'Saved in this browser', title: 'This canvas is kept in this browser only. Sign in to save your canvases to your account and open them on any device.' },
  saving: { label: 'Saving to your account…', title: 'Copying this canvas and its images to your account.' },
  saved: { label: 'Saved to your account', title: 'This canvas and its images are on your account. Sign in on any device to keep working on it.' },
  error: { label: 'Not fully saved to your account', title: 'Some images could not be copied to your account yet. They are safe in this browser, and it will try again shortly.' },
}

const ALIGN_MODES: { mode: AlignMode; label: string }[] = [
  { mode: 'left', label: 'Align left edges' },
  { mode: 'hcenter', label: 'Centre left to right' },
  { mode: 'right', label: 'Align right edges' },
  { mode: 'top', label: 'Align top edges' },
  { mode: 'vcenter', label: 'Centre top to bottom' },
  { mode: 'bottom', label: 'Align bottom edges' },
]

// a line to align against and two bars of different lengths lined up on it
function AlignIcon({ mode }: { mode: AlignMode }) {
  const vertical = mode === 'top' || mode === 'vcenter' || mode === 'bottom' // bars hang from a horizontal line
  const at = mode === 'left' || mode === 'top' ? 0 : mode === 'right' || mode === 'bottom' ? 2 : 1 // start, middle, end
  const line = at === 0 ? 2.5 : at === 2 ? 17.5 : 10
  const bar = (offset: number, len: number) => {
    const start = at === 0 ? 4.5 : at === 2 ? 15.5 - len : 10 - len / 2
    return vertical ? <rect x={offset} y={start} width={4} height={len} rx={0.8} /> : <rect x={start} y={offset} width={len} height={4} rx={0.8} />
  }
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
      {vertical ? <rect x={1} y={line - 0.6} width={18} height={1.2} /> : <rect x={line - 0.6} y={1} width={1.2} height={18} />}
      <g fill="currentColor">
        {bar(4.5, 11)}
        {bar(11.5, 6.5)}
      </g>
    </svg>
  )
}

function AddPicker({ onAdd, onUpload, onClose }: { onAdd: (i: Item) => void; onUpload: (f: File[]) => void; onClose: () => void }) {
  const [boards, setBoards] = useState<Board[]>(boardStore.list())
  useEffect(() => boardStore.subscribe(() => setBoards(boardStore.list())), [])
  const ordered = useMemo(() => {
    const edits = boards.filter((b) => b.id === 'edits')
    const favs = boards.filter((b) => b.id === 'favorites')
    const rest = boards.filter((b) => b.id !== 'edits' && b.id !== 'favorites')
    // Edits leads even when empty — canvas pieces should primarily come from your edits
    return [...edits, ...favs, ...rest].filter((b) => b.id === 'edits' || b.items.length)
  }, [boards])
  return (
    <>
      <div className="backdrop" style={{ zIndex: 75 }} onClick={onClose} />
      <div className="pop picker-pop">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
          <span className="label" style={{ margin: 0 }}>Add image</span>
          <label className="btn small">
            Upload
            <input type="file" accept="image/*" multiple hidden onChange={(e) => { const fs = [...(e.target.files || [])]; if (fs.length) { onUpload(fs); onClose() } }} />
          </label>
        </div>
        <div className="picker-scroll">
          {ordered.length === 0 && <p className="faint" style={{ fontSize: 13 }}>Nothing saved yet. Favorite items or save edits first, or upload from your device.</p>}
          {ordered.map((b) => (
            <div key={b.id}>
              <h4 className="picker-h">{b.id === 'edits' ? 'Your edits' : b.name}</h4>
              {b.id === 'edits' && !b.items.length && (
                <p className="faint" style={{ fontSize: 12, margin: '2px 0 8px' }}>Nothing here yet. Open any image, tap Edit, and use “Save to Edits”. Your edits land here ready to collage.</p>
              )}
              <div className="picker-grid">
                {b.items.map((it) => (
                  <button key={it.id} className="picker-cell" onClick={() => onAdd(it)}>
                    <img src={it.thumbnailUrl || ''} alt={it.title} loading="lazy" />
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <button className="btn" style={{ marginTop: 8 }} onClick={onClose}>Done</button>
      </div>
    </>
  )
}

function CanvasMenu({ currentId, onClose, onOpen }: { currentId: string; onClose: () => void; onOpen: (id: string) => void }) {
  const [docs, setDocs] = useState(canvasStore.list())
  useEffect(() => canvasStore.subscribe(() => setDocs(canvasStore.list())), [])
  return (
    <>
      <div className="backdrop" style={{ zIndex: 75 }} onClick={onClose} />
      <div className="pop picker-pop">
        <span className="label">Your canvases</span>
        <p className="faint" style={{ fontSize: 12, margin: '2px 0 8px' }}>
          Canvases save automatically as you work. Reopen any of them here to keep editing or export again.{' '}
          {canvasStore.saveState() === 'local'
            ? 'They are kept in this browser; sign in to save them to your account and open them on any device.'
            : 'They are saved to your account, so they are here on any device you sign in on.'}
        </p>
        <div className="list">
          {docs.map((d) => (
            <button key={d.id} onClick={() => onOpen(d.id)} className="canvas-row">
              {d.thumb ? <img src={d.thumb} alt="" /> : <i />}
              {d.id === currentId ? '● ' : ''}{d.name}
              <span>{d.pieces.length} {d.pieces.length === 1 ? 'piece' : 'pieces'} · {new Date(d.updatedAt).toLocaleDateString()}</span>
            </button>
          ))}
        </div>
        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
          <button className="btn primary" onClick={() => { const n = prompt('Name your canvas', `Canvas ${docs.length + 1}`); onOpen(canvasStore.create(n || undefined).id) }}>New canvas</button>
          <button className="btn" onClick={() => { const cur = canvasStore.get(currentId); const n = prompt('Canvas name', cur?.name); if (n) canvasStore.update(currentId, { name: n }) }}>Rename</button>
          {docs.length > 1 && (
            <button className="btn danger" onClick={() => { if (confirm('Delete this canvas?')) { canvasStore.remove(currentId); onOpen(canvasStore.list()[0]?.id || canvasStore.create().id) } }}>
              Delete current
            </button>
          )}
        </div>
      </div>
    </>
  )
}
