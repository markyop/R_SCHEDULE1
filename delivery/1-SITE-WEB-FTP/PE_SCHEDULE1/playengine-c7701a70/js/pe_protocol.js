// PlayEngine command protocol: the single JS source of truth.
// include/playengine.h holds the same numbers for C producers;
// tools/check_protocol.mjs fails when the two disagree.

export const PE_MAGIC = 0x31474550; // "PEG1"
export const PE_VERSION = 1;

// Ring header, in 32-bit words. The data area starts right after it.
export const H = {
  MAGIC: 0,
  VERSION: 1,
  CAPACITY: 2,     // bytes in the data area, power of two
  WRITE: 3,        // free-running byte counter, producer only
  READ: 4,         // free-running byte counter, consumer only
  VBLANK: 5,       // paced vblank counter (60 Hz cap on fast displays)
  FENCE: 6,        // highest completed fence value
  STATUS: 7,       // ST_* bits
  SCALE: 8,        // recommended render scale x100 (dynamic resolution)
  TIER: 9,         // TIER_* value
  GPU_MS: 10,      // GPU time of the last frames x100 (EMA)
  FRAME_MS: 11,    // time between presents x100 (EMA)
  PRESENTED: 12,   // PRESENT commands shown so far
  ERRORS: 13,      // validation / runtime errors so far
  CANVAS_W: 14,    // size to draw the final picture at: the canvas, or for WG producers the surface (canvas x
  CANVAS_H: 15,    // the device's surface scale, see pe_tier.js surfacePreset)
  MAX_TEX: 16,     // max 2D texture size
  REFRESH: 17,     // display refresh rate x100
  FEATURES: 18,    // FEAT_* bits
  EPOCH: 19,       // device epoch: changes when the device was lost and recreated
  SCALE_MIN: 20,   // dynamic resolution bounds x100 (tier, may be overridden)
  SCALE_MAX: 21,
  SUBMITTED: 22,   // PRESENT commands consumed (shown or not)
  CANVAS_FMT: 23,  // FMT_* of the canvas texture (WebGPU: BGRA8 or RGBA8): the surface format of WG producers
  LIMITS: 24,      // 24 words: WebGPU device limits in WG_LIMITS order, u32 each (capped), read by WG producers
  PIPES: 56,       // pipeline creates of the ring whose compile has ended, in ring order (pe_pipeline_done); 48-55
                   // and 57-63 belong to the producer
  WORDS: 64,
};
// Order of the device limits in the header from H.LIMITS (WebGPU backend only; 0 on WebGL2). 24 at most: words 48-63
// belong to the producer. The other limits are requested too; producers assume the WebGPU defaults for them.
export const WG_LIMITS = ['maxTextureDimension2D', 'maxTextureDimension3D',
  'maxTextureArrayLayers', 'maxBindGroups', 'maxBindingsPerBindGroup',
  'maxDynamicUniformBuffersPerPipelineLayout', 'maxDynamicStorageBuffersPerPipelineLayout',
  'maxSampledTexturesPerShaderStage', 'maxSamplersPerShaderStage', 'maxStorageBuffersPerShaderStage',
  'maxStorageTexturesPerShaderStage', 'maxUniformBuffersPerShaderStage', 'maxUniformBufferBindingSize',
  'maxStorageBufferBindingSize', 'minUniformBufferOffsetAlignment', 'minStorageBufferOffsetAlignment',
  'maxVertexBuffers', 'maxBufferSize', 'maxVertexAttributes',
  'maxInterStageShaderVariables', 'maxColorAttachments', 'maxColorAttachmentBytesPerSample',
  'maxComputeWorkgroupStorageSize', 'maxComputeInvocationsPerWorkgroup'];
const ALL_LIMITS = WG_LIMITS.length;
if (ALL_LIMITS > 24) throw new Error('WG_LIMITS: 24 header words at most');
export const HEADER_BYTES = H.WORDS * 4;

export const ST = {
  READY: 1 << 0,
  DEVICE_LOST: 1 << 1, // producer must recreate every resource (see EPOCH)
  HIDDEN: 1 << 2,      // page hidden: rendering paused, pause audio too
  WEBGL2: 1 << 3,
  WEBGPU: 1 << 4,
  FAILED: 1 << 5,      // no usable backend
};

