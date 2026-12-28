// PlayEngine JS producer: the same command ring as include/playengine.h, for
// producers written in JS (test pages, JS-side GPU translators, worker-based ports).
// Works on a SharedArrayBuffer (or a shared WebAssembly.Memory buffer) at a byte offset.
import { H, HEADER_BYTES, OP, PE_MAGIC, PE_VERSION, ST, TEX } from './pe_protocol.js';

const P_CURSOR = 48, P_PENDING = 49, P_NEXT_ID = 50, P_IN_FLIGHT = 51, P_PRESENTS = 52, P_LAST_VBLANK = 53, P_PIPES = 57;
const enc = new TextEncoder();

const INLINE_MAX = 65535 * 4 - 64;

export class RingWriter {
  // sab: SharedArrayBuffer; offset: byte offset of the ring (multiple of 4); bytes: total size.
  // init=false attaches to a ring someone else initialised.
  constructor(sab, offset = 0, bytes = sab.byteLength - offset, init = true) {
    this.sab = sab;
    this.offset = offset;
    this.h = new Int32Array(sab, offset, H.WORDS);
    if (init) {
      let cap = 1;
      while (cap * 2 <= bytes - HEADER_BYTES) cap *= 2;
      this.h.fill(0);
      this.h[H.VERSION] = PE_VERSION;
      this.h[H.CAPACITY] = cap;
      this.h[H.SCALE] = 100;
      this.h[P_NEXT_ID] = 1;
      this.h[P_IN_FLIGHT] = 2;
      Atomics.store(this.h, H.MAGIC, PE_MAGIC);
    }
    this.cap = this.h[H.CAPACITY];
    this.u32 = new Uint32Array(sab, offset + HEADER_BYTES, this.cap / 4);
    this.f32 = new Float32Array(sab, offset + HEADER_BYTES, this.cap / 4);
    this.u8 = new Uint8Array(sab, offset + HEADER_BYTES, this.cap);
    this.canBlock = typeof Atomics.wait === 'function' && !(typeof window !== 'undefined' && typeof document !== 'undefined');
  }

  static create(bytes = 8 << 20) {
    return new RingWriter(new SharedArrayBuffer(bytes), 0, bytes, true);
  }

  header(word) { return Atomics.load(this.h, word) >>> 0; }
  newId() { return this.h[P_NEXT_ID]++; }
  get ready() { return (this.header(H.STATUS) & ST.READY) !== 0; }
  get renderScale() { return this.header(H.SCALE) / 100; }

  async waitReady(timeoutMs = 15000) {
    const t0 = performance.now();
    while (!(this.header(H.STATUS) & (ST.READY | ST.FAILED))) {
      if (performance.now() - t0 > timeoutMs) throw new Error('PlayEngine: executor not ready');
      await this._waitAsync(H.STATUS, this.h[H.STATUS], 50);
    }
    if (this.header(H.STATUS) & ST.FAILED) throw new Error('PlayEngine: no usable GPU backend');
  }

  _waitAsync(word, value, ms) {
    if (Atomics.waitAsync) {
      const r = Atomics.waitAsync(this.h, word, value, ms);
      return r.async ? r.value : Promise.resolve();
    }
    return new Promise((res) => setTimeout(res, Math.min(ms, 4)));
  }

  _waitChange(word, old) {
    if (this.canBlock) Atomics.wait(this.h, word, old, 50);
    else throw new RingFull(); // page thread: caller must yield (see send())
  }

  flush() {
    if (!this.h[P_PENDING]) return;
    Atomics.store(this.h, H.WRITE, this.h[P_CURSOR]);
    this.h[P_PENDING] = 0;
    Atomics.notify(this.h, H.WRITE);
  }

  free() { return this.cap - ((this.h[P_CURSOR] - Atomics.load(this.h, H.READ)) >>> 0); }

