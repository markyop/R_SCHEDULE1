// PlayEngine page API.
//
//   import { PlayEngine } from './playengine/playengine.js';
//   const engine = await PlayEngine.create({
//     canvas,                         // the game's <canvas>
//     memory: Module.wasmMemory,      // shared WebAssembly.Memory of the port (pthreads build)
//     ringOffset: Module._pe_ring_ptr(),   // where the C side called pe_ring_init()
//     gameId: 'mpo',                  // per-game warm cache + settings key
//     pipelines: 'pipelines.json',   // supported games: the shipped pipeline list, all compiled before READY
//     onWarm: ({ done, total }) => {},  // its compile progress, for the boot screen
//     nativeWidth: 480,               // console's native width (bounds the max scale)
//     // license: domain lock, shared by every port — omit for the baked CONFIG, false to disable,
//     // or { publicKey, licenseUrl, fallbackDomains } to override. See js/pe_license.js and docs/11-protection.md.
//   });
//   engine.on('stats', s => ...);     // fps, gpuMs, scale, draws ... every second
//
// JS producers can instead let PlayEngine allocate the ring:
//   const engine = await PlayEngine.create({ canvas, ringBytes: 8 << 20 });
//   const w = engine.writer();        // RingWriter (js/pe_writer.js)
import { probeFormFactor, probeBattery, tierPreset, canvasSize, decideTier, wantsPowerSave } from './pe_tier.js';
import { RingWriter } from './pe_writer.js';
import { Executor } from './pe_executor.js';
import { H, ST, TIER } from './pe_protocol.js';
import { enforceLicense } from './pe_license.js';
import './pe_focus.js';

export { RingWriter };
export * from './pe_protocol.js';

const here = new URL('.', import.meta.url);

function offscreenSupport() {
  // Worker rendering needs OffscreenCanvas with WebGPU or WebGL2 (Safari < 17 lacks WebGL2 there).
  if (typeof OffscreenCanvas === 'undefined' || !HTMLCanvasElement.prototype.transferControlToOffscreen) return false;
  if (navigator.gpu) return true;
  try { return !!new OffscreenCanvas(1, 1).getContext('webgl2'); } catch { return false; }
}

// The worker, its modules loaded. A file that did not arrive (a network that drops) is asked again, 4 tries: the canvas
// can be given away once only, so it must not go to a worker that never starts.
async function startWorker(url) {
  for (let left = 3; ; left--) {
    const worker = new Worker(url, { type: 'module', name: 'playengine-gpu' });
    const error = await new Promise((res) => {
      worker.onmessage = (ev) => { if (ev.data.type === 'loaded') res(null); };
      worker.onerror = (ev) => { ev.preventDefault(); res(ev.message || 'PlayEngine worker failed to load'); };
      setTimeout(() => res(null), 10000); // slow, or an older pe_worker.js from a cache: it takes its messages once loaded
    });
    if (!error) return worker;
    worker.terminate();
    if (!left) throw new Error(error);
    await new Promise((res) => setTimeout(res, 500 * (4 - left)));
  }
}

export class PlayEngine {
  // opts: see the header comment and docs/04-integration.md
  static async create(opts) {
    const e = new PlayEngine(opts);
    await e._start();
    return e;
  }

  constructor(opts) {
    if (typeof SharedArrayBuffer === 'undefined' || !crossOriginIsolated) {
      throw new Error('PlayEngine needs cross-origin isolation (COOP: same-origin, COEP: require-corp)');
    }
    this.opts = { workerUrl: new URL('pe_worker.js', here), ...opts };
    this.canvas = opts.canvas;
    this.listeners = {};
    // boot screens: compile progress ({ done, total }) arrives before create() resolves
    if (opts.onWarm) this.on('warm', opts.onWarm);
    this.form = probeFormFactor();
    if (opts.memory && opts.ringOffset !== undefined) {
      this.ringBuffer = opts.memory instanceof WebAssembly.Memory ? opts.memory.buffer : opts.memory;
      this.ringOffset = opts.ringOffset;
      this._ownRing = false;
    } else {
      const bytes = opts.ringBytes || (8 << 20);
      this.ringBuffer = new SharedArrayBuffer(bytes);
      this.ringOffset = 0;
      this._writer = new RingWriter(this.ringBuffer, 0, bytes, true);
      this._ownRing = true;
    }
    this.header = new Int32Array(this.ringBuffer, this.ringOffset, H.WORDS);
  }

