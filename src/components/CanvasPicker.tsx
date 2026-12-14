// Shown by the Canvas button when there are canvases to come back to: reopen one with all its
// layers, or start a new one.
import { useEffect, useState } from 'react'
import { canvasStore, workedCanvases } from '../lib/canvas'

export default function CanvasPicker({ onOpen, onNew, onClose }: { onOpen: (id: string) => void; onNew: () => void; onClose: () => void }) {
  const [docs, setDocs] = useState(workedCanvases())
  useEffect(() => canvasStore.subscribe(() => setDocs(workedCanvases())), [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <>
      <div className="backdrop" style={{ zIndex: 75 }} onClick={onClose} />
      <div className="pop picker-pop canvas-picker" role="dialog" aria-modal="true" aria-label="Your canvases">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
          <span className="label" style={{ margin: 0 }}>Your canvases</span>
          <button className="btn small primary" onClick={onNew}>New canvas</button>
        </div>
        <p className="faint" style={{ fontSize: 12, margin: '0 0 8px' }}>Open one to carry on where you left it. Every layer is still there to move, restyle, erase or restore.</p>
        <div className="canvas-cards">
          {docs.map((d) => (
            <button key={d.id} className="canvas-card" onClick={() => onOpen(d.id)}>
              <span className="canvas-card-im">{d.thumb && <img src={d.thumb} alt="" />}</span>
              <b>{d.name}</b>
              <span className="faint">{d.pieces.length} {d.pieces.length === 1 ? 'layer' : 'layers'} · {new Date(d.updatedAt).toLocaleDateString()}</span>
            </button>
          ))}
        </div>
        <button className="btn" style={{ marginTop: 8 }} onClick={onClose}>Close</button>
      </div>
    </>
  )
}
