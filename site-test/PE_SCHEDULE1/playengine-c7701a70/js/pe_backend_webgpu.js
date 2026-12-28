// PlayEngine WebGPU backend.
//
// Design points (each one fixes a problem the PlayTab ports hit separately):
// - Explicit bind group layouts parsed from the WGSL, with a dynamic offset on the
//   uniform buffer: one bind group per (uniform buffer, textures, samplers) set,
//   reused across draws whose uniforms only move in the buffer.
// - Pipelines are always built with createRenderPipelineAsync (never a synchronous
//   compile on the GPU process's main thread, which froze RDR for 11.5 s), deduplicated
//   by content, and prebuilt at start-up from the warm cache.
// - Draws that would fail validation (pipeline/pass format mismatch, missing vertex or
//   index buffer, texture both sampled and attached) are skipped and counted instead
//   of poisoning the whole command buffer (Kenshi's "one bad draw drops the frame").
// - Scissors are clamped to the target. Uploads of odd sizes are padded.
// - Readbacks are asynchronous (mapAsync), copied into guest memory, then fenced.
import { BUF, TEX, FMT, SMP, ADDR, P0, BLEND, BOP, CMP, SOP, VFMT, PASS, BIND, FEAT, TIER, WG_LIMITS, WG_FEATURES } from './pe_protocol.js';
import { PRESENT_WGSL, effectiveFilter, fitRect } from './pe_shaders.js';
import { hashString, hashWords } from './pe_cache.js';
import { BC, isBC, bcRows, decodeBC } from './pe_bc.js';

const TEX_FORMATS = {
  [FMT.RGBA8]: 'rgba8unorm', [FMT.BGRA8]: 'bgra8unorm', [FMT.R8]: 'r8unorm', [FMT.RG8]: 'rg8unorm',
  [FMT.RGBA16F]: 'rgba16float', [FMT.R32F]: 'r32float', [FMT.R32U]: 'r32uint', [FMT.RGBA32U]: 'rgba32uint',
  [FMT.DEPTH24]: 'depth24plus', [FMT.DEPTH24_STENCIL8]: 'depth24plus-stencil8', [FMT.DEPTH32F]: 'depth32float',
  [FMT.RGB10A2]: 'rgb10a2unorm', [FMT.R16U]: 'r16uint', [FMT.RG32F]: 'rg32float',
  [FMT.BC1]: 'bc1-rgba-unorm', [FMT.BC2]: 'bc2-rgba-unorm', [FMT.BC3]: 'bc3-rgba-unorm', [FMT.BC4]: 'bc4-r-unorm',
  [FMT.BC5]: 'bc5-rg-unorm', [FMT.BC7]: 'bc7-rgba-unorm',
};
const BYTES_PER_PIXEL = {
  [FMT.RGBA8]: 4, [FMT.BGRA8]: 4, [FMT.R8]: 1, [FMT.RG8]: 2, [FMT.RGBA16F]: 8, [FMT.R32F]: 4, [FMT.R32U]: 4,
  [FMT.RGBA32U]: 16, [FMT.DEPTH32F]: 4, [FMT.RGB10A2]: 4, [FMT.R16U]: 2, [FMT.RG32F]: 8,
};
const DEPTH_FORMATS = { 1: 'depth24plus', 2: 'depth24plus-stencil8', 3: 'depth32float' };
const TOPOLOGY = ['triangle-list', 'triangle-strip', 'line-list', 'line-strip', 'point-list'];
const CULL = ['none', 'front', 'back'];
const FACTORS = ['zero', 'one', 'src', 'one-minus-src', 'src-alpha', 'one-minus-src-alpha', 'dst', 'one-minus-dst',
  'dst-alpha', 'one-minus-dst-alpha', 'src-alpha-saturated', 'constant', 'one-minus-constant'];
const OPS = ['add', 'subtract', 'reverse-subtract', 'min', 'max'];
const COMPARE = ['never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always'];
const STENCIL_OPS = ['keep', 'zero', 'replace', 'invert', 'increment-clamp', 'decrement-clamp', 'increment-wrap', 'decrement-wrap'];
const VERTEX_FORMATS = {
  [VFMT.F32]: 'float32', [VFMT.F32X2]: 'float32x2', [VFMT.F32X3]: 'float32x3', [VFMT.F32X4]: 'float32x4',
  [VFMT.UNORM8X4]: 'unorm8x4', [VFMT.UINT8X4]: 'uint8x4', [VFMT.SINT16X2]: 'sint16x2', [VFMT.SINT16X4]: 'sint16x4',
  [VFMT.UNORM16X2]: 'unorm16x2', [VFMT.UNORM16X4]: 'unorm16x4', [VFMT.UINT32]: 'uint32', [VFMT.UINT32X2]: 'uint32x2',
  [VFMT.F16X2]: 'float16x2', [VFMT.F16X4]: 'float16x4', [VFMT.SNORM16X2]: 'snorm16x2', [VFMT.SNORM16X4]: 'snorm16x4',
  [VFMT.SINT32]: 'sint32', [VFMT.UINT32X4]: 'uint32x4', [VFMT.SNORM16]: 'snorm16', [VFMT.SINT16]: 'sint16',
  [VFMT.UNORM8]: 'unorm8', [VFMT.UNORM8X2]: 'unorm8x2', [VFMT.UNORM8X4_BGRA]: 'unorm8x4-bgra',
};
const ADDRESS = ['clamp-to-edge', 'repeat', 'mirror-repeat'];

// @group(0) @binding(N) var<...> name : type;  -> [{binding, space, type}]
export function parseWgslBindings(code) {
  const out = [];
  const re = /@group\(\s*0\s*\)\s*@binding\(\s*(\d+)\s*\)\s*var\s*(<[^>]*>)?\s*(\w+)\s*:\s*([^;]+);|@binding\(\s*(\d+)\s*\)\s*@group\(\s*0\s*\)\s*var\s*(<[^>]*>)?\s*(\w+)\s*:\s*([^;]+);/g;
  let m;
  while ((m = re.exec(code))) {
    const binding = +(m[1] ?? m[5]);
    const space = (m[2] ?? m[6] ?? '').replace(/[<>\s]/g, '');
    const type = (m[4] ?? m[8]).trim();
    out.push({ binding, space, type });
  }
  return out.sort((a, b) => a.binding - b.binding);
}

function layoutEntry(b, visibility) {
  const e = { binding: b.binding, visibility };
  if (b.space.startsWith('uniform')) e.buffer = { type: 'uniform', hasDynamicOffset: true };
  else if (b.space.startsWith('storage')) e.buffer = { type: /read_write/.test(b.space) ? 'storage' : 'read-only-storage' };
  else if (/^sampler_comparison/.test(b.type)) e.sampler = { type: 'comparison' };
  else if (/^sampler/.test(b.type)) e.sampler = { type: 'filtering' };
  else if (/^texture_storage_2d/.test(b.type)) {
    const fm = /<\s*(\w+)\s*,\s*(\w+)/.exec(b.type);
    e.storageTexture = { format: fm ? fm[1] : 'rgba8unorm', access: fm && fm[2] === 'read' ? 'read-only' : fm && fm[2] === 'read_write' ? 'read-write' : 'write-only' };
  } else if (/^texture_depth/.test(b.type)) e.texture = { sampleType: 'depth' };
  else if (/^texture/.test(b.type)) {
    const st = /<\s*(\w+)/.exec(b.type);
    const t = st ? st[1] : 'f32';
    e.texture = { sampleType: t === 'u32' ? 'uint' : t === 'i32' ? 'sint' : (b.unfilterable ? 'unfilterable-float' : 'float') };
  }
  if (e.texture) {
    if (/cube/.test(b.type)) e.texture.viewDimension = 'cube';
    else if (/2d_array/.test(b.type)) e.texture.viewDimension = '2d-array';
    else if (/^texture_3d/.test(b.type)) e.texture.viewDimension = '3d';
  }
  // Writable storage is not allowed in the vertex stage.
  if (e.buffer?.type === 'storage' || e.storageTexture) e.visibility &= ~GPUShaderStage.VERTEX;
  return e;
}

// Optional text after CREATE_COMPUTE / CREATE_PIPELINE: "entry;NAME=value;..." (compute: entry point and
// override constants) or "vs;fs" (render: entry points). Empty fields keep the defaults.
function wordsText(words, at) {
  if (at >= words.length) return '';
  const len = words[at] >>> 0;
  return len ? new TextDecoder().decode(new Uint8Array(Uint32Array.from(words.slice(at + 1)).buffer, 0, len)) : '';
}

// Index of a pipeline's optional text in its words ([P0, P1, P2, nbuf, strides..., nattr, (attr, offset)...]).
function pipelineTextAt(words) {
  let k = 4 + (words[3] >>> 0);
  return k + 1 + 2 * (words[k] >>> 0);
}

