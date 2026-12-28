// BC (DXT) block-compressed textures: the format of nearly every Xbox, Xbox 360 and Windows game texture.
//
// Desktop GPUs sample them as they are (WebGPU 'texture-compression-bc', WebGL2 S3TC/RGTC/BPTC). Phones mostly lack
// them (they have ETC2/ASTC), so there the backend creates an uncompressed texture and these functions decode each
// upload into it, in the executor's worker (web-gta decodes DXT1 the same way when the GPU lacks it). BC7 has no
// decoder here: on a GPU without BC it is refused with a warning.
import { FMT } from './pe_protocol.js';

// Bytes per 4x4 block, and what a decoded texel holds.
export const BC = {
  [FMT.BC1]: { block: 8, out: FMT.RGBA8, channels: 4 },
  [FMT.BC2]: { block: 16, out: FMT.RGBA8, channels: 4 },
  [FMT.BC3]: { block: 16, out: FMT.RGBA8, channels: 4 },
  [FMT.BC4]: { block: 8, out: FMT.R8, channels: 1 },
  [FMT.BC5]: { block: 16, out: FMT.RG8, channels: 2 },
  [FMT.BC7]: { block: 16, out: FMT.RGBA8, channels: 4, noDecoder: true },
};
export const isBC = (fmt) => BC[fmt] !== undefined;

// Bytes of a w x h region in block rows of bytesPerRow (the protocol's rows are block rows for BC formats).
export const bcRows = (h) => Math.ceil(h / 4);

const pal = new Uint8Array(16); // 4 colours x RGBA
const apal = new Uint8Array(8);

function colours(src, o, fourAlways) {
  const c0 = src[o] | (src[o + 1] << 8), c1 = src[o + 2] | (src[o + 3] << 8);
  const r0 = ((c0 >> 11) & 31) * 255 / 31, g0 = ((c0 >> 5) & 63) * 255 / 63, b0 = (c0 & 31) * 255 / 31;
  const r1 = ((c1 >> 11) & 31) * 255 / 31, g1 = ((c1 >> 5) & 63) * 255 / 63, b1 = (c1 & 31) * 255 / 31;
  pal[0] = r0; pal[1] = g0; pal[2] = b0; pal[3] = 255;
  pal[4] = r1; pal[5] = g1; pal[6] = b1; pal[7] = 255;
  if (c0 > c1 || fourAlways) {
    pal[8] = (2 * r0 + r1) / 3; pal[9] = (2 * g0 + g1) / 3; pal[10] = (2 * b0 + b1) / 3; pal[11] = 255;
    pal[12] = (r0 + 2 * r1) / 3; pal[13] = (g0 + 2 * g1) / 3; pal[14] = (b0 + 2 * b1) / 3; pal[15] = 255;
  } else {
    pal[8] = (r0 + r1) / 2; pal[9] = (g0 + g1) / 2; pal[10] = (b0 + b1) / 2; pal[11] = 255;
    pal[12] = 0; pal[13] = 0; pal[14] = 0; pal[15] = 0;
  }
}

function alphas(src, o) {
  const a0 = src[o], a1 = src[o + 1];
  apal[0] = a0; apal[1] = a1;
  if (a0 > a1) for (let i = 1; i < 7; i++) apal[i + 1] = ((7 - i) * a0 + i * a1) / 7;
  else { for (let i = 1; i < 5; i++) apal[i + 1] = ((5 - i) * a0 + i * a1) / 5; apal[6] = 0; apal[7] = 255; }
}
// 3-bit index of texel i (0-15) in the 48 bits after the two endpoints.
function aidx(src, o, i) {
  const bit = 16 + i * 3, byte = o + (bit >> 3), sh = bit & 7;
  return ((src[byte] | (src[byte + 1] << 8)) >> sh) & 7;
}

// src: blocks with bytesPerRow per block row. Returns w*h*channels bytes, rows tightly packed.
export function decodeBC(fmt, src, w, h, bytesPerRow) {
  const info = BC[fmt], ch = info.channels;
  const dst = new Uint8Array(w * h * ch);
  const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const o = by * bytesPerRow + bx * info.block;
      if (o + info.block > src.length) return dst;
      if (fmt === FMT.BC4 || fmt === FMT.BC5) {
        for (let c = 0; c < ch; c++) {
          const ob = o + c * 8;
          alphas(src, ob);
          for (let i = 0; i < 16; i++) {
            const x = bx * 4 + (i & 3), y = by * 4 + (i >> 2);
            if (x < w && y < h) dst[(y * w + x) * ch + c] = apal[aidx(src, ob, i)];
          }
        }
        continue;
      }
      const co = fmt === FMT.BC1 ? o : o + 8;
      colours(src, co, fmt !== FMT.BC1);
      if (fmt === FMT.BC3) alphas(src, o);
      const bits = src[co + 4] | (src[co + 5] << 8) | (src[co + 6] << 16) | (src[co + 7] << 24);
      for (let i = 0; i < 16; i++) {
        const x = bx * 4 + (i & 3), y = by * 4 + (i >> 2);
        if (x >= w || y >= h) continue;
        const p = ((bits >>> (i * 2)) & 3) * 4, d = (y * w + x) * 4;
        dst[d] = pal[p]; dst[d + 1] = pal[p + 1]; dst[d + 2] = pal[p + 2];
        if (fmt === FMT.BC1) dst[d + 3] = pal[p + 3];
        else if (fmt === FMT.BC2) { const a = (src[o + (i >> 1)] >> ((i & 1) * 4)) & 15; dst[d + 3] = a * 17; }
        else dst[d + 3] = apal[aidx(src, o, i)];
      }
    }
  }
  return dst;
}
