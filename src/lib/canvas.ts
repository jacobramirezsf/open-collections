import type { TextProps } from './textpiece'
import type { PieceFx } from './piecefx'
import { IDB_PREFIX, deleteBlob, listKeys, putBlob, resolveRef } from './blobstore'

// Blend modes shared by the preview (CSS mix-blend-mode) and the export (canvas compositing);
// the names line up in both, so what you see on the artboard is what gets rendered.
export type BlendMode =
  | 'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten'
  | 'color-burn' | 'color-dodge' | 'hard-light' | 'soft-light'
  | 'difference' | 'exclusion' | 'hue' | 'saturation' | 'color' | 'luminosity'

export const BLEND_MODES: { key: BlendMode; label: string }[] = [
  { key: 'normal', label: 'Normal' },
  { key: 'multiply', label: 'Multiply' },
  { key: 'screen', label: 'Screen' },
  { key: 'overlay', label: 'Overlay' },
  { key: 'darken', label: 'Darken' },
  { key: 'lighten', label: 'Lighten' },
  { key: 'color-burn', label: 'Color burn' },
  { key: 'color-dodge', label: 'Color dodge' },
  { key: 'hard-light', label: 'Hard light' },
  { key: 'soft-light', label: 'Soft light' },
  { key: 'difference', label: 'Difference' },
  { key: 'exclusion', label: 'Exclusion' },
  { key: 'hue', label: 'Hue' },
  { key: 'saturation', label: 'Saturation' },
  { key: 'color', label: 'Color' },
  { key: 'luminosity', label: 'Luminosity' },
]

// Canvas documents: arrange saved edits / board items / uploaded images on one artboard.
// Stored like boards (localStorage, cloud-synced for signed-in users via the same userdata payload).
export interface CanvasPiece {
  id: string
  src: string // image URL (proxy/blob/data:)
  x: number // center, in canvas units (0..W)
  y: number
  scale: number // 1 = image width equals half the canvas width
  rotation: number // degrees
  flipH?: boolean
  w: number // natural aspect (w/h) captured at add time
  h: number
  title?: string
  hi?: string // full-resolution source, used only when exporting
  text?: TextProps // set when this piece is lettering, so it stays re-editable
  locked?: boolean // pinned in place: not draggable or marquee-selectable on the artboard
  blend?: BlendMode // how this piece mixes with what is underneath it
  opacity?: number // 0..1, defaults to 1
  stretch?: number // height multiplier on top of the natural aspect; 1 (or unset) is undistorted
  freeAspect?: boolean // aspect unlocked: corner and edge handles resize width and height separately
  fx?: PieceFx // print effects, kept as a recipe so they stay editable and export at full resolution
}

// on-canvas size of a piece, in canvas units
export function pieceSize(p: Pick<CanvasPiece, 'scale' | 'w' | 'h' | 'stretch'>): { w: number; h: number } {
  const w = 500 * p.scale
  return { w, h: ((w * p.h) / p.w) * (p.stretch ?? 1) }
}

export interface CanvasDoc {
  id: string
  name: string
  aspect: number // width / height
  background: string // css colour, 'transparent', 'img:<sheet>' or 'garment:<piece>/<colour>'
  bgRotate?: number // 0/90/180/270, for sheets
  pieces: CanvasPiece[]
  createdAt: number
  updatedAt: number
}

const KEY = 'open-collections:canvases:v1'
type Listener = () => void
const listeners = new Set<Listener>()

