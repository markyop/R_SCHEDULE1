// Device tiers: phone, tablet, laptop, desktop, software.
// The form factor is read on the page (screen, touch, UA hints); the GPU class is read
// where the GPU lives (adapter info in the executor). decideTier() merges both.
import { TIER, TIER_NAMES } from './pe_protocol.js';

// Per-tier defaults. Scales are multiples of the console's native resolution (x100 in the ring).
// dprCap limits the canvas backing store (fill rate on phones); maxCanvasPixels bounds it as well.
export const TIER_PRESETS = {
  [TIER.PHONE]:    { startScale: 1.0, minScale: 0.5, maxScale: 2.0, dprCap: 2.0, maxCanvasPixels: 1920 * 1080, filter: 'sharp', inFlight: 2 },
  [TIER.TABLET]:   { startScale: 1.5, minScale: 0.75, maxScale: 3.0, dprCap: 2.0, maxCanvasPixels: 2560 * 1600, filter: 'sharp', inFlight: 2 },
  [TIER.LAPTOP]:   { startScale: 2.0, minScale: 1.0, maxScale: 4.0, dprCap: 2.0, maxCanvasPixels: 2560 * 1600, filter: 'sharp', inFlight: 2 },
  [TIER.DESKTOP]:  { startScale: 3.0, minScale: 1.0, maxScale: 6.0, dprCap: 3.0, maxCanvasPixels: 3840 * 2160, filter: 'sharp', inFlight: 2 },
  [TIER.SOFTWARE]: { startScale: 1.0, minScale: 0.5, maxScale: 1.0, dprCap: 1.0, maxCanvasPixels: 1280 * 720, filter: 'bilinear', inFlight: 1 },
};

// Page side: what kind of device is this? Runs on the main thread (needs window/screen/matchMedia).
export function probeFormFactor() {
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const uaData = nav.userAgentData;
  const ua = nav.userAgent || '';
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const fine = typeof matchMedia === 'function' && matchMedia('(any-pointer: fine)').matches;
  const touch = (nav.maxTouchPoints || 0) > 0;
  // A computer always has a pointer that hovers (mouse, touchpad). Touch-first devices that also
  // report a fine pointer (stylus, desktop-site mode, e.g. a Xiaomi Pad in Brave with an
  // "X11; Linux x86_64" UA) have none: touch-only still holds for them.
  const hover = typeof matchMedia === 'function' && matchMedia('(any-hover: hover)').matches;
  const touchOnly = coarse && (!fine || !hover);
  const sw = typeof screen !== 'undefined' ? Math.min(screen.width, screen.height) : 1080;
  const lw = typeof screen !== 'undefined' ? Math.max(screen.width, screen.height) : 1920;
  // iPadOS reports itself as a Mac: a "Mac" with touch points is an iPad.
  const ipad = /Macintosh/.test(ua) && touch;
  const mobileHint = uaData ? !!uaData.mobile : /Android.+Mobile|iPhone|iPod|Windows Phone/i.test(ua);
  const tabletUA = ipad || /iPad|Tablet|Android(?!.*Mobile)/i.test(ua);
  let form;
  if (mobileHint || (touchOnly && sw < 600)) form = 'phone';
  else if (tabletUA || (touchOnly && touch)) form = 'tablet';
  else form = 'computer';
  return {
    form,
    shortSide: sw, longSide: lw,
    dpr: typeof devicePixelRatio === 'number' ? devicePixelRatio : 1,
    // Both 0 (unknown) in Brave, which gives random values (fingerprint protection): 4 to 16 cores and 4 to 32 GB read on
    // one PC. Same rule in ui/pe_boot.js (countsKnown).
    cores: nav.brave ? 0 : nav.hardwareConcurrency || 4,
    memoryGB: nav.brave ? 0 : nav.deviceMemory || 0, // Chromium only, capped at 8
    saveData: !!(nav.connection && nav.connection.saveData),
    battery: null, // filled asynchronously by probeBattery()
    platform: uaData ? uaData.platform : (/(Win|Mac|Linux|Android|iPhone|iPad)/.exec(ua) || [''])[0],
  };
}

export async function probeBattery(ff) {
  try {
    if (navigator.getBattery) {
      const b = await navigator.getBattery();
      ff.battery = { charging: b.charging, level: b.level };
    }
  } catch { /* not exposed */ }
  return ff;
}

// GPU side: classify the adapter. info: { vendor, architecture, device, description, fallback, maxTex }
export function classifyGpu(info) {
  const s = `${info.vendor || ''} ${info.architecture || ''} ${info.device || ''} ${info.description || ''}`.toLowerCase();
  if (info.fallback || /swiftshader|llvmpipe|software|basic render|microsoft basic/.test(s)) return 'software';
  if (/apple/.test(s)) return 'apple';                       // M-series / A-series: fast, unified memory
  if (/adreno|mali|powervr|qualcomm|arm|samsung|xclipse|img/.test(s)) return 'mobile';
  if (/nvidia|geforce|rtx|gtx|quadro|radeon rx|radeon pro|amd.*(navi|rdna|vega|polaris)|arc a|intel arc/.test(s)) return 'discrete';
  if (/intel|uhd|iris|radeon(tm)? graphics|vega \d+ graphics|amd/.test(s)) return 'integrated';
  return 'unknown';
}

