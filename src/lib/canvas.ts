import type { TextProps } from './textpiece'
import type { PieceFx } from './piecefx'
import type { ShapeProps } from './shapepiece'
import { IDB_PREFIX, deleteBlob, getBlob, listKeys, putBlob, resolveRef } from './blobstore'
import { uploadEdit } from './api'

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
  shape?: ShapeProps // set when this piece is a drawn shape, likewise
  locked?: boolean // pinned in place: not draggable or marquee-selectable on the artboard
  blend?: BlendMode // how this piece mixes with what is underneath it
  opacity?: number // 0..1, defaults to 1
  stretch?: number // height multiplier on top of the natural aspect; 1 (or unset) is undistorted
  freeAspect?: boolean // aspect unlocked: corner and edge handles resize width and height separately
  fx?: PieceFx // print effects, kept as a recipe so they stay editable and export at full resolution
  // What has been erased, as an image whose alpha says what still shows. The source is never cut
  // into, so erased parts can be painted back at any time.
  mask?: string
  // Knockout: this piece clears every layer under it out of its own outline, so its ink lands on
  // clean paper instead of on top of theirs. Nothing is erased; the layers below are only masked.
  knockout?: boolean
  knockTrap?: number // how far the layers below still run in under this piece's edge, in canvas units
  cloud?: CloudCopy // a copy of the source on the signed-in account, so the canvas opens on other devices
  maskCloud?: CloudCopy
}

// `for` names the stored image the copy was made from; a copy made for an older image is ignored
export interface CloudCopy { for: string; url: string }

// on-canvas size of a piece, in canvas units
export function pieceSize(p: Pick<CanvasPiece, 'scale' | 'w' | 'h' | 'stretch'>): { w: number; h: number } {
  const w = 500 * p.scale
  return { w, h: ((w * p.h) / p.w) * (p.stretch ?? 1) }
}

// an exact canvas size: physical for print, or pixels for a screen
export interface CanvasSize { w: number; h: number; unit: 'in' | 'cm' | 'px' }

export interface CanvasDoc {
  id: string
  name: string
  aspect: number // width / height
  background: string // css colour, 'transparent', 'img:<sheet>' or 'garment:<piece>/<colour>'
  bgRotate?: number // 0/90/180/270, for sheets
  bgFit?: 'fit' | 'fill' // cut-out sheets and garments: shown whole inside the canvas, or enlarged to cover it
  size?: CanvasSize // an exact size, when one was chosen; `aspect` always matches it
  pieces: CanvasPiece[]
  thumb?: string // a small picture of the canvas, for lists of canvases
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

// Canvases that were deleted, and when. Without this a canvas deleted here would come back from
// any other device that still had it the next time the two synced.
const GONE_KEY = 'open-collections:canvases-deleted:v1'
let gone: Record<string, number> = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(GONE_KEY) || '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
})()
function saveGone() {
  try { localStorage.setItem(GONE_KEY, JSON.stringify(gone)) } catch { /* it is only a hint for syncing */ }
}

// ---- where the pixels of a piece are kept ----
// A piece brought in from your device (or erased, or cut out) carries its image as a data: URL.
// Those run to megabytes each, and the canvas record lives in localStorage, which holds about
// 5 MB for the whole site: one large upload was enough for the save to fail, so the canvas was gone
// after a reload, and for a signed-in user it also pushed the sync payload past its limit. So the
// bytes go to IndexedDB instead. In memory a piece points at an object URL for them; what is
// written to localStorage and to the account is a short `idb:<key>` reference.
const INLINE_MAX = 150_000 // characters; smaller images stay inline, so they still travel with the account
const PIECE_KEY = 'cpiece-'
const refOf = new Map<string, string>() // image URL in memory → the reference stored for it
let persistError: string | null = null
let persistTimer = 0

// the two images a piece carries, each with the field that records its copy on the account
const IMAGES = [['src', 'cloud'], ['mask', 'maskCloud']] as const
const imagesOf = (p: CanvasPiece) => [p.src, p.mask].filter((v): v is string => !!v)

const needsStoring = (src: string) => src.startsWith('data:') && src.length > INLINE_MAX
export const isMissingSrc = (src: string) => src.startsWith(IDB_PREFIX) // its bytes are not in this browser

