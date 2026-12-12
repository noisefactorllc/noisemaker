/*
 * Gabor noise — sparse convolution of anisotropic Gabor kernels.
 * Each grid cell scatters random impulse points; the final value is the sum
 * of Gabor kernel contributions from the 3×3 cell neighborhood.
 */

#include "shared/hash.wgsl"

struct Uniforms {
    data: array<vec4<f32>, 4>,
}

@group(0) @binding(0) var<uniform> uniforms: Uniforms;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

// Integer PCG PRNG (Section 12.5): lattice hashes take vec3<i32> inputs so
// WebGL2 and WebGPU agree bit-for-bit; the fold keeps negative cells unique.
fn prng_i32(p: vec3<i32>) -> vec3<f32> {
    let folded = vec3<u32>(
        select(u32(-p.x) * 2u + 1u, u32(p.x) * 2u, p.x >= 0),
        select(u32(-p.y) * 2u + 1u, u32(p.y) * 2u, p.y >= 0),
        select(u32(-p.z) * 2u + 1u, u32(p.z) * 2u, p.z >= 0)
    );
    return vec3<f32>(nm_pcg3d(folded)) / f32(0xffffffffu);
}

fn map(value: f32, inMin: f32, inMax: f32, outMin: f32, outMax: f32) -> f32 {
    return outMin + (outMax - outMin) * (value - inMin) / (inMax - inMin);
}

fn gaborNoise(st: vec2<f32>, freq: f32, sigma: f32, baseAngle: f32, iso: f32, impulses: i32, t: f32, seedO: i32) -> f32 {
    let cell = floor(st);
    let fr = fract(st);
    let cellI = vec2<i32>(cell);
    var sum = 0.0;

    for (var dy: i32 = -1; dy <= 1; dy = dy + 1) {
        for (var dx: i32 = -1; dx <= 1; dx = dx + 1) {
            let neighbor = vec2<f32>(f32(dx), f32(dy));
            let cellId = cellI + vec2<i32>(dx, dy);

            for (var k: i32 = 0; k < 8; k = k + 1) {
                if (k >= impulses) { break; }

                // Random impulse position and properties
                let r1 = prng_i32(vec3<i32>(cellId, seedO + k * 7));
                let r2 = prng_i32(vec3<i32>(seedO + k * 13, cellId));

                var impulsePos = r1.xy;
                impulsePos = impulsePos + vec2<f32>(sin(t + r2.x * TAU), cos(t + r2.y * TAU)) * 0.15;

                let delta = neighbor + impulsePos - fr;

                let angle = mix(baseAngle, r2.z * TAU, iso);
                let dir = vec2<f32>(cos(angle), sin(angle));

                var weight = 1.0;
                if (r1.z < 0.5) { weight = -1.0; }

                let envelope = exp(-dot(delta, delta) / (2.0 * sigma * sigma));
                let phase = TAU * freq * dot(dir, delta);
                sum = sum + weight * envelope * cos(phase);
            }
        }
    }
    return sum;
}

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let resolution = uniforms.data[0].xy;
    let time = uniforms.data[0].z;
    let seed = uniforms.data[0].w;

    let scale = uniforms.data[1].x;
    let orientation = uniforms.data[1].y;
    let bandwidth = uniforms.data[1].z;
    let isotropy = uniforms.data[1].w;

    let density = uniforms.data[2].x;
    let octaves = uniforms.data[2].y;
    let speed = uniforms.data[2].z;
    let tileOffset = uniforms.data[3].xy;
    let fullResolution = uniforms.data[3].zw;
    var st = (pos.xy + tileOffset) / fullResolution.y;

    let freq = map(scale, 1.0, 100.0, 20.0, 1.0);
    let sigma = map(bandwidth, 1.0, 100.0, 0.05, 0.35);
    let baseAngle = orientation * PI / 180.0;
    let iso = isotropy / 100.0;
    let impulses = i32(density);
    let oct = i32(octaves);
    let seedI = i32(seed);
    let spd = floor(speed);
    let t = time * TAU * spd;

    var p = st * freq;

    // Fractal octave summation. Centered per-octave kernels with an RMS weight
    // norm keep the summed distribution's spread constant across octave counts
    // (Section 12.5 noise range).
    var value = 0.0;
    var weightNormAcc = 0.0;
    var amplitude = 1.0;
    var pOct = p;

    for (var i: i32 = 0; i < 5; i = i + 1) {
        if (i >= oct) { break; }
        let octFreq = 1.0 + f32(i) * 0.5;
        let octSigma = sigma / (1.0 + f32(i) * 0.5);
        let fi = f32(i);
        value = value + amplitude * gaborNoise(pOct, octFreq, octSigma, baseAngle, iso, impulses, t + fi * 3.7, seedI + i * 17);
        weightNormAcc = weightNormAcc + amplitude * amplitude;
        amplitude = amplitude * 0.5;
        pOct = pOct * 2.0;
    }
    value = value / sqrt(max(weightNormAcc, 1e-12));

    let n = 1.0 / (1.0 + exp(-value * 3.0));
    return vec4<f32>(vec3<f32>(n), 1.0);
}