  on(type, fn) { (this.listeners[type] ||= []).push(fn); return this; }
  _emit(m) {
    for (const fn of this.listeners[m.type] || []) fn(m);
    for (const fn of this.listeners['*'] || []) fn(m);
  }

  writer() {
    if (!this._writer) this._writer = new RingWriter(this.ringBuffer, this.ringOffset, 0, false);
    return this._writer;
  }

  async _start() {
    // Domain lock (anti-theft): verified once, before the canvas is transferred and the GPU starts, so it costs
    // nothing per frame. Throws on a non-licensed host; pass license: false to disable. See js/pe_license.js.
    await enforceLicense(this.opts.license);
    await probeBattery(this.form);
    // Size the canvas before the context exists, from a provisional tier (the GPU refines it later).
    const provisional = tierPreset(this.opts.tier || decideTier(this.form, 'unknown'), this.opts.preset || {}, this.form);
    this.preset = provisional;
    const [cw, ch] = this._canvasSize(provisional);
    this.canvas.width = cw; this.canvas.height = ch;

    const execOpts = {
      ring: this.ringBuffer, ringOffset: this.ringOffset, memory: this.opts.memory || null,
      form: this.form, gameId: this.opts.gameId, backend: this.opts.backend || 'auto', tier: this.opts.tier,
      scale: this.opts.scale, filter: this.opts.filter, sharpness: this.opts.sharpness,
      pipelineMiss: this.opts.pipelineMiss, dynres: this.opts.dynres, nativeWidth: this.opts.nativeWidth,
      wgpu: this.opts.wgpu, // webgpu.h producer: the scale sizes its surface (pe_tier.js surfacePreset)
      preset: this.opts.preset, powerPreference: this.opts.powerPreference,
      compressedTextures: this.opts.compressedTextures, // false: decode BC on upload as on a phone (testing)
      spirv: this.opts.spirv, // true (or the converter's URL): accept SPIR-V shaders (WebGPU)
      // the supported game's pipeline list (URL or array, from exportPipelines()): compiled before READY
      pipelines: typeof this.opts.pipelines === 'string' ? new URL(this.opts.pipelines, location.href).href : this.opts.pipelines,
      precompile: this.opts.precompile,
      warmScale: this.opts.warmScale, // 1, 2, 3...: before READY only this scale's pipelines (pe_executor.js splitByScale)
    };
    const forceMain = this.opts.thread === 'main';
    if (!forceMain && offscreenSupport()) {
      const off = this.canvas.transferControlToOffscreen();
      this.worker = await startWorker(this.opts.workerUrl);
      const ready = new Promise((res, rej) => {
        this.worker.onmessage = (ev) => {
          const m = ev.data;
          if (m.type === 'ready') res(m.info);
          else if (m.type === 'fatal' || m.type === 'failed') rej(new Error(m.message || (m.reasons || []).join('; ')));
          this._emit(m);
        };
        this.worker.onerror = (ev) => rej(new Error(ev.message || 'PlayEngine worker failed to load'));
      });
      this.worker.postMessage({ type: 'init', opts: { ...execOpts, canvas: off } }, [off]);
      this.info = await ready;
      this.thread = 'worker';
    } else {
      this.exec = new Executor((m) => this._emit(m));
      this.info = await this.exec.init({ ...execOpts, canvas: this.canvas });
      this.thread = 'main';
    }
    this.preset = this.info.preset;
    this._watchSize();
    this._watchVisibility();
    this._keepRunningUnfocused();
    this._watchBattery();
    this._keepScreenOn();
    this._emit({ type: 'ready', info: this.info });
  }

  _send(m, transfer) {
    if (this.worker) this.worker.postMessage(m, transfer || []);
    else if (this.exec) {
      if (m.type === 'resize') this.exec.resize(m.width, m.height);
      else if (m.type === 'visibility') this.exec.setHidden(m.hidden);
      else if (m.type === 'options') this.exec.setOptions(m.options);
      else if (m.type === 'memory') this.exec.attachMemory(m.memory);
      else if (m.type === 'stop') this.exec.stop();
    }
  }

