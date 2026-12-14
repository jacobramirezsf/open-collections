// A colour control with an eyedropper beside it. The dropper itself is supplied by the canvas
// (through context): it picks a colour from the screen and hands back a hex value.
import { createContext, useContext, type InputHTMLAttributes } from 'react'

export const EyedropContext = createContext<null | (() => Promise<string | null>)>(null)

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value'> & { value?: string }

export default function ColorInput({ onChange, ...rest }: Props) {
  const pick = useContext(EyedropContext)
  const label = rest['aria-label']
  return (
    <span className="color-input">
      <input type="color" onChange={onChange} {...rest} />
      {pick && (
        <button
          type="button"
          className="dropper"
          title="Pick this colour from the canvas"
          aria-label={label ? `Pick ${label.toLowerCase()} from the canvas` : 'Pick a colour from the canvas'}
          onClick={async () => {
            const hex = await pick()
            // handed on the way a change to the colour box itself would be
            if (hex) onChange?.({ target: { value: hex } } as React.ChangeEvent<HTMLInputElement>)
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
