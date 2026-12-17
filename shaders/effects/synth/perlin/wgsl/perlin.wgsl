// WGSL version – WebGPU
//
// DIMENSIONS is a compile-time const injected by the runtime via injectDefines.
// See synth/perlin/definition.js `globals.dimensions.define`. Picking 2D vs 3D
// at compile time lets the WGSL compiler dead-code-eliminate the unused
// implementation. The Params.dimensions field is left in place to preserve the
// uniform layout but is no longer read by the shader.

#include "shared/hash.wgsl"

struct Params {
    resolution: vec2<f32>,
    aspect: f32,
    time: f32,
    scale: f32,
    seed: i32,
    octaves: i32,
    colorMode: i32,
    dimensions: i32,
    ridges: i32,
    speed: f32,
    warpIterations: i32,
    warpScale: f32,
    warpIntensity: f32,
    tileOffset: vec2<f32>,
    fullResolution: vec2<f32>,
    renderScale: f32,
}

@group(0) @binding(0) var<uniform> params: Params;

/* 3D gradient noise with quintic interpolation
   Animated using periodic z-axis for seamless looping
   2D output is a cross-section through 3D noise volume

   Also supports 2D periodic noise using time-animated gradients */

const TAU: f32 = 6.283185307179586;
const Z_PERIOD: f32 = 4.0;  // Period length in z-axis lattice units

// Integer lattice hashes: PCG over ivec3 inputs keeps WebGPU
// and WebGL2 bit-identical; the fold keeps negative cells unique.
fn foldIvec3(p: vec3<i32>) -> vec3<u32> {
    return vec3<u32>(
        select(u32(-p.x) * 2u + 1u, u32(p.x) * 2u, p.x >= 0),
        select(u32(-p.y) * 2u + 1u, u32(p.y) * 2u, p.y >= 0),
        select(u32(-p.z) * 2u + 1u, u32(p.z) * 2u, p.z >= 0)
    );
}

// Gradient from hash - returns normalized 3D vector
fn grad3(p: vec3<i32>, seed: i32) -> vec3<f32> {
    // Compute the folded base lattice once and evaluate the three axis hashes
    // in a runtime-bounded loop to mirror the GLSL shader structure.
    let base = foldIvec3(p + vec3<i32>(seed));
    var g = vec3<f32>(0.0);
    let axisCount: i32 = select(0, 3, params.resolution.x >= 0.0);
    for (var k: i32 = 0; k < axisCount; k = k + 1) {
        let f = vec3<u32>(base.x, base.y, base.z ^ (u32(k) * 0x9E3779B9u));
        let h = nm_hash_to_unorm(nm_hash_uvec3(f)) * 2.0 - 1.0;
        if (k == 0) {
            g.x = h;
        } else if (k == 1) {
            g.y = h;
        } else {
            g.z = h;
        }
    }

    return normalize(g);
}

