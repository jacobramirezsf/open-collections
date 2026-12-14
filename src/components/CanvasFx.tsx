// Print effects for canvas layers: the same effects as the image editor (halftone, riso, CMYK,
// duotone and the rest), applied in place to every selected layer. Each layer keeps its plain
// source and the recipe, so effects can be changed or removed later.
import ColorInput from './ColorInput'
import { EFFECTS, INK_PRESETS, PALETTE_EFFECTS, effectDef, type EffectKind, type TextureParams } from '../lib/textures'
import type { HalftoneParams } from '../lib/halftone'
import type { PieceFx } from '../lib/piecefx'

interface Props {
  fx: PieceFx
  count: number // layers this applies to
  mixed: boolean // the selected layers do not all share one recipe yet
  rendering: boolean
  onChange: (fx: PieceFx) => void
  onDone: () => void
}

const label = (k: EffectKind) => (k === 'halftone' ? 'Halftone' : effectDef(k).label)

export default function FxPanel({ fx, count, mixed, rendering, onChange, onDone }: Props) {
  const { stack, tex, ht } = fx
  const setTex = (patch: Partial<TextureParams>) => onChange({ ...fx, tex: { ...tex, ...patch } })
  const setHt = (patch: Partial<HalftoneParams>) => onChange({ ...fx, ht: { ...ht, ...patch } })
  // one paper setting for the whole stack, as in the editor
  const setPaper = (paper: string) => onChange({ ...fx, tex: { ...tex, paper }, ht: { ...ht, paper } })

  const toggle = (k: EffectKind) => {
    if (stack.includes(k)) {
      onChange({ ...fx, stack: stack.filter((x) => x !== k) })
      return
    }
    let nextTex = tex
    let nextHt = ht
    if (k !== 'halftone') {
      const d = effectDef(k).defaults
      // riso keeps your paper; the photographic processes bring their own paper and pigments
      const keep = k === 'riso4' || k === 'riso3' ? ['paper'] : PALETTE_EFFECTS.has(k) ? [] : ['ink', 'ink2', 'ink3', 'ink4', 'paper']
      nextTex = { ...tex, ...Object.fromEntries(Object.entries(d).filter(([key]) => !keep.includes(key))) }
      if (nextTex.paper !== tex.paper) nextHt = { ...ht, paper: nextTex.paper }
    }
    onChange({ stack: [...stack, k], tex: nextTex, ht: nextHt })
  }

  const defs = stack.filter((k) => k !== 'halftone').map((k) => effectDef(k))
  const controls = defs.flatMap((d) => d.controls).filter((c, i, arr) => arr.findIndex((x) => x.k === c.k) === i)
  const colorSlots = [...new Set(defs.flatMap((d) => d.colors))]
  const inks = (['ink', 'ink2', 'ink3', 'ink4'] as const).filter((s) => colorSlots.includes(s))
  const htOn = stack.includes('halftone')
  const paper = htOn && stack.length === 1 ? ht.paper : tex.paper

  return (
    <div className="side-panel fx-panel">
      <div className="side-head">
        <strong>Effects</strong>
        <span className="faint">{count === 1 ? '1 layer' : `${count} layers`}{rendering ? ' · rendering…' : ''}</span>
        <span style={{ flex: 1 }} />
        <button className="btn small primary" onClick={onDone}>Done</button>
      </div>
      {mixed && <p className="faint side-note">These layers have different effects. Any change here gives them all the same ones.</p>}
      <div className="fx-chips">
        <button type="button" className={'btn small' + (stack.length === 0 ? ' active' : '')} onClick={() => onChange({ ...fx, stack: [] })}>None</button>
        {EFFECTS.map((e) => (
          <button key={e.key} type="button" className={'btn small' + (stack.includes(e.key) ? ' active' : '')} onClick={() => toggle(e.key)} title={stack.includes(e.key) ? 'Click to remove' : 'Click to add (effects stack in order)'}>
            {label(e.key)}
            {stack.length > 1 && stack.includes(e.key) ? ` ${stack.indexOf(e.key) + 1}` : ''}
          </button>
        ))}
      </div>
      {stack.length > 1 && <p className="faint side-note">Stacked in order: <b>{stack.map(label).join(' → ')}</b></p>}

      {controls.map((c) => (
        <label className="side-ctl" key={c.k}>
          <span className="label">{c.label} · {c.step < 1 ? (tex[c.k] as number).toFixed(2) : (tex[c.k] as number)}</span>
          <input type="range" min={c.min} max={c.max} step={c.step} value={tex[c.k] as number} onChange={(e) => setTex({ [c.k]: Number(e.target.value) })} />
        </label>
      ))}

      {htOn && (
        <>
          <label className="side-ctl">
            <span className="label">Dot size · {ht.cell % 1 ? ht.cell.toFixed(1) : ht.cell}</span>
            <input type="range" min={1.5} max={28} step={0.5} value={ht.cell} onChange={(e) => setHt({ cell: Number(e.target.value) })} />
          </label>
          <label className="side-ctl">
            <span className="label">Angle · {ht.angle}°</span>
            <input type="range" min={0} max={90} step={1} value={ht.angle} onChange={(e) => setHt({ angle: Number(e.target.value) })} />
          </label>
          <label className="side-ctl">
            <span className="label">Dot gain · {ht.gain.toFixed(2)}</span>
            <input type="range" min={0.5} max={1.6} step={0.05} value={ht.gain} onChange={(e) => setHt({ gain: Number(e.target.value) })} />
          </label>
          <div className="side-row">
            <div>
              <span className="label">Shape</span>
              <div className="seg">
                {(['dot', 'line', 'square'] as const).map((sh) => (
                  <button key={sh} type="button" className={ht.shape === sh ? 'active' : ''} onClick={() => setHt({ shape: sh })}>{sh}</button>
                ))}
              </div>
            </div>
            <div>
              <span className="label">Halftone ink</span>
              <ColorInput value={ht.ink} onChange={(e) => setHt({ ink: e.target.value })} />
            </div>
            <label className="check"><input type="checkbox" checked={ht.invert} onChange={(e) => setHt({ invert: e.target.checked })} /> Invert</label>
          </div>
        </>
      )}

      {stack.length > 0 && (
        <div className="side-row">
          {inks.map((slot, i) => (
            <div key={slot}>
              <span className="label">{i === 0 && inks.length === 1 ? 'Ink' : `Ink ${slot === 'ink' ? 1 : slot.slice(3)}`}</span>
              <ColorInput value={tex[slot]} onChange={(e) => setTex({ [slot]: e.target.value })} />
            </div>
          ))}
          <div>
            <span className="label">Paper</span>
            <div className="row" style={{ gap: 6 }}>
              <div className="seg">
                <button type="button" className={paper === 'transparent' ? 'active' : ''} onClick={() => setPaper('transparent')} title="No paper: the ink sits straight on the canvas background">clear</button>
                <button type="button" className={paper !== 'transparent' ? 'active' : ''} onClick={() => paper === 'transparent' && setPaper('#f3f1e8')}>colour</button>
              </div>
              {paper !== 'transparent' && <ColorInput aria-label="Paper colour" value={paper} onChange={(e) => setPaper(e.target.value)} />}
            </div>
          </div>
        </div>
      )}
      {(stack.includes('riso4') || stack.includes('riso3')) && (
        <div>
          <span className="label">Ink presets</span>
          <div className="fx-chips">
            {INK_PRESETS.map((pr) => (
              <button key={pr.name} type="button" className="btn small" onClick={() => setTex({ ink: pr.inks[0], ink2: pr.inks[1], ink3: pr.inks[2], ink4: pr.inks[3] })}>{pr.name}</button>
            ))}
          </div>
        </div>
      )}
      {(defs.some((d) => d.invert) || defs.some((d) => d.colorize)) && (
        <div className="side-row">
          {defs.some((d) => d.invert) && (
            <label className="check"><input type="checkbox" checked={tex.invert} onChange={(e) => setTex({ invert: e.target.checked })} /> Invert</label>
          )}
          {defs.some((d) => d.colorize) && (
            <label className="check"><input type="checkbox" checked={tex.colorize} onChange={(e) => setTex({ colorize: e.target.checked })} /> Colour from image</label>
          )}
        </div>
      )}
      <p className="faint side-note">
        Dot and grain sizes are measured against the canvas, so the same effect matches across layers of different sizes. Downloads run the effects again at full resolution.
      </p>
    </div>
  )
}
