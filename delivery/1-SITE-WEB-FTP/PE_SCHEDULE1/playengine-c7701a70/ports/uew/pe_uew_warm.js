// UEW ports (x64 Windows game -> wasm, its D3D11 calls executed as WebGPU in JS; Leaf it Alone): the game's own "warm" hook, made by PlayEngine.
//
// The game's executor (game.js, `_uewg_*`) asks `window.uewWarm` for a ready device (`gpu`), waits for `ready`, and for every shader, bind layout and
// pipeline it creates it first looks into the maps below and tells us what it used (note*). So:
//   - RECORD: every distinct shader (WGSL text), layout (JSON text) and pipeline (kind, layout, shaders, state) of a run is kept; `list()` exports them
//     as the game's pipelines.json (test runs: node tools/cdp_test.js ... `dump`);
//   - PREWARM: `load(list)` builds all of them on the device in the boot window (before the first game frame): the game then finds a ready pipeline
//     for each draw and never compiles in play (PlayTab rule, every port). `progress` = { done, total } for the boot bar.
// List format v1: { v: 1, shaders: [wgsl], layouts: [json], pipes: [[kind 'r'|'c', layout, vs, ps, rest]] } (indices into shaders / layouts; rest = the state text the
// game keys its pipelines by).
export class UewWarm {
  constructor(adapter, device) {
    this.adapter = adapter; this.device = device;
    this.shaders = new Map();   // wgsl text -> GPUShaderModule (with __code)
    this.layouts = new Map();   // json text -> { pl, bgls, __text }
    this.pipes = new Map();     // key -> { p, wait }
    this.progress = { done: 0, total: 0, errors: 0, ready: false };
    this.seen = { shaders: new Set(), layouts: new Set(), pipes: new Map() };   // what this run used (the export)
    this.emptyLayout = device.createBindGroupLayout({ entries: [] });
    // the features the game gets to know of: its own list (game.js `want`), never `timestamp-query` unless asked (?gpuprof=1): a game that sees it times every
    // pass on the GPU and reads the result back (Potato Please: 4 fps instead of 60)
    const GAME_FEATURES = ['texture-compression-bc', 'texture-compression-bc-sliced-3d', 'float32-filterable', 'float32-blendable', 'rg11b10ufloat-renderable', 'depth32float-stencil8',
      'depth-clip-control', 'indirect-first-instance', 'texture-formats-tier1', 'texture-formats-tier2', 'texture-component-swizzle', 'bgra8unorm-storage', 'dual-source-blending'];
    if (/[?&]gpuprof=1(&|$)/.test(location.search)) GAME_FEATURES.push('timestamp-query');
    this.gpu = Promise.resolve({ adapter, device, features: GAME_FEATURES.filter((f) => device.features.has(f)) });
    this.ready = Promise.resolve();
    this._built = new Set();
  }
  key(kind, lt, vc, pc, rest) { return kind + '\u0001' + lt + '\u0001' + vc + '\u0001' + pc + '\u0001' + rest; }
  noteShader(code) { this.seen.shaders.add(code); }
  noteLayout(text) { this.seen.layouts.add(text); }
  notePipe(kind, lt, vc, pc, rest) {
    const k = this.key(kind, lt, vc, pc, rest);
    if (!this.seen.pipes.has(k)) this.seen.pipes.set(k, [kind, lt, vc, pc, rest]);
  }
  // what this run used, as a list to ship
  list() {
    const shaders = [...this.seen.shaders], layouts = [...this.seen.layouts];
    const si = new Map(shaders.map((s, i) => [s, i])), li = new Map(layouts.map((s, i) => [s, i]));
    const pipes = [];
    for (const [kind, lt, vc, pc, rest] of this.seen.pipes.values()) {
      if (!li.has(lt) || !si.has(vc) || (pc && !si.has(pc))) continue;
      pipes.push([kind, li.get(lt), si.get(vc), pc ? si.get(pc) : -1, rest]);
    }
    return { v: 1, shaders, layouts, pipes };
  }
  _shader(code) {
    let m = this.shaders.get(code);
    if (!m) { m = this.device.createShaderModule({ code }); m.__code = code; this.shaders.set(code, m); }
    return m;
  }
  _layout(text) {
    let lay = this.layouts.get(text);
    if (!lay) {
      const bgls = JSON.parse(text).map((entries) => (entries.length ? this.device.createBindGroupLayout({ entries }) : this.emptyLayout));
      lay = { pl: this.device.createPipelineLayout({ bindGroupLayouts: bgls }), bgls, __text: text };
      this.layouts.set(text, lay);
    }
    return lay;
  }
  // Builds every entry of `list` (v1), a few at a time. Resolves `ready` when all are built or failed. A pipeline that fails is left to the game
  // (it builds it itself when asked: the same error then shows in its own log).
  load(list, { concurrency = 6 } = {}) {
    if (!list || list.v !== 1 || !Array.isArray(list.pipes)) { this.progress.ready = true; return this.ready; }
    const total = list.pipes.length;
    this.progress.total = total; this.progress.done = 0;
    let next = 0;
    const one = async () => {
      while (next < total) {
        const [kind, li, vi, pi, rest] = list.pipes[next++];
        let k = null;
        try {
          const lt = list.layouts[li], vc = list.shaders[vi], pc = pi >= 0 ? list.shaders[pi] : '';
          k = this.key(kind, lt, vc, pc, rest);
          if (!this.pipes.has(k)) {
            const lay = this._layout(lt), vm = this._shader(vc), pm = pc ? this._shader(pc) : null;
            let desc, make;
            if (kind === 'c') {
              desc = { layout: lay.pl, compute: { module: vm, entryPoint: 'main' } };
              make = () => this.device.createComputePipelineAsync(desc);
            } else {
              const d = rest ? JSON.parse(rest) : {};
              desc = { layout: lay.pl, vertex: { module: vm, entryPoint: 'main', buffers: d.buffers },
                fragment: pm ? { module: pm, entryPoint: 'main', targets: d.targets } : undefined,
                primitive: d.primitive, depthStencil: d.depth, multisample: { mask: d.sampleMask >>> 0 } };
              make = () => this.device.createRenderPipelineAsync(desc);
            }
            const e = { p: null, wait: null };
            this.pipes.set(k, e);
            e.wait = make().then((p) => { e.p = p; return p; });
            await e.wait;
          }
        } catch (err) {
          if (k) this.pipes.delete(k);   // not left half made: the game builds it itself
          this.progress.errors++;
          if (this.progress.errors <= 5) console.warn('[uew-warm] ' + (err && err.message || err));
        }
        this.progress.done++;
        if (this.onWarm) this.onWarm(this.progress);
      }
    };
    this.ready = Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, total)) }, one)).then(() => { this.progress.ready = true; if (this.onWarm) this.onWarm(this.progress); });
    return this.ready;
  }
}