export const FEAT = {
  COMPUTE: 1 << 0,
  STORAGE_TEXTURE: 1 << 1,
  FLOAT32_FILTER: 1 << 2,
  BC: 1 << 3,
  ETC2: 1 << 4,
  ASTC: 1 << 5,
  TIMESTAMP: 1 << 6,
  SPIRV: 1 << 7,       // CREATE_SHADER_SPIRV works (the page passed spirv: true; WebGPU only)
  // WebGPU device features for WG_* producers (the device has them; js/pe_wgpu.js passes their descriptors through)
  BC_SLICED_3D: 1 << 8,
  TEX_TIER1: 1 << 9,
  TEX_TIER2: 1 << 10,
  CLIP_DISTANCES: 1 << 11,
  FLOAT32_BLEND: 1 << 12,
  DEPTH32F_S8: 1 << 13,
  DEPTH_CLIP: 1 << 14,
  SHADER_F16: 1 << 15,
  RG11B10_RENDER: 1 << 16,
  INDIRECT_FIRST_INSTANCE: 1 << 17,
  DUAL_SOURCE_BLEND: 1 << 18,
  PRIMITIVE_INDEX: 1 << 19,
  TEX_SWIZZLE: 1 << 20,
};
// Device feature name of each FEAT bit above (pe_backend_webgpu.js).
export const WG_FEATURES = { BC_SLICED_3D: 'texture-compression-bc-sliced-3d', TEX_TIER1: 'texture-formats-tier1',
  TEX_TIER2: 'texture-formats-tier2', CLIP_DISTANCES: 'clip-distances', FLOAT32_BLEND: 'float32-blendable',
  DEPTH32F_S8: 'depth32float-stencil8', DEPTH_CLIP: 'depth-clip-control', SHADER_F16: 'shader-f16',
  RG11B10_RENDER: 'rg11b10ufloat-renderable', INDIRECT_FIRST_INSTANCE: 'indirect-first-instance',
  DUAL_SOURCE_BLEND: 'dual-source-blending', PRIMITIVE_INDEX: 'primitive-index',
  TEX_SWIZZLE: 'texture-component-swizzle' };

export const TIER = { PHONE: 1, TABLET: 2, LAPTOP: 3, DESKTOP: 4, SOFTWARE: 5 };
export const TIER_NAMES = { 1: 'phone', 2: 'tablet', 3: 'laptop', 4: 'desktop', 5: 'software' };

// WG_* ops (80-111): the WebGPU object model over the ring for webgpu.h producers (js/pe_wgpu.js, docs/03).
export const WG = {
  CREATE: 80,        // kind(K_*), id, jsonBytes, json (descriptor; PlayEngine ids where WebGPU wants objects)
  RELEASE: 81,       // id
  WRITE_BUFFER: 82,  // id, offsetLo, offsetHi, size, bytes...
  WRITE_TEXTURE: 83, // jsonBytes, dataBytes, json {destination, layout, size}, bytes... (json padded to 4)
  BEGIN_RENDER: 84,  // jsonBytes, json (GPURenderPassDescriptor, views as ids)
  END_PASS: 85,
  SET_PIPELINE: 86,  // id (render or compute)
  SET_BIND_GROUP: 87,// group, id, count, dynamic offsets...
  SET_VERTEX: 88,    // slot, buffer, offset, size (0xFFFFFFFF = rest)
  SET_INDEX: 89,     // buffer, 0 u16 / 1 u32, offset, size (0xFFFFFFFF = rest)
  VIEWPORT: 90,      // x, y, w, h, minDepth, maxDepth (f32)
  SCISSOR: 91,       // x, y, w, h
  BLEND_CONST: 92,   // r, g, b, a (f32)
  STENCIL_REF: 93,   // ref
  DRAW: 94,          // vertexCount, instanceCount, firstVertex, firstInstance
  DRAW_INDEXED: 95,  // indexCount, instanceCount, firstIndex, baseVertex (i32), firstInstance
  BEGIN_COMPUTE: 96,
  DISPATCH: 97,      // x, y, z
  COPY: 98,          // jsonBytes, json {op: b2b|b2t|t2b|t2t|clear|resolve, ...}
  SUBMIT: 99,        // finish the encoder and submit it
  MAP_READ: 100,     // buffer, offset, size, ptrLo, ptrHi, fence (copy into guest memory, then raise FENCE)
  PRESENT: 101,      // the frame drew into the surface id 0xFFFFFFF0: show it
  SURFACE: 102,      // w, h: size of this frame's surface (the producer read it from H.CANVAS_W/H). Smaller than the
                     // canvas: the executor draws it offscreen and presents it upscaled with the sharpening filter
  OCC_BEGIN: 103,    // index in the open render pass's occlusionQuerySet
  OCC_END: 104,
  K_BUFFER: 1, K_TEXTURE: 2, K_VIEW: 3, K_SAMPLER: 4, K_SHADER: 5, K_BIND_GROUP_LAYOUT: 6, K_PIPELINE_LAYOUT: 7,
  K_BIND_GROUP: 8, K_RENDER_PIPELINE: 9, K_COMPUTE_PIPELINE: 10, K_PIPELINE_BGL: 11,
  K_QUERY_SET: 12,
  SURFACE_ID: 0xFFFFFFF0, // the canvas texture of the current frame
};

