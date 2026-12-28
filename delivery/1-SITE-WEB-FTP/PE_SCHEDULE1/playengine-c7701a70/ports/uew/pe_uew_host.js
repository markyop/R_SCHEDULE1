// UEW ports, page side (Leaf it Alone, Potato Please; one entry of GAMES each): starts PlayEngine, the game's runtime (uew_game.js, an x64 Windows game translated to WebAssembly whose D3D11 calls the
// game executes as WebGPU) and gives it its device, its files, its pads and its pause. The page (menus, boot window, cloud) and the test page use it.
//
//   picture : the game's executor (game.js `_uewg_*`) draws on PlayEngine's own GPU device (the game's `uewWarm.gpu` hook) and hands each finished
//             picture to `backend.presentTexture` (patch_game.py 1): PlayEngine owns the canvas, filter, sharpening, aspect and device loss;
//   shaders : pe_uew_warm.js builds every recorded pipeline in the boot window (`warm.progress`), the game finds them ready;
//   files   : the game's own file layer (data/index.txt + 16 MiB parts, Cache Storage copy `pe-uew-data:`), parts counted by `stats()`;
//             the mirror host is tried when a part does not come from the page's own host;
//   input   : keys and mouse by the game's own listeners on `gameCanvas`; pads = the real pads and the touch pad merged into `navigator.getGamepads()`.
import { PlayEngine } from '../../js/playengine.js';
import { UewWarm } from './pe_uew_warm.js';

// the game's video settings per preset (settings.json `video`), and the size of the picture it draws (its height; width = 16:9)
export const PRESETS = {
  low:    { height: 720,  video: { textureResolution: 2, shadowResolution: 4, renderScale: 0.75 } },
  medium: { height: 900,  video: { textureResolution: 1, shadowResolution: 3, renderScale: 0.9 } },
  high:   { height: 1080, video: { textureResolution: 1, shadowResolution: 2, renderScale: 1.0 } },
};
// What differs from one game of the family to the next. `whole`: the game reads its whole scene before its menu, so every part comes before the start
// (Leaf it Alone); else its files stream as it plays (Potato Please), the parts of the launch list first. `settings`: where the game keeps its video settings
// (written once per preset revision by the game's own `uewJsonPresets`), or null when the preset is only the picture's size.
export const GAMES = {
  leafitalone: { id: 'leafitalone', save: '/save/LeafitAlone', exe: 'Leaf it Alone.exe', cache: 'pe-uew-data:', jobWorkers: 0, whole: true, cacheMB: 256, hostOptions: { foldroom: 32, targetfps: 60, quietlogs: 1, resumefocus: 1, framepacing: 1 },
    settings: 'Users/Player/AppData/LocalLow/Eternity/Leaf it Alone/settings.json', presets: PRESETS },
  potatoplease: { id: 'potatoplease', save: '/save/PotatoPlease', exe: 'PotatoPlease.exe', cache: 'pe-uew-potatoplease:', jobWorkers: 2, whole: false, cacheMB: 320, renderHeightOption: false, query: { pageguest: '1' },
    hostOptions: { foldroom: 256, foldfirm: 160, guestmb: 7168, resumefocus: 1, targetfps: 60, framepacing: 1 },   // the game's own page sets these (play.html) and runs with ?pageguest=1
    skipSaves: /(^|\/)Unity\/|(^|\/)\.threadnames$|(^|\/)Player\.log$/, settings: null, presets: {
      low:    { height: 720,  video: null },
      medium: { height: 900,  video: null },
      high:   { height: 1080, video: null },
    } },
  schedule1: { id: 'schedule1', save: '/save/ScheduleI', exe: 'Schedule I.exe', cache: 'pe-uew-schedule1:', jobWorkers: 0, whole: false, cacheMB: 1536, renderHeightOption: false,
    hostOptions: { resumefocus: 1, targetfps: 60, framepacing: 1 },
    // the game keeps its graphics options in PlayerPrefs (the emulated registry file `.registry`): ints, key name + hash as the game writes them
    registry: { key: 'HKCU\\Software\\TVGS\\Schedule I', names: { quality: 'UnityGraphicsQuality_h1669003810', level: 'QualityLevel_h4026849054', aa: 'AntiAliasing_h2021560769', ssao: 'SSAO_h2089437707', godrays: 'GodRays_h3100160784' } },
    skipSaves: /(^|\/)Unity\/|(^|\/)\.threadnames$|(^|\/)Player\.log$/, settings: null, presets: {
      // quality 0..3 = Low/Medium/High/Ultra, aa 0..2 = Off/FXAA/SMAA; the costly passes (SSAO, god rays) stay off in every preset
      low:    { height: 720,  prefs: { quality: 0, level: 0, aa: 0, ssao: 0, godrays: 0 } },
      medium: { height: 900,  prefs: { quality: 1, level: 1, aa: 1, ssao: 0, godrays: 0 } },
      high:   { height: 1080, prefs: { quality: 2, level: 2, aa: 2, ssao: 0, godrays: 0 } },
    } },
};
const argsOf = (g) => ['--image', '/image.bin', '--root', '/game', '--save', g.save, '--exe', g.exe, '-force-d3d11', '-screen-fullscreen', '0',
  '-window-mode', 'windowed', '-logFile', '-', '-force-gfx-direct', '-job-worker-count', String(g.jobWorkers)];
