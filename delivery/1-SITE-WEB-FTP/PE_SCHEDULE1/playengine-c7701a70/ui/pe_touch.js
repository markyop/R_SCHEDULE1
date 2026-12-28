// PlayEngine touch controls, shared by every port (docs/14-mobile-controls.md). Load pe_touch.css with it.
//
// A virtual gamepad drawn over the game in the DOM: a fixed ("absolute") left stick, face buttons, shoulders, a D-pad,
// a row of small buttons (SELECT, START, edit, hide...) in the free space at the bottom centre, and drag-to-look on the
// free part of the screen. What it sends is a standard
// gamepad (the W3C "standard" mapping: buttons 0..15, axes 0..3), so a page merges it into its pads exactly like a real
// controller. The controls change with the game's context (on foot, car, menu, cutscene...) when the page tells it.
// The player moves, resizes and fades every control in the layout editor, the row's buttons included; the changes are kept per game and per
// screen orientation in localStorage.
//
//   const tc = PETouch.create({ root, profile, strings, storageKey, onAction })
//     root        an empty element over the game canvas (the module fills it; it covers the screen while shown)
//     profile     the layout: PETouch.profiles.ps2, or a port's own (see docs/14 for the format; a stick with side: 'right'
//                 drives axes 2 and 3)
//     strings     the page's translations for this language: { edit, done, reset, size, opacity, hide, ... labels }
//     storageKey  where the player's layout is kept (e.g. 'pe-touch:gtasa')
//     onAction(id) top-row actions the page handles itself ('menu'). A page that gives it always gets the ☰ menu button first in
//                 the row, even if its profile lists none (user, 2026-12-21: Sly, Leaf it Alone had no menu on a phone, as the page
//                 hides #menu-button on touch). A page without onAction keeps its own #menu-button (PS2 shell_pe.html).
//   tc.setContext(id)     the game's context (a profile context id); unknown ids fall back to the profile's first
//   tc.setVisible(on)     the page decides: touch was the last input, not over a page layer, the game runs
//   tc.setStrings(s)      after a language change
//   tc.poll() -> { active, buttons: Float32Array(16), axes: Float32Array(4) }   once per animation frame
//   tc.edit(on)           opens / closes the layout editor (also from the top row's pencil)
//   tc.editing            true while the editor is open
//   tc.releaseAll()       every finger let go (the menu opened, the tab hid)
(function () {
  'use strict';

  // standard-gamepad button indices, by PlayStation and Xbox names
  const BTN = { CROSS: 0, A: 0, CIRCLE: 1, B: 1, SQUARE: 2, X: 2, TRIANGLE: 3, Y: 3, L1: 4, LB: 4, R1: 5, RB: 5,
    L2: 6, LT: 6, R2: 7, RT: 7, SELECT: 8, BACK: 8, START: 9, L3: 10, R3: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };
  const FIT = 340;          // layout units across the screen's short side at Size 100 % (1 unit ~ 1/135 inch on a phone)
  const SVG = (body, vb = '0 0 24 24') => '<svg viewBox="' + vb + '" aria-hidden="true">' + body + '</svg>';
  const GLYPH = {
    CROSS: SVG('<path d="M6 6l12 12M18 6L6 18"/>'), CIRCLE: SVG('<circle cx="12" cy="12" r="6.5"/>'),
    SQUARE: SVG('<rect x="6" y="6" width="12" height="12"/>'), TRIANGLE: SVG('<path d="M12 5l7.5 13h-15z"/>'),
    pause: SVG('<path d="M8 5v14M16 5v14"/>'), camera: SVG('<rect x="3" y="7" width="13" height="10" rx="2"/><path d="M16 11l5-3v8l-5-3"/>'),
    edit: SVG('<path d="M4 20l1-4L16 5l3 3L8 19z"/>'), hide: SVG('<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
    menu: SVG('<path d="M4 7h16M4 12h16M4 17h16"/>'), skip: SVG('<path d="M5 6l8 6-8 6zM13 6l8 6-8 6z"/>'),
  };
  const DEFAULT_STRINGS = { edit: 'Edit layout', done: 'Done', reset: 'Reset', size: 'Size', opacity: 'Opacity',
    all: 'All controls', selected: 'Selected', context: 'Shown', camStick: 'Right stick', camDrag: 'Drag on the picture', hint: 'Drag a control to move it. Tap it to pick it, then change its size.' };
  // The top row of a profile. Every pad has SELECT and START, written in words (user, 2026-12-19: as small icons nobody found
  // them): an entry that presses one shows its name (or its `label`: 'BACK' on an Xbox pad), and a profile that has neither a
  // control nor an entry for one gets it. `startSelect: false` in the profile: a game that reads no pad.
  function topRow(profile) {
    const sends = (c, i) => (c.buttons || []).some((n) => BTN[n] === i);
    const row = (profile.top || []).map((b) => (b.label || !(sends(b, 8) || sends(b, 9)) ? b : Object.assign({}, b, { label: b.buttons[0] })));
    if (profile.startSelect === false) return row;
    const all = row.concat(profile.controls);
    const missing = ['SELECT', 'START'].filter((n) => !all.some((c) => !c.when && sends(c, BTN[n])));
    const full = missing.map((n) => ({ id: 'pe-' + n.toLowerCase(), buttons: [n], label: n })).concat(row);
    const rank = (b) => (sends(b, 8) ? 0 : sends(b, 9) ? 1 : 2);   // as on a pad: SELECT, START, then the rest
    return full.sort((a, b) => rank(a) - rank(b));
  }
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  // the row's buttons, in layout units: height, gap between two, margin kept around the other controls; a word is sized by its letters.
  // Never smaller than a finger (px). User, 2026-12-20: the row at the bottom, roomy, every button movable and resizable.
  const ROW = { h: 25, gap: 14, margin: 10, icon: 34, font: 10.5, pad: 24, minW: 40, minH: 30, minFont: 11, maxUnit: 1.5 };

  function create(opt) {
    const root = opt.root, profile = opt.profile, key = opt.storageKey || 'pe-touch:' + (profile.id || 'game');
    let strings = Object.assign({}, DEFAULT_STRINGS, opt.strings || {});
    const sets = profile.sets || {};
    const ctxIds = profile.contexts.map((c) => c.id);
    let ctx = ctxIds[0], visible = false, hidden = false, editing = false, editCtx = ctx, selected = null;
    const pads = { buttons: new Float32Array(16), axes: new Float32Array(4), active: false };
    const held = new Set();       // control ids held by a finger
    const latched = new Set();    // latch controls switched on
    const fingers = new Map();    // pointerId -> { kind, id, x0, y0, x, y, ... }
    let look = { dx: 0, dy: 0 }, sticks = { left: { x: 0, y: 0 }, right: { x: 0, y: 0 } }, dpadDir = 0;
    let unit = 1, W = 0, H = 0, safe = { l: 0, t: 0, r: 0, b: 0 };

    // ---- the player's layout: { scale, opacity, controls: { id: { dx, dy, s } } } per orientation
    const cls = () => (W >= H ? 'land' : 'port');
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (e) { saved = {}; }
    const user = () => (saved[cls()] = saved[cls()] || {});
    const userCtl = (id) => { const u = user(); u.controls = u.controls || {}; return (u.controls[id] = u.controls[id] || { dx: 0, dy: 0, s: 1 }); };
    const gScale = () => clamp(user().scale || profile.scale || 1, 0.6, 1.6);
    const gOpacity = () => clamp(user().opacity || profile.opacity || 0.7, 0.2, 1);
    function save() { try { localStorage.setItem(key, JSON.stringify(saved)); } catch (e) {} }

    // ---- DOM
    root.classList.add('pe-touch');
    root.innerHTML = '';
    const safeProbe = document.createElement('div');
    safeProbe.className = 'pe-tc-safe';
    root.appendChild(safeProbe);
    const els = new Map();
    const controls = profile.controls.map((c) => Object.assign({ kind: 'button', size: 27 }, c));
    const byId = new Map(controls.map((c) => [c.id, c]));
    for (const c of controls) {
      const el = document.createElement('div');
      el.className = 'pe-tc pe-tc-' + c.kind + (c.symbol ? ' pe-tc-sym pe-tc-' + c.symbol.toLowerCase() : '');
      el.dataset.id = c.id;
      if (c.kind === 'stick') el.innerHTML = '<i class="pe-tc-knob"></i>';
      else if (c.kind === 'dpad') el.innerHTML = '<i data-d="up"></i><i data-d="right"></i><i data-d="down"></i><i data-d="left"></i>';
      else el.innerHTML = (c.symbol ? GLYPH[c.symbol] || '' : c.icon ? GLYPH[c.icon] || '' : '') + '<span class="pe-tc-label"></span>';
      root.appendChild(el);
      els.set(c.id, el);
    }
    const topDefs = topRow(profile);
    if (opt.onAction && !topDefs.some((b) => b.id === 'menu')) topDefs.unshift({ id: 'menu' });
    const top = document.createElement('div');
    top.className = 'pe-tc-top';
    const topEls = new Map();
    for (const b of topDefs) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'pe-tc-topbtn';
      el.dataset.top = b.id;
      if (b.label) { el.textContent = b.label; el.classList.add('pe-tc-word'); }
      else el.innerHTML = GLYPH[b.icon || b.id] || '';
      top.appendChild(el);
      topEls.set(b.id, el);
    }
    root.appendChild(top);
    const panel = document.createElement('div');
    panel.className = 'pe-tc-panel';
    panel.innerHTML = '<p class="pe-tc-hint"></p>' +
      '<div class="pe-tc-prow" data-row="ctx"><span></span><button data-ed="ctx-">◀</button><b></b><button data-ed="ctx+">▶</button></div>' +
      '<div class="pe-tc-prow" data-row="size"><span></span><button data-ed="size-">−</button><b></b><button data-ed="size+">+</button></div>' +
      '<div class="pe-tc-prow" data-row="opacity"><span></span><button data-ed="op-">−</button><b></b><button data-ed="op+">+</button></div>' +
      '<div class="pe-tc-pbtns"><button data-ed="reset"></button><button data-ed="done" class="pe-tc-done"></button></div>';
    root.appendChild(panel);
    panel.addEventListener('pointerdown', (e) => e.stopPropagation());
    panel.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ed]');
      if (b) editAction(b.dataset.ed);
    });

    // ---- layout: every control's centre and radius in CSS pixels
    const place = new Map();
    function readSafe() {
      const s = getComputedStyle(safeProbe);
      safe = { l: parseFloat(s.paddingLeft) || 0, t: parseFloat(s.paddingTop) || 0, r: parseFloat(s.paddingRight) || 0, b: parseFloat(s.paddingBottom) || 0 };
    }
    function axis(spec, size, lo, hi, isX) {
      const [ref, off] = spec;
      if (ref === 'left' || ref === 'top') return lo + off * unit;
      if (ref === 'right' || ref === 'bottom') return hi + off * unit;
      if (ref === 'center') return (lo + hi) / 2 + off * unit;
      const p = place.get(ref);   // another (earlier) control
      return (p ? (isX ? p.bx : p.by) : (lo + hi) / 2) + off * unit;
    }
    function layout() {
      W = root.clientWidth || innerWidth;
      H = root.clientHeight || innerHeight;
      readSafe();
      unit = (Math.min(W, H) / FIT) * gScale();
      place.clear();
      for (const c of controls) {
        const lay = (W < H && c.port) ? Object.assign({}, c, c.port) : c;
        const u = userCtl(c.id);
        const bx = axis(lay.x, lay.size, safe.l, W - safe.r, true), by = axis(lay.y, lay.size, safe.t, H - safe.b, false);
        const r = lay.size * unit * clamp(u.s || 1, 0.5, 2);
        let x = bx + (u.dx || 0) * unit, y = by + (u.dy || 0) * unit;
        x = clamp(x, safe.l + r * 0.6, W - safe.r - r * 0.6);
        y = clamp(y, safe.t + r * 0.6, H - safe.b - r * 0.6);
        place.set(c.id, { x, y, r, bx: x, by: y, pill: c.kind === 'pill' });
        const el = els.get(c.id);
        const w = c.kind === 'pill' ? r * 2.4 : r * 2, h = c.kind === 'pill' ? r * 1.25 : r * 2;
        el.style.cssText = 'left:' + (x - w / 2) + 'px;top:' + (y - h / 2) + 'px;width:' + w + 'px;height:' + h + 'px;--pe-tc-r:' + r + 'px';
      }
      placeRow();
      root.style.setProperty('--pe-tc-opacity', gOpacity());
      root.style.setProperty('--pe-tc-unit', unit + 'px');
    }
    // The row: as low and as close to the centre as it fits with a margin around every control (all contexts, so it does not
    // jump when the game's context changes); in two lines where one does not fit, higher when the bottom is full (a phone held
    // upright), the top edge if nowhere fits. Then each button gets the player's own move and size. A tablet's large unit is
    // capped here: the row's buttons stay finger-sized, not giant.
    const rowUnit = () => Math.min(unit, ROW.maxUnit);
    function rowSize(b, s) {
      const ru = rowUnit(), f = Math.max(ROW.minFont, ROW.font * ru) * s;   // a capital of this weight is about .74 em wide, spacing included
      const w = b.label ? String(b.label).length * f * 0.74 + ROW.pad * ru * s : ROW.icon * ru * s;
      return { w: Math.max(w, ROW.minW * s), h: Math.max(ROW.h * ru * s, ROW.minH * s), f };
    }
    function placeRow() {
      const sizes = topDefs.map((b) => rowSize(b, 1));
      const gap = ROW.gap * rowUnit(), m = ROW.margin * unit, h = sizes.reduce((a, z) => Math.max(a, z.h), 0);
      const lineW = (a, b) => sizes.slice(a, b).reduce((s, z) => s + z.w, 0) + gap * Math.max(0, b - a - 1);
      const half = Math.ceil(sizes.length / 2);
      const shapes = [{ lines: [[0, sizes.length]] }, { lines: [[0, half], [half, sizes.length]] }].slice(0, sizes.length > 1 ? 2 : 1);
      for (const sh of shapes) { sh.w = Math.max(...sh.lines.map(([a, b]) => lineW(a, b))); sh.h = sh.lines.length * h + (sh.lines.length - 1) * gap * 0.7; }
      const lo = safe.l + m, hi = W - safe.r - m, mid = (lo + hi) / 2;
      let spot = null;
      for (let bottom = H - safe.b - m; !spot && bottom > H * 0.3; bottom -= 8 * unit) for (const sh of shapes) {
        if (spot) break;
        const y = bottom - sh.h / 2, cuts = [];
        for (const c of controls) {
          const p = place.get(c.id), hw = p.pill ? p.r * 1.2 : p.r, hh = p.pill ? p.r * 0.625 : p.r;
          if (Math.abs(p.y - y) < hh + sh.h / 2 + m) cuts.push([p.x - hw - m, p.x + hw + m]);
        }
        cuts.sort((a, b) => a[0] - b[0]);
        let x0 = lo, best = null;
        const tryGap = (a, b) => {
          if (b - a < sh.w) return;
          const cx = clamp(mid, a + sh.w / 2, b - sh.w / 2);
          if (best === null || Math.abs(cx - mid) < Math.abs(best - mid)) best = cx;
        };
        for (const [a, b] of cuts) { tryGap(x0, a); x0 = Math.max(x0, b); }
        tryGap(x0, hi);
        if (best !== null) spot = { x: best, y, sh };
      }
      if (!spot) spot = { x: mid, y: safe.t + m + shapes[0].h / 2, sh: shapes[0] };
      const home = [];   // each button's default centre
      spot.sh.lines.forEach(([a, b], li) => {
        let left = spot.x - lineW(a, b) / 2;
        const y = spot.y - spot.sh.h / 2 + h / 2 + li * (h + gap * 0.7);
        for (let i = a; i < b; i++) { home[i] = { x: left + sizes[i].w / 2, y }; left += sizes[i].w + gap; }
      });
      topDefs.forEach((b, i) => {
        const u = userCtl('top:' + b.id), s = clamp(u.s || 1, 0.5, 2), z = rowSize(b, s);
        let x = home[i].x + (u.dx || 0) * unit, y = home[i].y + (u.dy || 0) * unit;
        x = clamp(x, safe.l + z.w / 2, W - safe.r - z.w / 2);
        y = clamp(y, safe.t + z.h / 2, H - safe.b - z.h / 2);
        place.set('top:' + b.id, { x, y, w: z.w, h: z.h, row: true });
        topEls.get(b.id).style.cssText = 'left:' + (x - z.w / 2) + 'px;top:' + (y - z.h / 2) + 'px;width:' + z.w + 'px;height:' + z.h +
          'px;font-size:' + z.f + 'px';
      });
    }
    const inCtx = (c, id) => !c.when || c.when.some((w) => w === id || (sets[w] && sets[w].includes(id)));
    // a control's word in a context: labels[context], else labels[a set holding it], else label
    function labelFor(c, at) {
      if (c.labels) {
        if (c.labels[at]) return c.labels[at];
        for (const s of Object.keys(c.labels)) if (sets[s] && sets[s].includes(at)) return c.labels[s];
      }
      return c.label || '';
    }
    const shownNow = (c) => (editing ? inCtx(c, editCtx) : inCtx(c, ctx) && !hidden);
    function paint() {
      root.classList.toggle('pe-tc-on', visible || editing);
      root.classList.toggle('pe-tc-editing', editing);
      root.classList.toggle('pe-tc-hidden', hidden && !editing);
      const at = editing ? editCtx : ctx;
      for (const c of controls) {
        const el = els.get(c.id);
        el.classList.toggle('pe-tc-shown', shownNow(c));
        el.classList.toggle('pe-tc-held', held.has(c.id) || latched.has(c.id));
        el.classList.toggle('pe-tc-sel', editing && selected === c.id);
        const lab = el.querySelector('.pe-tc-label');
        if (lab) {
          const k = labelFor(c, at);
          lab.textContent = k ? strings[k] || k : '';
          lab.style.setProperty('--pe-tc-chars', Math.max(3, lab.textContent.length));   // the CSS shrinks long words to fit
        }
      }
      for (const [id, el] of topEls) {
        el.classList.toggle('pe-tc-sel', editing && selected === 'top:' + id);
        if (id === 'edit') el.hidden = editing;
      }
      if (editing) {
        panel.querySelector('.pe-tc-hint').textContent = strings.hint;
        const ctxDef = profile.contexts.find((c) => c.id === editCtx);
        panel.querySelector('[data-row="ctx"] span').textContent = strings.context;
        panel.querySelector('[data-row="ctx"] b').textContent = (ctxDef && (strings[ctxDef.name] || ctxDef.name)) || editCtx;
        panel.querySelector('[data-row="size"] span').textContent = strings.size + ' · ' + (selected ? strings.selected : strings.all);
        panel.querySelector('[data-row="size"] b').textContent = Math.round((selected ? userCtl(selected).s || 1 : gScale()) * 100) + ' %';
        panel.querySelector('[data-row="opacity"] span').textContent = strings.opacity;
        panel.querySelector('[data-row="opacity"] b').textContent = Math.round(gOpacity() * 100) + ' %';
        panel.querySelector('[data-ed="reset"]').textContent = strings.reset;
        panel.querySelector('[data-ed="done"]').textContent = strings.done;
      }
      for (const c of controls) if (c.kind === 'stick') {
        const s = stickOf(c.id), r = place.get(c.id).r * 0.6;
        els.get(c.id).querySelector('.pe-tc-knob').style.transform = s.x || s.y ? 'translate(' + s.x * r + 'px,' + s.y * r + 'px)' : '';
      }
      for (const el of els.values()) if (el.classList.contains('pe-tc-dpad'))
        el.querySelectorAll('i').forEach((i) => i.classList.toggle('on', !!(dpadDir & { up: 1, down: 2, left: 4, right: 8 }[i.dataset.d])));
    }
    function editAction(a) {
      const u = user();
      if (a === 'ctx-' || a === 'ctx+') {
        const list = ctxIds.filter((id) => controls.some((c) => c.when && inCtx(c, id)));
        editCtx = list[(list.indexOf(editCtx) + (a === 'ctx+' ? 1 : -1) + list.length) % list.length];
        selected = null;
      } else if (a === 'size-' || a === 'size+') {
        const d = a === 'size+' ? 0.1 : -0.1;
        if (selected) { const c = userCtl(selected); c.s = clamp(Math.round(((c.s || 1) + d) * 10) / 10, 0.5, 2); }
        else u.scale = clamp(Math.round((gScale() + d) * 10) / 10, 0.6, 1.6);
      } else if (a === 'op-' || a === 'op+') u.opacity = clamp(Math.round((gOpacity() + (a === 'op+' ? 0.1 : -0.1)) * 10) / 10, 0.2, 1);
      else if (a === 'reset') { delete saved[cls()]; selected = null; }
      else if (a === 'done') return api.edit(false);
      save();
      layout();
      paint();
    }

    // ---- fingers
    function hit(x, y) {
      if (editing) for (const b of topDefs) {   // the row's buttons are moved in the editor too (the pencil is hidden there)
        const p = place.get('top:' + b.id);
        if (b.id !== 'edit' && p && Math.abs(x - p.x) <= p.w / 2 + 6 && Math.abs(y - p.y) <= p.h / 2 + 6) return { id: 'top:' + b.id };
      }
      let best = null, bestD = Infinity;
      for (const c of controls) {
        if (!shownNow(c)) continue;
        const p = place.get(c.id);
        const rx = p.pill ? p.r * 1.2 : p.r, ry = p.pill ? p.r * 0.62 : p.r;
        const nx = (x - p.x) / (rx + 8), ny = (y - p.y) / (ry + 8);   // 8 px of slop around each control
        const d = nx * nx + ny * ny;
        if (d <= 1 && d < bestD) { best = c; bestD = d; }
      }
      return best;
    }
    const stickOf = (id) => sticks[byId.get(id).side === 'right' ? 'right' : 'left'];   // side: 'right' drives axes 2 and 3
    const stickCtl = () => controls.find((c) => c.kind === 'stick' && c.side !== 'right' && shownNow(c));
    function stickMove(f, x, y) {
      const p = place.get(f.id);
      let dx = (x - p.x) / (p.r * 0.6), dy = (y - p.y) / (p.r * 0.6);
      const m = Math.hypot(dx, dy);
      if (m > 1) { dx /= m; dy /= m; }
      const s = stickOf(f.id);
      s.x = dx; s.y = dy;
    }
    function dpadAt(f, x, y) {
      const p = place.get(f.id), dx = x - p.x, dy = y - p.y;
      if (Math.hypot(dx, dy) < p.r * 0.25) return 0;
      const a = Math.atan2(dy, dx) / Math.PI * 4;   // -4..4, 0 = right
      let d = 0;
      if (a > -3.5 && a < -0.5) d |= 1;     // up (with diagonals)
      if (a > 0.5 && a < 3.5) d |= 2;       // down
      if (a > 2.5 || a < -2.5) d |= 4;      // left
      if (a > -1.5 && a < 1.5) d |= 8;      // right
      return d;
    }
    function down(e) {
      if (!visible && !editing) return;
      e.preventDefault();
      try { root.setPointerCapture(e.pointerId); } catch (err) {}
      const x = e.clientX, y = e.clientY;
      if (editing) {
        const c = hit(x, y);
        selected = c ? c.id : null;
        if (c) fingers.set(e.pointerId, { kind: 'move', id: c.id, x, y });
        paint();
        return;
      }
      if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
      const c = hit(x, y);
      if (c && c.kind === 'stick') { fingers.set(e.pointerId, { kind: 'stick', id: c.id }); stickMove({ id: c.id }, x, y); }
      else if (c && c.kind === 'dpad') { const f = { kind: 'dpad', id: c.id, d: 0 }; f.d = dpadAt(f, x, y); fingers.set(e.pointerId, f); }
      else if (c) {
        if (c.latch) { if (latched.has(c.id)) latched.delete(c.id); else latched.add(c.id); fingers.set(e.pointerId, { kind: 'tap', id: c.id }); }
        else { held.add(c.id); fingers.set(e.pointerId, { kind: 'button', id: c.id }); }
        if (navigator.vibrate) try { navigator.vibrate(8); } catch (err) {}
      } else {
        // a free part of the screen: the stick when it is on the stick's side (the knob jumps to the finger from the
        // fixed base), otherwise the camera
        const s = stickCtl(), ctxDef = profile.contexts.find((d) => d.id === ctx) || {};
        if (s && x < W * (profile.stickZone || 0.4) && y > H * 0.3) { fingers.set(e.pointerId, { kind: 'stick', id: s.id }); stickMove({ id: s.id }, x, y); }
        else if (ctxDef.look) fingers.set(e.pointerId, { kind: 'look', x, y });
      }
      paint();
    }
    function move(e) {
      const f = fingers.get(e.pointerId);
      if (!f) return;
      e.preventDefault();
      const x = e.clientX, y = e.clientY;
      if (f.kind === 'move') {
        const c = userCtl(f.id);
        c.dx = (c.dx || 0) + (x - f.x) / unit;
        c.dy = (c.dy || 0) + (y - f.y) / unit;
        f.x = x; f.y = y;
        layout();
      } else if (f.kind === 'stick') stickMove(f, x, y);
      else if (f.kind === 'dpad') f.d = dpadAt(f, x, y);
      else if (f.kind === 'look') { look.dx += x - f.x; look.dy += y - f.y; f.x = x; f.y = y; }
      paint();
    }
    function up(e) {
      const f = fingers.get(e.pointerId);
      if (!f) return;
      fingers.delete(e.pointerId);
      if (f.kind === 'move') save();
      else if (f.kind === 'stick') { const s = stickOf(f.id); s.x = s.y = 0; }
      else if (f.kind === 'button') { if (![...fingers.values()].some((g) => g.id === f.id)) held.delete(f.id); }
      paint();
    }
    root.addEventListener('pointerdown', down);
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerup', up);
    root.addEventListener('pointercancel', up);
    root.addEventListener('contextmenu', (e) => e.preventDefault());
    top.addEventListener('pointerdown', (e) => {
      const b = e.target.closest('[data-top]');
      if (!b || editing) return;   // in the editor the root's handler picks and moves it
      e.stopPropagation();
      e.preventDefault();
      const def = topDefs.find((d) => d.id === b.dataset.top);
      if (!def) return;
      if (def.id === 'edit') return api.edit(true);
      if (def.id === 'hide') { hidden = !hidden; return paint(); }
      if (def.buttons) {
        held.add('top:' + def.id);
        b.classList.add('on');
        const id = e.pointerId;
        const end = (ev) => { if (ev.pointerId !== id) return; held.delete('top:' + def.id); b.classList.remove('on'); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); };
        addEventListener('pointerup', end);
        addEventListener('pointercancel', end);
      } else if (opt.onAction) opt.onAction(def.id);
    });
    addEventListener('resize', () => { layout(); paint(); });
    if (window.visualViewport) visualViewport.addEventListener('resize', () => { layout(); paint(); });

    const api = {
      get editing() { return editing; },
      get context() { return ctx; },
      setContext(id) {
        const next = ctxIds.includes(id) ? id : ctxIds[0];
        if (next === ctx) return;
        ctx = next;
        latched.clear();
        paint();
      },
      setVisible(on) {
        on = !!on;
        if (on === visible) return;
        visible = on;
        if (!on) api.releaseAll();
        layout();
        paint();
      },
      setStrings(s) { strings = Object.assign({}, DEFAULT_STRINGS, s || {}); paint(); },
      edit(on) {
        editing = !!on;
        api.releaseAll();
        if (editing) { editCtx = ctx; selected = null; }
        layout();
        paint();
        if (opt.onEdit) opt.onEdit(editing);
      },
      releaseAll() {
        fingers.clear(); held.clear(); latched.clear();
        sticks.left.x = sticks.left.y = sticks.right.x = sticks.right.y = 0; look.dx = look.dy = 0;
        paint();
      },
      poll() {
        const b = pads.buttons, a = pads.axes;
        b.fill(0); a.fill(0);
        if (!visible || editing) { pads.active = false; return pads; }
        const press = (names) => { for (const n of names || []) if (BTN[n] !== undefined) b[BTN[n]] = 1; };
        for (const id of held) {
          if (id.startsWith('top:')) press((topDefs.find((d) => 'top:' + d.id === id) || {}).buttons);
          else press((byId.get(id) || {}).buttons);
        }
        for (const id of latched) press((byId.get(id) || {}).buttons);
        let d = 0;
        for (const f of fingers.values()) if (f.kind === 'dpad') d |= f.d;
        if (d !== dpadDir) { dpadDir = d; paint(); }
        const dp = controls.find((c) => c.kind === 'dpad');
        const dmap = (dp && dp.dirs) || ['UP', 'DOWN', 'LEFT', 'RIGHT'];
        if (d & 1) press([dmap[0]]); if (d & 2) press([dmap[1]]); if (d & 4) press([dmap[2]]); if (d & 8) press([dmap[3]]);
        a[0] = sticks.left.x; a[1] = sticks.left.y;
        // drag to look: the finger's speed becomes the right stick (it stops when the finger stops)
        const k = (profile.lookSpeed || 1) / (unit * 4);
        a[2] = clamp(look.dx * k, -1, 1); a[3] = clamp(look.dy * k * (profile.lookInvertY ? -1 : 1), -1, 1);
        look.dx = 0; look.dy = 0;
        if (sticks.right.x || sticks.right.y) { a[2] = sticks.right.x; a[3] = sticks.right.y; }
        pads.active = fingers.size > 0 || latched.size > 0 || held.size > 0;   // held: the top row's buttons have no finger here
        return pads;
      },
    };
    layout();
    paint();
    return api;
  }

  // The PS2 pad of every PS2 page: every button and both sticks (user, 2026-11-15: "la PS2 a 2 joysticks"). Context
  // 'sticks' draws the right stick, 'drag' turns the camera with a finger on the free screen instead. The shoulders sit
  // at the screen's edges, off a 16:9 picture's corners where games draw their HUD; `port` = the portrait places.
  const ps2 = {
    id: 'ps2', stickZone: 0.36, contexts: [{ id: 'sticks', name: 'camStick' }, { id: 'drag', name: 'camDrag', look: true }],
    top: [{ id: 'pause', buttons: ['START'] }, { id: 'camera', buttons: ['SELECT'] }, { id: 'edit' }, { id: 'hide' }],
    controls: [
      { id: 'STICK', kind: 'stick', size: 54, x: ['left', 112], y: ['bottom', -136], port: { x: ['left', 78], y: ['bottom', -160] } },
      { id: 'L3', size: 17, buttons: ['L3'], label: 'L3', x: ['STICK', 60], y: ['STICK', 60] },
      { id: 'DPAD', kind: 'dpad', size: 46, x: ['left', 52], y: ['bottom', -52] },   // 38 was too small (user, 2026-12-20)
      { id: 'L2', kind: 'pill', size: 24, buttons: ['L2'], label: 'L2', x: ['left', 32], y: ['top', 24], port: { y: ['bottom', -276] } },
      { id: 'L1', kind: 'pill', size: 24, buttons: ['L1'], label: 'L1', x: ['left', 32], y: ['top', 62], port: { x: ['left', 98], y: ['bottom', -276] } },
      { id: 'R2', kind: 'pill', size: 24, buttons: ['R2'], label: 'R2', x: ['right', -32], y: ['top', 24], port: { y: ['bottom', -276] } },
      { id: 'R1', kind: 'pill', size: 24, buttons: ['R1'], label: 'R1', x: ['right', -32], y: ['top', 62], port: { x: ['right', -98], y: ['bottom', -276] } },
      { id: 'TRIANGLE', size: 26, buttons: ['TRIANGLE'], symbol: 'TRIANGLE', x: ['right', -84], y: ['bottom', -204], port: { x: ['right', -78], y: ['bottom', -218] } },
      { id: 'CIRCLE', size: 26, buttons: ['CIRCLE'], symbol: 'CIRCLE', x: ['right', -36], y: ['bottom', -156], port: { x: ['right', -30], y: ['bottom', -170] } },
      { id: 'CROSS', size: 26, buttons: ['CROSS'], symbol: 'CROSS', x: ['right', -84], y: ['bottom', -108], port: { x: ['right', -78], y: ['bottom', -122] } },
      { id: 'SQUARE', size: 26, buttons: ['SQUARE'], symbol: 'SQUARE', x: ['right', -132], y: ['bottom', -156], port: { x: ['right', -126], y: ['bottom', -170] } },
      { id: 'RSTICK', kind: 'stick', side: 'right', size: 40, x: ['right', -168], y: ['bottom', -52], port: { x: ['right', -58], y: ['bottom', -46] }, when: ['sticks'] },
      { id: 'R3', size: 17, buttons: ['R3'], label: 'R3', x: ['right', -30], y: ['bottom', -30], port: { x: ['right', -128], y: ['bottom', -40] }, when: ['sticks', 'drag'] },
    ],
  };

  window.PETouch = { create, profiles: { ps2 }, BUTTONS: BTN };
})();
