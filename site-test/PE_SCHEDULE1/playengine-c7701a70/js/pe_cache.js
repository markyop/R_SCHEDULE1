// Pipeline warm cache.
//
// Every shader + pipeline description a game creates is remembered per game in
// IndexedDB. A supported game also ships its list (PlayEngine.create({ pipelines }),
// made with engine.exportPipelines()), so the first visit is covered too. At start-up
// the executor compiles all of them before the game runs (the boot screen shows it):
// no pipeline is compiled in play (absolute rule, as the GTA V / San Andreas web ports).
// A pipeline missing from both still compiles in play: add it to the shipped list. Browsers keep their own compiled-binary cache (Chrome:
// per profile), so a warm start mostly hits that cache and costs little.
//
// What is stored is source text and the pipeline words, never anything secret. Next to them, a small record of
// per-game settings the engine learnt on this device (the render scale the game settled at).

const DB = 'playengine';
const STORE = 'pipelines';
const VERSION = 1;
export const MAX_ENTRIES = 8192; // an Xbox / 360 game uses a few thousand

// FNV-1a 32 over a string, then over words: cheap, stable across sessions.
export function hashString(s, h = 0x811c9dc5) {
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
export function hashWords(words, h = 0x811c9dc5) {
  for (let i = 0; i < words.length; i++) {
    let w = words[i] >>> 0;
    for (let k = 0; k < 4; k++) { h ^= w & 0xff; h = Math.imul(h, 0x01000193); w >>>= 8; }
  }
  return h >>> 0;
}

// A game's pipelines share a few hundred shader sources: each is stored once.
// { v: 2, shaders: [src...], pipelines: [[key, shader index, words, kind, opts]...] } (opts: a compute pipeline's
// 'entry;NAME=value' text)
export function pack(list) {
  const shaders = [], index = new Map(), pipelines = [];
  for (const e of list) {
    const text = JSON.stringify(e.src);
    let i = index.get(text);
    if (i === undefined) { i = shaders.length; shaders.push(e.src); index.set(text, i); }
    pipelines.push(e.opts ? [e.k, i, e.words, e.kind || 'render', e.opts] : [e.k, i, e.words, e.kind || 'render']);
  }
  return { v: 2, shaders, pipelines };
}
export function unpack(o) {
  if (Array.isArray(o)) return o; // the first, unpacked form
  if (!o || o.v !== 2) return [];
  return o.pipelines.map(([k, i, words, kind, opts]) => ({ k, src: o.shaders[i], words, kind, opts }));
}

function open() {
  return new Promise((res, rej) => {
    if (typeof indexedDB === 'undefined') { rej(new Error('no indexedDB')); return; }
    const r = indexedDB.open(DB, VERSION);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

export class WarmCache {
  constructor(gameId, backend) {
    this.key = `${gameId || 'default'}:${backend}`;
    this.entries = new Map(); // pipelineKey -> {k, src:{wgsl,vs,fs}, words:[...], kind, used}
    this.dirty = false;
    this.meta = {};
    this.metaDirty = false;
    this.timer = 0;
    this.enabled = !!gameId;
  }

  async load() {
    if (!this.enabled) return [];
    try {
      const db = await open();
      const store = db.transaction(STORE, 'readonly').objectStore(STORE);
      const get = (k) => new Promise((res, rej) => { const t = store.get(k); t.onsuccess = () => res(t.result); t.onerror = () => rej(t.error); });
      const [list = [], meta] = await Promise.all([get(this.key), get(this.key + ':meta')]);
      db.close();
      if (meta && typeof meta === 'object') this.meta = meta;
      for (const e of list) this.entries.set(e.k, e);
      return list;
    } catch { this.enabled = false; return []; }
  }

  // The game's shipped list (packed, see pack()): added to what this device remembered (what it remembered wins).
  addShipped(packed) {
    const added = [];
    for (const e of unpack(packed)) {
      if (!e || !e.k || this.entries.has(e.k)) continue;
      const entry = { k: e.k, src: e.src, words: e.words, kind: e.kind || 'render', opts: e.opts, used: 0 };
      this.entries.set(e.k, entry);
      added.push(entry);
    }
    return added;
  }

  // Packed for shipping: pipelines.json of a supported game.
  list() { return pack([...this.entries.values()]); }

  remember(k, src, words, kind, opts) {
    if (!this.enabled) return;
    const e = this.entries.get(k);
    if (e) { e.used = Date.now(); return; }
    this.entries.set(k, { k, src, words: Array.from(words), kind, opts, used: Date.now() });
    this.dirty = true;
    if (!this.timer) this.timer = setTimeout(() => this.save(), 3000);
  }

  setMeta(o) {
    if (!this.enabled) return;
    for (const k in o) if (this.meta[k] !== o[k]) { this.meta[k] = o[k]; this.metaDirty = true; }
  }

  async save() {
    this.timer = 0;
    if (!this.enabled || (!this.dirty && !this.metaDirty)) return;
    const pipelines = this.dirty, meta = this.metaDirty;
    this.dirty = false; this.metaDirty = false;
    let list = [...this.entries.values()];
    if (list.length > MAX_ENTRIES) {
      list.sort((a, b) => b.used - a.used);
      list = list.slice(0, MAX_ENTRIES);
      this.entries = new Map(list.map((e) => [e.k, e]));
    }
    try {
      const db = await open();
      await new Promise((res, rej) => {
        const t = db.transaction(STORE, 'readwrite');
        if (pipelines) t.objectStore(STORE).put(list, this.key);
        if (meta) t.objectStore(STORE).put({ ...this.meta }, this.key + ':meta');
        t.oncomplete = res; t.onerror = () => rej(t.error);
      });
      db.close();
    } catch { /* storage full or blocked: the cache is only an optimisation */ }
  }

  static async clear(gameId) {
    try {
      const db = await open();
      const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
      for (const b of ['webgpu', 'webgl2']) { store.delete(`${gameId}:${b}`); store.delete(`${gameId}:${b}:meta`); }
      db.close();
    } catch { /* ignore */ }
  }
}
