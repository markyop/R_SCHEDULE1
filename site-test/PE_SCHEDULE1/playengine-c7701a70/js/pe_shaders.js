// PlayEngine's own shaders: the present / upscale pass, in WGSL and GLSL ES 3.00.
//
// Filters:
//   nearest  -> "sharp bilinear": pixel-exact look at integer and non-integer scales,
//               without the uneven pixel widths plain nearest gives at 1.5x, 2.25x ...
//   bilinear -> plain bilinear.
//   sharp    -> bilinear + contrast-adaptive sharpening (CAS-like, clamped to the
//               3x3 neighbourhood so it never rings). The "never pixelated, never
//               blurry" default for console pictures upscaled to 1080p and up.
//
// Uniform block (both languages), 48 bytes:
//   src   : vec4  (x, y, w, h) source rectangle in texels
//   size  : vec4  (texW, texH, dstW, dstH)
//   parm  : vec4  (filter, sharpness, flipY, 0)

export const PRESENT_WGSL = /* wgsl */`
struct P { src: vec4f, size: vec4f, parm: vec4f };
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var t: texture_2d<f32>;
@group(0) @binding(2) var s: sampler;

struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f };

@vertex fn vs_main(@builtin(vertex_index) i: u32) -> VO {
  var o: VO;
  let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  o.pos = vec4f(q * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(q.x, 1.0 - q.y);
  return o;
}

fn texel(px: vec2f) -> vec3f {
  return textureSampleLevel(t, s, px / p.size.xy, 0.0).rgb;
}

@fragment fn fs_main(v: VO) -> @location(0) vec4f {
  let px = p.src.xy + v.uv * p.src.zw;          // source position in texels
  let mode = i32(p.parm.x);
  if (mode == 1) {
    // sharp bilinear: snap to texel centres, blend only across the edge band
    let scale = max(p.size.zw / p.src.zw, vec2f(1.0));
    let fl = floor(px - 0.5) + 0.5;
    let f = clamp((px - fl - 0.5) * scale + 0.5, vec2f(0.0), vec2f(1.0));
    return vec4f(texel(fl + f), 1.0);
  }
  let c = texel(px);
  if (mode == 2) { return vec4f(c, 1.0); }
  // sharp: CAS-like
  let n = texel(px + vec2f(0.0, -1.0));
  let sth = texel(px + vec2f(0.0, 1.0));
  let w = texel(px + vec2f(-1.0, 0.0));
  let e = texel(px + vec2f(1.0, 0.0));
  let mn = min(c, min(min(n, sth), min(w, e)));
  let mx = max(c, max(max(n, sth), max(w, e)));
  let amp = sqrt(clamp(min(mn, 2.0 - mx) / max(mx, vec3f(1e-4)), vec3f(0.0), vec3f(1.0)));
  let k = amp * (-0.125 - 0.075 * p.parm.y);   // negative lobe weight
  let r = (c + (n + sth + w + e) * k) / (1.0 + 4.0 * k);
  return vec4f(clamp(r, mn, mx), 1.0);
}
`;

export const PRESENT_VS = `#version 300 es
out vec2 v_uv;
void main() {
  vec2 q = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(q * 2.0 - 1.0, 0.0, 1.0);
  v_uv = vec2(q.x, 1.0 - q.y);
}`;

export const PRESENT_FS = `#version 300 es
precision highp float;
uniform vec4 u_src, u_size, u_parm;
uniform sampler2D u_tex;
in vec2 v_uv;
out vec4 o;
vec3 texel(vec2 px) { return textureLod(u_tex, px / u_size.xy, 0.0).rgb; }
void main() {
  vec2 px = u_src.xy + v_uv * u_src.zw;
  int mode = int(u_parm.x);
  if (mode == 1) {
    vec2 scale = max(u_size.zw / u_src.zw, vec2(1.0));
    vec2 fl = floor(px - 0.5) + 0.5;
    vec2 f = clamp((px - fl - 0.5) * scale + 0.5, 0.0, 1.0);
    o = vec4(texel(fl + f), 1.0); return;
  }
  vec3 c = texel(px);
  if (mode == 2) { o = vec4(c, 1.0); return; }
  vec3 n = texel(px + vec2(0.0, -1.0)), s = texel(px + vec2(0.0, 1.0));
  vec3 w = texel(px + vec2(-1.0, 0.0)), e = texel(px + vec2(1.0, 0.0));
  vec3 mn = min(c, min(min(n, s), min(w, e)));
  vec3 mx = max(c, max(max(n, s), max(w, e)));
  vec3 amp = sqrt(clamp(min(mn, 2.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0));
  vec3 k = amp * (-0.125 - 0.075 * u_parm.y);
  vec3 r = (c + (n + s + w + e) * k) / (1.0 + 4.0 * k);
  o = vec4(clamp(r, mn, mx), 1.0);
}`;

// Picks the effective filter for a present.
export function effectiveFilter(filter, srcW, srcH, dstW, dstH) {
  if (filter === 1 || filter === 2 || filter === 3) return filter;
  const ratio = Math.min(dstW / Math.max(1, srcW), dstH / Math.max(1, srcH));
  return ratio >= 1.4 ? 3 : 2; // auto: sharpen real upscales, plain bilinear near 1:1 or downscales
}

// Letterboxed destination rectangle inside a canvas.
export function fitRect(cw, ch, sw, sh, keepAspect, aspect) {
  if (!keepAspect) return [0, 0, cw, ch];
  const a = aspect > 0 ? aspect : sw / sh;
  let w = cw, h = Math.round(cw / a);
  if (h > ch) { h = ch; w = Math.round(ch * a); }
  return [Math.floor((cw - w) / 2), Math.floor((ch - h) / 2), w, h];
}
