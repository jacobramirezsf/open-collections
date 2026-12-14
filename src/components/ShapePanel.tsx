// Shape panel for the canvas: pick a shape and restyle it while it changes on the artboard.
import ColorInput from './ColorInput'
import { SHAPES, SHAPE_DEFAULTS, isLinear, type ShapeKind, type ShapeProps } from '../lib/shapepiece'

interface Props {
  props: ShapeProps
  isNew: boolean
  onChange: (p: ShapeProps) => void
  onDone: () => void
  onCancel: () => void
  onEffects: () => void // go on to the print effects for this shape
}

function ShapeIcon({ kind }: { kind: ShapeKind }) {
  const common = { fill: 'currentColor' }
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      {kind === 'rect' && <rect x="3" y="5" width="18" height="14" {...common} />}
      {kind === 'ellipse' && <circle cx="12" cy="12" r="9" {...common} />}
      {kind === 'triangle' && <polygon points="12,3 22,21 2,21" {...common} />}
      {kind === 'polygon' && <polygon points="12,2 21.5,8.9 17.9,20.1 6.1,20.1 2.5,8.9" {...common} />}
      {kind === 'star' && <polygon points="12,2 14.6,8.9 22,9.3 16.2,13.9 18.2,21 12,16.9 5.8,21 7.8,13.9 2,9.3 9.4,8.9" {...common} />}
      {kind === 'heart' && <path d="M12 21C4 15 2 11 2 7.6 2 4.9 4.1 3 6.6 3 8.8 3 10.9 4.3 12 6.3 13.1 4.3 15.2 3 17.4 3 19.9 3 22 4.9 22 7.6 22 11 20 15 12 21Z" {...common} />}
      {kind === 'line' && <rect x="2" y="10.75" width="20" height="2.5" {...common} />}
      {kind === 'arrow' && <path d="M2 10.75h13v-4l7 5.25-7 5.25v-4H2z" {...common} />}
    </svg>
  )
}

export default function ShapePanel({ props: raw, isNew, onChange, onDone, onCancel, onEffects }: Props) {
  const p = { ...SHAPE_DEFAULTS, ...raw }
  const set = (patch: Partial<ShapeProps>) => onChange({ ...p, ...patch })
  const linear = isLinear(p.kind)
  const pick = (kind: ShapeKind) => {
    if (isLinear(kind) && !isLinear(p.kind)) set({ kind, strokeW: 0.02 }) // a line needs a sensible thickness
    else if (!isLinear(kind) && isLinear(p.kind)) set({ kind, strokeW: 0, filled: true })
    else set({ kind })
  }
  return (
    <div className="side-panel shape-panel">
      <div className="side-head">
        <strong>{isNew ? 'Add shape' : 'Edit shape'}</strong>
        <span style={{ flex: 1 }} />
        <button className="btn small" onClick={onCancel}>Cancel</button>
        <button className="btn small primary" onClick={onDone}>Done</button>
      </div>
      <div className="shape-grid">
        {SHAPES.map((sh) => (
          <button key={sh.kind} type="button" className={'shape-cell' + (p.kind === sh.kind ? ' active' : '')} onClick={() => pick(sh.kind)} title={sh.label} aria-label={sh.label}>
            <ShapeIcon kind={sh.kind} />
            <span>{sh.label}</span>
          </button>
        ))}
      </div>

      {linear ? (
        <>
          <div className="side-row">
            <div>
              <span className="label">Colour</span>
              <ColorInput value={p.stroke} onChange={(e) => set({ stroke: e.target.value })} />
            </div>
          </div>
          <label className="side-ctl">
            <span className="label">Thickness · {Math.round(p.strokeW * 1000) / 10}</span>
            <input type="range" min={0.004} max={0.12} step={0.002} value={p.strokeW} onChange={(e) => set({ strokeW: Number(e.target.value) })} />
          </label>
        </>
      ) : (
        <>
          <div className="side-row">
            <label className="check"><input type="checkbox" checked={p.filled} onChange={(e) => set({ filled: e.target.checked, strokeW: !e.target.checked && p.strokeW <= 0 ? 0.04 : p.strokeW })} /> Fill</label>
            {p.filled && <ColorInput aria-label="Fill colour" value={p.fill} onChange={(e) => set({ fill: e.target.value })} />}
          </div>
          <div className="side-row">
            <label className="check"><input type="checkbox" checked={p.strokeW > 0} onChange={(e) => set({ strokeW: e.target.checked ? 0.04 : 0, filled: e.target.checked ? p.filled : true })} /> Outline</label>
            {p.strokeW > 0 && <ColorInput aria-label="Outline colour" value={p.stroke} onChange={(e) => set({ stroke: e.target.value })} />}
          </div>
          {p.strokeW > 0 && (
            <label className="side-ctl">
              <span className="label">Outline thickness · {Math.round(p.strokeW * 100)}</span>
              <input type="range" min={0.005} max={0.3} step={0.005} value={p.strokeW} onChange={(e) => set({ strokeW: Number(e.target.value) })} />
            </label>
          )}
          {p.kind === 'rect' && (
            <label className="side-ctl">
              <span className="label">Rounded corners · {Math.round(p.radius * 200)}%</span>
              <input type="range" min={0} max={0.5} step={0.01} value={p.radius} onChange={(e) => set({ radius: Number(e.target.value) })} />
            </label>
          )}
          {(p.kind === 'polygon' || p.kind === 'star') && (
            <label className="side-ctl">
              <span className="label">{p.kind === 'star' ? 'Points' : 'Sides'} · {p.sides}</span>
              <input type="range" min={3} max={16} step={1} value={p.sides} onChange={(e) => set({ sides: Number(e.target.value) })} />
            </label>
          )}
          {p.kind === 'star' && (
            <label className="side-ctl">
              <span className="label">Point depth · {Math.round((1 - p.inner) * 100)}%</span>
              <input type="range" min={0.1} max={0.9} step={0.01} value={1 - p.inner} onChange={(e) => set({ inner: 1 - Number(e.target.value) })} />
            </label>
          )}
        </>
      )}
      <button className="btn small" onClick={onEffects} title="Halftone, riso, CMYK and the other print effects, on this shape">Add print effects…</button>
      <p className="faint side-note">
        {linear ? 'Drag the corners to change its length, and the round handle to point it another way.' : 'Drag the corners or sides on the canvas to make it wider, taller or larger.'}
      </p>
    </div>
  )
}
