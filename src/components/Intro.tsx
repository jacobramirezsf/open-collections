// First-run introduction: what this is and what you can do with it. Shown once per browser
// (dismissal is remembered), reopenable from the toolbar.
import { useBodyLock } from './Panels'

const SEEN_KEY = 'open-collections:intro-seen:v1'

export function introSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === '1'
  } catch {
    return true // private mode / storage blocked: don't nag on every load
  }
}

export function markIntroSeen() {
  try {
    localStorage.setItem(SEEN_KEY, '1')
  } catch {
    /* ignore */
  }
}

export default function Intro({ onClose, total }: { onClose: () => void; total?: number }) {
  useBodyLock()
  const count = `${total ? (total / 1_000_000).toFixed(1).replace(/\.0$/, '') : '2'} million`
  return (
    <>
      <div className="backdrop" style={{ zIndex: 88 }} onClick={onClose} />
      <div className="intro" role="dialog" aria-modal="true" aria-label="About Open Collections">
        <div className="intro-body">
          <h1 className="intro-title">Open Collections</h1>
          <p className="intro-lead">
            Museums and libraries hold extraordinary art, and a lot of it is already free for anyone to use. It&rsquo;s just
            hard to find, and harder to do anything with once you do. This is built to fix both.
          </p>
          <ul className="intro-list">
            <li>
              <b>{count} works, one search.</b> The Rijksmuseum, the Met, Harvard, the Smithsonian, NYPL, Europeana,
              Flickr Commons and a dozen more, indexed together. Public domain first, so you can actually use what you find.
            </li>
            <li>
              <b>Edit what you find.</b> Open any image and press Edit. Cut out the background, erase and restore by hand
              or with the magic wand, crop, then stack effects (halftone, riso, CMYK separations, ASCII, embroidery) and
              print it onto real paper stock, deckle-edge sheets or fabric.
            </li>
            <li>
              <b>Studio is for your own images.</b> Bring in a photo, scan or drawing and use the same editor on it, or
              turn line art into vector paths for a plotter, CNC or embroidery machine.
            </li>
            <li>
              <b>Canvas is where pieces come together.</b> A blank page for collage: add your edits, saved images, uploads
              and text, move and scale them, set a paper or fabric background, and export the whole thing.
            </li>
            <li>
              <b>Take it with you.</b> Full-resolution downloads, vector SVG where it makes sense, and boards to keep track of what you found.
            </li>
          </ul>
          <p className="intro-foot">
            It&rsquo;s free and everything works without an account. Make one if you want your boards, edits and canvases to
            follow you between your phone and your desk.
          </p>
        </div>
        <div className="intro-actions">
          <button className="btn primary" onClick={onClose}>Start looking</button>
        </div>
      </div>
    </>
  )
}

// ---- Canvas and Studio: a short explanation the first time each one is opened ----
export type ToolIntroKind = 'canvas' | 'studio'
const toolKey = (k: ToolIntroKind) => `open-collections:${k}-intro-seen:v1`

export function toolIntroSeen(k: ToolIntroKind): boolean {
  try {
    return localStorage.getItem(toolKey(k)) === '1'
  } catch {
    return true
  }
}

export function markToolIntroSeen(k: ToolIntroKind) {
  try {
    localStorage.setItem(toolKey(k), '1')
  } catch {
    /* ignore */
  }
}

const TOOL_INTROS: Record<ToolIntroKind, { title: string; lead: string; points: [string, string][]; foot: string; go: string }> = {
  canvas: {
    title: 'Canvas',
    lead: 'A page for putting images together: a collage, a poster, a design on a shirt. It starts empty and you add pieces to it.',
    points: [
      ['Add pieces.', '“+ Add image” brings in anything from your Edits and boards, or files from your device (you can also drop or paste images straight onto the canvas). “+ Add text” sets type on the canvas as you write it: typefaces (or a font file of your own), outline, shadow, curved and stacked shapes. “+ Add shape” draws rectangles, circles, stars, lines and more, which take print effects like any other piece.'],
      ['Arrange them.', 'Drag a piece to move it. Pinch, or drag a corner, to resize; use the round handle to rotate. Unlock a piece’s aspect to stretch it. Pieces snap to each other and to the canvas as you drag, and the Align buttons centre a piece or line several up. The strip of thumbnails sets which piece sits in front.'],
      ['Adjust a piece.', 'Select one to change how it blends with what is underneath, its opacity, flip or duplicate it, lock it in place, cut out its background, or erase parts of it with the other layers in view. Nothing erased or cut out is lost: Erase / restore paints it back.'],
      ['Add print effects.', 'Effects puts halftone, riso, CMYK, duotone and the rest on a piece without leaving the canvas. Select several pieces, or all of them, to give them the same effect. Where pieces overlap, “Knock out layers below” clears what is under a piece so its ink prints on clean paper.'],
      ['Set the page.', 'Choose a shape for the canvas, an Instagram or print size, or type an exact size in inches, centimetres or pixels. Then a background: a colour, a paper or fabric, or a garment to see the design on.'],
      ['Keep it.', 'Download the finished image at the size you pick, or Save to Edits. Canvases save as you go; the ☰ menu starts a new one or switches between them.'],
    ],
    foot: 'To use an image from the collections here, favorite it or save it to a board first, or edit it and press Save to Edits. It then shows up under “+ Add image”.',
    go: 'Open the canvas',
  },
  studio: {
    title: 'Studio',
    lead: 'Studio is for your own images: photos, scans, drawings, screenshots. Pick a tool, then choose a file, drag one onto the tile, or paste.',
    points: [
      ['Editor.', 'Remove the background, erase and restore with a brush or the magic wand, and crop. Then stack effects such as halftone, dither, riso, CMYK separations, engraving and embroidery, and print the result onto paper or fabric.'],
      ['Vectorize.', 'Turns line art, logos and flat artwork into SVG: single-stroke centerlines for plotters and CNC, smooth outlines, or flat colour shapes. It can also plan a running stitch and export a DST file for an embroidery machine. This one is still being worked on.'],
      ['Saving.', 'Download at full resolution, or save to your Edits board. Saved edits can be added to a Canvas.'],
    ],
    foot: 'The same editor is on every image in the collections: open one from the search and press Edit.',
    go: 'Got it',
  },
}

export function ToolIntro({ kind, onClose }: { kind: ToolIntroKind; onClose: () => void }) {
  useBodyLock()
  const t = TOOL_INTROS[kind]
  return (
    <>
      <div className="backdrop" style={{ zIndex: 88 }} onClick={onClose} />
      <div className="intro" role="dialog" aria-modal="true" aria-label={`About ${t.title}`}>
        <div className="intro-body">
          <h1 className="intro-title">{t.title}</h1>
          <p className="intro-lead">{t.lead}</p>
          <ul className="intro-list">
            {t.points.map(([head, text]) => (
              <li key={head}>
                <b>{head}</b> {text}
              </li>
            ))}
          </ul>
          <p className="intro-foot">{t.foot}</p>
        </div>
        <div className="intro-actions">
          <button className="btn primary" onClick={onClose}>{t.go}</button>
        </div>
      </div>
    </>
  )
}
