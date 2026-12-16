// OCTAVES, RIDGES, OUTPUT_MODE are compile-time consts injected by the
// runtime via injectDefines (see definition.js `globals.{octaves,ridges,
// outputMode}.define`). Same fix as the GLSL backend — collapsing the
// fbmSimplex3D loop bound from runtime to compile-time drops the default
// case from 36 simplex3D inlines/pixel to 12.

struct Uniforms {
    resolution: vec2f,
    time: f32,
    aspectRatio: f32,
    scale: f32,
    // f32, not i32: definition uniformLayout slots are packed with setFloat32
    // (packUniformsWithLayout) — an i32 field here reads the float's bit pattern.
    seed: f32,
    speed: f32,
    // Slots kept as padding so field offsets still match the definition.js
    // vec4 uniformLayout — the JS-side packer targets the vec4 component
    // offsets explicitly and needs the WGSL struct to line up.
    _pad_octaves: f32,     // was octaves — now compile-time OCTAVES
    _pad_ridges: f32,      // was ridges — now compile-time RIDGES
    _pad_outputMode: f32,  // was outputMode — now compile-time OUTPUT_MODE
    intensity: f32,
    _pad_intensity_w: f32, // slot 2.w padding so tile fields land on slot 3
    tileOffset: vec2f,     // slot 3.xy
    fullResolution: vec2f, // slot 3.zw
}

@group(0) @binding(0) var<uniform> u: Uniforms;

// ============================================================================
// 3D Simplex Noise Implementation
// Based on Stefan Gustavson's implementation
// ============================================================================

// Permutation polynomial: (34x^2 + 10x) mod 289
fn permute3(x: vec3f) -> vec3f {
    return (((x * 34.0) + 10.0) * x) % 289.0;
}

fn permute4(x: vec4f) -> vec4f {
    return (((x * 34.0) + 10.0) * x) % 289.0;
}

fn taylorInvSqrt(r: vec4f) -> vec4f {
    return 1.79284291400159 - 0.85373472095314 * r;
}