// Command word 0: op in the low 16 bits, total length in words (header included) in the high 16.
export const OP = {
  NOP: 0,
  WRAP: 1,            // skip to the start of the data area

  CREATE_BUFFER: 16,  // id, size, usage(BUF_*)
  WRITE_BUFFER: 17,   // id, offset, ptrLo, ptrHi, size            (data in guest memory)
  WRITE_BUFFER_INLINE: 18, // id, offset, size, bytes...           (data in the ring)
  CREATE_TEXTURE: 19, // id, width, height, format(FMT_*), flags(TEX_*), mipLevels [, depthOrLayers (VOLUME: depth)]
  WRITE_TEXTURE: 20,  // id, x, y, w, h, ptrLo, ptrHi, bytesPerRow, mip [, z, depth] (z: layer or slice; depth: how many)
  CREATE_SAMPLER: 21, // id, flags(SMP_*) [, minLod, maxLod (f32)]
  CREATE_SHADER: 22,  // id, wgslBytes, vsBytes, fsBytes, text (padded to 4)
  CREATE_PIPELINE: 23,// id, shader, P0, P1, P2, nbuf, (stride|step<<31) x nbuf, nattr, (loc|fmt<<8|buf<<16, offset) x nattr
                      // [, textBytes, text "vs;fs;v:NAME=value;f:NAME=value"] (entry points, empty = vs_main / fs_main; stage constants)
  CREATE_COMPUTE: 24, // id, shader [, textBytes, text "entry;NAME=value;..."] (text: explicit layout, dynamic uniform offsets)
  DESTROY: 25,        // id
  WRITE_TEXTURE_INLINE: 26, // id, x, y, w, h, bytesPerRow, mip, bytes...
  CREATE_SHADER_SPIRV: 27,  // id, stage (1 vertex, 2 fragment), words, SPIR-V words...: translated to WGSL by the
                            // engine (FEAT_SPIRV); entry point "main". A pipeline pairs two of them with "module=ID".

  BEGIN_PASS: 32,     // color, depth, flags(PASS_*), r, g, b, a (f32), depth (f32), stencil
  END_PASS: 33,
  SET_PIPELINE: 34,   // id
  SET_VERTEX: 35,     // slot, buffer, offset
  SET_INDEX: 36,      // buffer, offset, format(0 u16, 1 u32)
  SET_UNIFORM: 37,    // buffer, offset (multiple of 256), size
  SET_TEXTURE: 38,    // slot(0-7), texture, sampler
  SET_VIEWPORT: 39,   // x, y, w, h, minDepth, maxDepth (f32)
  SET_SCISSOR: 40,    // x, y, w, h
  SET_BLEND_CONST: 41,// r, g, b, a (f32)
  SET_STENCIL_REF: 42,// ref
  DRAW: 43,           // vertexCount, instanceCount, firstVertex, firstInstance
  DRAW_INDEXED: 44,   // indexCount, instanceCount, firstIndex, baseVertex, firstInstance
  SET_BINDS: 45,      // nbind, (binding, kind(BIND_*), id, offset, size) x nbind: explicit render binds until the
                      // pass ends (0 = back to SET_UNIFORM/SET_TEXTURE); uniform offsets are dynamic

  DISPATCH: 48,       // pipeline, x, y, z, nbind, (binding, kind(BIND_*), id, offset, size) x nbind

  COPY_TEXTURE: 56,   // src, sx, sy, dst, dx, dy, w, h
  COPY_BUFFER: 57,    // src, srcOffset, dst, dstOffset, size
  READBACK_TEXTURE: 58, // texture, x, y, w, h, ptrLo, ptrHi, bytesPerRow, fence
  READBACK_BUFFER: 59,  // buffer, offset, size, ptrLo, ptrHi, fence
  FENCE: 60,          // value

  PRESENT: 64,        // texture, sx, sy, sw, sh, flags(PRESENT_*), aspect x1000 (0 = source)
  MARKER: 65,         // bytes, text
};

export const BUF = { VERTEX: 1, INDEX: 2, UNIFORM: 4, STORAGE: 8, READBACK: 16 };
// CUBE: six layers sampled as a cube (texture_cube); VOLUME: a 3D texture of depthOrLayers slices (texture_3d).
export const TEX = { RENDER: 1, STORAGE: 2, CUBE: 4, VOLUME: 8 };

export const FMT = {
  RGBA8: 1, BGRA8: 2, R8: 3, RG8: 4, RGBA16F: 5, R32F: 6, R32U: 7, RGBA32U: 8,
  DEPTH24: 9, DEPTH24_STENCIL8: 10, DEPTH32F: 11, RGB10A2: 12, R16U: 13, RG32F: 14,
  // Block-compressed (4x4 blocks; sampled only, never a target): a write's rows are block rows, bytesPerRow is per block
  // row. Without GPU support they are decoded on upload (BC7 excepted). See pe_bc.js.
  BC1: 15, BC2: 16, BC3: 17, BC4: 18, BC5: 19, BC7: 20,
};

