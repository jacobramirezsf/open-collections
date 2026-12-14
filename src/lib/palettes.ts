// Ready-made colours offered beside every colour control.
//
// Metallics: the tones of metallic inks and foils as flat colours. A flat colour has no sheen of
// its own, so these read as metal by their hue; they are the right starting point for a layer that
// will be printed in a metallic ink or foil, or stitched in a metallic thread.
export interface Swatch { name: string; hex: string }

export const METALLICS: Swatch[] = [
  { name: 'Gold', hex: '#d4af37' },
  { name: 'Pale gold', hex: '#e6c98a' },
  { name: 'Antique gold', hex: '#a8873f' },
  { name: 'Champagne', hex: '#f1dfc0' },
  { name: 'Rose gold', hex: '#b76e79' },
  { name: 'Copper', hex: '#b87333' },
  { name: 'Bronze', hex: '#8c6a3c' },
  { name: 'Brass', hex: '#b5a642' },
  { name: 'Silver', hex: '#c0c0c0' },
  { name: 'Platinum', hex: '#e5e4e2' },
  { name: 'Steel', hex: '#7b858c' },
  { name: 'Gunmetal', hex: '#2a3439' },
]
