// PlayEngine executor: reads the command ring and drives a backend.
// Runs in a worker that owns an OffscreenCanvas (normal case) or on the page
// (fallback for browsers without WebGL2/WebGPU on OffscreenCanvas).
//
// Responsibilities beyond decoding:
//  - backend choice: WebGPU, else WebGL2, else FAILED (the page shows its own message);
//  - paced vblanks: one per display refresh, capped near 60 Hz on 90/120/144 Hz screens,
//    with a timer watchdog so producers never deadlock when rAF stops (hidden tab);
//  - GPU timing per present -> dynamic resolution -> H.SCALE;
//  - async readbacks into guest memory and fences;
//  - warm pipeline cache per game;
//  - device loss: new device, EPOCH++, DEVICE_LOST flag (producers recreate resources).
import { H, OP, ST, TIER, PE_MAGIC, HEADER_BYTES, PRESENT, FILTER, FEAT } from './pe_protocol.js';
import { SpirvConverter } from './pe_spirv.js';
import { WgpuDirect } from './pe_wgpu.js';
import { WebGPUBackend } from './pe_backend_webgpu.js';
import { WebGL2Backend } from './pe_backend_webgl2.js';
import { DynRes, FrameStats } from './pe_dynres.js';
import { WarmCache, hashWords } from './pe_cache.js';
import { VblankClock } from './pe_clock.js';
import { classifyGpu, decideTier, tierPreset, tierName, powerSaveCap, surfacePreset } from './pe_tier.js';

const dec = new TextDecoder();
// The drain loop gives the worker back to its event loop at most this often (vblank pacing, PRESENTED, fences and
// readback callbacks wait for it), and submits the open encoder once it is this old when the ring runs dry.
const SLICE_MS = 2;
const SUBMIT_MS = 2;
const FILTER_NAMES = { auto: FILTER.AUTO, nearest: FILTER.NEAREST, bilinear: FILTER.BILINEAR, sharp: FILTER.SHARP };

// opts.warmScale (a game whose compute shaders take the render scale as a constant, the PS2 GS): only the pipelines of
// the scale it starts at hold READY. Those of the lower scales, where dynamic resolution may step, are compiled behind
// the game; those of the higher ones when the player picks that resolution. Without it everything is compiled first.
export function splitByScale(list, scale) {
  const first = [], later = [];
  for (const e of list) {
    const m = scale ? /(?:^|;)SCALE=(\d+)/.exec(e.opts || '') : null;
    if (!m || +m[1] === scale) first.push(e);
    else if (+m[1] < scale) later.push(e);
  }
  return { first, later };
}

export class Executor {
  constructor(post) {
    this.post = post || (() => {});   // messages to the page: {type, ...}
    this.errors = 0;
    this.warned = new Set();
    this.logged = 0;
    this.memory = null;
    this.mem8 = null;
    this.stats = new FrameStats();
    this.inFlight = [];
    this.tail = Promise.resolve();
    this.filterOverride = -1;
    this.sharpness = 0.5;
    this.running = false;
  }

  // opts: { canvas, ring: SharedArrayBuffer, ringOffset, memory (WebAssembly.Memory | SharedArrayBuffer),
  //         form (probeFormFactor()), gameId, backend: 'auto'|'webgpu'|'webgl2', tier (override),
  //         scale: {min,max,start} overrides, filter, sharpness, pipelineMiss: 'wait'|'skip', dynres: bool }
  async init(opts) {
    this.opts = opts;
    this.canvas = opts.canvas;
    this.h = new Int32Array(opts.ring, opts.ringOffset || 0, H.WORDS);
    if (Atomics.load(this.h, H.MAGIC) !== PE_MAGIC) throw new Error('PlayEngine: ring not initialised (pe_ring_init)');
    this.cap = this.h[H.CAPACITY];
    const base = (opts.ringOffset || 0) + HEADER_BYTES;
    this.u32 = new Uint32Array(opts.ring, base, this.cap / 4);
    this.i32 = new Int32Array(opts.ring, base, this.cap / 4);
    this.f32 = new Float32Array(opts.ring, base, this.cap / 4);
    this.u8 = new Uint8Array(opts.ring, base, this.cap);
    if (opts.memory) this.attachMemory(opts.memory);
    // A draw whose pipeline is still compiling is skipped (a frame or two without that geometry) rather than
    // freezing the game until the compile ends. Ports whose draws build state that lasts (an emulator's VRAM)
    // can ask for 'wait'. Dispatches always wait: compute writes state the next commands read.
    this.pipelineMiss = opts.pipelineMiss || 'skip';
    const ch = new MessageChannel();
    ch.port1.onmessage = () => { const r = this.yieldResolve; this.yieldResolve = null; if (r) r(); };
    this.yieldPort = ch.port2;
    if (opts.filter && FILTER_NAMES[opts.filter] !== undefined) this.filterOverride = FILTER_NAMES[opts.filter];
    if (typeof opts.sharpness === 'number') this.sharpness = opts.sharpness;

    await this._createBackend();
    this._startVblank();
    this.running = true;
    this._loop();
    return this.describe();
  }