// Sampler flags.
export const SMP = {
  MAG_LINEAR: 1 << 0,
  MIN_LINEAR: 1 << 1,
  MIP_LINEAR: 1 << 2,
  U_SHIFT: 4, V_SHIFT: 6, W_SHIFT: 8, // 2 bits each: ADDR_*
  COMPARE_SHIFT: 10,  // 4 bits: 0 = a plain sampler, else CMP_* + 1 (sampler_comparison, for depth textures)
  ANISO_SHIFT: 14,    // 5 bits: max anisotropy (0 or 1 = off; needs all three filters linear)
};
export const ADDR = { CLAMP: 0, REPEAT: 1, MIRROR: 2 };

// Pipeline word P0.
export const P0 = {
  TOPO_SHIFT: 0,      // 3 bits: TOPO_*
  CULL_SHIFT: 3,      // 2 bits: 0 none, 1 front, 2 back
  FRONT_CW: 1 << 5,   // default front face is CCW
  COLOR_FMT_SHIFT: 8, // 4 bits: FMT_* of the colour target (0 = none)
  DEPTH_FMT_SHIFT: 12,// 4 bits: 0 none, 1 DEPTH24, 2 DEPTH24_STENCIL8, 3 DEPTH32F
  WRITE_MASK_SHIFT: 16, // 4 bits, RGBA = 1,2,4,8
  DEPTH_WRITE: 1 << 20,
  DEPTH_CMP_SHIFT: 21,  // 3 bits: CMP_*
  BLEND: 1 << 24,
  STENCIL: 1 << 25,
};
export const TOPO = { TRIANGLES: 0, TRIANGLE_STRIP: 1, LINES: 2, LINE_STRIP: 3, POINTS: 4 };
// Pipeline word P1 (blend): srcRGB 0-4, dstRGB 5-9, opRGB 10-12, srcA 13-17, dstA 18-22, opA 23-25.
export const BLEND = {
  ZERO: 0, ONE: 1, SRC: 2, ONE_MINUS_SRC: 3, SRC_ALPHA: 4, ONE_MINUS_SRC_ALPHA: 5,
  DST: 6, ONE_MINUS_DST: 7, DST_ALPHA: 8, ONE_MINUS_DST_ALPHA: 9, SRC_ALPHA_SAT: 10,
  CONSTANT: 11, ONE_MINUS_CONSTANT: 12,
};
export const BOP = { ADD: 0, SUB: 1, REV_SUB: 2, MIN: 3, MAX: 4 };
// Pipeline word P2 (stencil): cmp 0-2, fail 3-5, depthFail 6-8, pass 9-11, readMask 12-19, writeMask 20-27.
export const CMP = { NEVER: 0, LESS: 1, EQUAL: 2, LEQUAL: 3, GREATER: 4, NOTEQUAL: 5, GEQUAL: 6, ALWAYS: 7 };
export const SOP = { KEEP: 0, ZERO: 1, REPLACE: 2, INVERT: 3, INCR: 4, DECR: 5, INCR_WRAP: 6, DECR_WRAP: 7 };

export const VFMT = {
  F32: 1, F32X2: 2, F32X3: 3, F32X4: 4, UNORM8X4: 5, UINT8X4: 6, SINT16X2: 7, SINT16X4: 8,
  UNORM16X2: 9, UNORM16X4: 10, UINT32: 11, UINT32X2: 12, F16X2: 13, F16X4: 14, SNORM16X2: 15,
  SNORM16X4: 16, SINT32: 17, UINT32X4: 18, SNORM16: 19, SINT16: 20, UNORM8: 21, UNORM8X2: 22,
  UNORM8X4_BGRA: 23, // WebGPU only
};

// DISCARD_DEPTH: depth/stencil are not needed after the pass (tile-based mobile GPUs skip writing them back).
export const PASS = { CLEAR_COLOR: 1, CLEAR_DEPTH: 2, CLEAR_STENCIL: 4, DISCARD_DEPTH: 8 };
export const BIND = { UNIFORM: 0, STORAGE: 1, TEXTURE: 2, STORAGE_TEXTURE: 3, SAMPLER: 4, STORAGE_READ: 5 };

// PRESENT flags: bit 0 keep aspect, bits 1-2 filter.
export const PRESENT = { KEEP_ASPECT: 1, FILTER_SHIFT: 1 };
export const FILTER = { AUTO: 0, NEAREST: 1, BILINEAR: 2, SHARP: 3 };

export const MAX_TEXTURE_SLOTS = 4;
export const UNIFORM_ALIGN = 256;
