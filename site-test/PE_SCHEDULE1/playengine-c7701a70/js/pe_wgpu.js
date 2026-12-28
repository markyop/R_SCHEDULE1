// WGPU ops (80-111): the WebGPU object model carried over the ring almost one to one, for producers written against
// webgpu.h (Xbox 360 / WebReX, later the Dawn-based Wii ports). The model is playgta5's GPU worker: the game threads
// only write commands, every WebGPU object lives in the executor.
//
// - Creation descriptors travel as JSON (they are rare: textures, views, samplers, layouts, bind groups, pipelines),
//   with PlayEngine ids where WebGPU wants objects. Per-draw commands are plain words.
// - One command encoder is recorded until WG_SUBMIT; ordinary PlayEngine ops (FENCE, READBACK_*) keep queue order.
// - Render pipelines compile asynchronously; WG_SET_PIPELINE waits for one that is not ready (the producer ships its
//   pipelines in a pack created at boot, so this only happens for pipelines missing from the pack).
// - The surface texture is the reserved id SURFACE_ID: it names context.getCurrentTexture() of the current frame.
import { WG } from './pe_protocol.js';

export const SURFACE_ID = WG.SURFACE_ID;
const dec = new TextDecoder();
const BIG = 0x80000000;

export class WgpuDirect {
  constructor(exec, backend) {
    this.exec = exec;
    this.b = backend;
    this.device = backend.device;
    this.obj = new Map();      // id -> GPU object (buffer, texture, view, sampler, module, layouts, bind group, pipeline)
    this.pending = new Map();  // id -> promise of a render / compute pipeline being compiled
    this.enc = null;
    this.pass = null;          // open render pass
    this.cpass = null;         // open compute pass
    this.noPipe = false;       // the last SET_PIPELINE named a pipeline that failed to compile: its draws are skipped
    this.surface = null;       // this frame's canvas texture
    this.surfaceView = null;
    this.offscreen = null;     // { tex, sampleView, w, h }: the surface when it is smaller than the canvas (WG.SURFACE)
    this.meta = new Map();     // id -> short description of textures / views / pipelines, for the GPU profile labels
    this.profLabel = -1;       // index of the open pass's label while profiling (backend.prof, setOptions({ profile }))
    this.profPass = -1;        // the open render pass's profile slot: its draws, vertices, pipelines and bind groups are counted
  }
  _profWork(k, n) { const e = this.b.prof.work[this.profPass]; if (e) { e[0] += k === 0; e[1] += k === 0 ? n : 0; if (k) e[k + 1]++; } }

  // ---- GPU profile (setOptions({ profile: true })): every render / compute pass and copy gets timestamps; the stats
  // report the heaviest kinds (pe_backend_webgpu.js takeProfile). Labels: R <attachments> | C <pipeline> | copy op.
  _profSlot(label) {
    const prof = this.b.prof;
    if (!prof || prof.n >= 2048) return null;
    const i = prof.n++;
    prof.labels[i] = label;
    return { querySet: prof.set, beginningOfPassWriteIndex: 2 * i, endOfPassWriteIndex: 2 * i + 1, i };
  }
  _desc(id) { return id === SURFACE_ID ? 'surface' : (this.meta.get(id) || '?'); }