  async _createBackend() {
    const want = this.opts.backend || 'auto';
    const tried = [];
    let backend = null, info = null;
    if (want === 'auto' || want === 'webgpu') {
      try {
        if (typeof navigator !== 'undefined' && navigator.gpu) {
          backend = new WebGPUBackend(this);
          info = await backend.init(this.canvas, this.opts);
        }
      } catch (e) { tried.push(`webgpu: ${e.message}`); backend = null; }
    }
    if (!backend && (want === 'auto' || want === 'webgl2')) {
      try { backend = new WebGL2Backend(this); info = await backend.init(this.canvas, this.opts); }
      catch (e) { tried.push(`webgl2: ${e.message}`); backend = null; }
    }
    if (!backend) {
      Atomics.or(this.h, H.STATUS, ST.FAILED);
      Atomics.notify(this.h, H.STATUS);
      this.post({ type: 'failed', reasons: tried });
      throw new Error('PlayEngine: no GPU backend (' + tried.join('; ') + ')');
    }
    this.backend = backend;
    this.busyAtDone = 0;
    this.gpuClass = classifyGpu(info.gpuInfo);
    const form = this.opts.form || { form: 'computer', cores: 4 };
    this.tier = this.opts.tier || decideTier(form, this.gpuClass);
    this.preset = tierPreset(this.tier, this.opts.preset || {}, form, this.gpuClass);
    const sc = this.opts.scale || {};
    this.scaleLimit = Math.floor(info.maxTex / (this.opts.nativeWidth || 640)) || 1; // texture size limit
    if (this.preset.powerSave) this.preset.fullMax = tierPreset(this.tier, this.opts.preset || {}, { ...form, battery: null, saveData: false }, this.gpuClass).maxScale;
    const smax = Math.min(sc.max ?? this.preset.maxScale, this.scaleLimit);
    this.cache = new WarmCache(this.opts.gameId, backend.name);
    let warmList = await this.cache.load();
    // The supported game's own pipeline list (shipped beside it): the first visit is precompiled too.
    if (this.opts.pipelines) {
      try {
        const shipped = typeof this.opts.pipelines === 'string'
          ? await fetch(this.opts.pipelines).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
          : this.opts.pipelines;
        warmList = warmList.concat(this.cache.addShipped(shipped));
      } catch (e) { this.warnOnce('pipelines', `pipeline list ${this.opts.pipelines}: ${e.message}`); }
    }
    // Start at the scale this game settled at last time on this device, so it does not ramp down again (the PS2
    // GS stops about a second for each step).
    const remembered = this.cache.meta.scale;
    if (this.opts.wgpu) {
      // WG producer (opts.wgpu): the scale is the surface's fraction of the canvas, from the device profile.
      const sp = surfacePreset(this.tier, form, this.gpuClass);
      const lo = sc.min ?? sp.min, hi = sc.max ?? sp.max;
      const start = sc.start ?? (remembered >= lo && remembered <= hi ? remembered : sp.start);
      this.dynres = new DynRes({ start: Math.min(start, hi), min: lo, max: hi, step: 0.05, enabled: this.opts.dynres !== false });
    } else {
      const smin = sc.min ?? this.preset.minScale;
      const start = sc.start ?? (remembered >= smin && remembered <= smax ? remembered : this.preset.startScale);
      this.dynres = new DynRes({ start: Math.min(start, smax), min: smin, max: smax, enabled: this.opts.dynres !== false });
    }
    const h = this.h;
    h[H.TIER] = this.tier;
    h[H.MAX_TEX] = info.maxTex;
    // SPIR-V stages (the Xbox ports compile HLSL to SPIR-V) are translated to WGSL here, by naga built to wasm.
    if (this.opts.spirv && backend.name === 'webgpu') {
      try {
        this.spirv ||= await SpirvConverter.load(this.opts.spirv === true ? new URL('../wasm/spv2wgsl.wasm', import.meta.url) : this.opts.spirv);
      } catch (e) { this.error(`SPIR-V converter: ${e.message}`); }
    }
    h[H.FEATURES] = info.features | (this.spirv && backend.name === 'webgpu' ? FEAT.SPIRV : 0);
    h[H.CANVAS_FMT] = backend.format === 'rgba8unorm' ? 1 : 2;  // FMT_RGBA8 / FMT_BGRA8
    if (info.gpuInfo?.limits) info.gpuInfo.limits.forEach((v, i) => { h[H.LIMITS + i] = v; });
    h[H.SCALE] = Math.round(this.dynres.scale * 100);
    h[H.SCALE_MIN] = Math.round(this.dynres.min * 100);
    h[H.SCALE_MAX] = Math.round(this.dynres.max * 100);
    this._publishSize();
    let st = Atomics.load(h, H.STATUS) & ~(ST.WEBGL2 | ST.WEBGPU | ST.FAILED | ST.DEVICE_LOST);
    st |= backend.name === 'webgpu' ? ST.WEBGPU : ST.WEBGL2;
    // Every known pipeline is compiled before READY (absolute rule: none in play). The game waits on READY behind
    // the boot screen, which shows the progress ('warm' messages). precompile: false keeps the old one second budget.
    const { first, later } = splitByScale(warmList, this.opts.warmScale);
    await this._warm(first, this.opts.precompile === false ? 1000 : Infinity);
    Atomics.store(h, H.STATUS, st | ST.READY);
    Atomics.notify(h, H.STATUS);
    if (later.length) this._warm(later, Infinity, true);
    this.info = info;
  }

