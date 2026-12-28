// PlayEngine WebGL2 backend: the tier for devices and browsers without WebGPU
// (older iPhones/iPads, old Android GPUs, Firefox without WebGPU, locked-down PCs).
//
// It speaks the same protocol as the WebGPU backend. Differences are hidden here:
// - Coordinate systems: WebGPU clip z is 0..1 and framebuffer row 0 is the top.
//   The vertex shader is wrapped so z is remapped to -1..1 and y is flipped while
//   drawing into offscreen targets; with the flip, texture row 0 is the top in both
//   backends, so sampling, viewports, scissors, gl_FragCoord and readbacks agree.
//   The flip reverses winding, so the front face is reversed as well.
// - Uniforms: one uniform block named PE_Uniforms on binding point 0 (bindBufferRange).
// - Textures: sampler2D pe_tex0..pe_tex3 on texture units 0..3 (+ sampler objects).
// - Async shader compile with KHR_parallel_shader_compile when present.
// - Texture readbacks: in a worker, a direct readPixels (it blocks the worker only, and the producer
//   is already waiting for the pixels, so a fence polled at the browser's pace would only add
//   latency). On the main thread: PIXEL_PACK_BUFFER + fenceSync,
//   polled, never a blocking readPixels.
// - Redundant state is filtered by a small cache (WebGL calls are expensive).
// No compute: FEAT.COMPUTE is not set; producers that need it keep a CPU path.
import { BUF, TEX, FMT, SMP, P0, VFMT, PASS } from './pe_protocol.js';
import { PRESENT_VS, PRESENT_FS, effectiveFilter, fitRect } from './pe_shaders.js';
import { hashString, hashWords } from './pe_cache.js';
import { BC, isBC, bcRows, decodeBC } from './pe_bc.js';

// Compressed internal formats by extension: S3TC (BC1-3), RGTC (BC4-5), BPTC (BC7).
const BC_GL = {
  [FMT.BC1]: ['WEBGL_compressed_texture_s3tc', 0x83F1], [FMT.BC2]: ['WEBGL_compressed_texture_s3tc', 0x83F2],
  [FMT.BC3]: ['WEBGL_compressed_texture_s3tc', 0x83F3], [FMT.BC4]: ['EXT_texture_compression_rgtc', 0x8DBB],
  [FMT.BC5]: ['EXT_texture_compression_rgtc', 0x8DBD], [FMT.BC7]: ['EXT_texture_compression_bptc', 0x8E8C],
};

const align = (n, a) => Math.ceil(n / a) * a;

export class WebGL2Backend {
  constructor(exec) {
    this.exec = exec;
    this.name = 'webgl2';
    this.res = new Map();
    this.programs = new Map();  // source hash -> program entry
    this.stats = { draws: 0, skipped: 0, binds: 0, pipelines: 0, uploads: 0, uploadBytes: 0 };
    this.pending = []; // {sync, done}
    this.syncRead = typeof WorkerGlobalScope !== 'undefined'; // blocking reads stall only the worker
  }

  static available() {
    try {
      const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
      return !!c.getContext('webgl2');
    } catch { return false; }
  }

