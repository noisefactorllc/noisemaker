/*
 * Scanline-based data corruption.
 * All corruption operates along horizontal scanlines, simulating linear
 * byte-stream corruption: pixel sorting, horizontal shifting, bit manipulation,
 * and channel separation.
 */

#include "shared/hash.wgsl"

struct Uniforms {
    data: array<vec4<f32>, 4>,
}

@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var inputTex: texture_2d<f32>;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

// Integer PCG PRNG via shared/hash.wgsl
fn prng_i32(p: vec3<i32>) -> vec3<f32> {
    let folded = vec3<u32>(
        select(u32(-p.x) * 2u + 1u, u32(p.x) * 2u, p.x >= 0),
        select(u32(-p.y) * 2u + 1u, u32(p.y) * 2u, p.y >= 0),
        select(u32(-p.z) * 2u + 1u, u32(p.z) * 2u, p.z >= 0),
    );
    let h = nm_pcg3d(folded);
    return vec3<f32>(nm_hash_to_unorm(h.x), nm_hash_to_unorm(h.y), nm_hash_to_unorm(h.z));
}

fn staggeredStep(loopT: f32, phase: f32, spdI: i32) -> i32 {
    if (spdI <= 0) {
        return i32(floor(phase * 8.0));
    }
    let totalSteps = spdI * 50;
    let raw = i32(floor(loopT * f32(totalSteps) + phase * 8.0));
    return ((raw % totalSteps) + totalSteps) % totalSteps;
}

fn rowTime(row: i32, seedI: i32, loopT: f32, spdI: i32) -> i32 {
    let phase = prng_i32(vec3<i32>(row, seedI + 777, 0)).x;
    return staggeredStep(loopT, phase, spdI);
}

fn lineHash(line: i32, seedI: i32, rt: i32) -> vec3<f32> {
    return prng_i32(vec3<i32>(line, seedI, rt));
}

fn pixelSort(uv_in: vec2<f32>, row: i32, sortAmt: f32, rt: i32, seedI: i32, resX: f32) -> vec2<f32> {
    var uv = uv_in;
    let rh = lineHash(row, seedI, rt);
    let threshold = mix(0.8, 0.2, sortAmt);
    let regionSize = 3.0 + rh.y * 20.0;
    let region = i32(floor(uv.x * resX / regionSize));
    let regionHash = prng_i32(vec3<i32>(region, row, seedI + rt));
    let regionPos = fract(uv.x * resX / regionSize);
    let sortShift = regionPos * regionHash.x * sortAmt * 0.15;
    if (regionHash.y > threshold) {
        uv.x = fract(uv.x + sortShift);
    }
    return uv;
}

fn byteShift(uv_in: vec2<f32>, row: i32, shiftAmt: f32, rt: i32, seedI: i32, resX: f32) -> vec2<f32> {
    var uv = uv_in;
    let rh = lineHash(row, seedI, rt);
    let chunkWidth = 8.0 + rh.x * 80.0;
    let chunk = i32(floor(uv.x * resX / chunkWidth));
    let ch = prng_i32(vec3<i32>(chunk, row + 200, seedI + rt));
    let shiftPx = (ch.x - 0.5) * 2.0 * shiftAmt * resX * 0.15;
    let sparsity = mix(0.85, 0.3, shiftAmt);
    if (ch.y > sparsity) {
        uv.x = fract(uv.x + shiftPx / resX);
    }
    return uv;
}

fn bitCorrupt(color_in: vec3<f32>, uv: vec2<f32>, row: i32, bitAmt: f32, rt: i32, seedI: i32, resX: f32) -> vec3<f32> {
    var color = color_in;
    let bh = lineHash(row + 400, seedI, rt);
    let levels = mix(256.0, 2.0, bitAmt * bitAmt);
    color = floor(color * levels + 0.5) / levels;
    if (bitAmt > 0.3) {
        let xorStrength = (bitAmt - 0.3) / 0.7;
        let px = i32(floor(uv.x * resX));
        let xorHash = prng_i32(vec3<i32>(px, row, seedI + rt + 500));
        let mask = step(vec3<f32>(1.0 - xorStrength * 0.5), xorHash);
        color = mix(color, 1.0 - color, mask);
    }
    if (bitAmt > 0.6) {
        let shiftStr = (bitAmt - 0.6) / 0.4;
        let bitShift = floor(bh.x * 4.0) + 1.0;
        let scale = pow(2.0, bitShift);
        color = fract(color * mix(1.0, scale, shiftStr));
    }
    return color;
}

fn meltDisplace(uv_in: vec2<f32>, meltAmt: f32, loopT: f32, angleT: f32, spdI: i32, seedI: i32, resX: f32) -> vec2<f32> {
    var uv = uv_in;
    let col = i32(floor(uv.x * resX / 3.0));
    let colPhase = prng_i32(vec3<i32>(col, seedI + 601, 0)).x;
    let dripStep = staggeredStep(loopT, colPhase, spdI);
    let dripHash = prng_i32(vec3<i32>(col, seedI + 600, dripStep));
    let gravity = (1.0 - uv.y) * (1.0 - uv.y);
    let dripAmt = dripHash.x * meltAmt * gravity * 0.4;
    let dripProb = mix(0.9, 0.2, meltAmt);
    if (dripHash.y > dripProb) {
        let wobble = sin(uv.y * 20.0 + dripHash.z * TAU + angleT) * meltAmt * 0.02;
        uv.y = clamp(uv.y + dripAmt, 0.0, 1.0);
        uv.x = fract(uv.x + wobble);
    }
    return uv;
}