// Quintic interpolation for smooth transitions
fn quintic(t: f32) -> f32 {
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

fn smoothlerp(x: f32, a: f32, b: f32) -> f32 {
    return a + quintic(x) * (b - a);
}

// Wrap z index for periodicity at lattice level
fn wrapZ(z: f32) -> f32 {
    return (z % Z_PERIOD + Z_PERIOD) % Z_PERIOD;
}

// 2D periodic grid function - gradient angle animates with time
fn grid2D(st: vec2<f32>, cell: vec2<f32>, timeAngle: f32, channelOffset: f32) -> f32 {
    let cellI = vec2<i32>(cell) + vec2<i32>(params.seed, params.seed);
    var angle: f32 = nm_hash_to_unorm(nm_hash_uvec3(foldIvec3(vec3<i32>(cellI, 1)))) * TAU;
    angle = angle + timeAngle + channelOffset * TAU;  // Animate gradient rotation
    let gradient = vec2<f32>(cos(angle), sin(angle));
    let dist = st - cell;
    return dot(gradient, dist);
}

// 2D periodic Perlin noise - time animates gradient angles for seamless loop
fn noise2D(st: vec2<f32>, timeAngle: f32, channelOffset: f32) -> f32 {
    let cell = floor(st);
    let f = fract(st);

    let tl = grid2D(st, cell, timeAngle, channelOffset);
    let tr = grid2D(st, vec2<f32>(cell.x + 1.0, cell.y), timeAngle, channelOffset);
    let bl = grid2D(st, vec2<f32>(cell.x, cell.y + 1.0), timeAngle, channelOffset);
    let br = grid2D(st, cell + 1.0, timeAngle, channelOffset);

    let upper = smoothlerp(f.x, tl, tr);
    let lower = smoothlerp(f.x, bl, br);
    let val = smoothlerp(f.y, upper, lower);

    return val;  // Returns -1..1
}

// 3D gradient noise - Perlin-style with quintic interpolation
// z-axis is periodic with period Z_PERIOD
fn noise3D(p: vec3<f32>) -> f32 {
    let i = floor(p);
    let f = fract(p);

    let u = vec3<f32>(quintic(f.x), quintic(f.y), quintic(f.z));

    // Wrap z indices for periodicity - gradients at z=0 and z=Z_PERIOD will match
    let iz0 = wrapZ(i.z);
    let iz1 = wrapZ(i.z + 1.0);
    let cellA = vec3<i32>(i32(i.x), i32(i.y), i32(iz0));
    let cellB = vec3<i32>(i32(i.x), i32(i.y), i32(iz1));

    // 8 corners of 3D cube with wrapped z, evaluated in a runtime-bounded loop
    // while preserving exact trilinear mix order.
    var n000: f32 = 0.0;
    var n100: f32 = 0.0;
    var n010: f32 = 0.0;
    var n110: f32 = 0.0;
    var n001: f32 = 0.0;
    var n101: f32 = 0.0;
    var n011: f32 = 0.0;
    var n111: f32 = 0.0;
    let cornerCount: i32 = select(0, 8, params.resolution.x >= 0.0);
    for (var idx: i32 = 0; idx < cornerCount; idx = idx + 1) {
        let dx = idx & 1;
        let dy = (idx >> 1u) & 1;
        let dz = (idx >> 2u) & 1;
        let cell = select(cellB, cellA, dz == 0) + vec3<i32>(dx, dy, 0);
        let v = dot(grad3(cell, params.seed), f - vec3<f32>(f32(dx), f32(dy), f32(dz)));
        if (idx == 0) { n000 = v; }
        else if (idx == 1) { n100 = v; }
        else if (idx == 2) { n010 = v; }
        else if (idx == 3) { n110 = v; }
        else if (idx == 4) { n001 = v; }
        else if (idx == 5) { n101 = v; }
        else if (idx == 6) { n011 = v; }
        else { n111 = v; }
    }

    let nx00 = mix(n000, n100, u.x);
    let nx10 = mix(n010, n110, u.x);
    let nx01 = mix(n001, n101, u.x);
    let nx11 = mix(n011, n111, u.x);

    let nxy0 = mix(nx00, nx10, u.y);
    let nxy1 = mix(nx01, nx11, u.y);

    return mix(nxy0, nxy1, u.z);
}

// Continuous measure-preserving domain fold: equal limits from both sides
// of every integer boundary (positive and negative).
fn ridgeFold(p: vec2<f32>) -> vec2<f32> {
    let q = p + 0.5;
    return floor(q) + abs(abs(3.0 * fract(q) - 1.0) - 1.0) - 0.5;
}

// FBM for 2D periodic noise. Centered octaves with an RMS weight norm keep
// the summed field's spread constant across octave counts.
fn fbm2D(st: vec2<f32>, timeAngle: f32, channelOffset: f32, ridgedMode: i32) -> f32 {
    let MAX_OCT: i32 = 8;
    var amplitude: f32 = 0.5;
    var frequency: f32 = 1.0;
    var sum: f32 = 0.0;
    var weightNormAcc: f32 = 0.0;
    var oct = params.octaves;
    if (oct < 1) { oct = 1; }

    for (var i: i32 = 0; i < MAX_OCT; i = i + 1) {
        if (i >= oct) { break; }
        var ps: vec2<f32> = st * frequency;
        if (ridgedMode == 1) {
            // ridges folds the sampling domain, not the field
            // values, so the ridged variant keeps the unridged value
            // distribution across seeds.
            ps = ridgeFold(ps);
        }
        var n = noise2D(ps, timeAngle, channelOffset);  // -1..1
        n = clamp(n * 1.5, -1.0, 1.0);
        n = (n + 1.0) * 0.5;
        sum = sum + (n - 0.5) * amplitude;
        weightNormAcc = weightNormAcc + amplitude * amplitude;
        frequency = frequency * 2.0;
        amplitude = amplitude * 0.5;
    }
    return clamp(0.5 + sum / sqrt(max(weightNormAcc, 1e-12)), 0.0, 1.0);
}

// FBM using 3D noise with circular time for seamless looping
// 2D cross-section moves through 3D noise as time varies
// Centered octaves with an RMS weight norm keep the summed field's spread
// constant across octave counts.
fn fbm3D(st: vec2<f32>, timeAngle: f32, channelOffset: f32, ridgedMode: i32) -> f32 {
    let MAX_OCT: i32 = 8;
    var amplitude: f32 = 0.5;
    var frequency: f32 = 1.0;
    var sum: f32 = 0.0;
    var weightNormAcc: f32 = 0.0;
    let oct = clamp(params.octaves, 1, MAX_OCT);

    // Linear time traversal with periodic z-axis
    // time goes 0->1, map to 0->Z_PERIOD for one complete loop
    let z = timeAngle / TAU * Z_PERIOD + channelOffset;

    for (var i: i32 = 0; i < oct; i = i + 1) {
        var p = vec3<f32>(st * frequency, z);
        if (ridgedMode == 1) {
            // ridges folds the sampling domain, not the field
            // values, so the ridged variant keeps the unridged value
            // distribution across seeds.
            p = vec3<f32>(ridgeFold(p.xy), p.z);
        }
        var n = noise3D(p);  // -1..1
        // Scale up by ~1.5 to spread the gaussian-ish distribution
        // Perlin noise rarely hits +-1, so this expands the usable range
        n = clamp(n * 1.5, -1.0, 1.0);
        n = (n + 1.0) * 0.5;  // normalize to 0..1
        sum = sum + (n - 0.5) * amplitude;
        weightNormAcc = weightNormAcc + amplitude * amplitude;
        frequency = frequency * 2.0;
        amplitude = amplitude * 0.5;
    }
    return clamp(0.5 + sum / sqrt(max(weightNormAcc, 1e-12)), 0.0, 1.0);
}

// Single-octave warp noise helpers (cheap, no fbm)
fn warpNoise2D(p: vec2<f32>, timeAngle: f32) -> f32 {
    return noise2D(p, timeAngle, 0.0);
}

fn warpNoise3D(p: vec2<f32>, z: f32) -> f32 {
    return noise3D(vec3<f32>(p, z));
}

// Domain warp: iteratively displace coordinates using noise
fn domainWarp2D(st: vec2<f32>, timeAngle: f32, iterations: i32, wScale: f32, wIntensity: f32) -> vec2<f32> {
    let wFreq = max(0.1, 100.0 / max(wScale, 0.01));
    let disp = wIntensity * 0.02;
    var p = st;
    for (var i: i32 = 0; i < 4; i = i + 1) {
        if (i >= iterations) { break; }
        let fi = f32(i);
        let nx = warpNoise2D(p * wFreq + vec2<f32>(fi * 5.2 + 1.7, fi * 1.3 + 13.7), timeAngle);
        let ny = warpNoise2D(p * wFreq + vec2<f32>(fi * 2.8 + 7.3, fi * 4.1 + 3.9), timeAngle);
        p = p + vec2<f32>(nx, ny) * disp;
    }
    return p;
}

fn domainWarp3D(st: vec2<f32>, z: f32, iterations: i32, wScale: f32, wIntensity: f32) -> vec2<f32> {
    let wFreq = max(0.1, 100.0 / max(wScale, 0.01));
    let disp = wIntensity * 0.02;
    var p = st;
    let count = clamp(iterations, 0, 4);
    let axisCount: i32 = select(0, 2, params.resolution.x >= 0.0);
    for (var i: i32 = 0; i < count; i = i + 1) {
        let fi = f32(i);
        var nx: f32 = 0.0;
        var ny: f32 = 0.0;
        for (var axis: i32 = 0; axis < axisCount; axis = axis + 1) {
            let offset = select(
                vec2<f32>(fi * 2.8 + 7.3, fi * 4.1 + 3.9),
                vec2<f32>(fi * 5.2 + 1.7, fi * 1.3 + 13.7),
                axis == 0
            );
            let n = warpNoise3D(p * wFreq + offset, z);
            if (axis == 0) {
                nx = n;
            } else {
                ny = n;
            }
        }
        p = p + vec2<f32>(nx, ny) * disp;
    }
    return p;
}

@fragment
fn main(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
    var res = params.resolution;
    if (res.x < 1.0) { res = vec2<f32>(1024.0, 1024.0); }
    var st = (position.xy + params.tileOffset) / params.fullResolution;
    // Center UVs so zoom scales from center, not corner
    st = st - 0.5;
    st.x = st.x * params.aspect;
    // Invert scale to match vnoise convention: higher scale = fewer cells (zoomed in)
    let freq = max(0.1, 100.0 / max(params.scale, 0.01));
    st = st * freq;
    // Offset to keep noise coords positive (avoids hash artifacts at boundaries)
    st = st + 1000.0;

    // time is 0-1 representing position around circle for seamless looping
    // speed multiplies the time to control animation speed
    let timeAngle = params.time * params.speed * TAU;

    // Apply domain warp if enabled
    if (params.warpIterations > 0) {
        if (DIMENSIONS == 2) {
            st = domainWarp2D(st, timeAngle, params.warpIterations, params.warpScale, params.warpIntensity);
        } else {
            let z = timeAngle / TAU * Z_PERIOD;
            st = domainWarp3D(st, z, params.warpIterations, params.warpScale, params.warpIntensity);
        }
    }

    var col = vec3<f32>(0.0);
    if (DIMENSIONS == 2) {
        // 2D periodic noise (faster)
        let r = fbm2D(st, timeAngle, 0.0, params.ridges);
        let g = fbm2D(st, timeAngle, 0.333, params.ridges);
        let b = fbm2D(st, timeAngle, 0.667, params.ridges);
        if (params.colorMode == 0) {
            col = vec3<f32>(r);
        } else {
            col = vec3<f32>(r, g, b);
        }
    } else {
        // 3D cross-section noise (original), evaluated in a single channel loop
        // to mirror the GLSL shader structure.
        let numChannels: i32 = select(3, 1, params.colorMode == 0);
        for (var c: i32 = 0; c < numChannels; c = c + 1) {
            let chOffset = select(select(2.67, 1.33, c == 1), 0.0, c == 0);
            let val = fbm3D(st, timeAngle, chOffset, params.ridges);
            if (c == 0) {
                col.x = val;
            } else if (c == 1) {
                col.y = val;
            } else {
                col.z = val;
            }
        }
        if (params.colorMode == 0) {
            col = vec3<f32>(col.x);
        }
    }

    return vec4<f32>(col, 1.0);
}