  async init(canvas, { powerPreference = 'high-performance' } = {}) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference, desynchronized: true });
    if (!gl) throw new Error('no WebGL2 context');
    this.gl = gl;
    this.canvas = canvas;
    canvas.addEventListener?.('webglcontextlost', (e) => { e.preventDefault(); this.exec.deviceLost('webgl context lost'); });
    this.parallel = gl.getExtension('KHR_parallel_shader_compile');
    this.floatColor = gl.getExtension('EXT_color_buffer_float');
    this.floatLinear = gl.getExtension('OES_texture_float_linear');
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const vendor = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.uboAlign = gl.getParameter(gl.UNIFORM_BUFFER_OFFSET_ALIGNMENT);
    this.gpuInfo = { vendor, description: renderer, maxTex: this.maxTex, fallback: /swiftshader|llvmpipe|software/i.test(renderer) };
    this.features = (this.floatLinear ? 4 : 0) |
      (gl.getExtension('WEBGL_compressed_texture_s3tc') ? 8 : 0) |
      (gl.getExtension('WEBGL_compressed_texture_etc') ? 16 : 0) |
      (gl.getExtension('WEBGL_compressed_texture_astc') ? 32 : 0);

    this.dummyTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.dummyTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.fbos = new Map();
    this.cache = { fbo: undefined, program: undefined, vao: undefined, tex: [], smp: [], ubo: '', viewport: '', scissor: '',
      caps: {}, frontFace: 0, cull: -1, depthMask: -1, depthFunc: -1, colorMask: -1, blend: '', blendColor: '', stencil: '' };
    this._initPresent();
    this.resetPassState();
    return { features: this.features, maxTex: this.maxTex, gpuInfo: this.gpuInfo };
  }

  _initPresent() {
    const gl = this.gl;
    this.presentProgram = this._link(PRESENT_VS, PRESENT_FS, false);
    this.presentVao = gl.createVertexArray();
    const p = this.presentProgram;
    this.presentU = { src: gl.getUniformLocation(p, 'u_src'), size: gl.getUniformLocation(p, 'u_size'),
      parm: gl.getUniformLocation(p, 'u_parm'), tex: gl.getUniformLocation(p, 'u_tex') };
    this.presentSampler = gl.createSampler();
    gl.samplerParameteri(this.presentSampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.samplerParameteri(this.presentSampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.samplerParameteri(this.presentSampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(this.presentSampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  destroy() {
    this.destroyed = true;
    const lose = this.gl && this.gl.getExtension('WEBGL_lose_context');
    lose?.loseContext();
  }

  submit() { this.gl.flush(); }

  // ---- format tables ----
  _texFormat(fmt) {
    const gl = this.gl;
    switch (fmt) {
      case FMT.RGBA8: case FMT.BGRA8: return [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, 4];
      case FMT.R8: return [gl.R8, gl.RED, gl.UNSIGNED_BYTE, 1];
      case FMT.RG8: return [gl.RG8, gl.RG, gl.UNSIGNED_BYTE, 2];
      case FMT.RGBA16F: return [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, 8];
      case FMT.R32F: return [gl.R32F, gl.RED, gl.FLOAT, 4];
      case FMT.RG32F: return [gl.RG32F, gl.RG, gl.FLOAT, 8];
      case FMT.R32U: return [gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, 4];
      case FMT.R16U: return [gl.R16UI, gl.RED_INTEGER, gl.UNSIGNED_SHORT, 2];
      case FMT.RGBA32U: return [gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 16];
      case FMT.RGB10A2: return [gl.RGB10_A2, gl.RGBA, gl.UNSIGNED_INT_2_10_10_10_REV, 4];
      case FMT.DEPTH24: return [gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, 4];
      case FMT.DEPTH24_STENCIL8: return [gl.DEPTH24_STENCIL8, gl.DEPTH_STENCIL, gl.UNSIGNED_INT_24_8, 4];
      case FMT.DEPTH32F: return [gl.DEPTH_COMPONENT32F, gl.DEPTH_COMPONENT, gl.FLOAT, 4];
      default: return null;
    }
  }

  _vertexFormat(f) {
    const gl = this.gl;
    // [size, type, normalized, integer]
    switch (f) {
      case VFMT.F32: return [1, gl.FLOAT, false, false];
      case VFMT.F32X2: return [2, gl.FLOAT, false, false];
      case VFMT.F32X3: return [3, gl.FLOAT, false, false];
      case VFMT.F32X4: return [4, gl.FLOAT, false, false];
      case VFMT.UNORM8X4: return [4, gl.UNSIGNED_BYTE, true, false];
      case VFMT.UINT8X4: return [4, gl.UNSIGNED_BYTE, false, true];
      case VFMT.SINT16X2: return [2, gl.SHORT, false, true];
      case VFMT.SINT16X4: return [4, gl.SHORT, false, true];
      case VFMT.UNORM16X2: return [2, gl.UNSIGNED_SHORT, true, false];
      case VFMT.UNORM16X4: return [4, gl.UNSIGNED_SHORT, true, false];
      case VFMT.UINT32: return [1, gl.UNSIGNED_INT, false, true];
      case VFMT.UINT32X2: return [2, gl.UNSIGNED_INT, false, true];
      case VFMT.UINT32X4: return [4, gl.UNSIGNED_INT, false, true];
      case VFMT.F16X2: return [2, gl.HALF_FLOAT, false, false];
      case VFMT.F16X4: return [4, gl.HALF_FLOAT, false, false];
      case VFMT.SNORM16X2: return [2, gl.SHORT, true, false];
      case VFMT.SNORM16X4: return [4, gl.SHORT, true, false];
      case VFMT.SINT32: return [1, gl.INT, false, true];
      case VFMT.SNORM16: return [1, gl.SHORT, true, false];
      case VFMT.SINT16: return [1, gl.SHORT, false, true];
      case VFMT.UNORM8: return [1, gl.UNSIGNED_BYTE, true, false];
      case VFMT.UNORM8X2: return [2, gl.UNSIGNED_BYTE, true, false];
      case VFMT.UNORM8X4_BGRA:
        this.exec.warnOnce('bgravtx', 'unorm8x4-bgra vertex attribute on WebGL2: read as RGBA (red and blue swapped)');
        return [4, gl.UNSIGNED_BYTE, true, false];
      default: return [4, gl.FLOAT, false, false];
    }
  }

  _blend(f) {
    const gl = this.gl;
    return [gl.ZERO, gl.ONE, gl.SRC_COLOR, gl.ONE_MINUS_SRC_COLOR, gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.DST_COLOR,
      gl.ONE_MINUS_DST_COLOR, gl.DST_ALPHA, gl.ONE_MINUS_DST_ALPHA, gl.SRC_ALPHA_SATURATE, gl.CONSTANT_COLOR,
      gl.ONE_MINUS_CONSTANT_COLOR][f] ?? gl.ONE;
  }
  _bop(o) { const gl = this.gl; return [gl.FUNC_ADD, gl.FUNC_SUBTRACT, gl.FUNC_REVERSE_SUBTRACT, gl.MIN, gl.MAX][o] ?? gl.FUNC_ADD; }
  _cmp(c) { const gl = this.gl; return [gl.NEVER, gl.LESS, gl.EQUAL, gl.LEQUAL, gl.GREATER, gl.NOTEQUAL, gl.GEQUAL, gl.ALWAYS][c]; }
  _sop(o) { const gl = this.gl; return [gl.KEEP, gl.ZERO, gl.REPLACE, gl.INVERT, gl.INCR, gl.DECR, gl.INCR_WRAP, gl.DECR_WRAP][o]; }

  // ---- resources ----
  _put(id, o) {
    const old = this.res.get(id);
    if (old) this._free(old);
    // GPU memory for the stats (textures without their mip chain; storage buffers keep a CPU copy as well).
    o.bytes = o.kind === 'buffer' ? o.size : o.kind === 'texture' ? o.w * o.h * ((o.f && o.f[3]) || 4) : 0;
    this.vramBytes = (this.vramBytes || 0) + o.bytes;
    this.res.set(id, o);
  }
  _free(o) {
    if (o.bytes) { this.vramBytes -= o.bytes; o.bytes = 0; }
    const gl = this.gl;
    if (o.kind === 'buffer') gl.deleteBuffer(o.gl);
    else if (o.kind === 'texture') {
      gl.deleteTexture(o.gl);
      for (const [k, f] of this.fbos) if (f.color === o || f.depth === o) { gl.deleteFramebuffer(f.fbo); this.fbos.delete(k); }
    } else if (o.kind === 'sampler') gl.deleteSampler(o.gl);
    else if (o.kind === 'pipeline' && o.vao) gl.deleteVertexArray(o.vao);
  }
  get(id, kind) { const o = this.res.get(id); return o && (!kind || o.kind === kind) ? o : null; }

  createBuffer(id, size, usage) {
    const gl = this.gl;
    // Uniform-only buffers live in CPU memory: ANGLE on D3D11 maps a UBO to a constant buffer and copies all
    // of it on a partial update, so 256-byte writes into a 4 MiB uniform ring cost tens of ms per frame
    // (PSP: 45 ms). Each draw uploads only its own block into a small buffer instead (_applyBindings).
    if ((usage & BUF.UNIFORM) && !(usage & ~(BUF.UNIFORM | BUF.READBACK))) {
      this._put(id, { kind: 'buffer', gl: null, size, usage, target: gl.UNIFORM_BUFFER, cpu: new Uint8Array(size), gen: 0 });
      return;
    }
    const buf = gl.createBuffer();
    // WebGL forbids a buffer bound both as index and as any other kind: pick the target once.
    const target = usage & BUF.INDEX ? gl.ELEMENT_ARRAY_BUFFER : usage & BUF.UNIFORM ? gl.UNIFORM_BUFFER : gl.ARRAY_BUFFER;
    if (target === gl.ELEMENT_ARRAY_BUFFER) { gl.bindVertexArray(null); this.cache.vao = null; }
    gl.bindBuffer(target, buf);
    gl.bufferData(target, align(Math.max(4, size), 4), gl.DYNAMIC_DRAW);
    this._put(id, { kind: 'buffer', gl: buf, size, usage, target, shadow: usage & BUF.STORAGE ? new Uint8Array(size) : null });
  }

  writeBuffer(id, offset, bytes) {
    const gl = this.gl, b = this.get(id, 'buffer');
    if (!b) return this.exec.error(`writeBuffer: no buffer ${id}`);
    if (offset + bytes.length > b.size) return this.exec.error(`writeBuffer: past buffer ${id}`);
    if (b.cpu) { b.cpu.set(bytes, offset); b.gen++; this.stats.uploads++; this.stats.uploadBytes += bytes.length; return; }
    if (b.target === gl.ELEMENT_ARRAY_BUFFER) { gl.bindVertexArray(null); this.cache.vao = null; }
    gl.bindBuffer(b.target, b.gl);
    this._upload(() => gl.bufferSubData(b.target, offset, bytes), () => gl.bufferSubData(b.target, offset, bytes.slice()));
    this.stats.uploads++; this.stats.uploadBytes += bytes.length;
  }

  createTexture(id, w, h, fmt, flags, mips, layers = 1) {
    const gl = this.gl;
    // Layered and 3D textures are WebGPU only here (their only users, the Xbox ports, need WebGPU anyway).
    if ((flags & (TEX.CUBE | TEX.VOLUME)) || layers > 1) this.exec.warnOnce('layers', 'cube / 3D / layered texture on WebGL2: layer 0 only');
    let bc = 0, bcNative = false, f;
    if (isBC(fmt)) {
      // Sampled as they are where the extension exists (desktop), else decoded on upload into an uncompressed texture.
      bc = fmt;
      const [ext, internal] = BC_GL[fmt];
      if (this.exec.opts.compressedTextures !== false && gl.getExtension(ext)) { bcNative = true; f = [internal, 0, 0, BC[fmt].block / 16]; }
      else {
        if (BC[fmt].noDecoder) this.exec.warnOnce('bc7', 'BC7 texture on a GPU without BPTC: left blank (no decoder)');
        fmt = BC[fmt].out;
      }
    }
    f ||= this._texFormat(fmt);
    if (!f) return this.exec.error(`createTexture: bad format ${fmt}`);
    w = Math.min(Math.max(1, w), this.maxTex); h = Math.min(Math.max(1, h), this.maxTex);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, Math.max(1, mips), f[0], w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.cache.tex[0] = undefined;
    const depth = fmt === FMT.DEPTH24 || fmt === FMT.DEPTH24_STENCIL8 || fmt === FMT.DEPTH32F;
    this._put(id, { kind: 'texture', gl: tex, w, h, fmt, f, depth, stencil: fmt === FMT.DEPTH24_STENCIL8, bgra: fmt === FMT.BGRA8,
      integer: !bcNative && (f[1] === gl.RED_INTEGER || f[1] === gl.RGBA_INTEGER), bc, bcNative });
  }

  writeTexture(id, x, y, w, h, bytes, bytesPerRow, mip, z = 0) {
    if (z) return;
    const gl = this.gl, t = this.get(id, 'texture');
    if (!t) return this.exec.error(`writeTexture: no texture ${id}`);
    if (t.bc) return this._writeBC(t, x, y, w, h, bytes, bytesPerRow, mip);
    const bpp = t.f[3];
    if (bytesPerRow % bpp) return this.exec.error('writeTexture: bytesPerRow not a multiple of the pixel size');
    let src = bytes;
    if (t.bgra) { // no BGRA in WebGL2: swap on the CPU (prefer RGBA8 for streamed textures)
      src = new Uint8Array(bytes.length); src.set(bytes);
      for (let i = 0; i < src.length; i += 4) { const r = src[i]; src[i] = src[i + 2]; src[i + 2] = r; }
    }
    gl.bindTexture(gl.TEXTURE_2D, t.gl); this.cache.tex[0] = undefined;
    gl.activeTexture(gl.TEXTURE0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, bytesPerRow / bpp);
    const view = t.f[2] === gl.FLOAT ? new Float32Array(src.buffer, src.byteOffset, (bytesPerRow * h) >> 2)
      : t.f[2] === gl.UNSIGNED_INT || t.f[2] === gl.UNSIGNED_INT_2_10_10_10_REV ? new Uint32Array(src.buffer, src.byteOffset, (bytesPerRow * h) >> 2)
        : t.f[2] === gl.UNSIGNED_SHORT || t.f[2] === gl.HALF_FLOAT ? new Uint16Array(src.buffer, src.byteOffset, (bytesPerRow * h) >> 1)
          : src.subarray(0, bytesPerRow * h);
    this._upload(() => gl.texSubImage2D(gl.TEXTURE_2D, mip, x, y, w, h, t.f[1], t.f[2], view),
      () => gl.texSubImage2D(gl.TEXTURE_2D, mip, x, y, w, h, t.f[1], t.f[2], view.slice()));
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    this.stats.uploads++; this.stats.uploadBytes += bytesPerRow * h;
  }

  _writeBC(t, x, y, w, h, bytes, bytesPerRow, mip) {
    const gl = this.gl, info = BC[t.bc];
    if (!t.bcNative) {
      if (info.noDecoder) return;
      const px = decodeBC(t.bc, bytes, w, h, bytesPerRow), ch = info.channels;
      // The decoded texture is a plain one: upload through the normal path.
      const plain = { ...t, bc: 0 };
      this.res.set(-1, plain);
      try { this.writeTexture(-1, x, y, w, h, px, w * ch, mip); } finally { this.res.delete(-1); }
      return;
    }
    // Compressed uploads take tightly packed block rows.
    const rowBytes = Math.ceil(w / 4) * info.block, rows = bcRows(h);
    let src = bytes.subarray(0, bytesPerRow * rows);
    if (bytesPerRow !== rowBytes || src.buffer instanceof SharedArrayBuffer) {
      const packed = new Uint8Array(rowBytes * rows);
      for (let r = 0; r < rows; r++) packed.set(bytes.subarray(r * bytesPerRow, r * bytesPerRow + rowBytes), r * rowBytes);
      src = packed;
    }
    gl.bindTexture(gl.TEXTURE_2D, t.gl); this.cache.tex[0] = undefined;
    gl.activeTexture(gl.TEXTURE0);
    gl.compressedTexSubImage2D(gl.TEXTURE_2D, mip, x, y, w, h, t.f[0], src);
    this.stats.uploads++; this.stats.uploadBytes += src.length;
  }

  // Some browsers refuse views on a SharedArrayBuffer in upload calls. Learn it once, then
  // copy directly instead of throwing an exception on every upload (costly on phones).
  _upload(direct, copy) {
    if (!this.sabCopy) {
      try { direct(); return; } catch { this.sabCopy = true; }
    }
    copy();
  }

  createSampler(id, flags, minLod, maxLod) {
    const gl = this.gl, s = gl.createSampler();
    const cmp = (flags >> SMP.COMPARE_SHIFT) & 15;
    if (cmp) {
      gl.samplerParameteri(s, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      gl.samplerParameteri(s, gl.TEXTURE_COMPARE_FUNC, this._cmp(cmp - 1));
    }
    if (minLod !== undefined) { gl.samplerParameterf(s, gl.TEXTURE_MIN_LOD, minLod); gl.samplerParameterf(s, gl.TEXTURE_MAX_LOD, maxLod); }
    const mag = flags & SMP.MAG_LINEAR ? gl.LINEAR : gl.NEAREST;
    const minL = flags & SMP.MIN_LINEAR, mipL = flags & SMP.MIP_LINEAR;
    const min = minL ? (mipL ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR) : (mipL ? gl.NEAREST_MIPMAP_LINEAR : gl.NEAREST);
    const wrap = (a) => [gl.CLAMP_TO_EDGE, gl.REPEAT, gl.MIRRORED_REPEAT][a] ?? gl.CLAMP_TO_EDGE;
    gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, mag);
    gl.samplerParameteri(s, gl.TEXTURE_MIN_FILTER, min);
    gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, wrap((flags >> SMP.U_SHIFT) & 3));
    gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, wrap((flags >> SMP.V_SHIFT) & 3));
    // Mip filters on a texture without mips make it incomplete (black): clamp the LOD instead.
    this._put(id, { kind: 'sampler', gl: s, mips: !!mipL, flags });
  }

  // Wraps the user's vertex shader: y flip + z remap (see the file header).
  static wrapVertex(vs) {
    let src = vs.replace(/\bvoid\s+main\s*\(\s*(void)?\s*\)/, 'void pe_user_main()');
    src += '\nvoid main() { pe_user_main(); gl_Position.y = -gl_Position.y; gl_Position.z = gl_Position.z * 2.0 - gl_Position.w; }\n';
    return WebGL2Backend.addPrecision(src);
  }
  static addPrecision(src) {
    return src.replace(/^\s*(#version 300 es)[^\n]*\n/, '$1\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\nprecision highp usampler2D;\nprecision highp isampler2D;\n');
  }

  _compile(type, src) {
    const gl = this.gl, s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  }
  // wrap=false for PlayEngine's own shaders (they draw to the canvas with GL conventions).
  _link(vs, fs, wrap = true) {
    const gl = this.gl;
    const v = this._compile(gl.VERTEX_SHADER, wrap ? WebGL2Backend.wrapVertex(vs) : vs);
    const f = this._compile(gl.FRAGMENT_SHADER, wrap ? WebGL2Backend.addPrecision(fs) : fs);
    const p = gl.createProgram();
    gl.attachShader(p, v); gl.attachShader(p, f);
    gl.linkProgram(p);
    p._shaders = [v, f];
    if (!wrap) this._checkLink(p, 'present');
    return p;
  }
  _checkLink(p, what) {
    const gl = this.gl;
    if (gl.getProgramParameter(p, gl.LINK_STATUS)) return true;
    const [v, f] = p._shaders;
    const log = gl.getShaderInfoLog(v) || gl.getShaderInfoLog(f) || gl.getProgramInfoLog(p);
    this.exec.error(`GLSL ${what}: ${log}`);
    return false;
  }
  _setupProgram(entry) {
    const gl = this.gl, p = entry.program;
    entry.ok = this._checkLink(p, `shader ${entry.hash}`);
    if (!entry.ok) return;
    const bi = gl.getUniformBlockIndex(p, 'PE_Uniforms');
    entry.hasUniforms = bi !== gl.INVALID_INDEX;
    if (entry.hasUniforms) gl.uniformBlockBinding(p, bi, 0);
    gl.useProgram(p); this.cache.program = p;
    entry.texSlots = [];
    for (let i = 0; i < 8; i++) {
      const loc = gl.getUniformLocation(p, `pe_tex${i}`);
      if (loc) { gl.uniform1i(loc, i); entry.texSlots.push(i); }
    }
    entry.ready = true;
  }

  createShader(id, src) {
    if (!src.vs || !src.fs) {
      this._put(id, { kind: 'shader', missing: true, src });
      return this.exec.error(`shader ${id}: no GLSL source (WebGPU-only shader on WebGL2)`);
    }
    const hash = hashString(src.vs + '\0' + src.fs);
    let entry = this.programs.get(hash);
    if (!entry) {
      entry = { hash, program: this._link(src.vs, src.fs), ready: false, ok: false };
      this.programs.set(hash, entry);
      if (!this.parallel) this._setupProgram(entry);
    }
    this._put(id, { kind: 'shader', entry, src, hash });
  }

  _programReady(entry) {
    if (entry.ready || entry.failed) return true;
    const gl = this.gl;
    if (this.parallel && !gl.getProgramParameter(entry.program, this.parallel.COMPLETION_STATUS_KHR)) return false;
    this._setupProgram(entry);
    if (!entry.ok) entry.failed = true;
    return true;
  }
  _whenReady(entry) {
    return new Promise((res) => {
      const tick = () => (this._programReady(entry) ? res() : setTimeout(tick, 1));
      tick();
    });
  }

  createPipeline(id, shaderId, words, fromCache = false) {
    const sh = this.get(shaderId, 'shader');
    if (!sh || sh.missing) return this.exec.error(`pipeline ${id}: no shader ${shaderId}`);
    const [p0, p1, p2] = words;
    let k = 3;
    const nbuf = words[k++];
    const bufs = [];
    for (let i = 0; i < nbuf; i++) { const w = words[k++] >>> 0; bufs.push({ stride: w & 0x7fffffff, instance: !!(w & 0x80000000) }); }
    const nattr = words[k++];
    const attrs = [];
    for (let i = 0; i < nattr; i++) {
      const a = words[k++], off = words[k++];
      attrs.push({ loc: a & 0xff, fmt: this._vertexFormat((a >> 8) & 0xff), buf: (a >> 16) & 0xff, offset: off });
    }
    const gl = this.gl;
    const pipe = {
      kind: 'pipeline', sh, p0, p1, p2, bufs, attrs, vao: gl.createVertexArray(), vaoKey: '',
      topo: [gl.TRIANGLES, gl.TRIANGLE_STRIP, gl.LINES, gl.LINE_STRIP, gl.POINTS][(p0 >> P0.TOPO_SHIFT) & 7],
      colorFmt: (p0 >> P0.COLOR_FMT_SHIFT) & 15, depthFmt: (p0 >> P0.DEPTH_FMT_SHIFT) & 15,
    };
    if (id) this._put(id, pipe);
    this.stats.pipelines++;
    if (!fromCache) this.exec.cache.remember(`${sh.hash}:${hashWords(words)}`, sh.src, words, 'render');
    return this._programReady(sh.entry) ? undefined : this._whenReady(sh.entry);
  }

  createCompute(id) { this.exec.error(`compute pipeline ${id}: WebGL2 has no compute (check FEAT_COMPUTE)`); }
  destroy_(id) { const o = this.res.get(id); if (o) { this._free(o); this.res.delete(id); } }

  // ---- state cache helpers ----
  _cap(cap, on) {
    if (this.cache.caps[cap] === on) return;
    this.cache.caps[cap] = on;
    on ? this.gl.enable(cap) : this.gl.disable(cap);
  }
  _bindFbo(fbo) { if (this.cache.fbo !== fbo) { this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, fbo); this.cache.fbo = fbo; } }

  _fbo(color, depth) {
    const key = `${color ? color.gl.__id ||= ++this._texIds : 0}:${depth ? depth.gl.__id ||= ++this._texIds : 0}`;
    let f = this.fbos.get(key);
    if (f) return f.fbo;
    const gl = this.gl, fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    if (color) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color.gl, 0);
    else gl.drawBuffers([gl.NONE]);
    if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, depth.stencil ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT,
      gl.TEXTURE_2D, depth.gl, 0);
    const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (st !== gl.FRAMEBUFFER_COMPLETE) this.exec.error(`framebuffer incomplete 0x${st.toString(16)}`);
    this.cache.fbo = fbo;
    this.fbos.set(key, { fbo, color, depth });
    return fbo;
  }

  resetPassState() {
    this.cur = { pipeline: null, vertex: [], index: null, uniform: null, tex: new Array(8).fill(0), smp: new Array(8).fill(0),
      color: null, depth: null, w: 0, h: 0, inPass: false, stencilRef: 0, blendConst: [0, 0, 0, 0] };
  }

  beginPass(colorId, depthId, flags, clear, clearDepth, clearStencil) {
    const gl = this.gl;
    this.endPass();
    const color = colorId ? this.get(colorId, 'texture') : null;
    const depth = depthId ? this.get(depthId, 'texture') : null;
    if ((colorId && !color) || (depthId && !depth)) return this.exec.error('beginPass: missing attachment');
    this._texIds ||= 0;
    this._bindFbo(this._fbo(color, depth));
    const ref = color || depth;
    Object.assign(this.cur, { color, depth, w: ref.w, h: ref.h, inPass: true, discardDepth: !!(depth && (flags & PASS.DISCARD_DEPTH)) });
    this._viewport(0, 0, ref.w, ref.h);
    this._cap(gl.SCISSOR_TEST, false);
    let mask = 0;
    if (color && (flags & PASS.CLEAR_COLOR)) {
      mask |= gl.COLOR_BUFFER_BIT; this._colorMask(15);
      if (color.integer) gl.clearBufferuiv(gl.COLOR, 0, new Uint32Array(clear.map((v) => v >>> 0)));
      else gl.clearColor(clear[0], clear[1], clear[2], clear[3]);
      if (color.integer) mask &= ~gl.COLOR_BUFFER_BIT;
    }
    if (depth && (flags & PASS.CLEAR_DEPTH)) { mask |= gl.DEPTH_BUFFER_BIT; this._depthMask(true); gl.clearDepth(clearDepth); }
    if (depth && depth.stencil && (flags & PASS.CLEAR_STENCIL)) {
      mask |= gl.STENCIL_BUFFER_BIT; gl.stencilMask(0xff); this.cache.stencil = ''; gl.clearStencil(clearStencil);
    }
    if (mask) gl.clear(mask);
  }
  endPass() {
    if (!this.cur.inPass) return;
    this.cur.inPass = false;
    // Tile-based GPUs: tell the driver depth/stencil need not be written back to memory.
    if (this.cur.discardDepth) {
      const gl = this.gl;
      gl.invalidateFramebuffer(gl.FRAMEBUFFER, [this.cur.depth.stencil ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT]);
    }
  }

  _viewport(x, y, w, h) {
    const k = `${x},${y},${w},${h}`;
    if (this.cache.viewport !== k) { this.gl.viewport(x, y, w, h); this.cache.viewport = k; }
  }
  _colorMask(m) {
    if (this.cache.colorMask !== m) { this.cache.colorMask = m; this.gl.colorMask(!!(m & 1), !!(m & 2), !!(m & 4), !!(m & 8)); }
  }
  _depthMask(on) { if (this.cache.depthMask !== on) { this.cache.depthMask = on; this.gl.depthMask(on); } }

  setPipeline(id) {
    const p = this.get(id, 'pipeline');
    if (!p) { this.cur.pipeline = null; return this.exec.error(`setPipeline: no pipeline ${id}`); }
    this.cur.pipeline = p;
    if (!this._programReady(p.sh.entry)) return this._whenReady(p.sh.entry);
  }
  pipelinePending(id) { const p = this.get(id, 'pipeline'); return p && !this._programReady(p.sh.entry); }
  setVertex(slot, id, offset) { this.cur.vertex[slot] = { id, offset }; }
  setIndex(id, offset, u32) { this.cur.index = { id, offset, u32 }; }
  setUniform(id, offset, size) { this.cur.uniform = { id, offset, size }; }
  setTexture(slot, tex, smp) { this.cur.tex[slot] = tex; this.cur.smp[slot] = smp; }
  setViewport(x, y, w, h, mn, mx) {
    this._viewport(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
    this.gl.depthRange(mn, mx);
  }
  setScissor(x, y, w, h) {
    this.cur.scissor = [x, y, w, h];
    const k = `${x},${y},${w},${h}`;
    if (this.cache.scissor !== k) { this.gl.scissor(x, y, w, h); this.cache.scissor = k; }
    this._cap(this.gl.SCISSOR_TEST, true);
  }
  setBlendConst(r, g, b, a) { this.cur.blendConst = [r, g, b, a]; this.gl.blendColor(r, g, b, a); }
  setStencilRef(ref) { this.cur.stencilRef = ref; this.cache.stencil = ''; }

  _applyPipelineState(p) {
    const gl = this.gl, c = this.cache, p0 = p.p0, p1 = p.p1, p2 = p.p2;
    const prog = p.sh.entry.program;
    if (c.program !== prog) { gl.useProgram(prog); c.program = prog; }
    const cull = (p0 >> P0.CULL_SHIFT) & 3;
    if (c.cull !== cull) {
      c.cull = cull;
      if (cull) { this._cap(gl.CULL_FACE, true); gl.cullFace(cull === 1 ? gl.FRONT : gl.BACK); } else this._cap(gl.CULL_FACE, false);
    }
    // The y flip reverses winding: WebGPU CCW-front becomes GL CW-front.
    const ff = p0 & P0.FRONT_CW ? gl.CCW : gl.CW;
    if (c.frontFace !== ff) { gl.frontFace(ff); c.frontFace = ff; }
    this._colorMask((p0 >> P0.WRITE_MASK_SHIFT) & 15);
    if (p.depthFmt) {
      this._cap(gl.DEPTH_TEST, true);
      const f = this._cmp((p0 >> P0.DEPTH_CMP_SHIFT) & 7);
      if (c.depthFunc !== f) { gl.depthFunc(f); c.depthFunc = f; }
      this._depthMask(!!(p0 & P0.DEPTH_WRITE));
    } else this._cap(gl.DEPTH_TEST, false);
    if (p0 & P0.BLEND) {
      this._cap(gl.BLEND, true);
      const k = `${p1}`;
      if (c.blend !== k) {
        c.blend = k;
        gl.blendFuncSeparate(this._blend(p1 & 31), this._blend((p1 >> 5) & 31), this._blend((p1 >> 13) & 31), this._blend((p1 >> 18) & 31));
        gl.blendEquationSeparate(this._bop((p1 >> 10) & 7), this._bop((p1 >> 23) & 7));
      }
    } else this._cap(gl.BLEND, false);
    if ((p0 & P0.STENCIL) && p.depthFmt === 2) {
      this._cap(gl.STENCIL_TEST, true);
      const k = `${p2}:${this.cur.stencilRef}`;
      if (c.stencil !== k) {
        c.stencil = k;
        gl.stencilFunc(this._cmp(p2 & 7), this.cur.stencilRef, (p2 >> 12) & 0xff);
        gl.stencilOp(this._sop((p2 >> 3) & 7), this._sop((p2 >> 6) & 7), this._sop((p2 >> 9) & 7));
        gl.stencilMask((p2 >> 20) & 0xff);
      }
    } else this._cap(gl.STENCIL_TEST, false);
  }

  _applyVertexState(p, baseVertex, indexed) {
    const gl = this.gl;
    const parts = [baseVertex];
    for (let i = 0; i < p.bufs.length; i++) { const v = this.cur.vertex[i]; parts.push(v ? `${v.id}@${v.offset}` : '-'); }
    if (indexed && this.cur.index) parts.push(`i${this.cur.index.id}`);
    const key = parts.join(',');
    if (this.cache.vao !== p.vao) { gl.bindVertexArray(p.vao); this.cache.vao = p.vao; }
    if (p.vaoKey === key) return true;
    for (const a of p.attrs) {
      const v = this.cur.vertex[a.buf];
      const b = v && this.get(v.id, 'buffer');
      if (!b) { this.exec.warnOnce(`vb${a.buf}`, `draw skipped: vertex buffer ${a.buf} not set`); return false; }
      const stride = p.bufs[a.buf].stride;
      gl.bindBuffer(gl.ARRAY_BUFFER, b.gl);
      gl.enableVertexAttribArray(a.loc);
      const off = v.offset + a.offset + (p.bufs[a.buf].instance ? 0 : baseVertex * stride);
      const [size, type, norm, integer] = a.fmt;
      if (integer) gl.vertexAttribIPointer(a.loc, size, type, stride, off);
      else gl.vertexAttribPointer(a.loc, size, type, norm, stride, off);
      gl.vertexAttribDivisor(a.loc, p.bufs[a.buf].instance ? 1 : 0);
    }
    if (indexed) {
      const ib = this.cur.index && this.get(this.cur.index.id, 'buffer');
      if (!ib) { this.exec.warnOnce('ib', 'indexed draw skipped: no index buffer'); return false; }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib.gl);
    }
    p.vaoKey = key;
    return true;
  }

  _applyBindings(p) {
    const gl = this.gl, c = this.cache, e = p.sh.entry;
    if (e.hasUniforms) {
      const u = this.cur.uniform, b = u && this.get(u.id, 'buffer');
      if (b && b.cpu) {
        // Only this draw's block goes to the GPU, into a small buffer of its own (fresh storage each time).
        const k = `${u.id}:${u.offset}:${u.size}:${b.gen}`;
        if (c.ubo !== k) {
          const block = b.cpu.subarray(u.offset, Math.min(b.size, u.offset + Math.max(16, u.size)));
          gl.bindBuffer(gl.UNIFORM_BUFFER, this.uboBlock ||= gl.createBuffer());
          gl.bufferData(gl.UNIFORM_BUFFER, block, gl.DYNAMIC_DRAW);
          gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.uboBlock);
          c.ubo = k;
        }
      } else if (b) {
        const k = `${u.id}:${u.offset}:${u.size}`;
        if (c.ubo !== k) { gl.bindBufferRange(gl.UNIFORM_BUFFER, 0, b.gl, u.offset, Math.max(16, u.size)); c.ubo = k; }
      }
    }
    for (const slot of e.texSlots) {
      const t = this.cur.tex[slot] && this.get(this.cur.tex[slot], 'texture');
      let glTex = t ? t.gl : this.dummyTex;
      if (t && (t === this.cur.color || t === this.cur.depth)) {
        this.exec.warnOnce('feedback', 'a texture is sampled while it is the pass target: bound a dummy instead (copy it first)');
        glTex = this.dummyTex;
      }
      if (c.tex[slot] !== glTex) { gl.activeTexture(gl.TEXTURE0 + slot); gl.bindTexture(gl.TEXTURE_2D, glTex); c.tex[slot] = glTex; }
      const s = this.cur.smp[slot] && this.get(this.cur.smp[slot], 'sampler');
      const glS = s ? s.gl : null;
      if (c.smp[slot] !== glS) { gl.bindSampler(slot, glS); c.smp[slot] = glS; }
    }
  }

  _prepare(indexed, baseVertex = 0) {
    const p = this.cur.pipeline;
    if (!this.cur.inPass) { this.exec.error('draw outside a pass'); return null; }
    if (!p || !this._programReady(p.sh.entry) || !p.sh.entry.ok) { this.stats.skipped++; return null; }
    this._applyPipelineState(p);
    if (!this._applyVertexState(p, baseVertex, indexed)) { this.stats.skipped++; return null; }
    this._applyBindings(p);
    return p;
  }

  draw(count, inst, first, firstInst) {
    const p = this._prepare(false);
    if (!p) return;
    if (firstInst) this.exec.warnOnce('firstInstance', 'firstInstance is not supported on WebGL2');
    if (inst > 1) this.gl.drawArraysInstanced(p.topo, first, count, inst);
    else this.gl.drawArrays(p.topo, first, count);
    this.stats.draws++;
  }

  drawIndexed(count, inst, first, base, firstInst) {
    const p = this._prepare(true, base);
    if (!p) return;
    if (firstInst) this.exec.warnOnce('firstInstance', 'firstInstance is not supported on WebGL2');
    const gl = this.gl, ix = this.cur.index;
    const type = ix.u32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    const off = ix.offset + first * (ix.u32 ? 4 : 2);
    if (inst > 1) gl.drawElementsInstanced(p.topo, count, type, off, inst);
    else gl.drawElements(p.topo, count, type, off);
    this.stats.draws++;
  }

  dispatch() { this.exec.warnOnce('compute', 'dispatch ignored: WebGL2 has no compute'); }
  setBinds(binds) { if (binds.length) this.exec.warnOnce('binds', 'SET_BINDS ignored: WebGL2 binds by slot (SET_UNIFORM / SET_TEXTURE)'); }

  copyTexture(src, sx, sy, dst, dx, dy, w, h) {
    const gl = this.gl, a = this.get(src, 'texture'), b = this.get(dst, 'texture');
    if (!a || !b) return this.exec.error('copyTexture: missing texture');
    w = Math.min(w, a.w - sx, b.w - dx); h = Math.min(h, a.h - sy, b.h - dy);
    if (w <= 0 || h <= 0) return;
    const readFbo = this._fbo(a.depth ? null : a, a.depth ? a : null);
    const drawFbo = this._fbo(b.depth ? null : b, b.depth ? b : null);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFbo);
    this._cap(gl.SCISSOR_TEST, false);
    const mask = a.depth ? (gl.DEPTH_BUFFER_BIT | (a.stencil && b.stencil ? gl.STENCIL_BUFFER_BIT : 0)) : gl.COLOR_BUFFER_BIT;
    if (!a.depth) this._colorMask(15);
    gl.blitFramebuffer(sx, sy, sx + w, sy + h, dx, dy, dx + w, dy + h, mask, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.cache.fbo || null);
    if (this.cur.inPass && this.cur.scissor) this._cap(gl.SCISSOR_TEST, true);
  }

  copyBuffer(src, so, dst, dof, size) {
    const gl = this.gl, a = this.get(src, 'buffer'), b = this.get(dst, 'buffer');
    if (!a || !b) return this.exec.error('copyBuffer: missing buffer');
    if (b.cpu) {
      if (!a.cpu) return this.exec.warnOnce('copyubo', 'copyBuffer into a uniform buffer from a GPU buffer is not supported on WebGL2');
      b.cpu.set(a.cpu.subarray(so, so + size), dof); b.gen++;
      return;
    }
    if (a.cpu) { gl.bindBuffer(gl.COPY_WRITE_BUFFER, b.gl); gl.bufferSubData(gl.COPY_WRITE_BUFFER, dof, a.cpu.subarray(so, so + size)); return; }
    gl.bindBuffer(gl.COPY_READ_BUFFER, a.gl); gl.bindBuffer(gl.COPY_WRITE_BUFFER, b.gl);
    gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, so, dof, size);
  }

  _fenced() {
    const gl = this.gl, sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const p = new Promise((res) => this.pending.push({ sync, done: res }));
    this._pollSoon();
    return p;
  }

  // A fence's status only changes between tasks, and the producer is usually blocked on it
  // (a synchronous readback), so waiting for the next vblank tick would cost a frame or more.
  // While fences are pending, poll once per task through a MessageChannel (no 4 ms timer clamp);
  // the loop stops as soon as nothing is pending.
  _pollSoon() {
    if (this.polling) return;
    if (!this.pollPort) {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        this.polling = false;
        if (this.gl.isContextLost()) return;
        this.poll();
        if (this.pending.length) this._pollSoon();
      };
      this.pollPort = ch.port2;
    }
    this.polling = true;
    this.pollPort.postMessage(0);
  }

  // Called by the executor every tick: completes fences without blocking.
  poll() {
    if (!this.pending.length) return;
    const gl = this.gl;
    while (this.pending.length) {
      const p = this.pending[0];
      const st = gl.clientWaitSync(p.sync, 0, 0);
      if (st === gl.TIMEOUT_EXPIRED) break;
      gl.deleteSync(p.sync);
      this.pending.shift();
      p.done();
    }
  }

  readbackTexture(texId, x, y, w, h, write) {
    const gl = this.gl, t = this.get(texId, 'texture');
    if (!t) { this.exec.error(`readback: no texture ${texId}`); return Promise.resolve(); }
    w = Math.min(w, t.w - x); h = Math.min(h, t.h - y);
    if (w <= 0 || h <= 0) return Promise.resolve();
    const bpp = t.f[3], rowBytes = w * bpp, size = rowBytes * h;
    if (this.syncRead && !t.depth) {
      // readPixels wants an array of the pixel type's own kind.
      const type = t.f[2], buf = new ArrayBuffer(size);
      const view = type === gl.FLOAT ? new Float32Array(buf)
        : type === gl.HALF_FLOAT || type === gl.UNSIGNED_SHORT ? new Uint16Array(buf)
        : type === gl.UNSIGNED_BYTE ? new Uint8Array(buf) : new Uint32Array(buf);
      const out = new Uint8Array(buf);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this._fbo(t, null));
      gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
      gl.readPixels(x, y, w, h, t.f[1], type, view);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.cache.fbo || null);
      write(out, rowBytes, rowBytes, h, t.bgra);
      return Promise.resolve();
    }
    const pbo = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, size, gl.STREAM_READ);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this._fbo(t.depth ? null : t, t.depth ? t : null));
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    if (t.depth) this.exec.warnOnce('depthread', 'depth readback is not available on WebGL2');
    else gl.readPixels(x, y, w, h, t.f[1], t.f[2], 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.cache.fbo || null);
    return this._fenced().then(() => {
      const out = new Uint8Array(size);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.deleteBuffer(pbo);
      write(out, rowBytes, rowBytes, h, t.bgra);
    });
  }

  readbackBuffer(bufId, offset, size, write) {
    const gl = this.gl, b = this.get(bufId, 'buffer');
    if (!b) { this.exec.error(`readback: no buffer ${bufId}`); return Promise.resolve(); }
    if (b.cpu) { write(b.cpu.slice(offset, offset + size)); return Promise.resolve(); }
    return this._fenced().then(() => {
      const out = new Uint8Array(size);
      if (b.target === gl.ELEMENT_ARRAY_BUFFER) { gl.bindVertexArray(null); this.cache.vao = null; }
      gl.bindBuffer(b.target, b.gl);
      gl.getBufferSubData(b.target, offset, out);
      write(out);
    });
  }

  workDone() { return this._fenced(); }

  // The canvas is drawn once per vblank, never per present: an OffscreenCanvas that gets more frames than the
  // display takes would be paced by Chrome at the next synchronous call. The PSP game flips up to twice per
  // vblank: present() copies the shown region into a private texture (the game may draw into its source
  // right after) and vblank() draws the latest one on the canvas.
  present(texId, sx, sy, sw, sh, keepAspect, aspect, filter, sharpness) {
    const gl = this.gl, t = this.get(texId, 'texture');
    if (!t) { this.exec.error(`present: no texture ${texId}`); return; }
    this.endPass();
    sw = Math.max(1, Math.min(sw, t.w - sx)); sh = Math.max(1, Math.min(sh, t.h - sy));
    let s = this.shown;
    if (!s || s.w !== sw || s.h !== sh || s.f[0] !== t.f[0]) {
      if (s) this._free(s);
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, t.f[0], sw, sh);
      this.cache.tex[0] = undefined;
      s = this.shown = { kind: 'texture', gl: tex, w: sw, h: sh, f: t.f, depth: false };
    }
    const readFbo = this._fbo(t, null), drawFbo = this._fbo(s, null); // _fbo binds what it creates
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFbo);
    this._cap(gl.SCISSOR_TEST, false);
    gl.blitFramebuffer(sx, sy, sx + sw, sy + sh, 0, 0, sw, sh, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); this.cache.fbo = null;
    this.toShow = { keepAspect, aspect, filter, sharpness };
    gl.flush();
  }

  // Called by the executor once per vblank tick.
  vblank() {
    const p = this.toShow, s = this.shown;
    if (!p || !s || this.gl.isContextLost()) return;
    this.toShow = null;
    const gl = this.gl, sw = s.w, sh = s.h;
    const cw = this.canvas.width, ch = this.canvas.height;
    const [dx, dy, dw, dh] = fitRect(cw, ch, sw, sh, p.keepAspect, p.aspect);
    this._bindFbo(null);
    this._cap(gl.SCISSOR_TEST, false); this._cap(gl.DEPTH_TEST, false); this._cap(gl.BLEND, false);
    this._cap(gl.STENCIL_TEST, false); this._cap(gl.CULL_FACE, false); this.cache.cull = 0;
    this._colorMask(15);
    this._viewport(0, 0, cw, ch);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this._viewport(dx, ch - dy - dh, dw, dh);
    gl.useProgram(this.presentProgram); this.cache.program = this.presentProgram;
    gl.bindVertexArray(this.presentVao); this.cache.vao = this.presentVao;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, s.gl); this.cache.tex[0] = s.gl;
    gl.bindSampler(0, this.presentSampler); this.cache.smp[0] = this.presentSampler;
    const mode = effectiveFilter(p.filter, sw, sh, dw, dh);
    const U = this.presentU;
    gl.uniform4f(U.src, 0, 0, sw, sh);
    gl.uniform4f(U.size, sw, sh, dw, dh);
    gl.uniform4f(U.parm, mode, p.sharpness, 0, 0);
    gl.uniform1i(U.tex, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.flush();
  }

  resize(w, h) { this.canvas.width = w; this.canvas.height = h; this.cache.viewport = ''; }

  warm(entry) {
    if (entry.kind !== 'render' || !entry.src || !entry.src.vs) return null;
    const hash = hashString(entry.src.vs + '\0' + entry.src.fs);
    if (this.programs.has(hash)) return null;
    const e = { hash, program: this._link(entry.src.vs, entry.src.fs), ready: false, ok: false };
    this.programs.set(hash, e);
    return this.parallel ? this._whenReady(e) : (this._setupProgram(e), null);
  }
}
