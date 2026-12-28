// Vblank clock: 60 vblanks per second whatever the display does.
//
// Games tie their logic (and their audio) to vblank, so the count per second must stay 60:
// - 60-75 Hz display: one vblank per refresh, in phase with the display.
// - 90/120/144/240 Hz: fixed 60 Hz deadlines, each served by the nearest refresh (even spacing).
// - 30 Hz rAF (iOS Low Power Mode, Android battery saver, some TVs and car screens) and
//   throttled or hidden pages: the timer serves the deadlines rAF misses, so the game keeps
//   full speed; the screen simply shows every other frame.
// Deadlines advance by a fixed period, so the average is exactly 60 Hz even when ticks are late;
// after a long gap (tab suspended) the clock resynchronises instead of firing a burst.
export const VBLANK_PERIOD = 1000 / 60;

export class VblankClock {
  constructor(fire, period = VBLANK_PERIOD) {
    this.fire = fire;
    this.period = period;
    this.due = 0;
    this.lastRaf = 0;
    this.refresh = 60;  // measured display refresh (EMA), Hz
    this.fromTimer = 0; // vblanks served by the timer (diagnostics)
  }

  // Serves every deadline up to now + slack; at most one catch-up tick per call.
  _serve(now, slack, timer) {
    if (!this.due || now - this.due > 4 * this.period) this.due = now; // start or resync
    let n = 0;
    while (now >= this.due - slack && n < 2) {
      this.due += this.period;
      n++;
      if (timer) this.fromTimer++;
      this.fire();
    }
    return n;
  }

  // Call from requestAnimationFrame.
  raf(now) {
    if (this.lastRaf) {
      const dt = now - this.lastRaf;
      if (dt > 2 && dt < 100) this.refresh += (1000 / dt - this.refresh) * 0.05;
    }
    this.lastRaf = now;
    // Serve the deadline nearest to this refresh: up to half a refresh early.
    return this._serve(now, Math.min(500 / this.refresh, this.period / 2), false);
  }

  // Call from a timer woken just after each deadline. It serves only deadlines rAF has
  // missed: while rAF runs at >= 50 Hz it waits past the latest moment rAF could serve
  // (half a refresh), so vblanks stay in phase with the screen; otherwise 2.5 ms late.
  timer(now) {
    const rafLive = this.refresh >= 50 && now - this.lastRaf < 2 * this.period;
    const late = rafLive ? Math.min(500 / this.refresh, this.period / 2) + 1 : 2.5;
    return this._serve(now, -late, true);
  }

  // Delay until the timer should next look (ms).
  nextTimerDelay(now) {
    const rafLive = this.refresh >= 50 && now - this.lastRaf < 2 * this.period;
    const late = rafLive ? Math.min(500 / this.refresh, this.period / 2) + 1.5 : 3;
    return Math.max(1, this.due + late - now);
  }
}