fn scatterDisplace(uv_in: vec2<f32>, scatterAmt: f32, loopT: f32, spdI: i32, seedI: i32, rs: f32, tileOff: vec2<f32>, fragCoord: vec2<f32>) -> vec2<f32> {
    var uv = uv_in;
    let scaledCoord = vec2<i32>(floor((fragCoord + tileOff) / rs));
    let phaseHash = prng_i32(vec3<i32>(scaledCoord, seedI + 700));
    let pixTime = staggeredStep(loopT, phaseHash.x, spdI);
    let pixHash = prng_i32(vec3<i32>(scaledCoord, pixTime + seedI));
    let threshold = mix(0.98, 0.1, scatterAmt * scatterAmt);
    if (pixHash.x > threshold) {
        let dirHash = prng_i32(vec3<i32>(scaledCoord + vec2<i32>(1000), pixTime + seedI));
        let dist = scatterAmt * 0.15 * (0.5 + pixHash.y * 0.5);
        uv.x = fract(uv.x + (dirHash.x - 0.5) * dist);
        uv.y = clamp(uv.y + (dirHash.y - 0.5) * dist, 0.0, 1.0);
    }
    return uv;
}

@fragment
fn main(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let time = uniforms.data[0].x;
    let seedI = i32(round(uniforms.data[0].y));
    let intensity = uniforms.data[0].z;
    let sort = uniforms.data[0].w;

    let shift = uniforms.data[1].x;
    let bits = uniforms.data[1].y;
    let channelShift = uniforms.data[1].z;
    let spdI = max(i32(round(uniforms.data[1].w)), 0);

    let melt = uniforms.data[2].x;
    let scatter = uniforms.data[2].y;
    let bandHeight = uniforms.data[2].z;
    let renderScale = uniforms.data[2].w;

    let tileOffset = uniforms.data[3].xy;
    let fullResolution = uniforms.data[3].zw;

    let tileDims = vec2<f32>(textureDimensions(inputTex));
    let resolution = select(tileDims, fullResolution, fullResolution.x > 0.0);
    let globalCoord = pos.xy + tileOffset;
    let uv = globalCoord / resolution;
    // Scale pixel-space coordinates so corruption patterns maintain their
    // visual size regardless of export resolution
    let rs = max(renderScale, 1.0);
    let resX = resolution.x / rs;
    let loopT = fract(time);
    let angleT = loopT * TAU * f32(spdI);

    // Scanline grouping - scale band height so rows stay visually consistent
    let rawRow = globalCoord.y / rs;
    let bh = max(1.0, floor(bandHeight * 0.32));
    let row = i32(floor(rawRow / bh));

    // Per-row staggered time
    let rt = rowTime(row, seedI, loopT, spdI);

    // Per-scanline corruption probability
    let rowHash = lineHash(row, seedI, rt);
    let prob = intensity / 100.0;
    let isCorrupt = rowHash.x < prob;

    var sampleUv = uv;

    // 2D effects (not band-based)
    let meltAmt = melt / 100.0;
    if (meltAmt > 0.0) {
        sampleUv = meltDisplace(sampleUv, meltAmt, loopT, angleT, spdI, seedI, resX);
    }
    let scatterAmt = scatter / 100.0;
    if (scatterAmt > 0.0) {
        sampleUv = scatterDisplace(sampleUv, scatterAmt, loopT, spdI, seedI, rs, tileOffset, pos.xy);
    }

    // Band-based corruption to UV
    if (isCorrupt) {
        let sortAmt = sort / 100.0;
        let shiftAmt = shift / 100.0;
        if (sortAmt > 0.0) {
            sampleUv = pixelSort(sampleUv, row, sortAmt, rt, seedI, resX);
        }
        if (shiftAmt > 0.0) {
            sampleUv = byteShift(sampleUv, row, shiftAmt, rt, seedI, resX);
        }
    }

    // Sample color from input. Use textureSampleLevel because the channel-shift
    // and bit-corruption branches below depend on per-pixel values, which
    // disqualifies plain textureSample (which requires uniform control flow
    // for implicit derivatives). textureSampleLevel takes an explicit mip
    // level, no derivatives needed. These shaders don't use mipmaps anyway.
    var color = textureSampleLevel(inputTex, samp, sampleUv, 0.0).rgb;

    // Channel separation
    if (channelShift > 0.0 && isCorrupt) {
        let chAmt = channelShift / 100.0;
        let chHash = lineHash(row + 300, seedI, rt);
        let rShift = (chHash.x - 0.5) * chAmt * 0.08;
        let bShift = (chHash.y - 0.5) * chAmt * 0.08;
        let rUv = vec2<f32>(fract(sampleUv.x + rShift), sampleUv.y);
        let bUv = vec2<f32>(fract(sampleUv.x + bShift), sampleUv.y);
        color.r = textureSampleLevel(inputTex, samp, rUv, 0.0).r;
        color.b = textureSampleLevel(inputTex, samp, bUv, 0.0).b;
    }

    // Bit corruption
    if (bits > 0.0 && isCorrupt) {
        color = bitCorrupt(color, uv, row, bits / 100.0, rt, seedI, resX);
    }

    return vec4<f32>(color, 1.0);
}