// 3D Simplex noise with seed support
fn simplex3D(v: vec3f) -> f32 {
    let C = vec2f(1.0 / 6.0, 1.0 / 3.0);
    let D = vec4f(0.0, 0.5, 1.0, 2.0);
    
    // Apply seed offset to input
    let vSeeded = v + u.seed * 0.1271;
    
    // First corner
    let i = floor(vSeeded + dot(vSeeded, C.yyy));
    let x0 = vSeeded - i + dot(i, C.xxx);
    
    // Other corners
    let g = step(x0.yzx, x0.xyz);
    let l = 1.0 - g;
    let i1 = min(g.xyz, l.zxy);
    let i2 = max(g.xyz, l.zxy);
    
    let x1 = x0 - i1 + C.xxx;
    let x2 = x0 - i2 + C.yyy;
    let x3 = x0 - D.yyy;
    
    // Permutations
    let iMod = (i - 289.0 * floor(i / 289.0));
    let p = permute4(permute4(permute4(
        iMod.z + vec4f(0.0, i1.z, i2.z, 1.0))
        + iMod.y + vec4f(0.0, i1.y, i2.y, 1.0))
        + iMod.x + vec4f(0.0, i1.x, i2.x, 1.0));
    
    // Gradients: 7x7 points over a square, mapped onto an octahedron
    let n_ = 0.142857142857; // 1/7
    let ns = n_ * D.wyz - D.xzx;
    
    let j = p - 49.0 * floor(p * ns.z * ns.z);
    
    let x_ = floor(j * ns.z);
    let y_ = floor(j - 7.0 * x_);
    
    let x = x_ * ns.x + ns.yyyy;
    let y = y_ * ns.x + ns.yyyy;
    let h = 1.0 - abs(x) - abs(y);
    
    let b0 = vec4f(x.xy, y.xy);
    let b1 = vec4f(x.zw, y.zw);
    
    let s0 = floor(b0) * 2.0 + 1.0;
    let s1 = floor(b1) * 2.0 + 1.0;
    let sh = -step(h, vec4f(0.0));
    
    let a0 = b0.xzyw + s0.xzyw * sh.xxyy;
    let a1 = b1.xzyw + s1.xzyw * sh.zzww;
    
    let p0 = vec3f(a0.xy, h.x);
    let p1 = vec3f(a0.zw, h.y);
    let p2 = vec3f(a1.xy, h.z);
    let p3 = vec3f(a1.zw, h.w);
    
    // Normalise gradients
    let norm = taylorInvSqrt(vec4f(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
    let p0n = p0 * norm.x;
    let p1n = p1 * norm.y;
    let p2n = p2 * norm.z;
    let p3n = p3 * norm.w;
    
    // Mix final noise value
    var m = max(0.6 - vec4f(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), vec4f(0.0));
    m = m * m;
    return 42.0 * dot(m * m, vec4f(dot(p0n, x0), dot(p1n, x1), dot(p2n, x2), dot(p3n, x3)));
}

// FBM — loop bound is the compile-time OCTAVES const so Dawn fully unrolls
// and DCE's the unused iterations. Centered octaves with an RMS weight norm
// keep the summed field's spread constant across octave counts.
fn fbmSimplex3D(p: vec3f) -> f32 {
    var sum: f32 = 0.0;
    var amp: f32 = 1.0;
    var freq: f32 = 1.0;
    var weightNormAcc: f32 = 0.0;

    for (var i: i32 = 0; i < OCTAVES; i = i + 1) {
        var n = simplex3D(p * freq);

        sum = sum + n * amp;
        weightNormAcc = weightNormAcc + amp * amp;
        freq = freq * 2.0;
        amp = amp * 0.5;
    }

    return sum / sqrt(max(weightNormAcc, 1e-12));
}

// ============================================================================
// 3D Curl Noise
// curl(F) = (dFz/dy - dFy/dz, dFx/dz - dFz/dx, dFy/dx - dFx/dy)
// ============================================================================

fn curlNoise3D(p: vec3f) -> vec3f {
    let eps: f32 = 1.0;

    // We need 3 independent scalar fields to compute curl of a vector field
    // Use offset positions to create decorrelated fields
    let a = (sin(u.time * 6.28318) * (u.speed) + 1.0) / f32(OCTAVES) * 0.2;
    let b = (cos(u.time * 6.28318) * (u.speed) + 1.0) / f32(OCTAVES) * 0.2;

    let offset1 = vec3f(a, b, 0.0);
    let offset2 = vec3f(31.416 - a, 47.853 - b, 12.793);
    let offset3 = vec3f(93.719 - b, 61.248 - a, 73.561);

    // Sample Fx derivatives
    let Fx_py = fbmSimplex3D(p + vec3f(0.0, eps, 0.0) - offset1);
    let Fx_ny = fbmSimplex3D(p - vec3f(0.0, eps, 0.0) + offset1);
    let Fx_pz = fbmSimplex3D(p + vec3f(0.0, 0.0, eps) - offset1);
    let Fx_nz = fbmSimplex3D(p - vec3f(0.0, 0.0, eps) + offset1);

    // Sample Fy derivatives
    let Fy_px = fbmSimplex3D(p + vec3f(eps, 0.0, 0.0) - offset2);
    let Fy_nx = fbmSimplex3D(p - vec3f(eps, 0.0, 0.0) + offset2);
    let Fy_pz = fbmSimplex3D(p + vec3f(0.0, 0.0, eps) - offset2);
    let Fy_nz = fbmSimplex3D(p - vec3f(0.0, 0.0, eps) + offset2);

    // Sample Fz derivatives
    let Fz_px = fbmSimplex3D(p + vec3f(eps, 0.0, 0.0) - offset3);
    let Fz_nx = fbmSimplex3D(p - vec3f(eps, 0.0, 0.0) + offset3);
    let Fz_py = fbmSimplex3D(p + vec3f(0.0, eps, 0.0) - offset3);
    let Fz_ny = fbmSimplex3D(p - vec3f(0.0, eps, 0.0) + offset3);
    
    // Compute partial derivatives
    let dFx_dy = (Fx_py - Fx_ny) / (2.0 * eps);
    let dFx_dz = (Fx_pz - Fx_nz) / (2.0 * eps);
    let dFy_dx = (Fy_px - Fy_nx) / (2.0 * eps);
    let dFy_dz = (Fy_pz - Fy_nz) / (2.0 * eps);
    let dFz_dx = (Fz_px - Fz_nx) / (2.0 * eps);
    let dFz_dy = (Fz_py - Fz_ny) / (2.0 * eps);
    
    // curl = (dFz/dy - dFy/dz, dFx/dz - dFz/dx, dFy/dx - dFx/dy)
    return vec3f(
        dFz_dy - dFy_dz,
        dFx_dz - dFz_dx,
        dFy_dx - dFx_dy
    );
}

// Continuous measure-preserving domain fold: equal limits from both sides
// of every integer boundary (positive and negative).
fn ridgeFold(p: vec2f) -> vec2f {
    let q = p + 0.5;
    return floor(q) + abs(abs(3.0 * fract(q) - 1.0) - 1.0) - 0.5;
}

@fragment
fn main(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
    let uv = (fragCoord.xy + u.tileOffset) / u.fullResolution;
    let aspect = u.fullResolution.x / u.fullResolution.y;

    // Center and scale coordinates
    let centered = (uv - 0.5) * vec2f(aspect, 1.0);
    var p = vec3f(centered * (21.0 - u.scale), 0.5);

    // ridges folds the sampling domain, not the field values, so
    // the ridged variant keeps the unridged value distribution across seeds.
    if (RIDGES) {
        p = vec3f(ridgeFold(p.xy), p.z);
    }

    // Compute 3D curl noise
    var curl = curlNoise3D(p);

    // Smooth compression to [0, 1] — tanh saturates gracefully, intensity controls curve
    let curlNorm = tanh(curl * u.intensity) * 0.5 + 0.5;

    var color: vec3f;

    if (OUTPUT_MODE == 0) {
        // flowX: curl.x component
        color = vec3f(curlNorm.x);
    } else if (OUTPUT_MODE == 1) {
        // flowY: curl.y component
        color = vec3f(curlNorm.y);
    } else if (OUTPUT_MODE == 2) {
        // flowZ: curl.z component
        color = vec3f(curlNorm.z);
    } else if (OUTPUT_MODE == 3) {
        // full: all three components as RGB
        color = curlNorm;
    } else {
        // magnitude: length of curl vector
        let curlCentered = curlNorm * 2.0 - 1.0; // Back to [-1, 1]
        let mag = length(curlCentered);
        color = vec3f(mag);
    }

    return vec4f(color, 1.0);
}