  // Returns the word index of word 1 of a command of `words` words (header included).
  begin(op, words) {
    const bytes = words * 4;
    if (bytes > this.cap / 2 || words > 0xffff) throw new Error(`PlayEngine: command too large (${bytes} bytes)`);
    let cur = this.h[P_CURSOR] >>> 0;
    let pos = cur & (this.cap - 1);
    if (pos + bytes > this.cap) {
      const skip = this.cap - pos;
      while (this.free() < skip) { this.flush(); this._waitChange(H.READ, Atomics.load(this.h, H.READ)); }
      this.u32[pos >> 2] = OP.WRAP | ((skip >> 2) << 16);
      cur = (cur + skip) >>> 0;
      this.h[P_CURSOR] = cur;
      this.h[P_PENDING] += skip;
      pos = 0;
    }
    while (this.free() < bytes) { this.flush(); this._waitChange(H.READ, Atomics.load(this.h, H.READ)); }
    const wi = pos >> 2;
    this.u32[wi] = op | (words << 16);
    this._open = bytes;
    return wi + 1;
  }

  end() {
    this.h[P_CURSOR] = (this.h[P_CURSOR] + this._open) | 0;
    this.h[P_PENDING] += this._open;
    if (this.h[P_PENDING] >= this.cap / 8) this.flush();
  }

  cmd(op, ...args) {
    const w = this.begin(op, args.length + 1);
    for (let i = 0; i < args.length; i++) this.u32[w + i] = args[i] >>> 0;
    this.end();
  }

  _f(x) { _f32[0] = x; return _u32[0]; }

  createBuffer(id, size, usage) { this.cmd(OP.CREATE_BUFFER, id, size, usage); }
  // A command holds at most 65535 words: inline data goes in pieces (whole rows for textures).
  writeBufferInline(id, offset, data) {
    const all = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    let at = 0;
    do {
      const bytes = all.subarray(at, at + INLINE_MAX);
      const w = this.begin(OP.WRITE_BUFFER_INLINE, 4 + ((bytes.length + 3) >> 2));
      this.u32[w] = id; this.u32[w + 1] = offset + at; this.u32[w + 2] = bytes.length;
      this.u8.set(bytes, (w + 3) * 4);
      this.end();
      at += bytes.length;
    } while (at < all.length);
  }
  writeBuffer(id, offset, ptr, size) { this.cmd(OP.WRITE_BUFFER, id, offset, ptr >>> 0, Math.floor(ptr / 2 ** 32), size); }
  // layers: depth of a TEX.VOLUME texture, or array layers (TEX.CUBE: 6).
  createTexture(id, w, h, fmt, flags = 0, mips = 1, layers = 1) {
    if (layers > 1 || (flags & (TEX.CUBE | TEX.VOLUME))) this.cmd(OP.CREATE_TEXTURE, id, w, h, fmt, flags, mips, layers);
    else this.cmd(OP.CREATE_TEXTURE, id, w, h, fmt, flags, mips);
  }
  // Block-compressed formats (FMT.BC*): pass blocks = true; data then holds ceil(h / 4) block rows, sent in bands of
  // whole blocks.
  writeTextureInline(id, x, y, w, h, data, bytesPerRow, mip = 0, blocks = false) {
    const k = blocks ? 4 : 1; // texel rows per data row
    const band = k * Math.max(1, Math.floor(INLINE_MAX / bytesPerRow));
    for (let row = 0; row < h; row += band) {
      const rows = Math.min(band, h - row);
      const bytes = new Uint8Array(data.buffer, data.byteOffset + (row / k) * bytesPerRow, bytesPerRow * Math.ceil(rows / k));
      const wi = this.begin(OP.WRITE_TEXTURE_INLINE, 8 + ((bytes.length + 3) >> 2));
      const a = [id, x, y + row, w, rows, bytesPerRow, mip];
      for (let i = 0; i < 7; i++) this.u32[wi + i] = a[i];
      this.u8.set(bytes, (wi + 7) * 4);
      this.end();
    }
  }
  // z, depth: first layer or slice and how many (slices are h rows apart in guest memory).
  writeTexture(id, x, y, w, h, ptr, bytesPerRow, mip = 0, z = 0, depth = 1) {
    if (z || depth > 1) this.cmd(OP.WRITE_TEXTURE, id, x, y, w, h, ptr >>> 0, Math.floor(ptr / 2 ** 32), bytesPerRow, mip, z, depth);
    else this.cmd(OP.WRITE_TEXTURE, id, x, y, w, h, ptr >>> 0, Math.floor(ptr / 2 ** 32), bytesPerRow, mip);
  }
  createSampler(id, flags, minLod, maxLod) {
    if (minLod === undefined) this.cmd(OP.CREATE_SAMPLER, id, flags);
    else this.cmd(OP.CREATE_SAMPLER, id, flags, this._f(minLod), this._f(maxLod));
  }
  // One stage as SPIR-V (FEAT.SPIRV): stage 1 vertex, 2 fragment; entry point "main". Pair two stages in a
  // pipeline with the text 'main;main;module=<fragment shader id>'.
  createShaderSpirv(id, stage, words) {
    const w = this.begin(OP.CREATE_SHADER_SPIRV, 4 + words.length);
    this.u32[w] = id; this.u32[w + 1] = stage; this.u32[w + 2] = words.length;
    this.u32.set(words, w + 3);
    this.end();
  }
  createShader(id, { wgsl = '', vs = '', fs = '' }) {
    const a = enc.encode(wgsl), b = enc.encode(vs), c = enc.encode(fs);
    const n = a.length + b.length + c.length;
    const w = this.begin(OP.CREATE_SHADER, 5 + ((n + 3) >> 2));
    this.u32[w] = id; this.u32[w + 1] = a.length; this.u32[w + 2] = b.length; this.u32[w + 3] = c.length;
    const base = (w + 4) * 4;
    this.u8.set(a, base); this.u8.set(b, base + a.length); this.u8.set(c, base + a.length + b.length);
    this.end();
  }
  // bufs: [{stride, instance}], attrs: [{location, format, buffer, offset}]
  // text: 'vs;fs' entry points (empty = vs_main / fs_main)
  createPipeline(id, shader, p0, p1 = 0, p2 = 0, bufs = [], attrs = [], text = '') {
    const args = [id, shader, p0, p1, p2, bufs.length];
    for (const b of bufs) args.push((b.stride | (b.instance ? 0x80000000 : 0)) >>> 0);
    args.push(attrs.length);
    for (const a of attrs) args.push(a.location | (a.format << 8) | ((a.buffer || 0) << 16), a.offset || 0);
    this._cmdText(OP.CREATE_PIPELINE, args, text);
    return ++this.h[P_PIPES];
  }
  // text: 'entry;NAME=value;...' = that entry point and override constants, every group-0 binding in the layout,
  // dynamic uniform offsets (empty = cs_main, automatic layout)
  // Both return the create's number for pipelineDone.
  createCompute(id, shader, text = '') { this._cmdText(OP.CREATE_COMPUTE, [id, shader], text); return ++this.h[P_PIPES]; }
  _cmdText(op, args, text) {
    if (!text) return this.cmd(op, ...args);
    const t = enc.encode(text);
    const w = this.begin(op, 1 + args.length + 1 + ((t.length + 3) >> 2));
    this.u32.set(args.map((v) => v >>> 0), w);
    this.u32[w + args.length] = t.length;
    const base = (w + args.length + 1) * 4;
    this.u8.fill(0, base, base + ((t.length + 3) & ~3));
    this.u8.set(t, base);
    this.end();
  }
  destroy(id) { this.cmd(OP.DESTROY, id); }