  _json(u8, off, len) { return JSON.parse(dec.decode(u8.slice(off, off + len))); }
  _get(id) {
    if (id === SURFACE_ID) return this._surfaceTexture();
    const o = this.obj.get(id);
    if (!o) this.exec.error(`wgpu: missing object ${id}`);
    return o;
  }
  _surfaceTexture() {
    if (!this.surface) this.surface = this.offscreen ? this.offscreen.tex : this.b.context.getCurrentTexture();
    return this.surface;
  }
  // WG.SURFACE: the producer's surface size this frame. The canvas size draws straight into the canvas; a smaller one
  // goes to an offscreen texture that PRESENT shows upscaled (device profile and dynamic resolution, pe_tier.js).
  _setSurface(w, h) {
    const c = this.b.canvas;
    if (w === c.width && h === c.height) w = h = 0;
    const o = this.offscreen;
    if (o && o.w === w && o.h === h) return;
    if (!o && !w) return;
    if (o) (this.dead || (this.dead = [])).push(o.tex);
    this.offscreen = null;
    if (w) {
      const tex = this.device.createTexture({ size: [w, h], format: this.b.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
      this.offscreen = { tex, sampleView: tex.createView(), w, h };
    }
    this.surface = null;
    this.surfaceView = null;
  }
  _profResolve() {
    const prof = this.b.prof, n = prof.n;
    this.enc.resolveQuerySet(prof.set, 0, 2 * n, prof.resolve, 0);
    const buf = prof.pool.pop() || this.device.createBuffer({ size: 16 * 2048, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.enc.copyBufferToBuffer(prof.resolve, 0, buf, 0, 16 * n);
    const labels = prof.labels.slice(0, n), work = prof.work.slice(0, n);
    prof.n = 0;
    prof.work.length = 0;
    return { prof, buf, labels, work };
  }
  _encoder() { return this.enc || (this.enc = this.device.createCommandEncoder()); }
  _endPasses() {
    this.profLabel = this.profPass = -1;
    if (this.pass) { this.pass.end(); this.pass = null; }
    if (this.cpass) { this.cpass.end(); this.cpass = null; }
  }

  // ---- creation (JSON descriptors) ----
  _create(kind, id, d) {
    const dev = this.device, R = (x) => (x === undefined || x === null ? x : this._get(x));
    switch (kind) {
      case WG.K_BUFFER: this.obj.set(id, dev.createBuffer(d)); return;
      case WG.K_TEXTURE: {
        const sz = Array.isArray(d.size) ? d.size : [d.size.width, d.size.height || 1, d.size.depthOrArrayLayers || 1];
        this.meta.set(id, `${sz[0]}x${sz[1]}${sz[2] > 1 ? 'x' + sz[2] : ''} ${d.format}${d.sampleCount > 1 ? ' s' + d.sampleCount : ''}`);
        this.obj.set(id, dev.createTexture(d));
        return;
      }
      case WG.K_VIEW: {
        const t = R(d.texture);
        if (!t) return;
        this.meta.set(id, this.meta.get(d.texture));
        delete d.texture;
        this.obj.set(id, t.createView(d));
        return;
      }
      case WG.K_QUERY_SET: this.obj.set(id, dev.createQuerySet(d)); return;
      case WG.K_SAMPLER: this.obj.set(id, dev.createSampler(d)); return;
      case WG.K_SHADER: this.obj.set(id, dev.createShaderModule(d)); return;
      case WG.K_BIND_GROUP_LAYOUT: this.obj.set(id, dev.createBindGroupLayout(d)); return;
      case WG.K_PIPELINE_LAYOUT:
        d.bindGroupLayouts = d.bindGroupLayouts.map((x) => (x ? R(x) : null));
        this.obj.set(id, dev.createPipelineLayout(d));
        return;
      case WG.K_BIND_GROUP:
        d.layout = R(d.layout);
        d.entries = d.entries.map((e) => {
          if (e.buffer !== undefined) return { binding: e.binding, resource: { buffer: R(e.buffer), offset: e.offset || 0, size: e.size } };
          if (e.view !== undefined) return { binding: e.binding, resource: R(e.view) };
          return { binding: e.binding, resource: R(e.sampler) };
        });
        this.obj.set(id, dev.createBindGroup(d));
        return;
      case WG.K_RENDER_PIPELINE: {
        this.meta.set(id, `${d.label || id}`);
        d.layout = d.layout ? R(d.layout) : 'auto';
        d.vertex.module = R(d.vertex.module);
        if (d.fragment) d.fragment.module = R(d.fragment.module);
        const p = dev.createRenderPipelineAsync(d).then((pl) => { this.obj.set(id, pl); this.pending.delete(id); },
          (e) => { this.pending.delete(id); this.exec.error(`wgpu: render pipeline ${id}: ${e.message}`); });
        this.pending.set(id, p);
        this.exec.tail = Promise.all([this.exec.tail, p]);  // a later FENCE completes once it compiled (boot precompile)
        return;
      }
      case WG.K_COMPUTE_PIPELINE: {
        this.meta.set(id, `C ${d.label || id}`);
        d.layout = d.layout ? R(d.layout) : 'auto';
        d.compute.module = R(d.compute.module);
        const p = dev.createComputePipelineAsync(d).then((pl) => { this.obj.set(id, pl); this.pending.delete(id); },
          (e) => { this.pending.delete(id); this.exec.error(`wgpu: compute pipeline ${id}: ${e.message}`); });
        this.pending.set(id, p);
        this.exec.tail = Promise.all([this.exec.tail, p]);  // a later FENCE completes once it compiled (boot precompile)
        return;
      }
      case WG.K_PIPELINE_BGL: {
        // id = getBindGroupLayout(group) of pipeline d.pipeline (after it compiled)
        const take = () => { const pl = this.obj.get(d.pipeline); if (pl) this.obj.set(id, pl.getBindGroupLayout(d.group)); };
        const p = this.pending.get(d.pipeline);
        if (p) return p.then(take);
        take();
        return;
      }
      default: this.exec.error(`wgpu: unknown kind ${kind}`);
    }
  }

  _release(id) {
    const o = this.obj.get(id);
    if (!o) return;
    this.obj.delete(id);
    if (typeof o.destroy === 'function' && (o instanceof GPUBuffer || o instanceof GPUTexture)) {
      // Commands recorded but not submitted may still name it: destroy after the next submit.
      (this.dead || (this.dead = [])).push(o);
    }
  }

  _beginRender(d) {
    this._endPasses();
    const raw = d.colorAttachments.map((a) => (a ? a.view : 0)), rawDepth = d.depthStencilAttachment && d.depthStencilAttachment.view;
    const V = (x) => (x === SURFACE_ID ? (this.surfaceView || (this.surfaceView = this._surfaceTexture().createView())) : this._get(x));
    d.colorAttachments = d.colorAttachments.map((a) => {
      if (!a) return null;
      a.view = V(a.view);
      if (a.resolveTarget !== undefined) a.resolveTarget = V(a.resolveTarget);
      return a;
    });
    if (this.b.prof) {
      const att = d.colorAttachments.map((a, i) => (a ? this._desc(raw[i]) : '-')).join('+');
      const ts = this._profSlot(`R ${att}${rawDepth !== undefined ? ' | ' + this._desc(rawDepth) : ''}`);
      if (ts) { this.profLabel = this.profPass = ts.i; delete ts.i; d.timestampWrites = ts; this.b.prof.work[this.profPass] = [0, 0, 0, 0]; }
    }
    if (d.depthStencilAttachment) d.depthStencilAttachment.view = V(d.depthStencilAttachment.view);
    if (d.occlusionQuerySet) d.occlusionQuerySet = this._get(d.occlusionQuerySet);
    this.pass = this._encoder().beginRenderPass(d);
  }

  _copy(d) {
    this._endPasses();
    const e = this._encoder(), R = (x) => this._get(x);
    if (this.b.prof) {
      const ts = this._profSlot(`copy ${d.op}`);
      if (ts) {
        e.beginComputePass({ timestampWrites: { querySet: ts.querySet, beginningOfPassWriteIndex: ts.beginningOfPassWriteIndex } }).end();
        this._copyOp(d, e, R);
        e.beginComputePass({ timestampWrites: { querySet: ts.querySet, endOfPassWriteIndex: ts.endOfPassWriteIndex } }).end();
        return;
      }
    }
    this._copyOp(d, e, R);
  }
  _copyOp(d, e, R) {
    const tex = (t) => { t.texture = R(t.texture); return t; };
    const buf = (b) => { b.buffer = R(b.buffer); return b; };
    switch (d.op) {
      case 'b2b': e.copyBufferToBuffer(R(d.src), d.srcOffset, R(d.dst), d.dstOffset, d.size); return;
      case 'b2t': e.copyBufferToTexture(buf(d.src), tex(d.dst), d.size); return;
      case 't2b': e.copyTextureToBuffer(tex(d.src), buf(d.dst), d.size); return;
      case 't2t': e.copyTextureToTexture(tex(d.src), tex(d.dst), d.size); return;
      case 'clear': e.clearBuffer(R(d.buffer), d.offset, d.size); return;
      case 'resolve': e.resolveQuerySet(R(d.set), d.first, d.count, R(d.dst), d.offset); return;
      default: this.exec.error(`wgpu: unknown copy ${d.op}`);
    }
  }

  submit() {
    this._endPasses();
    if (this.enc) {
      const prof = this.b.prof && this.b.prof.n ? this._profResolve() : null;
      this.device.queue.submit([this.enc.finish()]);
      if (prof) this.b._profRead(prof);
      this.enc = null;
      this.b.stats.submits++;
      this.b.timeQueue();  // GPU time for the dynamic resolution
    }
    if (this.dead) { for (const o of this.dead) o.destroy(); this.dead = null; }
  }

  // Returns a promise when the ring must wait (pipeline compiling).
  exec_(op, w, n) {
    const ex = this.exec, u = ex.u32, f = ex.f32, u8 = ex.u8;
    switch (op) {
      // Payloads over the ring's command size come as a pointer into guest memory: bit 31 of their byte count is set
      // and the pointer (lo, hi) stands where the inline bytes would.
      case WG.CREATE: {
        const n = u[w + 2];
        const d = n & BIG ? JSON.parse(dec.decode(ex._guest(u[w + 3], u[w + 4], n & ~BIG).slice())) : this._json(u8, (w + 3) * 4, n);
        return this._create(u[w], u[w + 1], d);
      }
      case WG.RELEASE: this._release(u[w]); return;
      case WG.WRITE_BUFFER: {
        const off = (w + 4) * 4, size = u[w + 3] & ~BIG;
        const src = u[w + 3] & BIG ? ex._guest(u[w + 4], u[w + 5], size) : u8.subarray(off, off + size);
        const b = this._get(u[w]);
        if (b && src) this.device.queue.writeBuffer(b, u[w + 1] + u[w + 2] * 4294967296, src);
        return;
      }
      case WG.WRITE_TEXTURE: {
        const jl = u[w], d = this._json(u8, (w + 2) * 4, jl), off = (w + 2) * 4 + ((jl + 3) & ~3), size = u[w + 1] & ~BIG;
        const src = u[w + 1] & BIG ? ex._guest(u[off >> 2], u[(off >> 2) + 1], size) : u8.subarray(off, off + size);
        d.destination.texture = this._get(d.destination.texture);
        if (d.destination.texture && src) this.device.queue.writeTexture(d.destination, src, d.layout, d.size);
        return;
      }
      case WG.BEGIN_RENDER: this._beginRender(this._json(u8, (w + 1) * 4, u[w])); return;
      case WG.END_PASS: this._endPasses(); return;
      case WG.SET_PIPELINE: {
        const id = u[w], p = this.pending.get(id);
        const set = () => {
          const pl = this.obj.get(id);
          // Without it a draw would invalidate the whole command buffer (a black frame): skip those draws only.
          this.noPipe = !pl;
          if (!pl) return;
          if (this.profLabel >= 0) {  // name a compute pass by its first pipeline, a render pass by its first two
            const labels = this.b.prof.labels, l = labels[this.profLabel];
            if (l === 'C') { labels[this.profLabel] = this._desc(id); this.profLabel = -1; }
            else if (!l.includes(' :: ')) labels[this.profLabel] = l + ' :: ' + this._desc(id);
            else { labels[this.profLabel] = l + ',' + this._desc(id); this.profLabel = -1; }
          }
          if (this.profPass >= 0 && this.pass) this._profWork(1);
          (this.pass || this.cpass).setPipeline(pl);
        };
        if (p) return p.then(set);
        set();
        return;
      }
      case WG.SET_BIND_GROUP: {
        const g = this._get(u[w + 1]), cnt = u[w + 2];
        const target = this.pass || this.cpass;
        // Dynamic offsets read in place (data, start, length): no array per call.
        if (this.profPass >= 0 && this.pass) this._profWork(2);
        if (g && target) { if (cnt) target.setBindGroup(u[w], g, u, w + 3, cnt); else target.setBindGroup(u[w], g); }
        return;
      }
      case WG.SET_VERTEX: { const b = this._get(u[w + 1]); if (b) this.pass.setVertexBuffer(u[w], b, u[w + 2], u[w + 3] === 0xFFFFFFFF ? undefined : u[w + 3]); return; }
      case WG.SET_INDEX: { const b = this._get(u[w]); if (b) this.pass.setIndexBuffer(b, u[w + 1] ? 'uint32' : 'uint16', u[w + 2], u[w + 3] === 0xFFFFFFFF ? undefined : u[w + 3]); return; }
      case WG.VIEWPORT: this.pass.setViewport(f[w], f[w + 1], f[w + 2], f[w + 3], f[w + 4], f[w + 5]); return;
      case WG.SCISSOR: this.pass.setScissorRect(u[w], u[w + 1], u[w + 2], u[w + 3]); return;
      case WG.BLEND_CONST: this.pass.setBlendConstant([f[w], f[w + 1], f[w + 2], f[w + 3]]); return;
      case WG.STENCIL_REF: this.pass.setStencilReference(u[w]); return;
      case WG.DRAW: if (this.noPipe) return; this.pass.draw(u[w], u[w + 1], u[w + 2], u[w + 3]); if (this.profPass >= 0) this._profWork(0, u[w] * u[w + 1]); return;
      case WG.DRAW_INDEXED: if (this.noPipe) return; this.pass.drawIndexed(u[w], u[w + 1], u[w + 2], ex.i32[w + 3], u[w + 4]); if (this.profPass >= 0) this._profWork(0, u[w] * u[w + 1]); return;
      case WG.BEGIN_COMPUTE: {
        this._endPasses();
        const ts = this.b.prof ? this._profSlot('C') : null;
        if (ts) { this.profLabel = ts.i; delete ts.i; }
        this.cpass = this._encoder().beginComputePass(ts ? { timestampWrites: ts } : undefined);
        return;
      }
      case WG.DISPATCH: if (this.noPipe) return; this.cpass.dispatchWorkgroups(u[w], u[w + 1], u[w + 2]); return;
      case WG.COPY: this._copy(this._json(u8, (w + 1) * 4, u[w])); return;
      case WG.SUBMIT: this.submit(); return;
      case WG.MAP_READ: {
        // buffer (MAP_READ usage), offset, size, ptrLo, ptrHi, fence: after the submits so far, copy into guest memory.
        this.submit();
        const buf = this._get(u[w]), offset = u[w + 1], size = u[w + 2], lo = u[w + 3], hi = u[w + 4], fence = u[w + 5];
        const p = buf ? buf.mapAsync(GPUMapMode.READ, offset, size).then(() => {
          const dst = ex._guest(lo, hi, size);
          if (dst) dst.set(new Uint8Array(buf.getMappedRange(offset, size)));
          buf.unmap();
        }, (e) => ex.error(`wgpu: map ${u[w]}: ${e.message}`)) : Promise.resolve();
        ex._chainFence(p, fence);
        return;
      }
      case WG.PRESENT: {
        // The frame drew into SURFACE_ID: submit, and the next frame takes a new canvas texture.
        this.submit();
        const o = this.offscreen;
        if (o) this.b.presentTexture(o, 0, 0, o.w, o.h, false, 0, ex._filter(0), ex.sharpness);
        this.surface = null;
        this.surfaceView = null;
        ex._presentedExternal && ex._presentedExternal();
        return;
      }
      case WG.SURFACE: this._setSurface(u[w], u[w + 1]); return;
      case WG.OCC_BEGIN: this.pass.beginOcclusionQuery(u[w]); return;
      case WG.OCC_END: this.pass.endOcclusionQuery(); return;
      default: ex.error(`wgpu: unknown op ${op}`);
    }
  }
}