function serialized(): CanvasDoc[] {
  return docs.map((d) => ({
    ...d,
    pieces: d.pieces.map((p) => {
      const src = refOf.get(p.src)
      const mask = p.mask ? refOf.get(p.mask) : undefined
      return src || mask ? { ...p, ...(src ? { src } : {}), ...(mask ? { mask } : {}) } : p
    }),
  }))
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(serialized()))
    persistError = null
  } catch (e) {
    console.warn('canvas save failed', e)
    // an image still on its way to IndexedDB is expected not to fit; the save that follows it will
    if (docs.some((d) => d.pieces.some((p) => imagesOf(p).some(needsStoring)))) return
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

// swap one image for another wherever it is still in use. `stamp` marks the canvas as changed,
// for swaps that alter what is stored (and so must win when two devices' copies are merged).
function swapImage(from: string, to: string, stamp = false): boolean {
  let touched = false
  docs = docs.map((d) => {
    if (!d.pieces.some((p) => p.src === from || p.mask === from)) return d
    touched = true
    return {
      ...d,
      ...(stamp ? { updatedAt: Date.now() } : {}),
      pieces: d.pieces.map((p) => (p.src === from || p.mask === from ? { ...p, src: p.src === from ? to : p.src, mask: p.mask === from ? to : p.mask } : p)),
    }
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
    for (const d of docs) for (const p of d.pieces) for (const v of imagesOf(p)) if (needsStoring(v)) pending.add(v)
    let touched = false
    for (const src of pending) {
      try {
        const blob = await (await fetch(src)).blob()
        const key = `${PIECE_KEY}${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
        if (!(await putBlob(key, blob))) continue // storage refused it: it stays inline, as before
        const url = await resolveRef(IDB_PREFIX + key)
        if (!url) continue
        refOf.set(url, IDB_PREFIX + key)
        if (swapImage(src, url, true)) touched = true
      } catch (e) {
        console.warn('could not store a canvas image', e)
      }
    }
    if (touched || pending.size) {
      save()
      notify()
    }
  } finally {
    persisting = false
  }
  scheduleUpload()
}

// ---- copies on the account ----
// Signed in, every image a canvas keeps in this browser is also uploaded once, and the canvas
// records where. Another device has no local bytes for it and loads that copy instead, so a
// project can be picked up anywhere. The original stays here at full size.
let cloudOn = false
let cloudBusy = false
let cloudError: string | null = null
let cloudRetryAt = 0
let cloudBackoff = 60_000
let uploadTimer = 0
// Uploads wait for a lull in the editing. A layer's mask is rewritten every time it is erased or
// restored, and sending each version would spend the account's daily upload allowance on images
// that are replaced a minute later.
function scheduleUpload(delay = 12_000) {
  if (typeof window === 'undefined' || !cloudOn) return
  window.clearTimeout(uploadTimer)
  uploadTimer = window.setTimeout(() => void uploadPieces(), delay)
}
const UPLOAD_MAX = 3_900_000 // the platform refuses request bodies over 4.5 MB

// images held here that have no copy on the account yet
function awaitingUpload(): string[] {
  const refs = new Set<string>()
  for (const d of docs) {
    for (const p of d.pieces) {
      for (const [field, copy] of IMAGES) {
        const ref = p[field] ? refOf.get(p[field]!) : undefined
        if (ref && p[copy]?.for !== ref) refs.add(ref)
      }
    }
  }
  return [...refs]
}

// An image too large to send is first re-encoded (WebP keeps transparency at a fraction of the
// size) and only then scaled down, a little at a time, until it fits.
async function fitForUpload(blob: Blob): Promise<{ blob: Blob; mime: string }> {
  const ok = (b: Blob | null): b is Blob => !!b && b.size <= UPLOAD_MAX && /^image\/(png|jpeg|webp)$/.test(b.type)
  if (ok(blob)) return { blob, mime: blob.type }
  const bmp = await createImageBitmap(blob)
  try {
    for (let k = 1; k > 0.2; k *= 0.85) {
      const c = document.createElement('canvas')
      c.width = Math.max(1, Math.round(bmp.width * k))
      c.height = Math.max(1, Math.round(bmp.height * k))
      const ctx = c.getContext('2d')!
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(bmp, 0, 0, c.width, c.height)
      for (const [mime, q] of [['image/webp', 0.92], ['image/png', 1]] as const) {
        const out: Blob | null = await new Promise((r) => c.toBlob(r, mime, q))
        if (ok(out)) return { blob: out, mime: out.type }
      }
    }
  } finally {
    bmp.close()
  }
  throw new Error('an image is too large to save to the account')
}

async function uploadPieces() {
  if (!cloudOn || cloudBusy || Date.now() < cloudRetryAt) return
  const refs = awaitingUpload()
  if (!refs.length) return
  cloudBusy = true
  notify()
  try {
    for (const ref of refs) {
      const blob = await getBlob(ref.slice(IDB_PREFIX.length))
      if (!blob) continue
      const fitted = await fitForUpload(blob)
      const url = await uploadEdit(fitted.blob, fitted.mime)
      if (!cloudOn) return // signed out meanwhile
      docs = docs.map((d) => {
        let hit = false
        const pieces = d.pieces.map((p) => {
          let next = p
          for (const [field, copy] of IMAGES) {
            if (p[field] && refOf.get(p[field]!) === ref && p[copy]?.for !== ref) next = { ...next, [copy]: { for: ref, url } }
          }
          if (next !== p) hit = true
          return next
        })
        return hit ? { ...d, pieces, updatedAt: Date.now() } : d
      })
      save()
      notify()
    }
    cloudError = null
    cloudBackoff = 60_000
  } catch (e) {
    console.warn('could not save a canvas image to the account', e)
    cloudError = (e as Error).message || 'upload failed'
    // try again later, less and less often (a daily limit will not lift in a minute)
    cloudRetryAt = Date.now() + cloudBackoff
    scheduleUpload(cloudBackoff + 1000)
    cloudBackoff = Math.min(cloudBackoff * 2, 30 * 60_000)
  } finally {
    cloudBusy = false
    notify()
  }
}

export type CanvasSaveState = 'local' | 'saving' | 'saved' | 'error'
// where the open canvases stand: only in this browser, on their way to the account, or there
function saveState(): CanvasSaveState {
  if (!cloudOn) return 'local'
  if (cloudBusy || docs.some((d) => d.pieces.some((p) => imagesOf(p).some(needsStoring)))) return 'saving'
  if (awaitingUpload().length) return cloudError ? 'error' : 'saving'
  return 'saved'
}

// Turn stored references back into images. A reference whose bytes are not in this browser (the
// canvas came from another device through the account) loads the account's copy; without one it
// is left as it is and the canvas shows a placeholder. Lettering is simply set again.
let hydrating = false
async function hydrate() {
  if (hydrating) return
  hydrating = true
  try {
    const refs = new Set<string>()
    for (const d of docs) for (const p of d.pieces) for (const v of imagesOf(p)) if (isMissingSrc(v)) refs.add(v)
    let touched = false
    for (const ref of refs) {
      const local = await resolveRef(ref)
      let copy: string | undefined
      if (!local) {
        for (const d of docs) for (const p of d.pieces) for (const [field, c] of IMAGES) if (p[field] === ref && p[c]?.for === ref) copy = p[c]!.url
      }
      const url = local || copy
      if (url) {
        refOf.set(url, ref) // still written back as the same reference, copy and all
        if (swapImage(ref, url)) touched = true
        continue
      }
      for (const d of docs) {
        for (const p of d.pieces) {
          if (p.src !== ref || !p.text) continue
          try {
            const { renderTextPiece } = await import('./textpiece')
            const c = await renderTextPiece(p.text)
            if (swapImage(ref, c.toDataURL('image/png'))) touched = true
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

// Images no canvas points at any more (a piece was removed, or its mask repainted) are cleared
// out once they are a couple of days old, well after any undo that could want them back.
async function sweep() {
  const used = new Set<string>()
  for (const d of serialized()) for (const p of d.pieces) for (const v of imagesOf(p)) if (isMissingSrc(v)) used.add(v.slice(IDB_PREFIX.length))
  const cutoff = Date.now() - 2 * 24 * 3600 * 1000
  for (const key of await listKeys()) {
    if (!key.startsWith(PIECE_KEY) || used.has(key)) continue
    const made = Number(key.slice(PIECE_KEY.length).split('-')[0])
    if (made && made < cutoff) await deleteBlob(key)
  }
}

if (typeof window !== 'undefined') {
  // leaving the page: send what is waiting rather than hold it for the lull
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && cloudOn && awaitingUpload().length) scheduleUpload(0)
  })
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
    gone = { ...gone, [id]: Date.now() }
    saveGone()
    commit()
  },
  deleted: (): Record<string, number> => gone,
  // take on the deletions another device recorded
  mergeDeleted(remote: Record<string, number> | null | undefined) {
    if (!remote || typeof remote !== 'object') return
    const next = { ...gone }
    for (const [k, t] of Object.entries(remote)) if (typeof t === 'number' && t > (next[k] || 0)) next[k] = t
    gone = next
    saveGone()
  },
  setAll(next: CanvasDoc[]) {
    docs = next
    commit()
    void hydrate() // canvases merged in from the account arrive as references
  },
  // the form that is stored and synced: image references instead of this page's object URLs
  serialized,
  lastPersistError: () => persistError,
  // called on sign-in and sign-out: while on, images are copied to the account as they are added
  setCloudSync(on: boolean) {
    cloudOn = on
    cloudRetryAt = 0
    cloudBackoff = 60_000
    window.clearTimeout(uploadTimer)
    if (on) scheduleUpload(1500) // what is already here goes up straight away
    notify()
  },
  saveState,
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

// canvases with something on them: the ones worth offering to reopen
export const workedCanvases = (): CanvasDoc[] => docs.filter((d) => d.pieces.length > 0)

// last-opened canvas, so the toolbar button returns you to the one you were working on
const LAST_KEY = 'open-collections:last-canvas'
export function rememberCanvas(id: string) {
  try { localStorage.setItem(LAST_KEY, id) } catch {}
}
export function lastCanvasId(): string | null {
  try { return localStorage.getItem(LAST_KEY) } catch { return null }
}

// union-merge for cloud sync (same strategy as boards)
export function mergeCanvases(a: CanvasDoc[], b: CanvasDoc[], deleted: Record<string, number> = {}): CanvasDoc[] {
  const byId = new Map<string, CanvasDoc>()
  for (const src of [a, b]) {
    for (const d of src) {
      if ((deleted[d.id] || 0) >= d.updatedAt) continue // deleted after it was last changed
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
