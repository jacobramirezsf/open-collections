// POST /api/removebg { image | id } → PNG with the background removed ("Precise cutout").
// remove.bg's self-serve API closed on 1 December 2026, so the cut is made by whichever of these
// has a key configured (server-side only):
//   PHOTOROOM_API_KEY  Photoroom Remove Background API (monthly plan, the closest like-for-like)
//   FAL_KEY            Bria RMBG 2.0 on fal.ai (pay per image, no subscription)
// CUTOUT_PROVIDER=photoroom|fal picks one when both are set. Cutouts are PAID, so a small per-IP
// daily cap is enforced, persisted in Vercel Blob when available (falls back to per-instance memory).
// Returns 501 when no key is configured so the UI can hide/explain the feature.
import { handler, error, json } from './_lib/http.js'
import { getItemsAcrossShards } from './_lib/router.js'

export const config = { maxDuration: 60 }

const DAILY_CAP = Number(process.env.REMOVEBG_DAILY_CAP || 20)
const memCounts = new Map<string, number>()

function day(): string {
  return new Date().toISOString().slice(0, 10)
}

async function quota(ip: string): Promise<{ ok: boolean; used: number }> {
  const keyName = `removebg/${day()}/${ip.replace(/[^a-zA-Z0-9.:_-]/g, '')}.json`
  const token = process.env.BLOB_READ_WRITE_TOKEN
  if (!token) {
    const used = (memCounts.get(day() + ip) || 0) + 1
    memCounts.set(day() + ip, used)
    return { ok: used <= DAILY_CAP, used }
  }
  const { put } = await import('@vercel/blob')
  const base = process.env.BLOB_BASE_URL
  let used = 0
  try {
    const head = await import('@vercel/blob').then((m) => m.head(keyName, { token }))
    const res = await fetch(head.url + '?t=' + Date.now())
    if (res.ok) used = Number(((await res.json()) as any)?.used) || 0
  } catch {
    /* first request today */
  }
  used++
  if (used > DAILY_CAP) return { ok: false, used }
  await put(keyName, JSON.stringify({ used }), { access: 'public', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json', token, cacheControlMaxAge: 0 }).catch(() => {})
  void base
  return { ok: true, used }
}

type Source = { bytes: Buffer; mime: string } | { url: string }
type Provider = { name: string; cut: (src: Source) => Promise<Response> }

class CutoutError extends Error {}

async function sourceBytes(src: Source): Promise<{ bytes: Buffer; mime: string }> {
  if ('bytes' in src) return src
  const res = await fetch(src.url)
  if (!res.ok) throw new CutoutError('Could not fetch the image to cut out.')
  return { bytes: Buffer.from(await res.arrayBuffer()), mime: res.headers.get('content-type')?.split(';')[0] || 'image/jpeg' }
}

function png(body: ConstructorParameters<typeof Response>[0]): Response {
  return new Response(body, { headers: { 'content-type': 'image/png' } })
}

// https://docs.photoroom.com/remove-background-api-basic-plan/quickstart-guide
function photoroom(key: string): Provider {
  return {
    name: 'photoroom',
    async cut(src) {
      const { bytes, mime } = await sourceBytes(src)
      const form = new FormData()
      form.append('image_file', new Blob([new Uint8Array(bytes)], { type: mime }), 'image.' + (mime.split('/')[1] || 'jpg'))
      form.append('format', 'png')
      const res = await fetch('https://sdk.photoroom.com/v1/segment', { method: 'POST', headers: { 'x-api-key': key, accept: 'image/png, application/json' }, body: form })
      if (!res.ok) throw new CutoutError(await upstreamMessage(res))
      return png(res.body)
    },
  }
}

// https://fal.ai/models/fal-ai/bria/background/remove
function fal(key: string): Provider {
  return {
    name: 'fal',
    async cut(src) {
      const image_url = 'url' in src ? src.url : `data:${src.mime};base64,${src.bytes.toString('base64')}`
      const res = await fetch('https://fal.run/fal-ai/bria/background/remove', {
        method: 'POST',
        headers: { authorization: `Key ${key}`, 'content-type': 'application/json' },
        // sync_mode: the result comes straight back and is not kept in fal's request history
        body: JSON.stringify({ image_url, sync_mode: true }),
      })
      if (!res.ok) throw new CutoutError(await upstreamMessage(res))
      const out = ((await res.json()) as any)?.image?.url as string | undefined
      if (!out) throw new CutoutError('Background removal returned no image.')
      if (out.startsWith('data:')) return png(Buffer.from(out.slice(out.indexOf(',') + 1), 'base64'))
      const img = await fetch(out)
      if (!img.ok) throw new CutoutError('Background removal returned no image.')
      return png(img.body)
    },
  }
}

// Billing and key problems are ours to fix, not the visitor's: keep those vague.
async function upstreamMessage(res: Response): Promise<string> {
  if (res.status === 401 || res.status === 402 || res.status === 403) return 'Background removal is temporarily unavailable.'
  try {
    const e = (await res.json()) as any
    const detail = e?.detail
    const msg = e?.error?.message || e?.message || (typeof detail === 'string' ? detail : detail?.[0]?.msg) || (typeof e?.error === 'string' ? e.error : '')
    if (msg) return String(msg).slice(0, 200)
  } catch {
    /* binary/none */
  }
  return `Background removal error (${res.status})`
}

function provider(): Provider | null {
  const pr = process.env.PHOTOROOM_API_KEY
  const fk = process.env.FAL_KEY
  const want = (process.env.CUTOUT_PROVIDER || '').toLowerCase()
  if (want === 'fal' && fk) return fal(fk)
  if (want === 'photoroom' && pr) return photoroom(pr)
  if (pr) return photoroom(pr)
  if (fk) return fal(fk)
  return null
}

export default handler(async (req: Request) => {
  if (req.method !== 'POST') return error('POST only', 405)
  const service = provider()
  if (!service) return error('Background removal is not configured.', 501)
  let body: any
  try {
    body = await req.json()
  } catch {
    return error('invalid body')
  }
  let src: Source
  const data = typeof body?.image === 'string' ? /^data:(image\/[a-z+]+);base64,(.+)$/s.exec(body.image) : null
  if (data) {
    src = { bytes: Buffer.from(data[2], 'base64'), mime: data[1] }
  } else {
    const [item] = await getItemsAcrossShards(req, [String(body?.id || '')])
    if (!item) return error('not found', 404)
    const imageUrl = item.imageUrl || item.thumbnailUrl
    if (!imageUrl) return error('no image', 404)
    src = { url: imageUrl }
  }

  const ip = (req.headers.get('x-forwarded-for') || 'local').split(',')[0].trim()
  const q = await quota(ip)
  if (!q.ok) return error(`Daily background-removal limit reached (${DAILY_CAP}/day). Try again tomorrow.`, 429)

  let res: Response
  try {
    res = await service.cut(src)
  } catch (e) {
    if (!(e instanceof CutoutError)) throw e
    return json({ error: e.message }, { status: 502, headers: { 'cache-control': 'no-store' } })
  }
  return new Response(res.body, {
    headers: {
      'content-type': 'image/png',
      'cache-control': 'private, max-age=3600',
      'x-cutout-used': String(q.used),
      'x-cutout-provider': service.name,
    },
  })
})