function load(): CanvasDoc[] {
  try {
    const raw = localStorage.getItem(KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

let docs = load()

// ---- where the pixels of a piece are kept ----
// A piece brought in from your device (or erased, or cut out) carries its image as a data: URL.
// Those run to megabytes each, and the canvas record lives in localStorage, which holds about
// 5 MB for the whole site: one large upload was enough for the save to fail, so the canvas was gone
// after a reload, and for a signed-in user it also pushed the sync payload past its limit. So the
// bytes go to IndexedDB instead. In memory a piece points at an object URL for them; what is
// written to localStorage and to the account is a short `idb:<key>` reference.
const INLINE_MAX = 150_000 // characters; smaller images stay inline, so they still travel with the account
const PIECE_KEY = 'cpiece-'
const refOf = new Map<string, string>() // object URL in memory → the reference stored for it
let persistError: string | null = null
let persistTimer = 0

const needsStoring = (src: string) => src.startsWith('data:') && src.length > INLINE_MAX
export const isMissingSrc = (src: string) => src.startsWith(IDB_PREFIX) // its bytes are not in this browser

function serialized(): CanvasDoc[] {
  return docs.map((d) => ({ ...d, pieces: d.pieces.map((p) => (refOf.has(p.src) ? { ...p, src: refOf.get(p.src)! } : p)) }))
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(serialized()))
    persistError = null
  } catch (e) {
    console.warn('canvas save failed', e)
    // an image still on its way to IndexedDB is expected not to fit; the save that follows it will
    if (docs.some((d) => d.pieces.some((p) => needsStoring(p.src)))) return
    const quota = e instanceof DOMException && (e.name === 'QuotaExceededError' || e.code === 22)
    persistError = quota
      ? 'This browser’s storage for the site is full, so the latest canvas changes were not kept. Delete a canvas you no longer need.'
      : 'This browser would not store the canvas (private browsing can block it).'
  }
}

function notify() {
  listeners.forEach((l) => l())
}

function commit() {
  docs = docs.slice()
  save()
  notify()
  schedulePersist()
}

// swap one source for another wherever it is still in use
function swapSrc(from: string, to: string): boolean {
  let touched = false
  docs = docs.map((d) => {
    if (!d.pieces.some((p) => p.src === from)) return d
    touched = true
    return { ...d, pieces: d.pieces.map((p) => (p.src === from ? { ...p, src: to } : p)) }
  })
  return touched
}

// Move large inline images out to IndexedDB. Waits for a pause, so the renders made while a
// piece is being edited (every keystroke of a text piece, say) are never stored.
function schedulePersist() {
  if (typeof window === 'undefined') return
  window.clearTimeout(persistTimer)
  persistTimer = window.setTimeout(() => void persistPieces(), 900)
}
let persisting = false
async function persistPieces() {
  if (persisting) return schedulePersist()
  persisting = true
  try {
    const pending = new Set<string>()
    for (const d of docs) for (const p of d.pieces) if (needsStoring(p.src)) pending.add(p.src)
    let touched = false
    for (const src of pending) {
      try {
        const blob = await (await fetch(src)).blob()
        const key = `${PIECE_KEY}${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
        if (!(await putBlob(key, blob))) continue // storage refused it: it stays inline, as before
        const url = await resolveRef(IDB_PREFIX + key)
        if (!url) continue
        refOf.set(url, IDB_PREFIX + key)
        if (swapSrc(src, url)) touched = true
      } catch (e) {
        console.warn('could not store a canvas image', e)
      }
    }
    if (touched || pending.size) {
      save()
      if (touched) notify()
    }
  } finally {
    persisting = false
  }
}

// Turn stored references back into images. A reference whose bytes are not here (the canvas came
// from another device through the account) is left as it is, and the canvas shows a placeholder;
// lettering is simply set again from its settings.
let hydrating = false
async function hydrate() {
  if (hydrating) return
  hydrating = true
  try {
    const refs = new Set<string>()
    for (const d of docs) for (const p of d.pieces) if (isMissingSrc(p.src)) refs.add(p.src)
    let touched = false
    for (const ref of refs) {
      const url = await resolveRef(ref)
      if (url) {
        refOf.set(url, ref)
        if (swapSrc(ref, url)) touched = true
        continue
      }
      for (const d of docs) {
        for (const p of d.pieces) {
          if (p.src !== ref || !p.text) continue
          try {
            const { renderTextPiece } = await import('./textpiece')
            const c = await renderTextPiece(p.text)
            if (swapSrc(ref, c.toDataURL('image/png'))) touched = true
          } catch {
            /* left as a placeholder */
          }
        }
      }
    }
    if (touched) {
      docs = docs.slice()
      notify()
      schedulePersist()
    }
  } finally {
    hydrating = false
  }
}

// Images no canvas points at any more (a piece was removed, or erased into a newer version) are
// cleared out once they are a couple of days old, well after any undo that could want them back.
async function sweep() {
  const used = new Set<string>()
  for (const d of serialized()) for (const p of d.pieces) if (isMissingSrc(p.src)) used.add(p.src.slice(IDB_PREFIX.length))
  const cutoff = Date.now() - 2 * 24 * 3600 * 1000
  for (const key of await listKeys()) {
    if (!key.startsWith(PIECE_KEY) || used.has(key)) continue
    const made = Number(key.slice(PIECE_KEY.length).split('-')[0])
    if (made && made < cutoff) await deleteBlob(key)
  }
}

if (typeof window !== 'undefined') {
  void hydrate().then(() => {
    schedulePersist() // canvases saved before this, with their images still inline
    window.setTimeout(() => void sweep(), 8000)
  })
}

export const canvasStore = {
  list: (): CanvasDoc[] => docs,
  get: (id: string) => docs.find((d) => d.id === id),
  create(name?: string): CanvasDoc {
    const d: CanvasDoc = {
      id: Math.random().toString(36).slice(2, 10),
      name: name || `Canvas ${docs.length + 1}`,
      aspect: 4 / 5,
      background: 'paper:fine-grain',
      pieces: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    docs = [d, ...docs]
    commit()
    return d
  },
  update(id: string, patch: Partial<CanvasDoc>) {
    if (!docs.some((x) => x.id === id)) return
    docs = docs.map((x) => (x.id === id ? { ...x, ...patch, updatedAt: Date.now() } : x))
    commit()
  },
  remove(id: string) {
    docs = docs.filter((x) => x.id !== id)
    commit()
  },
  setAll(next: CanvasDoc[]) {
    docs = next
    commit()
    void hydrate() // canvases merged in from the account arrive as references
  },
  // the form that is stored and synced: image references instead of this page's object URLs
  serialized,
  lastPersistError: () => persistError,
  subscribe(fn: Listener): () => void {
    listeners.add(fn)
    return () => listeners.delete(fn)
  },
}

// The Canvas button always starts fresh. An untouched blank is reused so repeated taps don't
// pile up empty "Canvas 7, Canvas 8…" entries; anything you actually worked on is left alone.
export function openNewCanvas(): CanvasDoc {
  const blank = docs.find((d) => !d.pieces.length && d.updatedAt === d.createdAt)
  return blank || canvasStore.create()
}

// last-opened canvas, so the toolbar button returns you to the one you were working on
const LAST_KEY = 'open-collections:last-canvas'
export function rememberCanvas(id: string) {
  try { localStorage.setItem(LAST_KEY, id) } catch {}
}
export function lastCanvasId(): string | null {
  try { return localStorage.getItem(LAST_KEY) } catch { return null }
}

// union-merge for cloud sync (same strategy as boards)
export function mergeCanvases(a: CanvasDoc[], b: CanvasDoc[]): CanvasDoc[] {
  const byId = new Map<string, CanvasDoc>()
  for (const src of [a, b]) {
    for (const d of src) {
      const cur = byId.get(d.id)
      if (!cur || d.updatedAt > cur.updatedAt) byId.set(d.id, d)
    }
  }
  return [...byId.values()].sort((x, y) => y.updatedAt - x.updatedAt)
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) {
      docs = load()
      notify()
      void hydrate()
    }
  })
}
