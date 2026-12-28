// PlayEngine RULE 8: a game that needs the mouse keeps it INSIDE the game window (user, 2026-12-19: the pointer of Hotline Miami left the screen).
// Pointer Lock on the game's element while it plays; the page keeps the game's own cursor (a point clamped to the element) and hands it to the game
// as ordinary mouse events, so a game written for a free pointer needs no change. Released for any page layer (menu, boot, halt) and when the game
// is paused; locked again by the next click. Esc leaves the lock in the browser: `onEscape` tells the game (pause).
//
//   const mouse = PEMouse.create({ el: gameCanvas, active: () => running && !gated() && !enginePaused,
//     deliver: (type, x, y, button, buttons) => gameCanvas.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button, buttons, bubbles: true })),
//     onEscape: () => pauseGame(), sensitivity: 1, circle: 0.42 });   // circle: turn around the centre, 360 degrees
//   mouse.poll()     every page frame (locks / unlocks as `active` changes)      mouse.cursor() -> { x, y } in client pixels
(function () {
  'use strict';
  function create(o) {
    const el = o.el, sens = o.sensitivity || 1;
    const cur = { x: 0, y: 0, set: false };
    let leaving = false, wasLocked = false;
    const rect = () => el.getBoundingClientRect();
    const locked = () => document.pointerLockElement === el;
    const place = (r) => { if (!cur.set) { cur.x = r.left + r.width / 2; cur.y = r.top + r.height / 2; cur.set = true; } };
    // `circle` (a game that turns around a point, aim or look around the player): the cursor slides along a circle of that radius (share of the
    // picture's height) around the centre instead of sticking in an edge or a corner, so the turn is a full 360 degrees.
    const clamp = (r) => {
      if (o.circle) {
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2, R = o.circle * r.height, dx = cur.x - cx, dy = cur.y - cy, d = Math.hypot(dx, dy);
        if (d > R) { cur.x = cx + dx * R / d; cur.y = cy + dy * R / d; }
        return;
      } cur.x = Math.max(r.left, Math.min(r.right - 1, cur.x)); cur.y = Math.max(r.top, Math.min(r.bottom - 1, cur.y)); };
    const buttonsOf = (e) => e.buttons;
    function take(e) {
      if (!locked() || !e.isTrusted) return;
      const r = rect(); place(r);
      e.stopImmediatePropagation(); e.preventDefault();
      if (e.type === 'mousemove') { cur.x += e.movementX * sens; cur.y += e.movementY * sens; clamp(r); }
      o.deliver(e.type, cur.x, cur.y, e.button, buttonsOf(e));
    }
    for (const type of ['mousemove', 'mousedown', 'mouseup']) el.addEventListener(type, take, true);
    // a pointer that is free (not locked yet): the game sees it as it is, and the first click locks it
    el.addEventListener('mousedown', (e) => { if (e.isTrusted && o.active() && !locked() && !document.pointerLockElement) lock(); }, true);
    el.addEventListener('mousemove', (e) => { if (e.isTrusted && !locked()) { cur.x = e.clientX; cur.y = e.clientY; cur.set = true; } }, true);
    function lock() { try { const p = el.requestPointerLock({ unadjustedMovement: true }); if (p && p.catch) p.catch(() => { try { el.requestPointerLock(); } catch (e) {} }); } catch (e) {} }
    function unlock() { if (locked()) { leaving = true; document.exitPointerLock(); } }
    document.addEventListener('pointerlockchange', () => {
      const now = locked();
      if (wasLocked && !now) { if (leaving) leaving = false; else if (o.active() && o.onEscape) o.onEscape(); }   // Esc: the browser took the lock
      wasLocked = now;
    });
    return {
      cursor: () => ({ x: cur.x, y: cur.y, set: cur.set }),
      // a pad's stick moves the same cursor (dx, dy in client pixels); the caller then delivers the move
      move(dx, dy) { const r = rect(); place(r); cur.x += dx; cur.y += dy; clamp(r); },
      lock, unlock, locked,
      poll() { if (!o.active() && locked()) unlock(); },
    };
  }
  window.PEMouse = { create };
})();