  // Most recently used first, a few compiles in flight at a time (cores - 1): firing hundreds at once queued the
  // game's own first pipelines behind all of them on phones.
  // behind: after READY, one at a time and without progress, so the game keeps the GPU process for itself.
  async _warm(list, budgetMs, behind = false) {
    if (!list.length) return;
    list = [...list].sort((a, b) => (b.used || 0) - (a.used || 0));
    const t0 = performance.now();
    const backend = this.backend, inFlight = behind ? 1 : Math.max(2, ((this.opts.form && this.opts.form.cores) || 4) - 1);
    let i = 0, running = 0;
    let finished = 0, told = 0;
    if (!behind) this.warmCount = list.length;
    const total = list.length;
    const tell = () => {
      if (behind) return;
      const now = performance.now();
      if (finished === total || now - told > 100) { told = now; this.post({ type: 'warm', done: finished, total }); }
    };
    const all = new Promise((done) => {
      const next = () => {
        while (running < inFlight && i < list.length && this.backend === backend) {
          let p = null;
          try { p = backend.warm(list[i++]); } catch { /* stale entry */ }
          if (p) { running++; p.finally(() => { running--; finished++; tell(); next(); }); } else { finished++; }
        }
        if (!running) { if (!behind) this.warmMs = performance.now() - t0; finished = total; tell(); done(); }
      };
      next();
    });
    if (budgetMs === Infinity) await all;
    else await Promise.race([all, new Promise((r) => setTimeout(r, budgetMs))]);
  }

  describe() {
    const b = this.backend;
    return { backend: b.name, tier: this.tier, tierName: tierName(this.tier), gpuClass: this.gpuClass,
      gpu: this.info.gpuInfo, features: this.info.features, maxTex: this.info.maxTex,
      scale: this.dynres.scale, scaleMin: this.dynres.min, scaleMax: this.dynres.max, preset: this.preset,
      warmed: this.warmCount || 0, warmMs: Math.round(this.warmMs || 0) };
  }

  attachMemory(memory) {
    this.memory = memory;
    this.mem8 = null;
  }
  _mem() {
    const buf = this.memory instanceof WebAssembly.Memory ? this.memory.buffer : this.memory;
    if (!this.mem8 || this.mem8.buffer !== buf || this.mem8.byteLength !== buf.byteLength) this.mem8 = new Uint8Array(buf);
    return this.mem8;
  }
  _guest(lo, hi, size) {
    if (!this.memory) { this.error('pointer command but no guest memory attached'); return null; }
    const m = this._mem(), p = lo + hi * 4294967296;
    if (p + size > m.byteLength) { this.error(`pointer ${p}+${size} outside guest memory`); return null; }
    return m.subarray(p, p + size);
  }

