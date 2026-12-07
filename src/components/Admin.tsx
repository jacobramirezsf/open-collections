// Accounts and activity, for the site owner only (the server checks ADMIN_USERS). Shows who has
// signed up and when, the email if they chose to give one, and when each account last synced a save.
import { useEffect, useMemo, useState } from 'react'
import { saveBlob } from '../lib/zip'

interface Account {
  username: string
  createdAt: number | null
  email: string | null
  lastSavedAt: number | null
}

const DAY = 86400000
const day = (t: number | null) => (t ? new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—')

export default function Admin({ onClose }: { onClose: () => void }) {
  const [accounts, setAccounts] = useState<Account[] | null>(null)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    document.title = 'Accounts · Open Collections'
    fetch('/api/admin')
      .then(async (r) => {
        const j = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(j?.error || `Could not load (${r.status})`)
        setAccounts(j.accounts as Account[])
      })
      .catch((e) => setErr((e as Error).message))
  }, [])

  const stats = useMemo(() => {
    if (!accounts) return null
    const now = Date.now()
    const since = (t: number | null, days: number) => !!t && now - t < days * DAY
    // signups per week for the last 12 weeks, oldest first
    const weeks = Array.from({ length: 12 }, (_, i) => {
      const end = now - (11 - i) * 7 * DAY
      return { end, n: accounts.filter((a) => a.createdAt && a.createdAt <= end && a.createdAt > end - 7 * DAY).length }
    })
    return {
      total: accounts.length,
      withEmail: accounts.filter((a) => a.email).length,
      new7: accounts.filter((a) => since(a.createdAt, 7)).length,
      new30: accounts.filter((a) => since(a.createdAt, 30)).length,
      active30: accounts.filter((a) => since(a.lastSavedAt, 30)).length,
      everSaved: accounts.filter((a) => a.lastSavedAt).length,
      weeks,
    }
  }, [accounts])

  const csv = () => {
    if (!accounts) return
    const iso = (t: number | null) => (t ? new Date(t).toISOString() : '')
    const rows = [['username', 'signed_up', 'email', 'last_saved'], ...accounts.map((a) => [a.username, iso(a.createdAt), a.email || '', iso(a.lastSavedAt)])]
    saveBlob(new Blob([rows.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(',')).join('\n')], { type: 'text/csv' }), `open-collections-accounts-${new Date().toISOString().slice(0, 10)}.csv`)
  }

  const peak = Math.max(1, ...(stats?.weeks.map((w) => w.n) || [1]))
  return (
    <div className="studio admin">
      <header className="studio-top">
        <h1>
          <a href="/" onClick={(e) => { e.preventDefault(); onClose() }}>Open Collections</a> <span className="faint">/ Accounts</span>
        </h1>
        <div className="row" style={{ gap: 6 }}>
          <button className="btn" onClick={csv} disabled={!accounts?.length}>Download CSV</button>
          <button className="btn" onClick={onClose}>Collections</button>
        </div>
      </header>
      <div className="studio-body">
        {err && <p style={{ color: 'var(--danger)' }}>{err}</p>}
        {!accounts && !err && <p className="faint"><span className="spinner" /> Loading accounts…</p>}
        {stats && accounts && (
          <>
            <div className="admin-stats">
              <div><b>{stats.total}</b><span>accounts</span></div>
              <div><b>{stats.new7}</b><span>new in 7 days</span></div>
              <div><b>{stats.new30}</b><span>new in 30 days</span></div>
              <div><b>{stats.active30}</b><span>saved something in 30 days</span></div>
              <div><b>{stats.everSaved}</b><span>have ever saved</span></div>
              <div><b>{stats.withEmail}</b><span>gave an email</span></div>
            </div>
            <h2 className="admin-h">Signups per week, last 12 weeks</h2>
            <div className="admin-weeks" role="img" aria-label={`Signups per week: ${stats.weeks.map((w) => w.n).join(', ')}`}>
              {stats.weeks.map((w) => (
                <div key={w.end} title={`Week ending ${day(w.end)}: ${w.n}`}>
                  <span className="n">{w.n || ''}</span>
                  <span className="bar" style={{ height: `calc((100% - 36px) * ${w.n / peak})` }} />
                  <span className="wk">{new Date(w.end).toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' })}</span>
                </div>
              ))}
            </div>
            <h2 className="admin-h">Accounts, newest first</h2>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr><th>Username</th><th>Signed up</th><th>Email</th><th>Last saved</th></tr>
                </thead>
                <tbody>
                  {accounts.map((a) => (
                    <tr key={a.username}>
                      <td>{a.username}</td>
                      <td>{day(a.createdAt)}</td>
                      <td>{a.email || <span className="faint">none</span>}</td>
                      <td>{a.lastSavedAt ? day(a.lastSavedAt) : <span className="faint">never</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="faint" style={{ fontSize: 12, maxWidth: 640 }}>
              “Last saved” is the last time the account synced a board, edit or canvas. People who browse or edit without
              signing in do not appear here.
            </p>
          </>
        )}
      </div>
    </div>
  )
}