  beginPass(color, depth = 0, flags = 0, clear = [0, 0, 0, 1], clearDepth = 1, clearStencil = 0) {
    this.cmd(OP.BEGIN_PASS, color, depth, flags, this._f(clear[0]), this._f(clear[1]), this._f(clear[2]),
      this._f(clear[3]), this._f(clearDepth), clearStencil);
  }
  endPass() { this.cmd(OP.END_PASS); }
  setPipeline(id) { this.cmd(OP.SET_PIPELINE, id); }
  setVertex(slot, buffer, offset = 0) { this.cmd(OP.SET_VERTEX, slot, buffer, offset); }
  setIndex(buffer, offset = 0, u32 = false) { this.cmd(OP.SET_INDEX, buffer, offset, u32 ? 1 : 0); }
  setUniform(buffer, offset, size) { this.cmd(OP.SET_UNIFORM, buffer, offset, size); }
  setTexture(slot, texture, sampler) { this.cmd(OP.SET_TEXTURE, slot, texture, sampler); }
  setViewport(x, y, w, h, mn = 0, mx = 1) {
    this.cmd(OP.SET_VIEWPORT, this._f(x), this._f(y), this._f(w), this._f(h), this._f(mn), this._f(mx));
  }
  setScissor(x, y, w, h) { this.cmd(OP.SET_SCISSOR, x, y, w, h); }
  setBlendConst(r, g, b, a) { this.cmd(OP.SET_BLEND_CONST, this._f(r), this._f(g), this._f(b), this._f(a)); }
  setStencilRef(ref) { this.cmd(OP.SET_STENCIL_REF, ref); }
  draw(count, instances = 1, first = 0, firstInstance = 0) { this.cmd(OP.DRAW, count, instances, first, firstInstance); }
  drawIndexed(count, instances = 1, first = 0, baseVertex = 0, firstInstance = 0) {
    this.cmd(OP.DRAW_INDEXED, count, instances, first, baseVertex, firstInstance);
  }
  // binds: [{binding, kind, id, offset, size}]
  dispatch(pipeline, x, y = 1, z = 1, binds = []) {
    const a = [pipeline, x, y, z, binds.length];
    for (const b of binds) a.push(b.binding, b.kind, b.id, b.offset || 0, b.size || 0);
    this.cmd(OP.DISPATCH, ...a);
  }
  // Explicit render binds until the pass ends ([] = back to setUniform / setTexture); uniform offsets are dynamic.
  setBinds(binds) {
    const a = [binds.length];
    for (const b of binds) a.push(b.binding, b.kind, b.id, b.offset || 0, b.size || 0);
    this.cmd(OP.SET_BINDS, ...a);
  }
  copyTexture(src, sx, sy, dst, dx, dy, w, h) { this.cmd(OP.COPY_TEXTURE, src, sx, sy, dst, dx, dy, w, h); }
  copyBuffer(src, so, dst, dof, size) { this.cmd(OP.COPY_BUFFER, src, so, dst, dof, size); }
  readbackTexture(tex, x, y, w, h, ptr, bytesPerRow, fence) {
    this.cmd(OP.READBACK_TEXTURE, tex, x, y, w, h, ptr >>> 0, Math.floor(ptr / 2 ** 32), bytesPerRow, fence);
    this.flush();
  }
  readbackBuffer(buf, offset, size, ptr, fence) {
    this.cmd(OP.READBACK_BUFFER, buf, offset, size, ptr >>> 0, Math.floor(ptr / 2 ** 32), fence);
    this.flush();
  }
  fence(value) { this.cmd(OP.FENCE, value); this.flush(); }
  fenceDone(value) { return ((Atomics.load(this.h, H.FENCE) - value) | 0) >= 0; }
  // The create numbered seq (createPipeline / createCompute) has compiled or failed.
  pipelineDone(seq) { return ((Atomics.load(this.h, H.PIPES) - seq) | 0) >= 0; }
  async waitFence(value, timeoutMs = 10000) {
    this.flush();
    const t0 = performance.now();
    while (!this.fenceDone(value)) {
      if (performance.now() - t0 > timeoutMs) throw new Error(`PlayEngine: fence ${value} timeout`);
      await this._waitAsync(H.FENCE, this.h[H.FENCE], 20);
    }
  }
  present(tex, sx, sy, sw, sh, flags = 1, aspectX1000 = 0) {
    this.cmd(OP.PRESENT, tex, sx, sy, sw, sh, flags, aspectX1000);
    this.h[P_PRESENTS]++;
    this.flush();
  }
  marker(text) {
    const b = enc.encode(text);
    const w = this.begin(OP.MARKER, 2 + ((b.length + 3) >> 2));
    this.u32[w] = b.length; this.u8.set(b, (w + 1) * 4);
    this.end();
  }

  // Async frame pacing for producers on a thread that cannot block (page, JS workers that prefer async).
  async frameEnd() {
    this.flush();
    while (((this.h[P_PRESENTS] - Atomics.load(this.h, H.PRESENTED)) | 0) > this.h[P_IN_FLIGHT]) {
      if (this.header(H.STATUS) & ST.FAILED) return;
      await this._waitAsync(H.PRESENTED, this.h[H.PRESENTED], 50);
    }
    let vb = Atomics.load(this.h, H.VBLANK);
    if (vb === this.h[P_LAST_VBLANK]) {
      await this._waitAsync(H.VBLANK, vb, 50);
      vb = Atomics.load(this.h, H.VBLANK);
    }
    this.h[P_LAST_VBLANK] = vb;
  }
}

export class RingFull extends Error {
  constructor() { super('PlayEngine ring full on a thread that cannot block'); }
}

const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);