// Bind group entries for an explicit bind list; uniform buffers take dynamic offsets when the layout says so.
function bindEntries(res, binds, dynamicUniform) {
  const entries = [], objs = [];
  for (const b of binds) {
    const o = res.get(b.id);
    if (!o) return { missing: b.id };
    objs.push(o);
    if (b.kind === BIND.UNIFORM || b.kind === BIND.STORAGE || b.kind === BIND.STORAGE_READ) {
      const dyn = dynamicUniform && b.kind === BIND.UNIFORM;
      entries.push({ binding: b.binding, resource: { buffer: o.gpu, offset: dyn ? 0 : b.offset, size: b.size || undefined } });
    } else if (b.kind === BIND.SAMPLER) entries.push({ binding: b.binding, resource: o.gpu });
    else entries.push({ binding: b.binding, resource: b.kind === BIND.TEXTURE ? o.sampleView : o.view });
  }
  return { entries, objs };
}
const bindKey = (binds, dynamicUniform) => binds.map((b) =>
  `${b.binding}.${b.kind}.${b.id}.${dynamicUniform && b.kind === BIND.UNIFORM ? '' : b.offset}.${b.size}`).join('|');

const align = (n, a) => Math.ceil(n / a) * a;
// Bind group caches: a scene can use more than 2000 different input sets per frame (Sly 1's Muggshot's Turf: every object has
// its own buffer). Clearing the whole cache at a small cap rebuilt every group every frame (5 fps): the cap is large and only
// the oldest quarter goes when it is reached.
const GROUP_CAP = 16384;
function capGroups(map, cap = GROUP_CAP) {
  if (map.size < cap) return;
  let n = map.size >> 2;
  for (const k of map.keys()) { map.delete(k); if (--n <= 0) break; }
}
const NO_OFFSETS = [];
// What the open render pass has been given, to filter repeated set* calls.
const newApplied = () => ({ pipeline: null, vb: [], vo: [], ib: null, io: -1, if: '', group: null, off: -1, offs: null,
  one: [0], vp: [], sc: [], bc: [], sref: -1 });
const PROF_MAX = 2048; // dispatches timed per submit while profiling
const STAGING_BYTES = 4 << 20; // buffer writes staged into the open encoder, per submit

export class WebGPUBackend {
  constructor(exec) {
    this.exec = exec;     // for counters, logging, memory access, cache
    this.name = 'webgpu';
    this.res = new Map();
    // Bumped when a resource some bind group names is destroyed or re-created: the "same as last time" fast paths
    // (render and dispatch) hold a group without looking it up, so they check this first.
    this.groupEpoch = 0;
    this.pipelinesByKey = new Map(); // content key -> {promise, pipeline}
    this.gpuBusyMs = 0; this.gpuDoneAt = 0;
    this.vramBytes = 0; // buffers and textures alive, for the stats (phones run out of memory, not of GPU time)
    this.encoderAt = 0; // when the open encoder was created: the executor submits it once it is ~2 ms old
    this.stats = { draws: 0, skipped: 0, binds: 0, pipelines: 0, uploads: 0, uploadBytes: 0, texBytes: 0, submits: 0, dispatches: 0, staged: 0 };
  }

  static async available() {
    if (typeof navigator === 'undefined' || !navigator.gpu) return false;
    try { return !!(await navigator.gpu.requestAdapter()); } catch { return false; }
  }

