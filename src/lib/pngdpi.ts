// Stamp a PNG with its print resolution (the pHYs chunk), so a canvas sized in inches or
// centimetres opens at that size in print and layout software instead of at a guessed 72 dpi.
const crcTable = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export async function withDpi(png: Blob, dpi: number): Promise<Blob> {
  const src = new Uint8Array(await png.arrayBuffer())
  // signature (8) + IHDR chunk (4 length + 4 type + 13 data + 4 crc) = 33 bytes; pHYs goes right after
  if (src.length < 33 || src[12] !== 0x49 || src[13] !== 0x48 || src[14] !== 0x44 || src[15] !== 0x52) return png
  const ppm = Math.round(dpi / 0.0254) // pixels per metre
  const chunk = new Uint8Array(21)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, 9) // data length
  chunk.set([0x70, 0x48, 0x59, 0x73], 4) // "pHYs"
  view.setUint32(8, ppm)
  view.setUint32(12, ppm)
  chunk[16] = 1 // unit: the metre
  view.setUint32(17, crc32(chunk.subarray(4, 17)))
  return new Blob([src.subarray(0, 33), chunk, src.subarray(33)], { type: 'image/png' })
}