const GAME_LOG = /[?&]gamelog=1(&|$)/.test(location.search);   // every line the game prints, for a test
const neutralButtons = () => Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }));

export class UewHost {
  // o: { canvas (PlayEngine's), gameCanvas (the game's own, transparent, over it), engineUrl (uew_game.js), codeParts [{gzip, gzipBytes, rawBytes, revision}],
  //      codeBase, dataBase ('data/'), mirror (another base for the parts), startup { total, parts: {name: bytes} }, pipelines (url), quality ('low'|'medium'|'high'),
  //      log, onFail, license, whole (the player's Game data choice: true = every part on the device before the start, false = as it plays;
  //      left out = the game's own `whole`) }
  constructor(o) {
    this.o = o; this.g = GAMES[o.game || 'leafitalone']; this.whole = typeof o.whole === 'boolean' ? o.whole || this.g.whole : this.g.whole; this.M = null; this.engine = null; this.warm = null; this.code = { got: 0, total: 0 };
    this.touchPad = null;      // () => { buttons, axes } | null, the touch controls' state of this frame
    this.gated = () => false;  // () => true while a page layer is open: the game then gets pads at rest
    this.volume = 1; this.paused = false;
    this._installFetch();
    this._installPads();
  }

  // the parts come from the page's own host first, the mirror when that fails (a part the first host does not have or cannot send)
  _installFetch() {
    const o = this.o, real = window.fetch.bind(window);
    if (!o.mirror) return;
    const prefix = new URL(o.dataBase, location.href).href;
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.startsWith(prefix)) return real(input, init);
      try {
        const r = await real(input, init);
        if (r.ok) return r;
      } catch (e) { /* network error: the mirror */ }
      return real(new URL(url.slice(prefix.length), new URL(o.mirror, location.href)).href, init);
    };
  }

  _installPads() {
    const real = navigator.getGamepads ? navigator.getGamepads.bind(navigator) : () => [];
    const self = this;
    navigator.getGamepads = function () {
      const out = [];
      let list = [];
      try { list = [...(real() || [])].filter((p) => p && p.connected !== false); } catch (e) { /* none */ }
      const gated = self.gated();
      for (const p of list) out.push(gated ? self._neutral(p) : p);
      const ts = self.touchPad && self.touchPad();
      if (ts) out.push(gated ? self._neutral({ index: 99 }) : self._touchGamepad(ts));
      return out;
    };
  }
  _neutral(p) {
    return { connected: true, index: p.index || 0, id: p.id || 'Standard Gamepad', mapping: 'standard', timestamp: performance.now(), buttons: neutralButtons(), axes: [0, 0, 0, 0],
      vibrationActuator: p.vibrationActuator };
  }
  _touchGamepad(ts) {
    const buttons = neutralButtons();
    for (let i = 0; i < 17; i++) { const v = ts.buttons[i] || 0; buttons[i] = { pressed: v > 0.5, touched: v > 0, value: v }; }
    return { connected: true, index: 99, id: 'PlayEngine touch pad (Standard Gamepad)', mapping: 'standard', timestamp: performance.now(), buttons,
      axes: [ts.axes[0] || 0, ts.axes[1] || 0, ts.axes[2] || 0, ts.axes[3] || 0] };
  }

  presetInfo() { return this.g.presets[this.o.quality] || this.g.presets.low; }

  async _startPlayEngine() {
    const o = this.o;
    this.engine = await PlayEngine.create({ canvas: o.canvas, thread: 'main', backend: 'webgpu', gameId: this.g.id, dynres: false, filter: o.filter, sharpness: o.sharpness,
      license: o.license, preset: o.preset });
    const exec = this.engine.exec, be = exec.backend;
    this.exec = exec; this.backend = be;
    this.warm = new UewWarm(be.adapter, be.device);
    this.warm.onWarm = (p) => { if (o.onWarm) o.onWarm(p); };
    window.uewWarm = this.warm;
    const wrappers = new WeakMap();
    // the game's finished picture (a GPUTextureView of its back buffer) -> PlayEngine's present (filter, sharpening, aspect), then its frame accounting
    this.present = (view) => {
      const c = this.M.canvas;
      let t = wrappers.get(view);
      if (!t || t.w !== c.width || t.h !== c.height) { t = { sampleView: view, w: c.width, h: c.height }; wrappers.set(view, t); }
      be.presentTexture(t, 0, 0, t.w, t.h, true, 0, exec._filter(0), exec.sharpness);
      exec._frameDone();
    };
    this.engine.on('stats', (s) => { this.peStats = s; });
    return this.engine;
  }

  // The pipelines of the shipped list start building now, beside the code download and the files (they need only the device).
  async _loadPipelines() {
    const o = this.o;
    let list = null;
    if (o.pipelines) {
      try { const r = await fetch(o.pipelines); if (r.ok) list = await r.json(); } catch (e) { this.log('pipeline list: ' + e.message); }
    }
    this.warm.load(list);
  }

  // the game's code: 25 MiB parts (gzip), a few ahead, decoded and handed to WebAssembly while they arrive; counted for the boot window
  _wasmStream(onProgress) {
    const o = this.o, parts = o.codeParts, ahead = 3, ctl = new AbortController(), self = this;
    this.code.total = parts.reduce((a, p) => a + p.gzipBytes, 0);
    let loaded = 0, i = 0, active = null;
    const queue = new Map();
    const open = async (p) => {
      const r = await fetch(o.codeBase + p.gzip + '?rev=' + p.revision, { signal: ctl.signal });
      (window.__codeDbg = window.__codeDbg || []).push(p.gzip + ' ' + r.status + ' ' + r.headers.get('content-type') + ' ' + r.headers.get('content-length') + ' ' + r.url);
      if (r.status !== 200 || !r.body) throw new Error('game code: HTTP ' + r.status);
      let count = 0;
      const counted = r.body.pipeThrough(new TransformStream({
        transform(chunk, c) { count += chunk.byteLength; loaded += chunk.byteLength; self.code.got = loaded; onProgress && onProgress(loaded, self.code.total); c.enqueue(chunk); },
        flush() { if (count !== p.gzipBytes) throw new Error('game code: part damaged'); },
      }));
      return { reader: counted.pipeThrough(new DecompressionStream('gzip')).getReader(), count: 0 };
    };
    const prime = () => { for (let k = i; k < Math.min(i + ahead, parts.length); k++) if (!queue.has(k)) { const t = open(parts[k]); t.catch(() => {}); queue.set(k, t); } };
    return new ReadableStream({
      start() { try { prime(); } catch (e) { window.__codeErr = 'start ' + String(e && e.stack || e); throw e; } },
      async pull(c) {
       try {
        while (i < parts.length) {
          if (!active) active = await queue.get(i);
          const { done, value } = await active.reader.read();
          if (!done) { active.count += value.byteLength; c.enqueue(value); return; }
          if (active.count !== parts[i].rawBytes) throw new Error('game code: part incomplete');
          active.reader.releaseLock(); active = null; queue.delete(i++); prime();
        }
        c.close();
       } catch (e) { window.__codeErr = String(e && e.stack || e); throw e; }
      },
      cancel() { ctl.abort(); },
    });
  }

  _moduleOptions() {
    const o = this.o, pre = this.presetInfo(), h = pre.height, w = Math.round(h * 16 / 9 / 2) * 2;
    const gc = o.gameCanvas;
    gc.width = w; gc.height = h;
    const g = this.g, args = [...argsOf(g), '-screen-width', String(w), '-screen-height', String(h)];
    const important = (s) => /error|fail|fatal|warn|exception|trap|invalid|out of (?:memory|object)|no memory|unsupported|not implemented|timed? out|missing|device.*lost|draw skipped/i.test(s);
    return {
      canvas: gc, arguments: args, uewSave: g.save, uewCachePrefix: g.cache, uewSeed: {}, uewTiers: {}, uewAsyncShaders: false, uewDebugPanel: false, uewNetPlaceholders: false,
      uewCacheMB: g.cacheMB, uewWholeParts: g.whole, uewPreloadAll: this.whole, uewDiskAll: this.whole, uewPreloadWorkers: o.workers || 4, uewGpuMB: 1536, uewDataUrl: o.dataBase,
      leafStartupAssets: o.startup, uewVolume: this.volume,
      uewHostOptions: g.renderHeightOption === false ? { ...g.hostOptions } : { ...g.hostOptions, renderheight: h },
      uewJsonPresets: g.settings ? { [g.settings]: { revision: 'pe-' + o.quality + '-v1', values: { version: 1, video: { resolution: { width: w, height: h }, maxFramerate: 60, vsync: false, ...pre.video } } } } : {},
      uewPE: /[?&]nope=1(&|$)/.test(location.search) ? undefined : { present: (v) => this.present(v) },   // ?nope=1: the game draws on its own canvas (a test)
      print: (t) => { if (GAME_LOG || important(String(t))) console.warn(t); }, printErr: (t) => console.log(t),
      setStatus: () => {},
      onAbort: (why) => o.onFail && o.onFail(new Error(String(why))),
      instantiateWasm: (imports, done) => {
        WebAssembly.instantiateStreaming(new Response(this._wasmStream(o.onCode), { headers: { 'Content-Type': 'application/wasm' } }), imports)
          .then((r) => done(r.instance, r.module), (e) => o.onFail && o.onFail(e));
        return {};
      },
    };
  }

  // The game's graphics options start from the preset (lowest on a weak machine) and are written once per preset: the engine reads
  // `window.uewSeedFiles` right after the save folder is restored and before the game starts, so the getter below merges the
  // preset's PlayerPrefs into the saved `.registry` there (a marker file records which preset was written; what the player sets in
  // the game's own menu stays until the page's preset changes).
  _seedRegistry() {
    const g = this.g, pre = this.presetInfo();
    if (!g.registry || !pre.prefs) return;
    const stamp = 'pe-' + this.o.quality + '-v1', M = this.M, rg = g.registry;
    Object.defineProperty(window, 'uewSeedFiles', { configurable: true, get: () => {
      try {
        const FS = M.FS, file = g.save + '/.registry', mark = g.save + '/.port-preset';
        let prev = ''; try { prev = FS.readFile(mark, { encoding: 'utf8' }); } catch (e) { /* first launch */ }
        if (prev === stamp) return null;
        const td = new TextDecoder(), te = new TextEncoder(), recs = [];
        let b = null; try { b = FS.readFile(file); } catch (e) { /* none yet */ }
        if (b && b.length > 8) {
          const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
          let o = 8;
          while (o + 8 <= b.length) {
            const n = dv.getUint32(o, true); o += 4;
            const path = td.decode(b.subarray(o, o + n)); o += n;
            const m = dv.getUint32(o, true); o += 4;
            if (m === 0xFFFFFFFF) { recs.push({ path, empty: true }); continue; }
            const name = td.decode(b.subarray(o, o + m)); o += m;
            const type = dv.getUint32(o, true), len = dv.getUint32(o + 4, true); o += 8;
            recs.push({ path, name, type, data: b.slice(o, o + len) }); o += len;
          }
        }
        for (const [k, v] of Object.entries(pre.prefs)) {
          const name = rg.names[k], data = new Uint8Array(4); new DataView(data.buffer).setUint32(0, v, true);
          const r = recs.find((x) => x.path === rg.key && x.name === name);
          if (r) { r.type = 4; r.data = data; } else recs.push({ path: rg.key, name, type: 4, data });
        }
        const parts = [te.encode('UEWREG1\n')], u32 = (v) => { const a = new Uint8Array(4); new DataView(a.buffer).setUint32(0, v, true); return a; };
        for (const r of recs) {
          const p = te.encode(r.path);
          parts.push(u32(p.length), p);
          if (r.empty) { parts.push(u32(0xFFFFFFFF)); continue; }
          const nm = te.encode(r.name);
          parts.push(u32(nm.length), nm, u32(r.type), u32(r.data.length), r.data);
        }
        const out = new Uint8Array(parts.reduce((a, x) => a + x.length, 0));
        let at = 0; for (const x of parts) { out.set(x, at); at += x.length; }
        FS.mkdirTree(g.save);
        FS.writeFile(file, out);
        FS.writeFile(mark, stamp);
      } catch (e) { console.warn('[host] graphics preset not written:', e); }
      return null;
    } });
  }

  // PlayEngine, the pipelines, then the game's script: returns when the script is loaded (the game then runs by itself, files and pipelines first)
  async openEngine(onCode) {
    const o = this.o;
    o.onCode = onCode;
    await this._startPlayEngine();
    this._loadPipelines();
    // the game reads some options from the address (`_host_query_*`): the ones its own page puts there
    const u = new URL(location.href);
    for (const [k, v] of Object.entries(this.g.query || {})) if (!u.searchParams.has(k)) u.searchParams.set(k, v);
    if (u.href !== location.href) history.replaceState(history.state, '', u);
    this.M = Object.assign(window.Module || (window.Module = {}), this._moduleOptions());
    this._seedRegistry();
    // a test: ?mod=key:value,key:value overrides Module options (true / false / numbers / text)
    const mod = new URLSearchParams(location.search).get('mod');
    if (mod) for (const kv of mod.split(',')) { const [k, v] = kv.split(':'); this.M[k] = v === 'true' ? true : v === 'false' ? false : v === 'undefined' ? undefined : isNaN(+v) ? v : +v; }
    this.M.onRuntimeInitialized = () => { this.started = true; };
    await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = o.engineUrl;
      s.onload = res; s.onerror = () => rej(new Error('game engine could not be loaded'));
      document.body.appendChild(s);
    });
    return this;
  }

  log(t) { (this.o.log || console.log)(t); }

  // counters for the boot window, the pill and the stats line
  stats() {
    const M = this.M || {}, F = M.uewFiles || null, D = F && F.disk, g = M.uewg;
    return {
      frames: M.uewPresents || 0, draws: g ? g.draws : 0, gpuErrors: g ? g.errors : 0,
      // a streamed game the player asked whole: the boot bar is the parts on the device out of every part (uew_files.js disk copy)
      ...(this.whole && !this.g.whole ? { dataTotal: this.o.startup.all || this.o.startup.total, dataBytes: D && D.total ? (this.o.startup.all || this.o.startup.total) * D.done / D.total : 0 }
        : { dataBytes: F ? (this.g.whole ? F.startupBytes : F.fetched) || 0 : 0, dataTotal: this.o.startup.total }), partsDone: D ? D.done : 0, partsTotal: D ? D.total : 0, diskOff: !!(D && D.off),
      fetched: F ? F.fetched || 0 : 0, requests: F ? F.requests || 0 : 0, busy: F ? F.busy || 0 : 0, fetchMs: F ? F.fetchMs || 0 : 0,
      pipes: this.warm ? this.warm.progress : { done: 0, total: 0, ready: false },
      started: !!this.started,
    };
  }

  // The game's files that stream in play (not `whole`): the batch the pill shows = the blocks asked for and not yet in (their size), from the first miss until
  // the network has been idle for 2 s. null when nothing loads. `got` counts what came since the batch began.
  loadBatch() {
    const F = this.M && this.M.uewFiles;
    if (!F || !F.files.length) return null;
    const now = performance.now(), b = this._batch || (this._batch = { on: false, start: 0, total: 0, idleAt: 0 });
    let want = 0;
    for (const k of F.pending.keys()) { const id = Math.floor(k / 1048576), n = k % 1048576, f = F.files[id]; if (f) want += Math.max(0, Math.min(1048576, f.size - n * 1048576)); }
    if (want > 0) {
      if (!b.on) { b.on = true; b.start = F.fetched; b.total = 0; }
      b.total = Math.max(b.total, F.fetched - b.start + want);
      b.idleAt = now;
    } else if (b.on && now - b.idleAt > 2000) b.on = false;
    return b.on ? { got: Math.min(F.fetched - b.start, b.total), total: Math.max(b.total, 1) } : null;
  }

  pause(on) {
    if (this.paused === on) return;
    this.paused = on;
    const M = this.M;
    if (!M) return;
    M.uewPaused = on;
    const A = M.uewAudio;
    if (A && A.ctx) on ? A.ctx.suspend().catch(() => {}) : A.ctx.resume().catch(() => {});
    if (!on && M.uewHeld) { const go = M.uewHeld; M.uewHeld = null; go(); }
  }
  setVolume(v) {
    this.volume = v;
    if (!this.M) return;
    this.M.uewVolume = v;
    const A = this.M.uewAudio;
    if (A && A.gain) A.gain.gain.value = v;
  }
  // the player's saves: the game's folder of the IDBFS (files below /save/LeafitAlone)
  readSaves() {
    const FS = this.M.FS, out = {}, dir = this.g.save;
    const walk = (d, rel) => {
      for (const n of FS.readdir(d)) {
        if (n === '.' || n === '..') continue;
        const p = d + '/' + n, st = FS.stat(p), r = rel ? rel + '/' + n : n;
        if (FS.isDir(st.mode)) walk(p, r); else if (!/\.port-preset$|\.uewasm-quality$|\.tmp$/.test(n) && !(this.g.skipSaves && this.g.skipSaves.test(r))) out[r] = FS.readFile(p);
      }
    };
    try { walk(dir, ''); } catch (e) { /* nothing yet */ }
    return out;
  }
  writeSaves(files) {
    const FS = this.M.FS, dir = this.g.save;
    for (const [name, bytes] of Object.entries(files)) {
      const p = dir + '/' + name;
      FS.mkdirTree(p.slice(0, p.lastIndexOf('/')));
      FS.writeFile(p, bytes);
    }
  }
}
