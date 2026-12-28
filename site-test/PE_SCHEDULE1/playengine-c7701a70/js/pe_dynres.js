// Dynamic resolution and frame statistics.
//
// The executor feeds it, once per presented frame, the GPU time of that frame
// (submit -> work done) and the interval between presents. It publishes a
// recommended render scale; producers that can change their internal
// resolution read it (pe_render_scale / RingWriter.renderScale) and apply it
// at a moment that suits them (between scenes, or every few seconds).
//
// Rules (from the PlayTab ports' experience):
// - Hold 60 fps first, then raise sharpness ("performance first").
// - Go down fast (sustained overload for ~0.5 s), go up slowly (~3 s of headroom)
//   so the picture does not pump.
// - Never go up while the producer itself is the bottleneck (frame interval high but
//   GPU time low): a higher scale would not help and the CPU is what is slow.

export class DynRes {
  constructor({ start = 1, min = 0.5, max = 4, step = 0.25, targetMs = 1000 / 60, enabled = true } = {}) {
    this.scale = start;
    this.min = min;
    this.max = max;
    this.step = step;
    this.targetMs = targetMs;
    this.enabled = enabled;
    this.gpuMs = 0;     // EMA
    this.frameMs = 0;   // EMA
    this.over = 0;      // consecutive overloaded frames
    this.under = 0;     // consecutive frames with headroom
    this.cooldown = 0;  // frames to wait after a change
    this.changes = 0;
    this.steps = null;  // coarse producers: the only scales they can render at (see setSteps)
    this.failed = new Map();  // step -> { at, count }: when and how often the GPU could not hold it
  }

  // Producers that render at a few fixed scales (the PS2 GS at 1x, 2x, 3x) and pay for each change (the PS2 GS
  // stops about a second to move its VRAM) step between them: one step down after sustained overload, one step
  // up only when the GPU time scaled to that step fits, and back up to a
  // step that failed only after 2 minutes, then 4, 8 ... so the scale does not pump between two steps.
  setSteps(steps) {
    this.steps = steps && steps.length ? [...steps].sort((a, b) => a - b) : null;
    this.failed.clear();
    if (this.steps) this.scale = this._snap(this.scale);
    this.over = 0; this.under = 0;
    this.cooldown = 300; // the first seconds build pipelines and stream the scene: not a measure of the GPU
  }
  _snap(s) {
    let best = this.steps[0];
    for (const x of this.steps) if (x <= s + 1e-6 && x >= this.min - 1e-6 && x <= this.max + 1e-6) best = x;
    return best;
  }

  _stepFrame(budget) {
    const i = this.steps.indexOf(this.scale);
    let next = this.scale;
    const now = performance.now();
    if (this.over > 30 && i > 0) {
      next = this.steps[i - 1];
      const f = this.failed.get(this.scale);
      this.failed.set(this.scale, { at: now, count: f ? f.count + 1 : 1 });
    } else if (this.under > 180 && i >= 0 && i + 1 < this.steps.length && this.steps[i + 1] <= this.max + 1e-6) {
      const up = this.steps[i + 1], k = up / this.scale;
      const f = this.failed.get(up);
      if (this.gpuMs * k * k < budget * 0.75 && !(f && now - f.at < 120000 * 2 ** (f.count - 1))) next = up;
      else this.under = 0;
    }
    if (next === this.scale) return false;
    this.scale = next;
    this.over = 0; this.under = 0;
    this.cooldown = 240; // the producer stops to rebuild at the new scale: let it settle before judging again
    this.changes++;
    return true;
  }

  setBounds(min, max) {
    this.min = min; this.max = max;
    this.scale = Math.min(max, Math.max(min, this.scale));
    if (this.steps) this.scale = this._snap(this.scale);
  }

  // Detects 30 fps games: if the producer presents steadily every ~33 ms with the GPU idle,
  // the budget is 33 ms, not 16.7 ms.
  _budget() {
    if (this.frameMs > 28 && this.frameMs < 38 && this.gpuMs < 20) return 1000 / 30;
    return this.targetMs;
  }

  // Returns true when the recommended scale changed.
  frame(gpuMs, frameMs) {
    // A stall (streaming, a pipeline compile, the tab coming back) says nothing about the GPU's steady load: left
    // out, so one hitch does not lower the resolution (web-gta drops intervals over a second the same way).
    if (frameMs > 250 || gpuMs > 250) return false;
    const a = 0.1;
    this.gpuMs = this.gpuMs ? this.gpuMs + (gpuMs - this.gpuMs) * a : gpuMs;
    this.frameMs = this.frameMs ? this.frameMs + (frameMs - this.frameMs) * a : frameMs;
    if (!this.enabled) return false;
    if (this.cooldown > 0) { this.cooldown--; return false; }
    const budget = this._budget();
    const gpuBound = this.gpuMs > budget * 0.85;
    const headroom = this.gpuMs < budget * 0.55 && this.frameMs < budget * 1.1;
    if (gpuBound) { this.over++; this.under = 0; }
    else if (headroom) { this.under++; this.over = 0; }
    else { this.over = Math.max(0, this.over - 1); this.under = Math.max(0, this.under - 1); }
    if (this.steps) return this._stepFrame(budget);

    let next = this.scale;
    if (this.over > 30) next = this.scale - this.step;
    else if (this.under > 180) next = this.scale + this.step;
    next = Math.min(this.max, Math.max(this.min, Math.round(next / this.step) * this.step));
    if (next !== this.scale) {
      this.scale = next;
      this.over = 0; this.under = 0;
      this.cooldown = 90; // let the producer apply it and the averages settle
      this.changes++;
      return true;
    }
    return false;
  }
}

// Rolling FPS / frame time stats for the page's overlay.
export class FrameStats {
  constructor() { this.reset(); }
  reset() {
    this.t0 = performance.now(); this.frames = 0; this.worst = 0; this.draws = 0; this.last = 0;
    this.slow = 0; // frames over 20 ms
  }
  present(now, draws) {
    if (this.last) {
      const dt = now - this.last;
      if (dt > this.worst) this.worst = dt;
      if (dt > 20) this.slow++;
    }
    this.last = now; this.frames++; this.draws += draws;
  }
  // Snapshot and reset every `ms`.
  take(now) {
    const dt = now - this.t0;
    const s = { fps: (this.frames * 1000) / Math.max(1, dt), worstMs: this.worst, slow: this.slow,
      drawsPerFrame: this.frames ? this.draws / this.frames : 0 };
    this.t0 = now; this.frames = 0; this.worst = 0; this.draws = 0; this.slow = 0;
    return s;
  }
}