// form: from probeFormFactor; gpu: classifyGpu() result.
export function decideTier(form, gpu) {
  if (gpu === 'software') return TIER.SOFTWARE;
  if (form.form === 'phone') return TIER.PHONE;
  if (form.form === 'tablet') return gpu === 'apple' ? TIER.LAPTOP : TIER.TABLET;
  if (gpu === 'discrete') return TIER.DESKTOP;
  if (gpu === 'apple') return (form.cores >= 10 ? TIER.DESKTOP : TIER.LAPTOP);
  if (gpu === 'mobile') return TIER.TABLET; // ARM laptops / Chromebooks
  return TIER.LAPTOP; // integrated or unknown
}

// Low battery (under 20 %, not charging) or the user's data saver: hold the frame rate
// at a lower resolution, which also keeps the device cooler.
export function wantsPowerSave(form) {
  if (!form) return false;
  const b = form.battery;
  return !!form.saveData || !!(b && !b.charging && b.level < 0.2);
}

// Highest render scale allowed in power-save mode.
export function powerSaveCap(p) { return Math.max(p.minScale, Math.min(p.maxScale, 1.5)); }

// Tier defaults adjusted to this exact device. form: probeFormFactor() (may be null);
// gpu: classifyGpu() result. Explicit overrides always win.
export function tierPreset(tier, overrides = {}, form = null, gpu = null) {
  const p = { ...(TIER_PRESETS[tier] || TIER_PRESETS[TIER.LAPTOP]) };
  const handheld = tier === TIER.PHONE || tier === TIER.TABLET;
  if (form) {
    const mem = form.memoryGB || 0; // 0 = unknown (Safari, Firefox)
    // Entry-level phones and tablets (2 GB or less): small targets, small canvas.
    if (mem && mem <= 2) {
      p.startScale = Math.min(p.startScale, 1);
      p.maxScale = Math.min(p.maxScale, 1.5);
      p.dprCap = Math.min(p.dprCap, 1.5);
      p.maxCanvasPixels = Math.min(p.maxCanvasPixels, 1280 * 720);
    } else if (mem && mem <= 4 && handheld) {
      p.maxScale = Math.min(p.maxScale, 2);
    }
    // Few cores on a handheld: the CPU side of the port is already tight, start at native.
    if (handheld && form.cores && form.cores <= 4) p.startScale = Math.min(p.startScale, 1);
  }
  // Apple GPUs in phones (A-series) are desktop-class for console resolutions.
  if (tier === TIER.PHONE && gpu === 'apple') { p.startScale = 1.5; p.maxScale = 3; }
  p.powerSave = wantsPowerSave(form);
  if (p.powerSave) {
    p.maxScale = powerSaveCap(p);
    p.startScale = Math.min(p.startScale, p.maxScale);
  }
  return Object.assign(p, overrides);
}

// Surface scale of WG producers (webgpu.h ports: the Xbox 360 renderer and later Dawn-based ones), as a fraction of
// the canvas. These ports draw their final picture into the surface at its full size; PlayEngine makes that surface
// smaller on small devices and presents it upscaled with the sharpening filter. Phones follow the GTA V mobile
// runtime's RAM profile (render scale 0.50 / 0.70 / 0.85 for 4.5 GB, 6.5 GB, more); dynamic resolution moves it
// between min and max from the measured GPU time.
export function surfacePreset(tier, form = null, gpu = null) {
  const mem = (form && form.memoryGB) || 0;  // 0 = unknown
  const ram = (small, mid, big, unknown) => (!mem ? unknown : mem <= 4.5 ? small : mem <= 6.5 ? mid : big);
  let p;
  switch (tier) {
    case TIER.PHONE: p = { start: gpu === 'apple' ? 0.85 : ram(0.5, 0.7, 0.85, 0.7), min: 0.5, max: 1 }; break;
    case TIER.TABLET: p = { start: ram(0.7, 0.85, 1, 0.85), min: 0.5, max: 1 }; break;
    case TIER.LAPTOP: p = { start: 1, min: 0.6, max: 1 }; break;
    case TIER.DESKTOP: p = { start: 1, min: 0.75, max: 1 }; break;
    default: p = { start: 0.5, min: 0.5, max: 0.5 };  // software rendering
  }
  if (wantsPowerSave(form)) { p.max = Math.min(p.max, 0.7); p.start = Math.min(p.start, p.max); }
  return p;
}

export function tierName(t) { return TIER_NAMES[t] || 'unknown'; }

// Canvas backing size for a CSS size, honouring the tier's DPR cap and pixel budget.
export function canvasSize(cssW, cssH, dpr, preset) {
  let r = Math.min(dpr || 1, preset.dprCap);
  let w = Math.max(1, Math.round(cssW * r)), h = Math.max(1, Math.round(cssH * r));
  const px = w * h;
  if (px > preset.maxCanvasPixels) {
    const k = Math.sqrt(preset.maxCanvasPixels / px);
    w = Math.max(1, Math.floor(w * k)); h = Math.max(1, Math.floor(h * k));
  }
  return [w, h];
}
