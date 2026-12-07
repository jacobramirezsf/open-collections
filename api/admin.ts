// GET /api/admin → { accounts: [{ username, createdAt, email, lastSavedAt }] } for the site owner.
// GET /api/admin?check=1 → { admin: boolean } so the page can decide whether to show the link.
// Only usernames listed in ADMIN_USERS (comma-separated) may read it. Nothing new is collected:
// this reads what signing up already stores (username, date, optional email) and takes "last
// active" from the timestamp of each account's newest synced save.
import { handler, json, error, params } from './_lib/http.js'
import { sessionUser, type UserRecord } from './_lib/auth.js'

export const config = { maxDuration: 60 }

function admins(): string[] {
  return (process.env.ADMIN_USERS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean)
}

async function listAll(prefix: string, token: string): Promise<{ url: string; pathname: string }[]> {
  const { list } = await import('@vercel/blob')
  const out: { url: string; pathname: string }[] = []
  let cursor: string | undefined
  do {
    const res = await list({ prefix, token, limit: 1000, cursor })
    out.push(...res.blobs.map((b) => ({ url: b.url, pathname: b.pathname })))
    cursor = res.hasMore ? res.cursor : undefined
  } while (cursor)
  return out
}

export default handler(async (req: Request) => {
  if (req.method !== 'GET') return error('GET only', 405)
  const noStore = { headers: { 'cache-control': 'no-store' } }
  const user = sessionUser(req)
  const isAdmin = !!user && admins().includes(user)
  if (params(req).get('check')) return json({ admin: isAdmin }, noStore)
  if (!user) return error('Sign in first.', 401)
  if (!isAdmin) return error('Not available for this account.', 403)
  const token = process.env.BLOB_READ_WRITE_TOKEN
  if (!token) return error('Blob storage not configured', 501)

  const [userFiles, saves] = await Promise.all([listAll('users/', token), listAll('userdata/', token)])
  const lastSaved = new Map<string, number>()
  for (const f of saves) {
    const m = f.pathname.match(/^userdata\/([^/]+)\/(\d+)\.json$/)
    if (m) lastSaved.set(m[1], Math.max(lastSaved.get(m[1]) || 0, Number(m[2])))
  }
  const accounts: { username: string; createdAt: number | null; email: string | null; lastSavedAt: number | null }[] = []
  const queue = [...userFiles]
  await Promise.all(
    Array.from({ length: 12 }, async () => {
      for (let f = queue.pop(); f; f = queue.pop()) {
        const name = f.pathname.replace(/^users\//, '').replace(/\.json$/, '')
        let rec: Partial<UserRecord> = {}
        try {
          const res = await fetch(`${f.url}?t=${Date.now()}`, { cache: 'no-store' })
          if (res.ok) rec = (await res.json()) as UserRecord
        } catch {
          /* listed without its details rather than dropped */
        }
        // never the password hash, salt or reset code
        accounts.push({ username: rec.username || name, createdAt: rec.createdAt ?? null, email: rec.email ?? null, lastSavedAt: lastSaved.get(name) ?? null })
      }
    }),
  )
  accounts.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  return json({ accounts }, noStore)
})
