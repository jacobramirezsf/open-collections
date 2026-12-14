// A colour control with two helpers beside it: a palette of metallic tones, and (on the canvas,
// which supplies it through context) an eyedropper that picks a colour from the screen.
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type InputHTMLAttributes } from 'react'
import { METALLICS } from '../lib/palettes'

export const EyedropContext = createContext<null | (() => Promise<string | null>)>(null)

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value'> & { value?: string }

export default function ColorInput({ onChange, ...rest }: Props) {
  const pick = useContext(EyedropContext)
  const label = rest['aria-label']
  const [open, setOpen] = useState(false)
  const [shift, setShift] = useState(0) // slid left by this much so it stays inside its panel
  const pop = useRef<HTMLSpanElement>(null)
  const wrap = useRef<HTMLSpanElement>(null)
  // handed on the way a change to the colour box itself would be
  const send = (hex: string) => onChange?.({ target: { value: hex } } as React.ChangeEvent<HTMLInputElement>)
  useEffect(() => {
    if (!open) return
    const away = (e: Event) => {
      if (e instanceof KeyboardEvent) {
        if (e.key !== 'Escape') return
        e.stopPropagation() // Escape closes the palette, not the panel it sits in
        setOpen(false)
      } else if (!wrap.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', away, true)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', away, true)
    }
  }, [open])
  // keep the palette inside whatever scrolls around it (a side panel is narrow)
  useLayoutEffect(() => {
    if (!open || !pop.current || !wrap.current) return
    let box: HTMLElement | null = wrap.current.parentElement
    while (box && !/(auto|scroll|hidden)/.test(getComputedStyle(box).overflowX + getComputedStyle(box).overflowY)) box = box.parentElement
    const edge = Math.min(window.innerWidth, box ? box.getBoundingClientRect().right : window.innerWidth) - 8
    const r = pop.current.getBoundingClientRect()
    setShift(Math.max(0, r.right + shift - edge)) // `shift` is added back: r was measured with it applied
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  useEffect(() => { if (!open) setShift(0) }, [open])
  const current = (rest.value || '').toLowerCase()
  return (
    <span className="color-input" ref={wrap}>
      <input type="color" onChange={onChange} {...rest} />
      <button type="button" className={'dropper metal-btn' + (open ? ' on' : '')} title="Metallic colours" aria-label={label ? `Metallic colours for ${label.toLowerCase()}` : 'Metallic colours'} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <i />
      </button>
      {open && (
        <span className="swatch-pop" ref={pop} style={{ left: -shift }} role="listbox" aria-label="Metallic colours">
          <span className="swatch-title">Metallics</span>
          {METALLICS.map((m) => (
            <button key={m.hex} type="button" role="option" aria-selected={current === m.hex} className={'swatch' + (current === m.hex ? ' sel' : '')} style={{ background: m.hex }} title={`${m.name} · ${m.hex}`} aria-label={m.name} onClick={() => { send(m.hex); setOpen(false) }} />
          ))}
        </span>
      )}
      {pick && (
        <button
          type="button"
          className="dropper"
          title="Pick this colour from the canvas"
          aria-label={label ? `Pick ${label.toLowerCase()} from the canvas` : 'Pick a colour from the canvas'}
          onClick={async () => {
            const hex = await pick()
            if (hex) send(hex)
          }}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
            <path d="M20.7 5.6 18.4 3.3a1 1 0 0 0-1.4 0l-3.1 3.1-1.2-1.2a1 1 0 0 0-1.4 0l-.7.7a1 1 0 0 0 0 1.4l.5.5-7.3 7.3a2 2 0 0 0-.6 1.2L3 19.6a1 1 0 0 0 1.4 1.4l3.3-.2a2 2 0 0 0 1.2-.6l7.3-7.3.5.5a1 1 0 0 0 1.4 0l.7-.7a1 1 0 0 0 0-1.4l-1.2-1.2 3.1-3.1a1 1 0 0 0 0-1.4ZM8 18.4l-2.6.2.2-2.6 7.2-7.2 2.4 2.4L8 18.4Z" fill="currentColor" />
          </svg>
        </button>
      )}
    </span>
  )
}