  _canvasSize(preset) {
    const r = this.canvas.getBoundingClientRect();
    const cssW = r.width || this.canvas.clientWidth || 960, cssH = r.height || this.canvas.clientHeight || 544;
    return canvasSize(cssW, cssH, devicePixelRatio || 1, preset);
  }

  _watchSize() {
    const apply = () => {
      const [w, h] = this._canvasSize(this.preset);
      if (w !== this._w || h !== this._h) { this._w = w; this._h = h; this._send({ type: 'resize', width: w, height: h }); }
    };
    this._ro = new ResizeObserver(apply);
    this._ro.observe(this.canvas);
    this._onDpr = () => apply();
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener?.('change', this._onDpr, { once: true });
    apply();
  }

  // Phones and tablets: follow the battery during play (power save under 20 %, off when charging).
  async _watchBattery() {
    if (!navigator.getBattery) return;
    try {
      const b = await navigator.getBattery();
      const update = () => {
        this.form.battery = { charging: b.charging, level: b.level };
        const save = wantsPowerSave(this.form);
        if (save !== this._powerSave) { this._powerSave = save; this._send({ type: 'options', options: { powerSave: save } }); }
      };
      this._powerSave = wantsPowerSave(this.form);
      b.addEventListener('levelchange', update);
      b.addEventListener('chargingchange', update);
    } catch { /* not exposed (Safari, Firefox) */ }
  }

  // The game never pauses because the page lost focus: pe_focus.js does it (pages load it first in <head>; the
  // import above is the fallback). Opt out: pauseOnBlur: true.
  _keepRunningUnfocused() {
    window.__peFocusGuard.off = this.opts.pauseOnBlur === true;
  }

  // Phones dim and lock the screen during play without touch input (driving with a gamepad, cutscenes): hold a
  // screen wake lock while the page is shown; the browser drops it when the page hides, so take it again on return.
  // Opt out: keepScreenOn: false.
  _keepScreenOn() {
    if (this.opts.keepScreenOn === false || !navigator.wakeLock) return;
    const take = () => {
      if (document.hidden || this._lock || this._stopped) return;
      navigator.wakeLock.request('screen').then((l) => {
        this._lock = l;
        l.addEventListener('release', () => { this._lock = null; });
      }, () => { /* refused (no user gesture yet, power saver): try again on the next visibility change */ });
    };
    this._onWake = take;
    document.addEventListener('visibilitychange', take);
    take();
  }

  _watchVisibility() {
    this._onVis = () => this._send({ type: 'visibility', hidden: document.hidden });
    document.addEventListener('visibilitychange', this._onVis);
    window.addEventListener('pe-visibility', this._onVis); // what pe_focus.js sends instead
  }

  // Shared memory grew or was replaced (some builds hand a new buffer after growth).
  attachMemory(memory) { this._send({ type: 'memory', memory }); }

  // { filter: 'auto'|'sharp'|'bilinear'|'nearest'|null, sharpness: 0..1, scale: {min,max,value}, dynres: bool,
  //   steps: [1, 2, 3] for producers that render only at those scales (see DynRes.setSteps) }
  setOptions(options) { this._send({ type: 'options', options }); }

  // Every pipeline this game has used on this device plus its shipped list: save the result as the game's
  // pipelines.json (PlayEngine.create({ pipelines: 'pipelines.json' })) so every first visit is precompiled.
  exportPipelines() {
    if (this.exec) return Promise.resolve(this.exec.cache.list());
    return new Promise((res) => {
      const fn = (m) => { this.listeners.pipelines = this.listeners.pipelines.filter((f) => f !== fn); res(m.list); };
      this.on('pipelines', fn);
      this.worker.postMessage({ type: 'exportPipelines' });
    });
  }

  get status() { return Atomics.load(this.header, H.STATUS); }
  get backend() { return this.info.backend; }
  get tier() { return this.info.tierName; }
  get renderScale() { return Atomics.load(this.header, H.SCALE) / 100; }
  get isPhone() { return this.info.tier === TIER.PHONE; }

  stop() {
    this._stopped = true;
    this._send({ type: 'stop' });
    if (this._onWake) document.removeEventListener('visibilitychange', this._onWake);
    this._lock?.release().catch(() => {});
    this._ro?.disconnect();
    document.removeEventListener('visibilitychange', this._onVis);
    window.removeEventListener('pe-visibility', this._onVis);
    setTimeout(() => this.worker?.terminate(), 200);
  }
}

export { ST };