  async init(canvas, { powerPreference = 'high-performance' } = {}) {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference });
    if (!adapter) throw new Error('no WebGPU adapter');
    const want = ['texture-compression-bc', 'texture-compression-etc2', 'texture-compression-astc',
      'float32-filterable', 'timestamp-query', ...Object.values(WG_FEATURES)];
    const requiredFeatures = want.filter((f) => adapter.features.has(f));
    const L = adapter.limits;
    // Every limit the adapter offers (the Xbox 360 renderer binds its 512 MiB shared memory as one storage buffer and
    // wants more textures, samplers and color bytes per sample than the defaults).
    const requiredLimits = {};
    for (const k in L) if (typeof L[k] === 'number') requiredLimits[k] = L[k];
    this.adapter = adapter;
    this.device = await adapter.requestDevice({ requiredFeatures, requiredLimits });
    this.device.addEventListener('uncapturederror', (e) => this.exec.error('webgpu: ' + e.error.message));
    this.device.lost.then((info) => { if (!this.destroyed) this.exec.deviceLost(info.message || info.reason); });
    this.canvas = canvas;
    this.context = canvas.getContext('webgpu');
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({ device: this.device, format: this.format, alphaMode: 'opaque' });

    const info = adapter.info || (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo() : {});
    this.gpuInfo = { vendor: info.vendor, architecture: info.architecture, device: info.device,
      description: info.description, fallback: !!adapter.isFallbackAdapter || !!info.isFallbackAdapter,
      maxTex: L.maxTextureDimension2D,
      limits: WG_LIMITS.map((k) => Math.min(Number(this.device.limits[k]) || 0, 0xFFFFFFFF)) };
    this.features = FEAT.COMPUTE | FEAT.STORAGE_TEXTURE |
      (adapter.features.has('float32-filterable') ? FEAT.FLOAT32_FILTER : 0) |
      (adapter.features.has('texture-compression-bc') ? FEAT.BC : 0) |
      (adapter.features.has('texture-compression-etc2') ? FEAT.ETC2 : 0) |
      (adapter.features.has('texture-compression-astc') ? FEAT.ASTC : 0) |
      (adapter.features.has('timestamp-query') ? FEAT.TIMESTAMP : 0);
    for (const [k, name] of Object.entries(WG_FEATURES)) if (this.device.features.has(name)) this.features |= FEAT[k];
    this.uniformAlign = this.device.limits.minUniformBufferOffsetAlignment;
    // GPU time per submit (dynamic resolution): two timestamps around each command buffer, written by empty compute
    // passes at its start and end. Without timestamp-query, the queue's busy time stands in (see submit).
    if (this.device.features.has('timestamp-query')) {
      this.tsSet = this.device.createQuerySet({ type: 'timestamp', count: 2 });
      this.tsResolve = this.device.createBuffer({ size: 256, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
      this.tsPool = [];
    }

    // Dummies for unbound slots.
    this.dummyUniform = this.device.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.dummyTex = this.device.createTexture({ size: [1, 1], format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    this.device.queue.writeTexture({ texture: this.dummyTex }, new Uint8Array([0, 0, 0, 255]), { bytesPerRow: 4 }, [1, 1]);
    this.dummyView = this.dummyTex.createView();
    this.dummySampler = this.device.createSampler();

    this._initPresent();
    this.readbackPool = [];
    this.encoder = null;
    this.pass = null;
    this.resetPassState();
    return { features: this.features, maxTex: L.maxTextureDimension2D, gpuInfo: this.gpuInfo };
  }

  _initPresent() {
    const d = this.device;
    const module = d.createShaderModule({ code: PRESENT_WGSL });
    this.presentLayout = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ] });
    this.presentPipeline = d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.presentLayout] }),
      vertex: { module, entryPoint: 'vs_main' },
      fragment: { module, entryPoint: 'fs_main', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
    });
    this.presentUniform = d.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.presentSampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.presentBinds = new Map();
  }

  destroy() {
    this.destroyed = true;
    try { this.device.destroy(); } catch { /* ignore */ }
  }

  // Every encoder use other than a dispatch goes through here, so it closes the compute pass that
  // consecutive dispatches share.
  get enc() {
    this._endCompute();
    if (!this.encoder) {
      this.encoder = this.device.createCommandEncoder();
      this.encoderAt = performance.now();
      if (this.tsSet) this.encoder.beginComputePass({ timestampWrites: { querySet: this.tsSet, beginningOfPassWriteIndex: 0 } }).end();
    }
    return this.encoder;
  }
  _endCompute() {
    if (!this.cpass) return;
    this.cpass.end();
    this.cpass = null;
  }

  // GPU time per compute pipeline (setOptions({ profile: true })): the stats report the heaviest ones. Splitting
  // every dispatch into its own pass costs a little, so the totals are a little above the normal frame's.
  setProfile(on) {
    if (!on || !this.device.features.has('timestamp-query')) { this.prof = null; return; }
    if (this.prof) return;
    this.prof = { set: this.device.createQuerySet({ type: 'timestamp', count: 2 * PROF_MAX }), n: 0, labels: [],
      resolve: this.device.createBuffer({ size: 16 * PROF_MAX, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
      pool: [], totals: new Map(), work: [] };
  }
  _profResolve() {
    const prof = this.prof, n = prof.n;
    this.encoder.resolveQuerySet(prof.set, 0, 2 * n, prof.resolve, 0);
    const buf = prof.pool.pop() || this.device.createBuffer({ size: 16 * PROF_MAX, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.encoder.copyBufferToBuffer(prof.resolve, 0, buf, 0, 16 * n);
    const labels = prof.labels.slice(0, n), work = prof.work.slice(0, n);
    prof.n = 0;
    prof.work.length = 0;
    return { prof, buf, labels, work };
  }
  _profRead({ prof, buf, labels, work }) {
    buf.mapAsync(GPUMapMode.READ).then(() => {
      const t = new BigUint64Array(buf.getMappedRange(), 0, 2 * labels.length);
      labels.forEach((l, i) => {
        const ns = Number(t[2 * i + 1] - t[2 * i]);
        if (!(ns >= 0 && ns < 1e9)) return;
        const e = prof.totals.get(l) || [0, 0, 0, 0, 0, 0];
        e[0] += ns / 1e6; e[1]++;
        if (work && work[i]) for (let k = 0; k < 4; k++) e[2 + k] += work[i][k];
        prof.totals.set(l, e);
      });
      buf.unmap();
      if (prof.pool.length < 8) prof.pool.push(buf); else buf.destroy();
    }, () => {});
  }
  // The heaviest pipelines since the last call: [label, ms, passes, draws, vertices, pipelines, bind groups].
  takeProfile(top = this.profileTop || 12) {
    if (!this.prof) return undefined;
    const all = [...this.prof.totals].map(([l, [ms, n, ...work]]) => [l, +ms.toFixed(2), n, ...work]).sort((a, b) => b[1] - a[1]);
    const list = all.slice(0, top);
    // Last row: every timed pass and copy together, so the untimed GPU gap (gpuMs minus this) shows.
    // Then the same per kind (render passes, compute passes, copies).
    for (const [name, test] of [['ALL', () => true], ['ALL render', (l) => l.startsWith('R ')],
      ['ALL compute', (l) => !l.startsWith('R ') && !l.startsWith('copy ')], ['ALL copy', (l) => l.startsWith('copy ')]]) {
      const sum = all.filter((e) => test(e[0])).reduce((s, e) => { for (let k = 1; k < e.length; k++) s[k] += e[k]; return s; }, [name, 0, 0, 0, 0, 0, 0]);
      sum[1] = +sum[1].toFixed(2);
      list.push(sum);
    }
    this.prof.totals.clear();
    return list;
  }

  _order() { if (this.encoder && !this.pass) this.submit(); }

  submit() {
    if (this.pass) return; // never split an open pass
    this._endCompute();
    if (this.encoder) {
      let ts = null;
      if (this.tsSet) {
        this.encoder.beginComputePass({ timestampWrites: { querySet: this.tsSet, endOfPassWriteIndex: 1 } }).end();
        this.encoder.resolveQuerySet(this.tsSet, 0, 2, this.tsResolve, 0);
        ts = this.tsPool.pop() || this.device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        this.encoder.copyBufferToBuffer(this.tsResolve, 0, ts, 0, 16);
      }
      const prof = this.prof && this.prof.n ? this._profResolve() : null;
      this.device.queue.submit([this.encoder.finish()]);
      this.stats.submits++;
      if (prof) this._profRead(prof);
      if (ts) {
        ts.mapAsync(GPUMapMode.READ).then(() => {
          const t = new BigUint64Array(ts.getMappedRange());
          const ns = Number(t[1] - t[0]);
          ts.unmap();
          if (this.tsPool.length < 16) this.tsPool.push(ts); else ts.destroy();
          if (ns > 0 && ns < 1e9) this.gpuBusyMs += ns / 1e6;
        }, () => {});
      } else this.timeQueue();
      this.encoder = null;
      this.stagingAt = 0; // queue order: later writes to the staging buffer run after the copies just submitted
      if (this.garbage) { const g = this.garbage; this.garbage = null; for (const o of g) this._free(o); }
    }
  }

  // ---- resources ----
  _put(id, obj) {
    const old = this.res.get(id);
    if (old) { this._free(old); this._dropGroups(old); }
    this.res.set(id, obj);
  }
  // Bind groups are cached by resource ids: when an id is re-created or destroyed, groups naming it would
  // still hold the old GPU object (a destroyed texture fails validation and drops the frame). Each resource lists
  // the cached groups that name it (map, key, group), and only those are dropped: emptying every cache on any
  // destroy rebuilt every group of a game that streams textures, each frame.
  _track(objs, map, key, group) {
    for (const o of objs) {
      let r = o.groups;
      if (!r) r = o.groups = [];
      else if (r.length > (o.groupsMax || 3 * 4096)) { // groups evicted by the caches' caps: keep the live ones
        const live = [];
        for (let i = 0; i < r.length; i += 3) if (r[i].get(r[i + 1]) === r[i + 2]) live.push(r[i], r[i + 1], r[i + 2]);
        r = o.groups = live;
        o.groupsMax = Math.max(3 * 4096, 2 * live.length);   // an object in many live groups (a shared buffer) is not filtered at every new one
      }
      r.push(map, key, group);
    }
  }
  _dropGroups(o) {
    const r = o.groups;
    if (!r) return;
    for (let i = 0; i < r.length; i += 3) if (r[i].get(r[i + 1]) === r[i + 2]) r[i].delete(r[i + 1]);
    o.groups = null;
    this.groupEpoch++;
    if (this.cur) this.cur.bindDirty = true;
  }

  _free(o) {
    if (o.bytes) { this.vramBytes -= o.bytes; o.bytes = 0; }
    // A resource the open encoder uses must live until that encoder is submitted.
    if (this.encoder) { (this.garbage ||= []).push(o); return; }
    try {
      if (o.kind === 'buffer') o.gpu.destroy();
      else if (o.kind === 'texture') o.gpu.destroy();
    } catch { /* ignore */ }
  }
  get(id, kind) {
    const o = this.res.get(id);
    if (!o || (kind && o.kind !== kind)) return null;
    return o;
  }

  createBuffer(id, size, usage) {
    let u = GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    if (usage & BUF.VERTEX) u |= GPUBufferUsage.VERTEX;
    if (usage & BUF.INDEX) u |= GPUBufferUsage.INDEX;
    if (usage & BUF.UNIFORM) u |= GPUBufferUsage.UNIFORM;
    if (usage & BUF.STORAGE) u |= GPUBufferUsage.STORAGE;
    const gpu = this.device.createBuffer({ size: align(Math.max(4, size), 4), usage: u });
    this._put(id, { kind: 'buffer', gpu, size, usage, gen: 0, bytes: gpu.size });
    this.vramBytes += gpu.size;
  }

  // A write to a buffer while commands recorded before it are still in the open encoder: those commands must see
  // the old contents. Instead of submitting the encoder (one GPU submit per write, with its timestamp queries), the
  // bytes go to a staging buffer and the encoder copies them in its own order. Staging space is reused after the
  // next submit; a write that does not fit submits first.
  _stagedWrite(b, offset, bytes) {
    const n = bytes.length;
    if (!this.staging) {
      this.staging = this.device.createBuffer({ size: STAGING_BYTES, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      this.stagingAt = 0;
    }
    if (n > STAGING_BYTES / 4 || this.stagingAt + n > STAGING_BYTES) return false;
    this.device.queue.writeBuffer(this.staging, this.stagingAt, bytes);
    this.enc.copyBufferToBuffer(this.staging, this.stagingAt, b.gpu, offset, n);
    this.stagingAt += align(n, 4);
    return true;
  }

  writeBuffer(id, offset, bytes) {
    const b = this.get(id, 'buffer');
    if (!b) return this.exec.error(`writeBuffer: no buffer ${id}`);
    if (offset & 3) return this.exec.error(`writeBuffer: offset ${offset} not a multiple of 4`);
    if (offset + bytes.length > b.gpu.size) return this.exec.error(`writeBuffer: ${offset}+${bytes.length} past buffer ${id}`);
    if (bytes.length & 3) {
      const tmp = new Uint8Array(align(bytes.length, 4));
      tmp.set(bytes);
      bytes = tmp;
    }
    // Queue writes run before the encoder they follow is submitted: draws recorded earlier must see the old
    // contents, as in the command stream, so the write is staged into the encoder (or the encoder submitted when
    // staging is full). Inside a render pass only fresh ranges may be written: those go straight to the queue.
    this.stats.uploads++; this.stats.uploadBytes += bytes.length;
    if (this.encoder && !this.pass) {
      if (this._stagedWrite(b, offset, bytes)) { this.stats.staged++; return; }
      this.submit();
    }
    this.device.queue.writeBuffer(b.gpu, offset, bytes);
  }

  createTexture(id, w, h, fmt, flags, mips, layers = 1) {
    let bc = 0, bcNative = false;
    if (isBC(fmt)) {
      // Sampled as they are where the GPU has BC (desktop); else an uncompressed texture the uploads are decoded into.
      bc = fmt;
      bcNative = this.device.features.has('texture-compression-bc') && this.exec.opts.compressedTextures !== false;
      if (bcNative) { w = align(Math.max(1, w), 4); h = align(Math.max(1, h), 4); flags = 0; }
      else {
        if (BC[fmt].noDecoder) this.exec.warnOnce('bc7', 'BC7 texture on a GPU without BC: left blank (no decoder)');
        fmt = BC[fmt].out;
      }
    }
    const format = TEX_FORMATS[fmt];
    if (!format) return this.exec.error(`createTexture: bad format ${fmt}`);
    const depth = fmt === FMT.DEPTH24 || fmt === FMT.DEPTH24_STENCIL8 || fmt === FMT.DEPTH32F;
    let usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC;
    if ((flags & TEX.RENDER) || depth) usage |= GPUTextureUsage.RENDER_ATTACHMENT;
    if (flags & TEX.STORAGE) usage |= GPUTextureUsage.STORAGE_BINDING;
    if (fmt === FMT.DEPTH24 || fmt === FMT.DEPTH24_STENCIL8) usage &= ~(GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC);
    const max = this.device.limits.maxTextureDimension2D;
    w = Math.min(Math.max(1, w), max); h = Math.min(Math.max(1, h), max);
    const cube = !!(flags & TEX.CUBE), volume = !!(flags & TEX.VOLUME) && !depth;
    layers = cube ? 6 : Math.max(1, layers | 0);
    const gpu = this.device.createTexture({ size: [w, h, layers], format, usage, mipLevelCount: Math.max(1, mips),
      dimension: volume ? '3d' : '2d' });
    const view = gpu.createView({ dimension: cube ? 'cube' : volume ? '3d' : layers > 1 ? '2d-array' : '2d' });
    const sampleView = fmt === FMT.DEPTH24_STENCIL8 ? gpu.createView({ aspect: 'depth-only' }) : view;
    const bpp = bcNative ? BC[bc].block / 16 : BYTES_PER_PIXEL[fmt] || 4;
    const bytes = Math.round(w * h * layers * bpp * (mips > 1 ? 4 / 3 : 1));
    // Render passes draw into layer 0 / mip 0 of a 2D view.
    const renderView = (cube || volume || layers > 1) && (usage & GPUTextureUsage.RENDER_ATTACHMENT)
      ? gpu.createView({ dimension: '2d', baseArrayLayer: 0, arrayLayerCount: 1, mipLevelCount: 1 }) : null;
    this._put(id, { kind: 'texture', gpu, view, sampleView, renderView, w, h, layers, fmt, format, depth,
      stencil: fmt === FMT.DEPTH24_STENCIL8, bpp, bytes, bc, bcNative,
      dim: cube ? 'cube' : volume ? '3d' : layers > 1 ? '2d-array' : '2d' });
    this.vramBytes += bytes;
  }

  // z, depth: the first layer (or slice) and how many, each `rows` rows of bytesPerRow apart.
  writeTexture(id, x, y, w, h, bytes, bytesPerRow, mip, z = 0, depth = 1) {
    const t = this.get(id, 'texture');
    if (!t) return this.exec.error(`writeTexture: no texture ${id}`);
    if (t.depth && t.fmt !== FMT.DEPTH32F) return this.exec.error('writeTexture: depth24 cannot be written');
    if (this.pass) this.exec.warnOnce('texinpass', 'writeTexture inside a pass: draws already recorded in it see the new texels');
    this._order();
    if (t.bc) {
      if (t.bcNative) {
        // Copy extents in whole blocks (the texture's mip sizes are rounded up to blocks too).
        this.device.queue.writeTexture({ texture: t.gpu, origin: [x, y, z], mipLevel: mip }, bytes,
          { bytesPerRow, rowsPerImage: bcRows(h) }, [align(w, 4), align(h, 4), depth]);
      } else if (!BC[t.bc].noDecoder) {
        const slice = bytesPerRow * bcRows(h);
        for (let i = 0; i < depth; i++) {
          const px = decodeBC(t.bc, bytes.subarray(i * slice, (i + 1) * slice), w, h, bytesPerRow);
          this.device.queue.writeTexture({ texture: t.gpu, origin: [x, y, z + i], mipLevel: mip }, px,
            { bytesPerRow: w * BC[t.bc].channels, rowsPerImage: h }, [w, h, 1]);
        }
      }
      this.stats.uploads++; this.stats.uploadBytes += bytes.length; this.stats.texBytes += bytes.length;
      return;
    }
    this.device.queue.writeTexture({ texture: t.gpu, origin: [x, y, z], mipLevel: mip }, bytes,
      { bytesPerRow, rowsPerImage: h }, [w, h, depth]);
    this.stats.uploads++; this.stats.uploadBytes += bytes.length; this.stats.texBytes += bytes.length;
  }

  createSampler(id, flags, minLod, maxLod) {
    const lin = (b) => (flags & b ? 'linear' : 'nearest');
    const desc = {
      magFilter: lin(SMP.MAG_LINEAR), minFilter: lin(SMP.MIN_LINEAR), mipmapFilter: lin(SMP.MIP_LINEAR),
      addressModeU: ADDRESS[(flags >> SMP.U_SHIFT) & 3] || 'clamp-to-edge',
      addressModeV: ADDRESS[(flags >> SMP.V_SHIFT) & 3] || 'clamp-to-edge',
      addressModeW: ADDRESS[(flags >> SMP.W_SHIFT) & 3] || 'clamp-to-edge',
    };
    const cmp = (flags >> SMP.COMPARE_SHIFT) & 15, aniso = (flags >> SMP.ANISO_SHIFT) & 31;
    if (cmp) desc.compare = COMPARE[cmp - 1];
    // Anisotropy costs bandwidth: phones and tablets keep it off, computers are capped at 4.
    if (aniso > 1 && (flags & 7) === 7 && (this.exec.tier === TIER.LAPTOP || this.exec.tier === TIER.DESKTOP)) desc.maxAnisotropy = Math.min(aniso, 4);
    if (minLod !== undefined) { desc.lodMinClamp = Math.max(0, minLod); desc.lodMaxClamp = Math.max(desc.lodMinClamp, maxLod); }
    const gpu = this.device.createSampler(desc);
    this._put(id, { kind: 'sampler', gpu, linear: !!(flags & (SMP.MAG_LINEAR | SMP.MIN_LINEAR)), compare: !!cmp });
  }

  createShader(id, src) {
    if (!src.wgsl) {
      this._put(id, { kind: 'shader', missing: true, src });
      return this.exec.error(`shader ${id}: no WGSL source (WebGL2-only shader on WebGPU)`);
    }
    // A module already made from the same WGSL (at start-up, by the precompiled pipelines) is used again: parsing it
    // a second time as the game creates the shader cost a few ms per stage at a level's start.
    const compile = (code) => {
      const h = hashString(code);
      this.modules ||= new Map();
      const had = this.modules.get(h);
      if (had && had.code === code) return had.module;
      const m = this.device.createShaderModule({ code });
      this.modules.set(h, { code, module: m });
      m.getCompilationInfo?.().then((ci) => {
        for (const e of ci.messages) if (e.type === 'error') this.exec.error(`shader ${id}: ${e.lineNum}:${e.linePos} ${e.message}`);
      });
      return m;
    };
    // src.fsWgsl: a vertex and a fragment stage from two modules (SPIR-V stages are translated one by one); the
    // layout is the union of both modules' bindings.
    const module = src.module || compile(src.wgsl);
    const fsModule = src.fsWgsl ? (src.fsModuleObj || compile(src.fsWgsl)) : null;
    let binds = parseWgslBindings(src.wgsl);
    if (src.fsWgsl) {
      const byBinding = new Map(binds.map((b) => [b.binding, b]));
      for (const b of parseWgslBindings(src.fsWgsl)) if (!byBinding.has(b.binding)) byBinding.set(b.binding, b);
      binds = [...byBinding.values()].sort((a, b) => a.binding - b.binding);
    }
    // r32float & co cannot be filtered: a texture declared next to no filtering sampler stays filterable here;
    // games that sample float32 textures should declare them texture_2d<f32> and use textureLoad (see docs/05).
    const vis = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    let layout = null;
    try {
      layout = this.device.createBindGroupLayout({ entries: binds.map((b) => layoutEntry(b, vis)) });
    } catch (e) { this.exec.error(`shader ${id}: layout ${e.message}`); }
    const hasCompute = /@compute/.test(src.wgsl);
    const hash = src.fsWgsl ? hashString(src.fsWgsl, hashString(src.wgsl)) : hashString(src.wgsl);
    this._put(id, { kind: 'shader', module, fsModule, binds, layout, src: { wgsl: src.wgsl, vs: src.vs, fs: src.fs, fsWgsl: src.fsWgsl },
      hash, hasCompute,
      hasUniform: binds.some((b) => b.space.startsWith('uniform')),
      pipelineLayout: layout ? this.device.createPipelineLayout({ bindGroupLayouts: [layout] }) : 'auto' });
  }

  _pipelineDesc(shader, words) {
    const [p0, p1, p2] = words;
    let k = 3;
    const nbuf = words[k++];
    const buffers = [];
    for (let i = 0; i < nbuf; i++) {
      const w = words[k++] >>> 0;
      buffers.push({ arrayStride: w & 0x7fffffff, stepMode: w & 0x80000000 ? 'instance' : 'vertex', attributes: [] });
    }
    const nattr = words[k++];
    for (let i = 0; i < nattr; i++) {
      const a = words[k++], off = words[k++];
      const loc = a & 0xff, fmt = (a >> 8) & 0xff, buf = (a >> 16) & 0xff;
      if (!buffers[buf]) continue;
      buffers[buf].attributes.push({ shaderLocation: loc, format: VERTEX_FORMATS[fmt] || 'float32x4', offset: off });
    }
    // Text 'vs;fs;v:NAME=value;f:NAME=value': entry points, then override constants of each stage.
    const [vsName, fsName, ...defs] = wordsText(words, k).split(';');
    const vs = vsName || 'vs_main', fs = fsName || 'fs_main';
    const consts = { v: {}, f: {} };
    const opt = {};
    for (const d of defs) {
      const i = d.indexOf('=');
      if (i > 2 && (d[0] === 'v' || d[0] === 'f') && d[1] === ':') consts[d[0]][d.slice(2, i).trim()] = Number(d.slice(i + 1));
      else if (i > 0) opt[d.slice(0, i).trim()] = Number(d.slice(i + 1));
    }
    const colorFmt = (p0 >> P0.COLOR_FMT_SHIFT) & 15;
    const depthFmt = (p0 >> P0.DEPTH_FMT_SHIFT) & 15;
    const desc = {
      layout: shader.pipelineLayout,
      vertex: { module: shader.module, entryPoint: vs, buffers },
      primitive: {
        topology: TOPOLOGY[(p0 >> P0.TOPO_SHIFT) & 7] || 'triangle-list',
        cullMode: CULL[(p0 >> P0.CULL_SHIFT) & 3] || 'none',
        frontFace: p0 & P0.FRONT_CW ? 'cw' : 'ccw',
      },
    };
    const topo = desc.primitive.topology;
    if (topo === 'triangle-strip' || topo === 'line-strip') {
      // 'strip=16' / 'strip=32': indexed strips restart at 0xffff / 0xffffffff (the format of the index buffer).
      if (opt.strip) desc.primitive.stripIndexFormat = opt.strip === 32 ? 'uint32' : 'uint16';
    }
    if (Object.keys(consts.v).length) desc.vertex.constants = consts.v;
    if (colorFmt) {
      const target = { format: TEX_FORMATS[colorFmt], writeMask: (p0 >> P0.WRITE_MASK_SHIFT) & 15 };
      if (p0 & P0.BLEND) {
        target.blend = {
          color: { srcFactor: FACTORS[p1 & 31], dstFactor: FACTORS[(p1 >> 5) & 31], operation: OPS[(p1 >> 10) & 7] },
          alpha: { srcFactor: FACTORS[(p1 >> 13) & 31], dstFactor: FACTORS[(p1 >> 18) & 31], operation: OPS[(p1 >> 23) & 7] },
        };
        for (const c of [target.blend.color, target.blend.alpha]) {
          if (c.operation === 'min' || c.operation === 'max') { c.srcFactor = 'one'; c.dstFactor = 'one'; }
        }
      }
      desc.fragment = { module: shader.fsModule || shader.module, entryPoint: fs, targets: [target] };
    } else if (new RegExp(`fn\\s+${fs}\\b`).test(shader.src.fsWgsl || shader.src.wgsl)) {
      desc.fragment = { module: shader.fsModule || shader.module, entryPoint: fs, targets: [] };
    }
    if (desc.fragment && Object.keys(consts.f).length) desc.fragment.constants = consts.f;
    if (depthFmt) {
      const ds = {
        format: DEPTH_FORMATS[depthFmt],
        depthWriteEnabled: !!(p0 & P0.DEPTH_WRITE),
        depthCompare: COMPARE[(p0 >> P0.DEPTH_CMP_SHIFT) & 7],
      };
      if ((p0 & P0.STENCIL) && depthFmt === 2) {
        const face = { compare: COMPARE[p2 & 7], failOp: STENCIL_OPS[(p2 >> 3) & 7],
          depthFailOp: STENCIL_OPS[(p2 >> 6) & 7], passOp: STENCIL_OPS[(p2 >> 9) & 7] };
        ds.stencilFront = face; ds.stencilBack = face;
        ds.stencilReadMask = (p2 >> 12) & 0xff;
        ds.stencilWriteMask = (p2 >> 20) & 0xff;
      }
      // 'bias=N;slope=F;clamp=F': polygon offset (constant in depth units, slope factor, largest offset).
      if (opt.bias || opt.slope) { ds.depthBias = opt.bias | 0; ds.depthBiasSlopeScale = opt.slope || 0; ds.depthBiasClamp = opt.clamp || 0; }
      desc.depthStencil = ds;
    }
    return { desc, colorFmt, depthFmt, nbuf };
  }

  // A vertex-stage shader joined to another shader's fragment stage (pipeline text "module=ID"): one record per
  // pair, so bind groups and the layout are shared by every pipeline of the pair.
  _pair(vsShader, fsId) {
    const fsShader = this.get(fsId, 'shader');
    if (!fsShader || fsShader.missing) return null;
    const key = `${vsShader.hash}:${fsShader.hash}`;
    this.pairs ||= new Map();
    let pair = this.pairs.get(key);
    if (!pair) {
      this.createShader(-1, { wgsl: vsShader.src.wgsl, module: vsShader.module, fsWgsl: fsShader.src.wgsl, fsModuleObj: fsShader.module });
      pair = this.res.get(-1);
      this.res.delete(-1);
      this.pairs.set(key, pair);
    }
    return pair;
  }

  // words: [P0, P1, P2, nbuf, ...] (without id and shader)
  createPipeline(id, shaderId, words, fromCache = false) {
    let shader = this.get(shaderId, 'shader');
    if (!shader || shader.missing) return this.exec.error(`pipeline ${id}: no shader ${shaderId}`);
    const at = pipelineTextAt(words), text = wordsText(words, at);
    const m = /(?:^|;)module=(\d+)/.exec(text);
    if (m && !shader.fsModule) {
      shader = this._pair(shader, +m[1]);
      if (!shader) return this.exec.error(`pipeline ${id}: no fragment shader ${m[1]}`);
    }
    // The key must be the same from one run to the next, or the precompiled pipelines are never found: the pixel
    // shader's id in "module=ID" depends on the order the game loads things, and the pair is already in shader.hash.
    const key = `${shader.hash}:${hashWords(words.slice(0, at))}:${hashString(text.replace(/(^|;)module=\d+/, '$1'))}`;
    let entry = this.pipelinesByKey.get(key);
    if (!entry) {
      const { desc, colorFmt, depthFmt, nbuf } = this._pipelineDesc(shader, words);
      entry = { pipeline: null, failed: false, colorFmt, depthFmt, nbuf };
      const t0 = performance.now();
      entry.promise = this.device.createRenderPipelineAsync(desc).then((p) => {
        entry.pipeline = p;
        this.stats.pipelines++;
        this.exec.pipelineBuilt(performance.now() - t0, fromCache);
      }, (e) => { entry.failed = true; this.exec.error(`pipeline ${id}: ${e.message}`); });
      this.pipelinesByKey.set(key, entry);
      if (!fromCache) this.exec.cache.remember(key, shader.src, words, 'render');
    }
    if (id) this._put(id, { kind: 'pipeline', entry, shader, words });
    return entry.promise;
  }

  // opts: '' = cs_main with an automatic layout (the bind list may name only what the entry point uses).
  // 'entry;NAME=value;...' = that entry point and override constants, with a layout made of every group-0 binding
  // of the module: each dispatch binds all of them, and uniform offsets are dynamic, so one bind group serves
  // every parameter record of a buffer.
  // Compute pipelines are kept by content like render pipelines (warm cache, shipped list): the PS2 GS is all compute,
  // and each of its raster variants took 1-3.7 s to build on a phone when first used in play.
  createCompute(id, shaderId, opts = '', fromCache = false) {
    const shader = this.get(shaderId, 'shader');
    if (!shader || shader.missing) return this.exec.error(`compute ${id}: no shader ${shaderId}`);
    const key = `c:${shader.hash}:${hashString(opts)}`;
    const known = this.pipelinesByKey.get(key);
    if (known) {
      if (!fromCache) this.exec.cache.remember(key, shader.src, [], 'compute', opts);
      if (id) this._put(id, { kind: 'compute', entry: known, shader, groups: new Map() });
      return known.promise;
    }
    const [name, ...defs] = opts.split(';');
    const constants = {};
    for (const d of defs) { const i = d.indexOf('='); if (i > 0) constants[d.slice(0, i).trim()] = Number(d.slice(i + 1)); }
    let layout = 'auto';
    if (opts) {
      try {
        shader.computeLayout ||= this.device.createPipelineLayout({ bindGroupLayouts: [
          this.device.createBindGroupLayout({ entries: shader.binds.map((b) => layoutEntry(b, GPUShaderStage.COMPUTE)) })] });
        layout = shader.computeLayout;
      } catch (e) { return this.exec.error(`compute ${id}: layout ${e.message}`); }
    }
    const entry = { pipeline: null, failed: false, explicit: !!opts, label: opts || 'cs_main' };
    const compute = { module: shader.module, entryPoint: name || 'cs_main' };
    if (defs.length) compute.constants = constants;
    const t0 = performance.now();
    entry.promise = this.device.createComputePipelineAsync({ layout, compute })
      .then((p) => { entry.pipeline = p; this.stats.pipelines++; this.exec.pipelineBuilt(performance.now() - t0, fromCache); },
        (e) => { entry.failed = true; this.exec.error(`compute ${id}: ${e.message}`); });
    this.pipelinesByKey.set(key, entry);
    if (!fromCache) this.exec.cache.remember(key, shader.src, [], 'compute', opts);
    if (id) this._put(id, { kind: 'compute', entry, shader, groups: new Map() });
    return entry.promise;
  }

  destroy_(id) {
    const o = this.res.get(id);
    if (o) { this._free(o); this._dropGroups(o); this.res.delete(id); }
  }

  // ---- passes ----
  resetPassState() {
    this.cur = {
      pipeline: null, pipelineObj: null, vertex: [], index: null, uniform: null,
      tex: new Array(8).fill(null), smp: new Array(8).fill(null), bindDirty: true, boundGroup: null,
      binds: null, bindsKey: '', bindsOffsets: null,
      color: null, depth: null, colorId: 0, depthId: 0, w: 0, h: 0, stencilRef: 0,
      applied: newApplied(),
    };
  }

  beginPass(colorId, depthId, flags, clear, clearDepth, clearStencil) {
    if (this.pass) this.endPass();
    const color = colorId ? this.get(colorId, 'texture') : null;
    const depth = depthId ? this.get(depthId, 'texture') : null;
    if (colorId && !color) return this.exec.error(`beginPass: no colour texture ${colorId}`);
    if (depthId && !depth) return this.exec.error(`beginPass: no depth texture ${depthId}`);
    const desc = { colorAttachments: [] };
    if (color) {
      desc.colorAttachments.push({ view: color.renderView || color.view, loadOp: flags & PASS.CLEAR_COLOR ? 'clear' : 'load', storeOp: 'store',
        clearValue: { r: clear[0], g: clear[1], b: clear[2], a: clear[3] } });
    }
    if (depth) {
      desc.depthStencilAttachment = { view: depth.renderView || depth.view,
        depthLoadOp: flags & PASS.CLEAR_DEPTH ? 'clear' : 'load', depthStoreOp: flags & PASS.DISCARD_DEPTH ? 'discard' : 'store',
        depthClearValue: clearDepth };
      if (depth.stencil) {
        desc.depthStencilAttachment.stencilLoadOp = flags & PASS.CLEAR_STENCIL ? 'clear' : 'load';
        desc.depthStencilAttachment.stencilStoreOp = flags & PASS.DISCARD_DEPTH ? 'discard' : 'store';
        desc.depthStencilAttachment.stencilClearValue = clearStencil;
      }
    }
    this.pass = this.enc.beginRenderPass(desc);
    // Bindings survive passes (like GL state); the encoder state does not, so re-apply lazily. An explicit bind list
    // lasts until the pass ends.
    const c = this.cur;
    c.binds = null; c.bindsKey = ''; c.bindsOffsets = null;
    c.applied = newApplied();
    c.color = color; c.depth = depth; c.colorId = colorId; c.depthId = depthId;
    const ref = color || depth;
    c.w = ref.w; c.h = ref.h;
    c.bindDirty = true; c.boundGroup = null;
  }

  endPass() {
    if (!this.pass) return;
    this.pass.end();
    this.pass = null;
  }

  // Returns a promise when the pipeline is still compiling: 'wait' mode awaits it and calls again; 'skip' mode
  // draws nothing meanwhile.
  setPipeline(id) {
    const p = this.get(id, 'pipeline');
    if (!p) { this.cur.pipelineObj = null; return this.exec.error(`setPipeline: no pipeline ${id}`); }
    if (this.cur.pipelineObj !== p) { this.cur.pipelineObj = p; this.cur.bindDirty = true; }
    this.cur.pipeline = id;
    if (!p.entry.pipeline && !p.entry.failed) return p.entry.promise;
  }
  pipelinePending(id) {
    const p = this.get(id, 'pipeline');
    return p && !p.entry.pipeline && !p.entry.failed;
  }

  setVertex(slot, bufId, offset) {
    const v = this.cur.vertex[slot];
    if (v) { v.id = bufId; v.offset = offset; } else this.cur.vertex[slot] = { id: bufId, offset };
  }
  setIndex(bufId, offset, u32) {
    const i = this.cur.index, format = u32 ? 'uint32' : 'uint16';
    if (i) { i.id = bufId; i.offset = offset; i.format = format; } else this.cur.index = { id: bufId, offset, format };
  }
  setUniform(bufId, offset, size) {
    const u = this.cur.uniform;
    if (!u) { this.cur.uniform = { id: bufId, offset, size }; this.cur.bindDirty = true; return; }
    if (u.id !== bufId || u.size !== size) this.cur.bindDirty = true;
    u.id = bufId; u.offset = offset; u.size = size;
  }
  setTexture(slot, texId, smpId) {
    const c = this.cur;
    if (c.tex[slot] !== texId || c.smp[slot] !== smpId) { c.tex[slot] = texId; c.smp[slot] = smpId; c.bindDirty = true; }
  }
  // Viewport, scissor, blend constant and stencil reference: games set them before every draw, mostly unchanged.
  setViewport(x, y, w, h, mn, mx) {
    if (!this.pass) return;
    w = Math.max(0, w); h = Math.max(0, h); mn = Math.min(1, Math.max(0, mn)); mx = Math.min(1, Math.max(0, mx));
    const v = this.cur.applied.vp;
    if (v[0] === x && v[1] === y && v[2] === w && v[3] === h && v[4] === mn && v[5] === mx) return;
    v[0] = x; v[1] = y; v[2] = w; v[3] = h; v[4] = mn; v[5] = mx;
    this.pass.setViewport(x, y, w, h, mn, mx);
  }
  setScissor(x, y, w, h) {
    if (!this.pass) return;
    const x0 = Math.min(x, this.cur.w), y0 = Math.min(y, this.cur.h);
    w = Math.max(0, Math.min(w, this.cur.w - x0)); h = Math.max(0, Math.min(h, this.cur.h - y0));
    const s = this.cur.applied.sc;
    if (s[0] === x0 && s[1] === y0 && s[2] === w && s[3] === h) return;
    s[0] = x0; s[1] = y0; s[2] = w; s[3] = h;
    this.pass.setScissorRect(x0, y0, w, h);
  }
  setBlendConst(r, g, b, a) {
    if (!this.pass) return;
    const k = this.cur.applied.bc;
    if (k[0] === r && k[1] === g && k[2] === b && k[3] === a) return;
    k[0] = r; k[1] = g; k[2] = b; k[3] = a;
    this.pass.setBlendConstant({ r, g, b, a });
  }
  setStencilRef(ref) {
    if (!this.pass || this.cur.applied.sref === ref) return;
    this.cur.applied.sref = ref;
    this.pass.setStencilReference(ref);
  }

  // SET_BINDS: an explicit bind list replaces the slot convention until the pass ends (or an empty list). Its key and
  // dynamic offsets are worked out here once, not at every draw.
  setBinds(binds) {
    const c = this.cur;
    if (binds.length) {
      binds.sort((a, b) => a.binding - b.binding);
      c.binds = binds;
      c.bindsKey = 'x' + bindKey(binds, true);
      c.bindsOffsets = binds.filter((b) => b.kind === BIND.UNIFORM).map((b) => b.offset);
    } else { c.binds = null; c.bindsKey = ''; c.bindsOffsets = null; }
    c.bindDirty = true;
  }

  _bindGroup(p) {
    const sh = p.shader;
    if (!sh.layout) return null;
    const c = this.cur;
    if (!sh.groups) sh.groups = new Map();
    if (c.binds) {
      const key = c.bindsKey;
      // A bind list may name bindings this shader does not declare (one list for every shader of a port): those
      // are left out, and so are their dynamic offsets.
      sh.bindSet ||= new Set(sh.binds.map((b) => b.binding));
      let binds = c.binds;
      if (binds.some((b) => !sh.bindSet.has(b.binding))) binds = binds.filter((b) => sh.bindSet.has(b.binding));
      c.boundOffsets = binds === c.binds ? c.bindsOffsets : binds.filter((b) => b.kind === BIND.UNIFORM).map((b) => b.offset);
      let g = sh.groups.get(key);
      if (g) return g;
      const { entries, missing, objs } = bindEntries(this.res, binds, true);
      if (missing !== undefined) { this.exec.error(`draw: no resource ${missing}`); return null; }
      try { g = this.device.createBindGroup({ layout: sh.layout, entries }); }
      catch (e) { this.exec.error(`bind group: ${e.message}`); return null; }
      this.stats.groupsMade = (this.stats.groupsMade || 0) + 1;
      capGroups(sh.groups);
      sh.groups.set(key, g);
      this._track(objs, sh.groups, key, g);
      this.stats.binds++;
      return g;
    }
    const u = c.uniform, uid = u ? u.id : 0, usize = u ? u.size : 0;
    // Same inputs as this shader's previous group (the common case: a run of draws with one texture set): no key.
    const L = sh.last, wide = sh.wide ??= sh.binds.some((b) => b.binding > 8);   // a shader with more than 4 textures (slots 4-7)
    if (L && L.epoch === this.groupEpoch && L.uid === uid && L.usize === usize && L.colorId === c.colorId && L.depthId === c.depthId &&
        L.tex[0] === c.tex[0] && L.tex[1] === c.tex[1] && L.tex[2] === c.tex[2] && L.tex[3] === c.tex[3] &&
        L.smp[0] === c.smp[0] && L.smp[1] === c.smp[1] && L.smp[2] === c.smp[2] && L.smp[3] === c.smp[3] &&
        (!wide || (L.tex.every((v, i) => v === c.tex[i]) && L.smp.every((v, i) => v === c.smp[i])))) return L.g;
    // A texture that is also the pass target is replaced by a dummy, so that is part of the key.
    let fb = '';
    for (let i = 0; i < (wide ? 8 : 4); i++) if (c.tex[i] && (c.tex[i] === c.colorId || c.tex[i] === c.depthId)) fb += i;
    const key = `${uid}/${usize}|${c.tex[0]}:${c.smp[0]}|${c.tex[1]}:${c.smp[1]}|${c.tex[2]}:${c.smp[2]}|${c.tex[3]}:${c.smp[3]}|${fb}${wide ? '|' + c.tex.slice(4) + ':' + c.smp.slice(4) : ''}`;
    let g = sh.groups.get(key);
    if (!g) g = this._conventionGroup(sh, key, u, fb);
    if (!g) return null;
    sh.last = { epoch: this.groupEpoch, uid, usize, colorId: c.colorId, depthId: c.depthId, tex: c.tex.slice(), smp: c.smp.slice(), g };
    return g;
  }

  _conventionGroup(sh, key, u, fb) {
    const c = this.cur, entries = [], objs = [];
    for (const b of sh.binds) {
      if (b.space.startsWith('uniform')) {
        const buf = u && this.get(u.id, 'buffer');
        if (buf) objs.push(buf);
        entries.push({ binding: b.binding, resource: buf ? { buffer: buf.gpu, offset: 0, size: Math.max(16, u.size) }
          : { buffer: this.dummyUniform, offset: 0, size: 256 } });
      } else if (b.binding >= 1 && b.binding <= 16) {
        const slot = (b.binding - 1) >> 1;
        if (/^sampler/.test(b.type)) {
          const s = c.smp[slot] && this.get(c.smp[slot], 'sampler');
          if (s) objs.push(s);
          entries.push({ binding: b.binding, resource: s ? s.gpu : this.dummySampler });
        } else {
          const t = c.tex[slot] && this.get(c.tex[slot], 'texture');
          let view = t ? t.sampleView : this.dummyView;
          if (t) objs.push(t);
          if (t && fb.includes(String(slot))) {
            // Sampling the texture being drawn into is a validation error that would drop the frame.
            this.exec.warnOnce('feedback', 'a texture is sampled while it is the pass target: bound a dummy instead (copy it first)');
            view = this.dummyView;
          }
          entries.push({ binding: b.binding, resource: view });
        }
      } else {
        this.exec.warnOnce(`binding${b.binding}`, `binding ${b.binding} is outside the render convention (0-16)`);
        return null;
      }
    }
    let g;
    try { g = this.device.createBindGroup({ layout: sh.layout, entries }); }
    catch (e) { this.exec.error(`bind group: ${e.message}`); return null; }
    this.stats.groupsMade = (this.stats.groupsMade || 0) + 1;
    capGroups(sh.groups);
    sh.groups.set(key, g);
    this._track(objs, sh.groups, key, g);
    this.stats.binds++;
    return g;
  }

  // Applies encoder state; false = skip the draw. Every set* call on the pass is filtered against what the pass
  // already has: a frame of an Xbox or PC game is thousands of draws.
  _prepareDraw(indexed) {
    const c = this.cur, pass = this.pass;
    if (!pass) { this.exec.error('draw outside a pass'); return false; }
    const p = c.pipelineObj;
    if (!p || !p.entry.pipeline) { this.stats.skipped++; return false; }
    const e = p.entry, a = c.applied;
    if (a.pipeline !== e.pipeline) {
      // Format checks: a mismatch would invalidate the whole command buffer. Done once per pipeline change.
      const passColor = c.color ? c.color.fmt : 0;
      const passDepth = c.depth ? (c.depth.fmt === FMT.DEPTH24 ? 1 : c.depth.fmt === FMT.DEPTH24_STENCIL8 ? 2 : 3) : 0;
      if (e.colorFmt !== passColor || e.depthFmt !== passDepth) {
        this.exec.warnOnce(`fmt${e.colorFmt}/${e.depthFmt}/${passColor}/${passDepth}`,
          `draw skipped: pipeline targets colour ${e.colorFmt}/depth ${e.depthFmt}, pass has ${passColor}/${passDepth}`);
        this.stats.skipped++; return false;
      }
      pass.setPipeline(e.pipeline); a.pipeline = e.pipeline; a.group = null;
    }
    for (let i = 0; i < e.nbuf; i++) {
      const v = c.vertex[i];
      const b = v && this.get(v.id, 'buffer');
      if (!b) { this.exec.warnOnce(`vb${i}`, `draw skipped: vertex buffer ${i} not set`); this.stats.skipped++; return false; }
      if (a.vb[i] !== b.gpu || a.vo[i] !== v.offset) { pass.setVertexBuffer(i, b.gpu, v.offset); a.vb[i] = b.gpu; a.vo[i] = v.offset; }
    }
    if (indexed) {
      const ib = c.index && this.get(c.index.id, 'buffer');
      if (!ib) { this.exec.warnOnce('ib', 'indexed draw skipped: no index buffer'); this.stats.skipped++; return false; }
      if (a.ib !== ib.gpu || a.io !== c.index.offset || a.if !== c.index.format) {
        pass.setIndexBuffer(ib.gpu, c.index.format, c.index.offset);
        a.ib = ib.gpu; a.io = c.index.offset; a.if = c.index.format;
      }
    }
    const sh = p.shader;
    if (sh.binds.length) {
      if (c.bindDirty || !c.boundGroup) {
        c.boundGroup = this._bindGroup(p);
        c.bindDirty = false;
      }
      const g = c.boundGroup;
      if (!g) { this.stats.skipped++; return false; }
      if (c.binds) {
        const offs = sh.hasUniform ? c.boundOffsets : NO_OFFSETS;
        if (a.group !== g || a.offs !== offs) { pass.setBindGroup(0, g, offs); a.group = g; a.offs = offs; }
      } else if (sh.hasUniform) {
        const off = c.uniform ? c.uniform.offset : 0;
        if (off % this.uniformAlign) { this.exec.warnOnce('ualign', `uniform offset ${off} not a multiple of ${this.uniformAlign}`); this.stats.skipped++; return false; }
        if (a.group !== g || a.off !== off) { a.one[0] = off; pass.setBindGroup(0, g, a.one); a.group = g; a.off = off; a.offs = null; }
      } else if (a.group !== g) { pass.setBindGroup(0, g); a.group = g; }
    }
    return true;
  }

  draw(count, inst, first, firstInst) {
    if (!this._prepareDraw(false)) return;
    this.pass.draw(count, inst, first, firstInst);
    this.stats.draws++;
  }
  drawIndexed(count, inst, first, base, firstInst) {
    if (!this._prepareDraw(true)) return;
    this.pass.drawIndexed(count, inst, first, base, firstInst);
    this.stats.draws++;
  }

  // binds: the command's words from `at`, n records of (binding, kind, id, offset, size). The PS2 GS dispatches
  // ~20000 times a second with the same resources and only new uniform offsets: when the words match the
  // pipeline's previous dispatch (uniform offsets aside, they are dynamic), its bind group is reused without
  // building a key or any object.
  dispatch(pipelineId, x, y, z, u, at, n) {
    if (this.pass) this.endPass();
    const p = this.get(pipelineId, 'compute');
    if (!p) return this.exec.error(`dispatch: no compute pipeline ${pipelineId}`);
    if (!p.entry.pipeline) { if (!p.entry.failed) return p.entry.promise; return; }
    const dyn = p.entry.explicit;
    let group = p.lastEpoch === this.groupEpoch ? p.lastGroup : undefined;
    const last = p.lastWords, len = n * 5;
    if (group !== undefined && last.length === len) {
      for (let i = 0; i < len; i += 5) {
        if (last[i] !== u[at + i] || last[i + 1] !== u[at + i + 1] || last[i + 2] !== u[at + i + 2] || last[i + 4] !== u[at + i + 4] ||
            (last[i + 3] !== u[at + i + 3] && !(dyn && last[i + 1] === BIND.UNIFORM))) { group = undefined; break; }
      }
    } else group = undefined;
    if (group === undefined) {
      const binds = [];
      for (let i = 0; i < len; i += 5) binds.push({ binding: u[at + i], kind: u[at + i + 1], id: u[at + i + 2], offset: u[at + i + 3], size: u[at + i + 4] });
      const key = bindKey(binds, dyn);
      group = p.groups.get(key) || null;
      if (!group && binds.length) {
        const { entries, missing, objs } = bindEntries(this.res, binds, dyn);
        if (missing !== undefined) return this.exec.error(`dispatch: no resource ${missing}`);
        try { group = this.device.createBindGroup({ layout: p.entry.pipeline.getBindGroupLayout(0), entries }); }
        catch (e) { return this.exec.error(`dispatch bind group: ${e.message}`); }
        this.stats.groupsMade = (this.stats.groupsMade || 0) + 1;
        capGroups(p.groups, 4096);
        p.groups.set(key, group);
        this._track(objs, p.groups, key, group);
        this.stats.binds++;
      }
      p.lastWords = u.slice(at, at + len);
      p.lastGroup = group;
      p.lastEpoch = this.groupEpoch;
      // Where each uniform's offset sits in the words, in binding order (the order of dynamic offsets).
      p.uniformAt = dyn ? binds.map((b, k) => [b.binding, k * 5 + 3, b.kind]).filter((e) => e[2] === BIND.UNIFORM).sort((a, b) => a[0] - b[0]).map((e) => e[1]) : [];
      p.offsets = new Array(p.uniformAt.length);
    }
    // Consecutive dispatches share one compute pass: the next non-dispatch use of the encoder closes it. While
    // profiling, each dispatch gets a pass of its own with timestamps around it (see setProfile).
    const prof = this.prof && this.prof.n < PROF_MAX ? this.prof : null;
    if (prof) {
      this._endCompute();
      const i = prof.n++;
      prof.labels[i] = p.entry.label;
      this.cpass = this.enc.beginComputePass({ timestampWrites: { querySet: prof.set, beginningOfPassWriteIndex: 2 * i, endOfPassWriteIndex: 2 * i + 1 } });
      this.cpassPipeline = null; this.cpassGroup = null;
    } else if (!this.cpass) { this.cpass = this.enc.beginComputePass(); this.cpassPipeline = null; this.cpassGroup = null; }
    const cp = this.cpass;
    if (this.cpassPipeline !== p.entry.pipeline) { cp.setPipeline(p.entry.pipeline); this.cpassPipeline = p.entry.pipeline; this.cpassGroup = null; }
    if (group) {
      // Bound already, with the same offsets: nothing to set (the GS's runs of dispatches with one record).
      let same = this.cpassGroup === group;
      if (dyn) {
        const offs = p.offsets, ua = p.uniformAt;
        for (let k = 0; k < ua.length; k++) { const v = u[at + ua[k]]; if (offs[k] !== v) { offs[k] = v; same = false; } }
        if (!same) cp.setBindGroup(0, group, offs);
      } else if (!same) cp.setBindGroup(0, group);
      this.cpassGroup = group;
    }
    cp.dispatchWorkgroups(x, y, z);
    this.stats.dispatches++;
    if (prof) this._endCompute();
  }

  copyTexture(src, sx, sy, dst, dx, dy, w, h) {
    if (this.pass) return this.exec.error('copyTexture inside a pass (end the pass first)');
    const a = this.get(src, 'texture'), b = this.get(dst, 'texture');
    if (!a || !b) return this.exec.error('copyTexture: missing texture');
    w = Math.min(w, a.w - sx, b.w - dx); h = Math.min(h, a.h - sy, b.h - dy);
    if (w <= 0 || h <= 0) return;
    this.enc.copyTextureToTexture({ texture: a.gpu, origin: [sx, sy] }, { texture: b.gpu, origin: [dx, dy] }, [w, h]);
  }
  copyBuffer(src, so, dst, dof, size) {
    if (this.pass) return this.exec.error('copyBuffer inside a pass');
    const a = this.get(src, 'buffer'), b = this.get(dst, 'buffer');
    if (!a || !b) return this.exec.error('copyBuffer: missing buffer');
    this.enc.copyBufferToBuffer(a.gpu, so, b.gpu, dof, align(size, 4));
  }

  _staging(size) {
    const i = this.readbackPool.findIndex((b) => b.size >= size);
    if (i >= 0) return this.readbackPool.splice(i, 1)[0];
    return this.device.createBuffer({ size: align(size, 256), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  }
  _release(buf) {
    if (this.readbackPool.length < 8) this.readbackPool.push(buf); else buf.destroy();
  }

  // Resolves after guest memory holds the pixels.
  readbackTexture(texId, x, y, w, h, write) {
    if (this.pass) this.endPass();
    const t = this.get(texId, 'texture');
    if (!t) { this.exec.error(`readback: no texture ${texId}`); return Promise.resolve(); }
    if (t.depth && t.fmt !== FMT.DEPTH32F) { this.exec.error('readback: depth24 cannot be read back (use DEPTH32F)'); return Promise.resolve(); }
    w = Math.min(w, t.w - x); h = Math.min(h, t.h - y);
    if (w <= 0 || h <= 0) return Promise.resolve();
    const rowBytes = w * t.bpp, padded = align(rowBytes, 256);
    const staging = this._staging(padded * h);
    this.enc.copyTextureToBuffer({ texture: t.gpu, origin: [x, y], aspect: t.depth ? 'depth-only' : 'all' },
      { buffer: staging, bytesPerRow: padded, rowsPerImage: h }, [w, h]);
    this.submit();
    return staging.mapAsync(GPUMapMode.READ, 0, padded * h).then(() => {
      const src = new Uint8Array(staging.getMappedRange(0, padded * h));
      write(src, padded, rowBytes, h, t.format === 'bgra8unorm');
      staging.unmap();
      this._release(staging);
    }, (e) => { this.exec.error(`readback: ${e.message}`); });
  }

  readbackBuffer(bufId, offset, size, write) {
    if (this.pass) this.endPass();
    const b = this.get(bufId, 'buffer');
    if (!b) { this.exec.error(`readback: no buffer ${bufId}`); return Promise.resolve(); }
    const staging = this._staging(align(size, 4));
    this.enc.copyBufferToBuffer(b.gpu, offset & ~3, staging, 0, align(size, 4));
    this.submit();
    return staging.mapAsync(GPUMapMode.READ, 0, align(size, 4)).then(() => {
      write(new Uint8Array(staging.getMappedRange(0, align(size, 4)), 0, size));
      staging.unmap();
      this._release(staging);
    }, (e) => { this.exec.error(`readback: ${e.message}`); });
  }

  // Queue busy time: each submit runs from when it was sent, or from the end of the one before if the GPU was still
  // on that, to its end (work completes in submit order). Includes the browser's callback delay. Also called after
  // the submits of WG producers (pe_wgpu.js), so the dynamic resolution sees their GPU time.
  timeQueue() {
    const sent = performance.now();
    this.device.queue.onSubmittedWorkDone().then(() => {
      const done = performance.now();
      this.gpuBusyMs += done - Math.max(sent, this.gpuDoneAt);
      this.gpuDoneAt = done;
    });
  }

  workDone() {
    this.submit();
    return this.device.queue.onSubmittedWorkDone();
  }

  present(texId, sx, sy, sw, sh, keepAspect, aspect, filter, sharpness) {
    if (this.pass) this.endPass();
    const t = this.get(texId, 'texture');
    if (!t) { this.exec.error(`present: no texture ${texId}`); return; }
    this.presentTexture(t, sx, sy, sw, sh, keepAspect, aspect, filter, sharpness);
  }

  // t: { sampleView, w, h } (a PlayEngine texture, or a WG producer's offscreen surface).
  presentTexture(t, sx, sy, sw, sh, keepAspect, aspect, filter, sharpness) {
    if (this.pass) this.endPass();
    const cw = this.canvas.width, ch = this.canvas.height;
    const [dx, dy, dw, dh] = fitRect(cw, ch, sw, sh, keepAspect, aspect);
    const mode = effectiveFilter(filter, sw, sh, dw, dh);
    this.device.queue.writeBuffer(this.presentUniform, 0, new Float32Array([sx, sy, sw, sh, t.w, t.h, dw, dh, mode, sharpness, 0, 0]));
    let group = this.presentBinds.get(t);
    if (!group) {
      group = this.device.createBindGroup({ layout: this.presentLayout, entries: [
        { binding: 0, resource: { buffer: this.presentUniform } },
        { binding: 1, resource: t.sampleView },
        { binding: 2, resource: this.presentSampler },
      ] });
      if (this.presentBinds.size > 64) this.presentBinds.clear();
      this.presentBinds.set(t, group);
    }
    const pass = this.enc.beginRenderPass({ colorAttachments: [{ view: this.context.getCurrentTexture().createView(),
      loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    pass.setPipeline(this.presentPipeline);
    pass.setBindGroup(0, group);
    pass.setViewport(dx, dy, dw, dh, 0, 1);
    pass.draw(3);
    pass.end();
    this.submit();
  }

  resize(w, h) { this.canvas.width = w; this.canvas.height = h; }

  // Warm-cache replay: create the shader module and pipeline without ids.
  warm(entry) {
    if ((entry.kind !== 'render' && entry.kind !== 'compute') || !entry.src || !entry.src.wgsl) return null;
    const tmpId = -1 - (this._warmIds = (this._warmIds || 0) + 1);
    this.createShader(tmpId, entry.src);
    const p = entry.kind === 'compute' ? this.createCompute(0, tmpId, entry.opts || '', true) : this.createPipeline(0, tmpId, entry.words, true);
    // Keep the module alive through the pipeline entry; drop the temp id.
    this.res.delete(tmpId);
    return p;
  }
}
