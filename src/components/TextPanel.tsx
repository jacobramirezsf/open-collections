// Type panel for the canvas: set and restyle a piece of lettering while watching it change on the
// artboard. Everything here edits one TextProps object; the canvas re-renders the piece from it.
import ColorInput from './ColorInput'
import { useEffect, useMemo, useRef, useState } from 'react'
import { FONT_GROUPS, TEXT_DEFAULTS, TEXT_SHAPES, addCustomFont, allFonts, loadAllFontSheets, loadCustomFonts, type TextProps } from '../lib/textpiece'

interface Props {
  props: TextProps
  size: number // letter height on the canvas, in canvas units (the canvas is 1000 wide)
  isNew: boolean
  onChange: (p: TextProps) => void
  onSize: (n: number) => void
  onDone: () => void
  onCancel: () => void
  effects: string // the print effects on this text, named, or '' for none
  onEffects: () => void // go on to the effects panel for this text
  say: (m: string) => void
}

const weightName = (w: number) => (w === 400 ? 'Regular' : w === 700 ? 'Bold' : w === 900 ? 'Black' : String(w))

export default function TextPanel({ props: raw, size, isNew, onChange, onSize, onDone, onCancel, effects, onEffects, say }: Props) {
  const p = { ...TEXT_DEFAULTS, ...raw }
  const set = (patch: Partial<TextProps>) => onChange({ ...p, ...patch })
  const [fontList, setFontList] = useState(false)
  const [query, setQuery] = useState('')
  const [, bump] = useState(0) // re-read the font list after one is added or finishes loading
  const area = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    void loadCustomFonts().then(() => bump((n) => n + 1))
  }, [])
  // the wider type library is only fetched once someone opens the list
  useEffect(() => {
    if (fontList) void loadAllFontSheets()
  }, [fontList])
  useEffect(() => {
    if (isNew) area.current?.select()
  }, [isNew])

  const fonts = allFonts()
  const font = fonts.find((f) => f.css === p.font) || fonts.find((f) => f.css === TEXT_DEFAULTS.font)!
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? fonts.filter((f) => f.label.toLowerCase().includes(q) || f.group.toLowerCase().includes(q)) : fonts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, fonts.length])
  const pickFont = (css: string) => {
    const f = fonts.find((x) => x.css === css)!
    set({ font: f.css, weight: f.weights.includes(p.weight) ? p.weight : f.weights.includes(700) && p.weight >= 700 ? 700 : f.weights[0] })
  }
  const straight = p.shape === 'straight'

  return (
    <div className="side-panel text-panel">
      <div className="side-head">
        <strong>{isNew ? 'Add text' : 'Edit text'}</strong>
        <span style={{ flex: 1 }} />
        <button className="btn small" onClick={onCancel}>Cancel</button>
        <button className="btn small primary" onClick={onDone} disabled={!p.value.trim()}>Done</button>
      </div>
      <textarea
        ref={area}
        className="input text-area"
        rows={3}
        value={p.value}
        autoFocus
        placeholder="Type here"
        onChange={(e) => set({ value: e.target.value })}
        style={{ textAlign: p.align }}
      />

      <div>
        <span className="label">Typeface</span>
        <button type="button" className="input font-current" onClick={() => setFontList((v) => !v)} aria-expanded={fontList}>
          <span style={{ fontFamily: font.css, fontWeight: p.weight, fontStyle: p.italic ? 'italic' : 'normal' }}>{font.label}</span>
          <span className="faint">{fontList ? 'Close' : 'Change'}</span>
        </button>
        {fontList && (
          <div className="font-list">
            <div className="row" style={{ gap: 6 }}>
              <input className="input" placeholder="Search typefaces" value={query} onChange={(e) => setQuery(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
              <label className="btn small" title="Use a font file of your own (.ttf, .otf, .woff, .woff2). It stays in this browser.">
                Add font file
                <input
                  type="file"
                  accept=".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2"
                  hidden
                  onChange={async (e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (!f) return
                    try {
                      const def = await addCustomFont(f)
                      bump((n) => n + 1)
                      set({ font: def.css, weight: 400 })
                    } catch {
                      say('That file could not be read as a font')
                    }
                  }}
                />
              </label>
            </div>
            <div className="font-scroll">
              {FONT_GROUPS.map((group) => {
                const inGroup = shown.filter((f) => f.group === group)
                if (!inGroup.length) return null
                return (
                  <div key={group}>
                    <h4 className="picker-h">{group === 'Yours' ? 'Your fonts' : group}</h4>
                    {inGroup.map((f) => (
                      <button key={f.css} type="button" className={'font-row' + (f.css === p.font ? ' active' : '')} style={{ fontFamily: f.css, fontWeight: f.weights[0] }} onClick={() => pickFont(f.css)}>
                        {f.label}
                      </button>
                    ))}
                  </div>
                )
              })}
              {!shown.length && <p className="faint" style={{ fontSize: 12 }}>No typeface by that name.</p>}
            </div>
          </div>
        )}
      </div>

      <div className="side-row">
        {font.weights.length > 1 && (
          <div>
            <span className="label">Weight</span>
            <div className="seg">
              {font.weights.map((w) => (
                <button key={w} type="button" className={p.weight === w ? 'active' : ''} onClick={() => set({ weight: w })}>{weightName(w)}</button>
              ))}
            </div>
          </div>
        )}
        <div>
          <span className="label">Style</span>
          <div className="seg">
            <button type="button" className={p.italic ? 'active' : ''} onClick={() => set({ italic: !p.italic })} style={{ fontStyle: 'italic' }}>Italic</button>
            <button type="button" className={p.caps === 'upper' ? 'active' : ''} onClick={() => set({ caps: p.caps === 'upper' ? 'none' : 'upper' })} title="All capitals">AA</button>
            <button type="button" className={p.caps === 'lower' ? 'active' : ''} onClick={() => set({ caps: p.caps === 'lower' ? 'none' : 'lower' })} title="All lowercase">aa</button>
          </div>
        </div>
      </div>

      <div className="side-row">
        <div>
          <span className="label">Colour</span>
          <ColorInput value={p.color} onChange={(e) => set({ color: e.target.value })} />
        </div>
        {straight && (
          <div>
            <span className="label">Align</span>
            <div className="seg">
              {(['left', 'center', 'right'] as const).map((a) => (
                <button key={a} type="button" className={p.align === a ? 'active' : ''} onClick={() => set({ align: a })}>{a}</button>
              ))}
            </div>
          </div>
        )}
      </div>

      <label className="side-ctl">
        <span className="label">Size · {Math.round(size)}</span>
        <input type="range" min={8} max={400} step={1} value={Math.min(400, Math.max(8, size))} onChange={(e) => onSize(Number(e.target.value))} />
      </label>
      <label className="side-ctl">
        <span className="label">Letter spacing · {p.tracking.toFixed(2)}</span>
        <input type="range" min={-0.08} max={0.5} step={0.01} value={p.tracking} onChange={(e) => set({ tracking: Number(e.target.value) })} />
      </label>
      {p.shape !== 'arch' && p.shape !== 'valley' && p.shape !== 'circle' && (
        <label className="side-ctl">
          <span className="label">Line spacing · {p.leading.toFixed(2)}</span>
          <input type="range" min={0.7} max={2.2} step={0.01} value={p.leading} onChange={(e) => set({ leading: Number(e.target.value) })} />
        </label>
      )}
      {straight && (
        <label className="side-ctl">
          <span className="label">Line width · {p.wrap ? `${p.wrap} letters wide` : 'as typed'}</span>
          <input type="range" min={0} max={40} step={1} value={p.wrap || 0} onChange={(e) => set({ wrap: Number(e.target.value) })} title="Breaks long lines for you. At zero, lines break only where you press return." />
        </label>
      )}

      <div>
        <span className="label">Shape</span>
        <div className="seg seg-wrap">
          {TEXT_SHAPES.map((sh) => (
            <button key={sh.key} type="button" className={p.shape === sh.key ? 'active' : ''} onClick={() => set({ shape: sh.key })}>{sh.label}</button>
          ))}
        </div>
      </div>
      {(p.shape === 'arch' || p.shape === 'valley') && (
        <label className="side-ctl">
          <span className="label">Curve · {Math.round(p.curve * 100)}%</span>
          <input type="range" min={0.15} max={1} step={0.05} value={p.curve} onChange={(e) => set({ curve: Number(e.target.value) })} />
        </label>
      )}

      <div className="side-group">
        <label className="check"><input type="checkbox" checked={(p.strokeW || 0) > 0} onChange={(e) => set({ strokeW: e.target.checked ? 0.03 : 0, fill: e.target.checked ? p.fill : true })} /> Outline</label>
        {(p.strokeW || 0) > 0 && (
          <>
            <div className="side-row">
              <div>
                <span className="label">Outline colour</span>
                <ColorInput value={p.strokeColor} onChange={(e) => set({ strokeColor: e.target.value })} />
              </div>
              <label className="check"><input type="checkbox" checked={p.fill === false} onChange={(e) => set({ fill: !e.target.checked })} /> Outline only</label>
            </div>
            <label className="side-ctl">
              <span className="label">Thickness · {Math.round((p.strokeW || 0) * 100)}</span>
              <input type="range" min={0.005} max={0.15} step={0.005} value={p.strokeW} onChange={(e) => set({ strokeW: Number(e.target.value) })} />
            </label>
          </>
        )}
      </div>

      <div className="side-group">
        <label className="check"><input type="checkbox" checked={!!p.shadow} onChange={(e) => set({ shadow: e.target.checked })} /> Shadow</label>
        {p.shadow && (
          <>
            <div className="side-row">
              <div>
                <span className="label">Shadow colour</span>
                <ColorInput value={p.shadowColor} onChange={(e) => set({ shadowColor: e.target.value })} />
              </div>
            </div>
            <label className="side-ctl">
              <span className="label">Across · {Math.round((p.shadowX || 0) * 100)}</span>
              <input type="range" min={-0.3} max={0.3} step={0.005} value={p.shadowX} onChange={(e) => set({ shadowX: Number(e.target.value) })} />
            </label>
            <label className="side-ctl">
              <span className="label">Down · {Math.round((p.shadowY || 0) * 100)}</span>
              <input type="range" min={-0.3} max={0.3} step={0.005} value={p.shadowY} onChange={(e) => set({ shadowY: Number(e.target.value) })} />
            </label>
            <label className="side-ctl">
              <span className="label">Blur · {Math.round((p.shadowBlur || 0) * 100)}</span>
              <input type="range" min={0} max={0.3} step={0.005} value={p.shadowBlur} onChange={(e) => set({ shadowBlur: Number(e.target.value) })} />
            </label>
          </>
        )}
      </div>

      <div className="side-group">
        <label className="check"><input type="checkbox" checked={!!p.box} onChange={(e) => set({ box: e.target.checked })} /> Label behind the text</label>
        {p.box && (
          <>
            <div className="side-row">
              <div>
                <span className="label">Label colour</span>
                <ColorInput value={p.boxColor} onChange={(e) => set({ boxColor: e.target.value })} />
              </div>
            </div>
            <label className="side-ctl">
              <span className="label">Padding · {Math.round((p.boxPad || 0) * 100)}</span>
              <input type="range" min={0.05} max={1} step={0.05} value={p.boxPad} onChange={(e) => set({ boxPad: Number(e.target.value) })} />
            </label>
            <label className="side-ctl">
              <span className="label">Corners · {Math.round((p.boxRadius || 0) * 100)}</span>
              <input type="range" min={0} max={1} step={0.05} value={p.boxRadius} onChange={(e) => set({ boxRadius: Number(e.target.value) })} />
            </label>
          </>
        )}
      </div>

      <div className="side-group">
        <span className="label" style={{ margin: 0 }}>Print effects{effects ? ` · ${effects}` : ''}</span>
        <button className="btn small" onClick={onEffects} title="Halftone, riso, CMYK and the other print effects, with all their settings">
          {effects ? 'Change print effects…' : 'Add print effects…'}
        </button>
      </div>
    </div>
  )
}