  error(msg) {
    this.errors++;
    Atomics.store(this.h, H.ERRORS, this.errors);
    if (this.logged < 50) { this.logged++; console.warn('[PlayEngine]', msg); this.post({ type: 'error', message: msg }); }
  }
  warnOnce(key, msg) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    console.warn('[PlayEngine]', msg);
    this.post({ type: 'warn', message: msg });
  }
  pipelineBuilt(ms, fromCache) {
    if (!fromCache && ms > 50) this.post({ type: 'hitch', what: 'pipeline', ms: Math.round(ms) });
  }

  // ---- vblank pacing ----
  _startVblank() {
    const h = this.h;
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null;
    const clock = this.clock = new VblankClock(() => {
      if (this.backend && this.backend.vblank) this.backend.vblank(); // WebGL2 draws the canvas here, once per vblank
      Atomics.add(h, H.VBLANK, 1); Atomics.notify(h, H.VBLANK);
    });
    const poll = () => { if (this.backend && this.backend.poll) this.backend.poll(); };
    const frame = (now) => {
      if (this.stopped) return;
      clock.raf(now);
      h[H.REFRESH] = Math.round(clock.refresh * 100);
      poll();
      raf(frame);
    };
    if (raf) raf(frame);
    // The timer wakes just after each deadline and serves it only if rAF missed it
    // (hidden or throttled page, 30 Hz low-power modes, no rAF in the worker).
    // One wake-up per vblank at most: no busy polling on battery-powered devices.
    const wake = () => {
      if (this.stopped) return;
      const now = performance.now();
      clock.timer(now);
      poll();
      this.watchdog = setTimeout(wake, clock.nextTimerDelay(performance.now()));
    };
    this.watchdog = setTimeout(wake, 20);
  }

  setHidden(hidden) {
    if (hidden) Atomics.or(this.h, H.STATUS, ST.HIDDEN); else Atomics.and(this.h, H.STATUS, ~ST.HIDDEN);
    Atomics.notify(this.h, H.STATUS);
    if (hidden) this._saveScale();
  }

  resize(w, h) {
    if (!this.backend) return;
    this.backend.resize(w, h);
    this._publishSize();
  }

  // ---- the command loop ----
  // Submits: at PRESENT, readbacks and fences (the backend does those), and when the ring runs dry with an encoder
  // at least SUBMIT_MS old, so a frame's work goes to the GPU in one or a few submits instead of one each time the
  // producer pauses. The wait for more commands is cut to the moment that encoder becomes due.
  async _loop() {
    const h = this.h;
    while (this.running) {
      const t0 = performance.now();
      const r = this._drain(t0);
      const b = this.backend, now = performance.now();
      const yielded = r === this.yieldPromise;
      if ((!r || yielded) && (!b.encoder || now - b.encoderAt >= SUBMIT_MS)) b.submit();
      this.busyMs = (this.busyMs || 0) + performance.now() - t0;
      if (r) {
        try { await r; } catch (e) { this.error(`waiting command: ${e && e.message}`); }
        continue;
      }
      const w = Atomics.load(h, H.WRITE);
      if (w !== Atomics.load(h, H.READ)) continue;
      const timeout = b.encoder ? Math.max(0.25, SUBMIT_MS - (performance.now() - b.encoderAt)) : 100;
      if (Atomics.waitAsync) {
        const res = Atomics.waitAsync(h, H.WRITE, w, timeout);
        if (res.async) await res.value;
      } else {
        await new Promise((res) => setTimeout(res, 1)); // Firefox < 145: poll
      }
    }
  }

  // A task boundary (not a microtask): timers, rAF and GPU callbacks of the worker run before the drain goes on.
  _yield() {
    this.yieldPromise = new Promise((r) => { this.yieldResolve = r; });
    this.yieldPort.postMessage(0);
    return this.yieldPromise;
  }

  // Executes commands until the ring is empty (null), a command must wait (returns that promise) or the slice is
  // used up (returns the yield promise).
  _drain(t0) {
    const h = this.h, u32 = this.u32, mask = this.cap - 1;
    let read = Atomics.load(h, H.READ) >>> 0;
    const write = Atomics.load(h, H.WRITE) >>> 0;
    let n = 0;
    while (read !== write) {
      const wi = (read & mask) >> 2;
      const head = u32[wi], op = head & 0xffff, words = head >>> 16;
      if (!words) { this.error(`corrupt ring at ${read} (zero-length command 0x${head.toString(16)})`); read = write; break; }
      let wait;
      // A command that throws (a WebGPU validation TypeError, a missing object) is reported and skipped: it must not
      // end the loop, which would stop every later frame and fence without a word.
      try {
        if (op === OP.WRAP) wait = undefined;
        else if (op >= 80 && op < 112 && this.wgpu && !this.opMs) wait = this.wgpu.exec_(op, wi + 1, words - 1);  // WG_* fast path
        else if (!this.opMs) wait = this._exec(op, wi + 1, words - 1);
        else {
          // setOptions({ profileOps: true }): worker time per command kind, reported (top 8) with the stats
          const ts = performance.now();
          wait = this._exec(op, wi + 1, words - 1);
          this.opMs[op] = (this.opMs[op] || 0) + performance.now() - ts;
        }
      } catch (e) {
        this.error(`op ${op}: ${e && e.message}`);
        wait = undefined;
      }
      if (wait) { Atomics.store(h, H.READ, read | 0); Atomics.notify(h, H.READ); return wait; }
      read = (read + words * 4) >>> 0;
      if (++n === 256) {
        Atomics.store(h, H.READ, read | 0); Atomics.notify(h, H.READ); n = 0;
        if (performance.now() - t0 > SLICE_MS && read !== write) return this._yield();
      }
    }
    Atomics.store(h, H.READ, read | 0);
    Atomics.notify(h, H.READ);
    return null;
  }

  _binds(at, n) {
    const u = this.u32, binds = [];
    for (let i = 0; i < n; i++, at += 5) binds.push({ binding: u[at], kind: u[at + 1], id: u[at + 2], offset: u[at + 3], size: u[at + 4] });
    return binds;
  }
  // Rows of a texture write: block rows (4 texels) for block-compressed formats.
  _rows(id, h) { const t = this.backend.res.get(id); return t && t.bc ? (h + 3) >> 2 : h; }
  _text(byteOff, len) { return len ? dec.decode(this.u8.slice(byteOff, byteOff + len)) : ''; }

  _exec(op, w, n) {
    const b = this.backend, u = this.u32, f = this.f32;
    switch (op) {
      case OP.NOP: case OP.MARKER: return;
      case OP.CREATE_BUFFER: b.createBuffer(u[w], u[w + 1], u[w + 2]); return;
      case OP.WRITE_BUFFER: {
        const src = this._guest(u[w + 2], u[w + 3], u[w + 4]);
        if (src) b.writeBuffer(u[w], u[w + 1], src);
        return;
      }
      case OP.WRITE_BUFFER_INLINE: {
        const off = (w + 3) * 4;
        b.writeBuffer(u[w], u[w + 1], this.u8.subarray(off, off + u[w + 2]));
        return;
      }
      case OP.CREATE_TEXTURE: b.createTexture(u[w], u[w + 1], u[w + 2], u[w + 3], u[w + 4], u[w + 5], n > 6 ? u[w + 6] : 1); return;
      case OP.WRITE_TEXTURE: {
        const z = n > 10 ? u[w + 9] : 0, depth = n > 10 ? Math.max(1, u[w + 10]) : 1;
        const src = this._guest(u[w + 5], u[w + 6], u[w + 7] * this._rows(u[w], u[w + 4]) * depth);
        if (src) b.writeTexture(u[w], u[w + 1], u[w + 2], u[w + 3], u[w + 4], src, u[w + 7], u[w + 8], z, depth);
        return;
      }
      case OP.WRITE_TEXTURE_INLINE: {
        const off = (w + 7) * 4, size = u[w + 5] * this._rows(u[w], u[w + 4]);
        b.writeTexture(u[w], u[w + 1], u[w + 2], u[w + 3], u[w + 4], this.u8.subarray(off, off + size), u[w + 5], u[w + 6]);
        return;
      }
      case OP.CREATE_SAMPLER: n > 3 ? b.createSampler(u[w], u[w + 1], f[w + 2], f[w + 3]) : b.createSampler(u[w], u[w + 1]); return;
      case OP.CREATE_SHADER_SPIRV: {
        // naga's WGSL for each SPIR-V stage is kept with the pipelines (warm cache and the game's shipped list): a
        // level's ~50 stages took tens of ms to translate as it started, a hitch the precompile rule forbids.
        const spv = u.subarray(w + 3, w + 3 + u[w + 2]);
        const key = `spv:${hashWords(spv)}:${spv.length}`;
        const known = this.cache.entries.get(key);
        if (known && known.src && known.src.wgsl) {
          this.cache.remember(key, known.src, [], 'spirv');
          b.createShader(u[w], { wgsl: known.src.wgsl });
          return;
        }
        const r = this.spirv ? this.spirv.toWgsl(spv) : { error: 'no converter (PlayEngine.create({ spirv: true }), WebGPU only)' };
        if (r.error) this.error(`shader ${u[w]}: SPIR-V: ${r.error.slice(0, 400)}`);
        else this.cache.remember(key, { wgsl: r.text }, [], 'spirv');
        b.createShader(u[w], { wgsl: r.text || '' });
        return;
      }
      case OP.CREATE_SHADER: {
        const a = u[w + 1], bb = u[w + 2], c = u[w + 3], t = (w + 4) * 4;
        b.createShader(u[w], { wgsl: this._text(t, a), vs: this._text(t + a, bb), fs: this._text(t + a + bb, c) });
        return;
      }
      case OP.CREATE_PIPELINE: {
        // Compile starts now; the wait (if any) happens at SET_PIPELINE.
        this._pipeEnded(b.createPipeline(u[w], u[w + 1], Array.from(u.subarray(w + 2, w + n))));
        return;
      }
      case OP.CREATE_COMPUTE: this._pipeEnded(b.createCompute(u[w], u[w + 1], n > 3 ? this._text((w + 3) * 4, u[w + 2]) : '')); return;
      case OP.DESTROY: b.destroy_(u[w]); return;

      case OP.BEGIN_PASS:
        b.beginPass(u[w], u[w + 1], u[w + 2], [f[w + 3], f[w + 4], f[w + 5], f[w + 6]], f[w + 7], u[w + 8]);
        return;
      case OP.END_PASS: b.endPass(); return;
      case OP.SET_PIPELINE: {
        const r = b.setPipeline(u[w]);
        if (r && this.pipelineMiss === 'wait') {
          const t0 = performance.now();
          return r.then(() => { const ms = performance.now() - t0; if (ms > 8) this.post({ type: 'hitch', what: 'pipeline-wait', ms: Math.round(ms) }); });
        }
        return;
      }
      case OP.SET_VERTEX: b.setVertex(u[w], u[w + 1], u[w + 2]); return;
      case OP.SET_INDEX: b.setIndex(u[w], u[w + 1], u[w + 2]); return;
      case OP.SET_UNIFORM: b.setUniform(u[w], u[w + 1], u[w + 2]); return;
      case OP.SET_TEXTURE: b.setTexture(u[w], u[w + 1], u[w + 2]); return;
      case OP.SET_VIEWPORT: b.setViewport(f[w], f[w + 1], f[w + 2], f[w + 3], f[w + 4], f[w + 5]); return;
      case OP.SET_SCISSOR: b.setScissor(u[w], u[w + 1], u[w + 2], u[w + 3]); return;
      case OP.SET_BLEND_CONST: b.setBlendConst(f[w], f[w + 1], f[w + 2], f[w + 3]); return;
      case OP.SET_STENCIL_REF: b.setStencilRef(u[w]); return;
      case OP.DRAW: b.draw(u[w], u[w + 1], u[w + 2], u[w + 3]); return;
      case OP.DRAW_INDEXED: b.drawIndexed(u[w], u[w + 1], u[w + 2], this.i32[w + 3], u[w + 4]); return;
      case OP.SET_BINDS: b.setBinds(this._binds(w + 1, u[w])); return;

      case OP.DISPATCH: {
        const r = b.dispatch(u[w], u[w + 1], u[w + 2], u[w + 3], u, w + 5, u[w + 4]);
        return r && typeof r.then === 'function' ? r : undefined;
      }
      case OP.COPY_TEXTURE: b.copyTexture(u[w], u[w + 1], u[w + 2], u[w + 3], u[w + 4], u[w + 5], u[w + 6], u[w + 7]); return;
      case OP.COPY_BUFFER: b.copyBuffer(u[w], u[w + 1], u[w + 2], u[w + 3], u[w + 4]); return;
      case OP.READBACK_TEXTURE: {
        const lo = u[w + 5], hi = u[w + 6], bpr = u[w + 7], fence = u[w + 8], hgt = u[w + 4];
        const p = b.readbackTexture(u[w], u[w + 1], u[w + 2], u[w + 3], hgt, (src, srcPitch, rowBytes, rows, bgra) => {
          const dst = this._guest(lo, hi, bpr * (rows - 1) + rowBytes);
          if (!dst) return;
          for (let y = 0; y < rows; y++) dst.set(src.subarray(y * srcPitch, y * srcPitch + rowBytes), y * bpr);
          void bgra;
        });
        this._chainFence(p, fence);
        return;
      }
      case OP.READBACK_BUFFER: {
        const lo = u[w + 3], hi = u[w + 4], size = u[w + 2], fence = u[w + 5];
        const p = b.readbackBuffer(u[w], u[w + 1], size, (src) => { const dst = this._guest(lo, hi, size); if (dst) dst.set(src); });
        this._chainFence(p, fence);
        return;
      }
      case OP.FENCE: if (this.wgpu) this.wgpu.submit(); this._chainFence(b.workDone(), u[w]); return;
      case OP.PRESENT: this._present(w); return;
      default:
        if (op >= 80 && op < 112) {  // WG_* (pe_wgpu.js): webgpu.h producers (Xbox 360)
          if (!this.wgpu) {
            if (!b.device) { this.error('WG op without WebGPU'); return; }
            this.wgpu = new WgpuDirect(this, b);
            this._presentedExternal = () => this._frameDone();
          }
          return this.wgpu.exec_(op, w, n);
        }
        this.error(`unknown op ${op}`);
    }
  }

  // H.PIPES: how many of the ring's pipeline creates have ended, in order. A producer that has a slower pipeline to
  // draw with meanwhile (the PS2 GS keeps its generic raster pipeline) switches only once its own is built, instead
  // of its first use waiting on the compile in play. A create found in the warm cache ends at once.
  _pipeEnded(p) {
    const n = this.pipeSeq = (this.pipeSeq || 0) + 1;
    const publish = () => { if ((Atomics.load(this.h, H.PIPES) - n | 0) < 0) Atomics.store(this.h, H.PIPES, n); };
    this.pipeTail = Promise.all([this.pipeTail, p]).then(publish, publish);
    // 'compiling' {pending}: pipelines being built right now (a page can show that a stall in play is a compile and
    // passes); sent at most every 100 ms, and once more when the count is back to 0
    if (p && typeof p.then === 'function') {
      this.pipesBusy = (this.pipesBusy || 0) + 1;
      this._postPipes();
      const done = () => { this.pipesBusy--; this._postPipes(); };
      p.then(done, done);
    }
  }
  _postPipes() {
    if (this.pipesTimer) return;
    this.pipesTimer = setTimeout(() => { this.pipesTimer = 0; this.post({ type: 'compiling', pending: this.pipesBusy || 0 }); }, 100);
  }

  // Fences complete in order, after every earlier readback.
  _chainFence(p, value) {
    this.tail = Promise.all([this.tail, p]).then(() => {
      const cur = Atomics.load(this.h, H.FENCE);
      if (((value - cur) | 0) > 0) Atomics.store(this.h, H.FENCE, value | 0);
      Atomics.notify(this.h, H.FENCE);
    }, (e) => this.error(`fence ${value}: ${e && e.message}`));
  }

  // H.CANVAS_W/H: the canvas, or for a WG producer its surface (canvas x surface scale, even sizes).
  _publishSize() {
    const h = this.h, cw = this.canvas.width, ch = this.canvas.height;
    if (!this.opts.wgpu || !this.dynres) { h[H.CANVAS_W] = cw; h[H.CANVAS_H] = ch; return; }
    const s = this.dynres.scale;
    h[H.CANVAS_W] = s >= 0.999 ? cw : Math.max(2, Math.round(cw * s / 2) * 2);
    h[H.CANVAS_H] = s >= 0.999 ? ch : Math.max(2, Math.round(ch * s / 2) * 2);
  }

  // Present filter: the page's override, else the producer's, else the tier's ('bilinear' on software).
  _filter(f) {
    if (this.filterOverride >= 0) return this.filterOverride;
    return f === FILTER.AUTO && this.preset.filter === 'bilinear' ? FILTER.BILINEAR : f;
  }

  _present(w) {
    const u = this.u32, b = this.backend, h = this.h;
    const flags = u[w + 5];
    const filter = this._filter((flags >> PRESENT.FILTER_SHIFT) & 3);
    b.present(u[w], u[w + 1], u[w + 2], u[w + 3], u[w + 4], !!(flags & PRESENT.KEEP_ASPECT), u[w + 6] / 1000, filter, this.sharpness);
    this._frameDone();
  }

  // Frame accounting after a present (PRESENT, or WG_PRESENT of a webgpu.h producer).
  _frameDone() {
    const b = this.backend, h = this.h;
    Atomics.add(h, H.SUBMITTED, 1);
    Atomics.notify(h, H.SUBMITTED);
    const t0 = performance.now();
    const prev = this.lastPresent || t0;
    this.lastPresent = t0;
    // GPU time of the frame: the queue's busy time since the previous frame's work ended (backend.gpuBusyMs counts
    // every submit, done in order). Timing only the present (submit -> done) missed the work submitted earlier in
    // the frame (the PS2 GS submits ~100 compute dispatches before it), and a GPU-bound game looked like a slow
    // producer to the dynamic resolution.
    const timed = b.gpuBusyMs !== undefined;
    const draws = b.stats.draws - (this.lastDraws || 0);
    this.lastDraws = b.stats.draws;
    b.workDone().then(() => {
      const now = performance.now();
      const frameMs = t0 - prev;
      let gpuMs = now - t0;
      if (timed) { gpuMs = Math.max(0, b.gpuBusyMs - (this.busyAtDone || 0)); this.busyAtDone = b.gpuBusyMs; }
      Atomics.add(h, H.PRESENTED, 1);
      Atomics.notify(h, H.PRESENTED);
      h[H.GPU_MS] = Math.round(this.dynres.gpuMs * 100);
      h[H.FRAME_MS] = Math.round(this.dynres.frameMs * 100);
      this.stats.present(now, draws);
      if (this.dynres.frame(gpuMs, frameMs)) {
        h[H.SCALE] = Math.round(this.dynres.scale * 100);
        this._publishSize();
        this.post({ type: 'scale', scale: this.dynres.scale });
        this._saveScale();
      }
      if (now - this.stats.t0 >= 1000) this._report(now);
    });
  }

  _report(now) {
    const s = this.stats.take(now), b = this.backend.stats;
    this.post({ type: 'stats', fps: +s.fps.toFixed(1), worstMs: Math.round(s.worstMs), slow: s.slow,
      draws: Math.round(s.drawsPerFrame), gpuMs: +this.dynres.gpuMs.toFixed(2), frameMs: +this.dynres.frameMs.toFixed(2),
      scale: this.dynres.scale, refresh: this.h[H.REFRESH] / 100, skipped: b.skipped, pipelines: b.pipelines,
      binds: b.binds, uploadsKB: Math.round(b.uploadBytes / 1024), texKB: Math.round((b.texBytes || 0) / 1024), errors: this.errors, backend: this.backend.name,
      // GPU memory held by the game's buffers and textures (driver overhead aside): check it against a phone's budget.
      vramMB: this.backend.vramBytes !== undefined ? Math.round(this.backend.vramBytes / 1048576) : undefined, staged: b.staged || 0,
      // Worker time spent decoding and encoding commands, and queue submits, since the last report.
      execMs: Math.round(this.busyMs || 0), submits: b.submits || 0, dispatches: b.dispatches || 0,
      // bind groups created since the last report (each one is a Vulkan descriptor set on Android: too many = device lost)
      groupsMade: b.groupsMade || 0, writes: b.uploads || 0,
      profile: this.backend.takeProfile ? this.backend.takeProfile() : undefined, ops: this._takeOps() });
    b.uploadBytes = 0; b.texBytes = 0; b.groupsMade = 0; b.uploads = 0; b.submits = 0; b.dispatches = 0; b.staged = 0; this.busyMs = 0;
  }

  _takeOps() {
    if (!this.opMs) return undefined;
    const names = this.opNames ||= Object.fromEntries(Object.entries(OP).map(([k, v]) => [v, k]));
    const top = Object.entries(this.opMs).sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([op, ms]) => `${names[op] || op} ${ms.toFixed(1)}`);
    this.opMs = {};
    return top.join(', ');
  }

  async deviceLost(reason) {
    if (this.recovering) return;
    this.recovering = true;
    this.error(`device lost: ${reason}`);
    const h = this.h;
    Atomics.and(h, H.STATUS, ~ST.READY);
    Atomics.or(h, H.STATUS, ST.DEVICE_LOST);
    try { this.backend.destroy(); } catch { /* ignore */ }
    try {
      await this._createBackend();
      Atomics.add(h, H.EPOCH, 1);
      Atomics.or(h, H.STATUS, ST.DEVICE_LOST); // stays set until the producer clears it (see docs/03)
      Atomics.notify(h, H.STATUS);
      Atomics.notify(h, H.EPOCH);
      this.post({ type: 'device-lost', recovered: true, epoch: h[H.EPOCH] });
    } catch (e) {
      this.post({ type: 'device-lost', recovered: false, reason: e.message });
    }
    this.recovering = false;
  }

  setOptions(o) {
    if (o.profileOps !== undefined) this.opMs = o.profileOps ? {} : null;
    if (o.filter !== undefined) this.filterOverride = o.filter === null ? -1 : (FILTER_NAMES[o.filter] ?? -1);
    if (typeof o.sharpness === 'number') this.sharpness = o.sharpness;
    if (o.scale) {
      const { min = this.dynres.min, max = this.dynres.max, value } = o.scale;
      this.dynres.setBounds(min, max);
      if (typeof value === 'number') { this.dynres.scale = Math.min(this.dynres.max, Math.max(this.dynres.min, value)); this._saveScale(); }
      this.h[H.SCALE] = Math.round(this.dynres.scale * 100);
      this.h[H.SCALE_MIN] = Math.round(this.dynres.min * 100);
      this.h[H.SCALE_MAX] = Math.round(this.dynres.max * 100);
    }
    if (o.dynres !== undefined) this.dynres.enabled = !!o.dynres;
    if (o.targetMs > 0) this.dynres.targetMs = o.targetMs; // a game known to draw 30 pictures/s: its GPU budget is 33 ms
    if (o.profile !== undefined && this.backend.setProfile) this.backend.setProfile(!!o.profile);
    if (o.profileTop !== undefined) this.backend.profileTop = o.profileTop | 0;
    if (o.steps !== undefined) {
      this.dynres.setSteps(o.steps);
      this.h[H.SCALE] = Math.round(this.dynres.scale * 100);
      this.post({ type: 'scale', scale: this.dynres.scale });
    }
    // Battery fell under 20 % (or the charger came back): narrow or restore the scale range.
    if (o.powerSave !== undefined && !o.scale && !(this.opts.scale && this.opts.scale.max) && o.powerSave !== this.preset.powerSave) {
      this.preset.powerSave = !!o.powerSave;
      const full = Math.min(this.preset.fullMax ??= this.preset.maxScale, this.scaleLimit);
      const max = o.powerSave ? Math.min(full, powerSaveCap({ ...this.preset, maxScale: full })) : full;
      this.dynres.setBounds(this.dynres.min, max);
      this.h[H.SCALE] = Math.round(this.dynres.scale * 100);
      this.h[H.SCALE_MAX] = Math.round(max * 100);
      this.post({ type: 'scale', scale: this.dynres.scale, powerSave: !!o.powerSave });
    }
  }

  stop() {
    this.running = false;
    this.stopped = true;
    clearTimeout(this.watchdog);
    this._saveScale();
  }

  _saveScale() {
    if (!this.cache) return;
    this.cache.setMeta({ scale: this.dynres.scale });
    this.cache.save();
  }
}

export { TIER };
