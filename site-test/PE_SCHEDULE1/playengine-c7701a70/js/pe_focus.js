// PlayEngine focus guard: the game never pauses because the page lost focus (another window or app clicked,
// a second screen, the window minimised or covered, another tab).
//
// Load it FIRST, as a classic script in <head>, before any script of the page:
//   <script src="/playengine/js/pe_focus.js"></script>
// For an event aimed at the window, the browser calls the listeners in the order they were added, so this guard
// must be added before the page's own 'blur' handler. playengine.js imports it too (a late guard still covers
// visibility, hasFocus and requestAnimationFrame, but not a 'blur' handler added before it).
//
// What it does, unless switched off (PlayEngine option pauseOnBlur: true sets window.__peFocusGuard.off):
// - stops window 'blur' before any later listener of the page;
// - stops document 'visibilitychange' at the window (first on the event's path, so before every document listener)
//   and fires 'pe-visibility' on the window instead, for PlayEngine;
// - document.hasFocus() answers true;
// - a hidden page gets no requestAnimationFrame and the ports' game loops run on it: while the page is hidden,
//   rAF callbacks are served by a ~60 Hz timer (pending ones move over when the page hides).
// 'pagehide' (where pages save) is untouched.
(function () {
  if (window.__peFocusGuard) return;
  const g = (window.__peFocusGuard = { off: false });

  const nativeRaf = window.requestAnimationFrame, nativeCancel = window.cancelAnimationFrame;
  const frames = new Map();
  let next = 1;
  window.requestAnimationFrame = function (cb) {
    const id = next++;
    const f = { raf: 0, timer: 0, run: (t) => { if (frames.delete(id)) cb(typeof t === 'number' ? t : performance.now()); } };
    if (document.hidden && !g.off) f.timer = setTimeout(f.run, 16);
    else f.raf = nativeRaf.call(window, f.run);
    frames.set(id, f);
    return id;
  };
  window.cancelAnimationFrame = function (id) {
    const f = frames.get(id);
    if (!f) return;
    frames.delete(id);
    if (f.raf) nativeCancel.call(window, f.raf); else clearTimeout(f.timer);
  };

  window.addEventListener('blur', (e) => { if (!g.off && e.target === window) e.stopImmediatePropagation(); }, true);
  window.addEventListener('visibilitychange', (e) => {
    if (g.off || e.target !== document) return;
    e.stopImmediatePropagation();
    window.dispatchEvent(new Event('pe-visibility'));
    if (!document.hidden) return;
    for (const f of frames.values()) {
      if (f.raf) { nativeCancel.call(window, f.raf); f.raf = 0; f.timer = setTimeout(f.run, 16); }
    }
  }, true);

  const hasFocus = Document.prototype.hasFocus;
  Document.prototype.hasFocus = function () { return g.off ? hasFocus.call(this) : true; };
})();
