// SPIR-V to WGSL, for ports whose shaders are SPIR-V (the Xbox ports compile HLSL with glslang).
//
// The converter is naga (the wgpu shader translator) built to a small wasm with plain exports: alloc(n),
// dealloc(p, n), convert(p, words) -> 1 ok / 0 failed, out_ptr(), out_len() (the WGSL or the error, UTF-8).
// Its source is tools/spv2wgsl (Rust, `cargo build --release --target wasm32-unknown-unknown`).

const dec = new TextDecoder();

// naga refuses an infinite float constant ("ConstExpression ... Literal(Infinity)"), which glslang emits for HLSL
// that divides by zero at compile time (skinned models of GTA San Andreas). OpConstant (43) of 4 words holding +inf
// or -inf becomes +/-1e30 (the largest float is refused too once WGSL prints it in decimal).
export function patchInfinities(words) {
  const n = words.length;
  for (let i = 5; i < n;) {
    const op = words[i], len = op >>> 16;
    if (!len) break;
    if ((op & 0xffff) === 43 && len === 4) {
      if (words[i + 3] === 0x7f800000) words[i + 3] = 0x7149f2ca;
      else if (words[i + 3] === 0xff800000) words[i + 3] = 0xf149f2ca;
    }
    i += len;
  }
  return words;
}

export class SpirvConverter {
  static async load(url) {
    const bytes = await (await fetch(url)).arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return new SpirvConverter(instance.exports);
  }
  constructor(x) { this.x = x; this.ms = 0; this.count = 0; }

  // words: Uint32Array (read only: it is copied into the converter). -> { text } or { error }
  toWgsl(words) {
    const x = this.x, n = words.length, t0 = performance.now();
    const p = x.alloc(n * 4);
    // The converter's block is not always 4-aligned: copy bytes, then patch through a copy of the words.
    const copy = patchInfinities(Uint32Array.from(words));
    new Uint8Array(x.memory.buffer, p, n * 4).set(new Uint8Array(copy.buffer));
    const ok = x.convert(p, n);
    const text = dec.decode(new Uint8Array(x.memory.buffer, x.out_ptr(), x.out_len()).slice());
    x.dealloc(p, n * 4);
    this.ms += performance.now() - t0; this.count++;
    return ok ? { text } : { error: text };
  }
}
