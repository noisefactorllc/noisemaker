/*
 * Perlin noise-based warp distortion
 */

#include "shared/hash.wgsl"

struct Uniforms {
    strength: f32,
    scale: f32,
    seed: i32,
    speed: i32,
    wrap: i32,
    antialias: i32,
    resolution: vec2<f32>,
    tileOffset: vec2<f32>,
    fullResolution: vec2<f32>,
}

@group(0) @binding(0) var inputSampler: sampler;
@group(0) @binding(1) var inputTex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> uniforms: Uniforms;
@group(0) @binding(3) var<uniform> time: f32;

const TAU: f32 = 6.28318530718;

// Cell-gradient hash: PCG3D over the integer lattice cell, so WebGL2 and
// WebGPU agree bit-for-bit; the fold keeps negative cells unique, and the
// constant third lane keeps the per-axis gradient lanes independent.
fn lattice_fold(v: i32) -> u32 {
    return select(u32(-v) * 2u + 1u, u32(v) * 2u, v >= 0);
}

fn cell_gradient_random(cell: vec2<i32>) -> f32 {
    let r = nm_pcg3d(vec3<u32>(lattice_fold(cell.x), lattice_fold(cell.y), 2u));
    return f32(r.x) / f32(0xffffffffu);
}

fn smootherstep(x: f32) -> f32 {
    return x * x * x * (x * (x * 6.0 - 15.0) + 10.0);
}

fn smoothlerp(x: f32, a: f32, b: f32) -> f32 {
    return a + smootherstep(x) * (b - a);
}

fn grid(st: vec2<f32>, cell: vec2<i32>, t: f32) -> f32 {
    var angle = cell_gradient_random(cell) * TAU;
    angle = angle + t * TAU * f32(uniforms.speed);
    let gradient = vec2<f32>(cos(angle), sin(angle));
    let dist = st - vec2<f32>(cell);
    return dot(gradient, dist);
}

fn perlinNoise(st_in: vec2<f32>, noiseScale: vec2<f32>, t: f32) -> f32 {
    let st = st_in * noiseScale;
    let cell = vec2<i32>(floor(st));
    let tl = grid(st, cell, t);
    let tr = grid(st, cell + vec2<i32>(1, 0), t);
    let bl = grid(st, cell + vec2<i32>(0, 1), t);
    let br = grid(st, cell + vec2<i32>(1, 1), t);
    let upper = smoothlerp(st.x - f32(cell.x), tl, tr);
    let lower = smoothlerp(st.x - f32(cell.x), bl, br);
    let val = smoothlerp(st.y - f32(cell.y), upper, lower);
    return val * 0.5 + 0.5;
}

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let fullRes = select(uniforms.resolution, uniforms.fullResolution, uniforms.fullResolution.x > 0.0);
    let aspectRatio = fullRes.x / fullRes.y;
    var uv = (pos.xy + uniforms.tileOffset) / fullRes;

    let strength = uniforms.strength;
    let scale = uniforms.scale;
    let seed = uniforms.seed;
    let t = time;

    // Perlin warp — sample both axes before applying either
    let noiseCoord = uv * vec2<f32>(aspectRatio, 1.0);
    let noiseScale = vec2<f32>(abs(scale * 3.0));
    let dx = (perlinNoise(noiseCoord + f32(seed), noiseScale, t) - 0.5) * strength * 0.01;
    let dy = (perlinNoise(noiseCoord + f32(seed) + 10.0, noiseScale, t) - 0.5) * strength * 0.01;
    uv.x = uv.x + dx;
    uv.y = uv.y + dy;

    // Apply wrap mode
    if (uniforms.wrap == 0) {
        // mirror
        uv = abs((uv + 1.0) - 2.0 * floor((uv + 1.0) / 2.0) - 1.0);
    } else if (uniforms.wrap == 1) {
        // repeat
        uv = (uv - 1.0 * floor(uv / 1.0));
    } else {
        // clamp
        uv = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0));
    }

    if (uniforms.antialias != 0) {
        let dx = dpdx(uv);
        let dy = dpdy(uv);
        var col = vec4<f32>(0.0);
        col += textureSample(inputTex, inputSampler, uv + dx * -0.375 + dy * -0.125);
        col += textureSample(inputTex, inputSampler, uv + dx *  0.125 + dy * -0.375);
        col += textureSample(inputTex, inputSampler, uv + dx *  0.375 + dy *  0.125);
        col += textureSample(inputTex, inputSampler, uv + dx * -0.125 + dy *  0.375);
        return col * 0.25;
    } else {
        return textureSample(inputTex, inputSampler, uv);
    }
}
